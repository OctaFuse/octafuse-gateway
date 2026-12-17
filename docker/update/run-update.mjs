import { spawn } from 'node:child_process';
import { readFile, writeFile, rename, mkdir, rm, lstat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { COMPONENTS, imageRepository, digest, serviceName, prefetchServiceName, registryAuthHeaders, assertSwarm, assertImage, assertRelease, nextServiceSpec, assertTasks, taskReadyUrl, assertIndependentDeployment } from '../../packages/admin/lib/updates/swarm-policy.mjs';
import { daemonCall } from '../../packages/admin/lib/updates/swarm-engine.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const VERSION = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const files = ['swarm.json', 'images.current.yml', 'secrets/database.env'];
export async function atomicJson(file, value) {
	const temp = `${file}.${randomUUID()}.tmp`;
	await writeFile(temp, JSON.stringify(value, null, 2), { flag: 'wx', mode: 0o600 }); await rename(temp, file);
}
export function imageOverride(images) { return { services: Object.fromEntries(COMPONENTS.map((kind, i) => [kind === 'migrate' ? kind : `gateway-${kind}`, { image: images[i] }])) }; }
/** Never log expanded Docker commands, environment, stderr or connection strings. */
export async function command(args, timeout = 300_000) {
	return new Promise((resolve, reject) => {
		const child = spawn('docker', args, { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, DOCKER_CONFIG: '/tmp/octafuse-docker' } });
		let output = ''; let failed = false;
		const timer = setTimeout(() => { failed = true; child.kill('SIGKILL'); }, timeout);
		child.stdout.on('data', chunk => { output += chunk; if (output.length > 4_000_000) { failed = true; child.kill('SIGKILL'); } });
		child.stderr.resume(); child.on('error', () => { clearTimeout(timer); reject(new Error('Docker command could not start')); });
		child.on('close', code => { clearTimeout(timer); if (failed || code !== 0) reject(new Error('Docker command failed or timed out')); else resolve(output.trim()); });
	});
}
async function http(url, options = {}) {
	const { expectedStatus, ...request } = options;
	const response = await fetch(url, { ...request, redirect: 'error', signal: AbortSignal.timeout(5000) });
	if (expectedStatus ? response.status !== expectedStatus : !response.ok) throw new Error('Service verification failed');
	return response.json();
}
/** Prepare/install are never replayed blindly. After an uncertain mutation preserve the lock. */
export async function runUpdate({ home, project, network, id, mode, exec = command, api = daemonCall, get = http, sleep = delay, now = Date.now, limits = {} }) {
	if (!['prepare', 'install'].includes(mode) || !UUID.test(id) || !/^\/[a-zA-Z0-9_./-]+$/.test(home) || path.resolve(home) !== home || home === '/' ||
		!/^[a-z0-9][a-z0-9_-]{0,39}$/.test(project) || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]+$/.test(network)) throw new Error('Invalid fixed deployment settings');
	const dir = path.join(home, 'updates', id); const file = name => path.join(dir, name);
	const read = async name => JSON.parse(await readFile(file(name), 'utf8'));
	const owner = path.join(home, 'updates/active.lock/owner.json');
	const ownership = JSON.parse(await readFile(owner, 'utf8'));
	if (!UUID.test(ownership.epoch)) throw new Error('Local execution epoch is missing or invalid');
	const owned = async () => { const current = JSON.parse(await readFile(owner, 'utf8')); if (current.updateId !== id || current.epoch !== ownership.epoch) throw new Error('Execution no longer owns this update'); };
	await owned(); const request = await read('request.json'); let status = await read('status.json');
	if (request.updateId !== id || !VERSION.test(request.targetVersion) || status.strategy !== 'swarm-start-first' || status.state !== 'running' || status.owner !== 'admin' || status.mode !== mode ||
		status.step !== (mode === 'prepare' ? 'preparing' : 'install_prechecking')) throw new Error('Execution cannot be resumed or replayed');
	let changed = false; const containers = new Set(); const staging = new Set(); let registryHeaders = {};
	const save = async patch => { await owned(); status = { ...status, ...patch }; await atomicJson(file('status.json'), status); };
	const step = value => save({ step: value });
	const releaseLock = async () => {
		await owned();
		await rm(path.dirname(owner), { recursive: true });
	};
	const maximum = { rollout: 1800_000, job: 600_000, observe: 30_000, ...limits };
	const retry = async (action, timeout) => {
		const deadline = now() + timeout;
		for (;;) { await owned(); try { return await action(); } catch (error) { if (error.fatal || now() >= deadline) throw error; } await sleep(1000); }
	};
	const inspect = (kind, ref) => api('GET', `/${kind}/${encodeURIComponent(ref)}/json`);
	const service = kind => api('GET', `/services/${serviceName(project, kind)}`);
	const fingerprint = async () => digest(JSON.stringify(await Promise.all(files.map(async name => [name, digest(await readFile(path.join(home, name)))]))));
	let baseline; let config; let databaseUrl; let driver; let key;
	const maintenance = async () => {
		const result = await get(`http://${serviceName(project, 'ingress')}:8789/api/admin/maintenance`, { headers: { Authorization: `Bearer ${key}` } });
		if (result.success !== true || result.data?.config?.enabled !== false) throw new Error('Manual maintenance is enabled or cannot be verified');
	};
	const snapshot = async () => {
		assertIndependentDeployment(await api('GET', '/services'), project, databaseUrl);
		const info = await api('GET', '/info'); const nodes = await api('GET', '/nodes'); const overlay = await api('GET', `/networks/${network}`);
		if (overlay.Driver !== 'overlay' || !overlay.Attachable) throw new Error('Attachable overlay required');
		const services = await Promise.all(['proxy', 'admin'].map(service)); const ingress = await service('ingress');
		return { info, services, ingress, nodes, networkId: overlay.Id, hash: assertSwarm({ info, nodes, services, ingress, config, home, project, networkId: overlay.Id, databaseUrl }) };
	};
	const verifyDeployment = async (services = baseline.services) => {
		const expectedHash = assertSwarm({ ...baseline, services, config, home, project, databaseUrl });
		if ((await snapshot()).hash !== expectedHash || await fingerprint() !== baselineFiles) throw new Error('Deployment or node topology changed');
	};
	let baselineFiles;
	const verifyTask = async (task, kind, version) => {
		const ready = await get(taskReadyUrl(task, kind, baseline.networkId));
		if (ready.ready !== true || ready.runtime !== 'swarm-v1' || ready.version !== version || ready.taskId !== task.ID || ready.databaseDriver !== driver) throw new Error('Remote task identity, database readiness or version mismatch');
	};
	const stageImages = async images => {
		for (const [i, image] of images.entries()) {
			const manifest = JSON.parse(await exec(['manifest', 'inspect', image], 30_000));
			const platforms = manifest.manifests?.map(m => `${m.platform.os}/${m.platform.architecture}`) ?? [];
			for (const node of baseline.nodes) {
				const arch = ({ x86_64: 'amd64', aarch64: 'arm64' })[node.Description.Platform.Architecture] || node.Description.Platform.Architecture;
				if (!platforms.includes(`${node.Description.Platform.OS}/${arch}`)) throw new Error('Target image does not cover every node architecture');
				const name = prefetchServiceName(project, id, i, node.ID); staging.add(name); await owned();
				const job = await api('POST', '/services/create', { Name: name, Labels: { 'io.octafuse.update.id': id },
					Mode: { ReplicatedJob: { TotalCompletions: 1, MaxConcurrent: 1 } }, TaskTemplate: {
						ContainerSpec: { Image: image, Command: ['node', '-e', 'process.exit(0)'] }, Placement: { Constraints: [`node.id==${node.ID}`] }, RestartPolicy: { Condition: 'none' },
					} }, registryHeaders);
				await retry(async () => {
					const tasks = await api('GET', `/tasks?filters=${encodeURIComponent(JSON.stringify({ service: [job.ID] }))}`);
					if (tasks.some(t => ['failed', 'rejected', 'orphaned'].includes(t.Status?.State))) throw Object.assign(new Error('Image preparation failed on a node'), { fatal: true });
					if (tasks.length !== 1 || tasks[0].NodeID !== node.ID || tasks[0].Status?.State !== 'complete' || tasks[0].Status.ContainerStatus?.ExitCode !== 0) throw new Error('Image preparation pending');
				}, maximum.job);
				await api('DELETE', `/services/${job.ID}`); staging.delete(name);
			}
		}
	};
	// Named retained containers make a lost create/start response inspectable without rerunning SQL.
	const job = async (suffix, image, args, connected = true) => {
		const name = `${project}-${suffix}-${id}`; containers.add(name);
		await exec(['create', '--name', name, '--label', `io.octafuse.update.id=${id}`, '--network', connected ? network : 'none', '--read-only',
			...(connected ? ['--env-file', path.join(home, 'secrets/database.env')] : []), image, ...args], 30_000);
		await exec(['start', name], 30_000);
		const result = await retry(async () => { const state = await inspect('containers', name); if (state.State.Status !== 'exited') throw new Error('Job is running'); return state; }, maximum.job);
		if (result.State.ExitCode !== 0) throw new Error('Job failed; inspect retained container');
		return exec(['logs', name], 10_000);
	};
	try {
		await save({ owner: 'helper', executionUncertain: false, manualReviewRequired: false }); await step(mode === 'prepare' ? 'prechecking' : 'install_prechecking');
		for (const name of ['', 'secrets', 'updates', `updates/${id}`]) {
			const stat = await lstat(path.join(home, name)); if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o077)) throw new Error('Unsafe state directory');
		}
		for (const name of [...files, 'secrets/update-admin-key']) {
			const stat = await lstat(path.join(home, name)); if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o077)) throw new Error('Unsafe deployment file');
		}
		config = JSON.parse(await readFile(path.join(home, 'swarm.json'), 'utf8'));
		const envLines = (await readFile(path.join(home, 'secrets/database.env'), 'utf8')).trim().split(/\r?\n/);
		driver = envLines[0]?.slice('DATABASE_DRIVER='.length);
		if (envLines.length !== 2 || !['postgres', 'mysql'].includes(driver) || envLines[0] !== `DATABASE_DRIVER=${driver}` || !envLines[1].startsWith(`DATABASE_URL=${driver === 'postgres' ? 'postgres' : 'mysql'}://`)) throw new Error('Use the fixed two-line Postgres/MySQL env file');
		databaseUrl = envLines[1].slice(13); key = (await readFile(path.join(home, 'secrets/update-admin-key'), 'utf8')).trim();
		if (!key) throw new Error('Missing update key');
		try {
			const credsPath = path.join(home, 'secrets/registry-config.json'); const stat = await lstat(credsPath);
			if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o077)) throw new Error('Unsafe registry credentials');
			const creds = JSON.parse(await readFile(credsPath, 'utf8')); if (creds.credsStore || Object.keys(creds.credHelpers || {}).length) throw new Error('Credential helpers unsupported');
			await mkdir('/tmp/octafuse-docker', { recursive: true, mode: 0o700 }); await atomicJson('/tmp/octafuse-docker/config.json', creds);
			registryHeaders = registryAuthHeaders(creds);
		} catch (error) { if (error.code !== 'ENOENT') throw error; }
		const initialFiles = await fingerprint(); baselineFiles = initialFiles; baseline = await snapshot(); await maintenance();
		for (const [i, old] of baseline.services.entries()) {
			for (const task of assertTasks(await api('GET', `/tasks?filters=${encodeURIComponent(JSON.stringify({ service: [old.ID] }))}`), old, old.Spec.TaskTemplate.ContainerSpec.Image)) await verifyTask(task, COMPONENTS[i], request.previousVersion);
		}
		let prepared; let images;
		if (mode === 'prepare') {
			await step('pulling'); images = [];
			for (const kind of COMPONENTS) {
				const tag = `${imageRepository(kind)}:${request.targetVersion}`;
				const pulled = await exec(['pull', tag]);
				// RepoDigests can contain both an older platform digest and the tag's
				// multi-platform index. Bind this pull's digest, never the first cache entry.
				const pulledDigest = /^Digest: (sha256:[a-f0-9]{64})\r?$/m.exec(pulled)?.[1];
				const image = await inspect('images', tag); const pinned = pulledDigest ? `${imageRepository(kind)}@${pulledDigest}` : undefined;
				assertImage(pinned, kind);
				if (!image.RepoDigests?.includes(pinned)) throw new Error('Pulled image digest cannot be verified');
				if (image.Config.Labels?.['org.opencontainers.image.version']?.replace(/^v/, '') !== request.targetVersion.slice(1) ||
					(kind !== 'migrate' && image.Config.Labels?.['io.octafuse.swarm.runtime'] !== '1')) throw new Error('Target image version or runtime unsupported');
				images.push(pinned);
			}
		} else {
			prepared = await read('prepared.json'); const { fingerprint: savedHash, ...data } = prepared; const confirmation = await read('installation.json');
			if (prepared.protocol !== 3 || savedHash !== digest(JSON.stringify(data)) || confirmation.preparedFingerprint !== savedHash || confirmation.installationConfirmed !== true || confirmation.backupConfirmed !== true || confirmation.rollingConfirmed !== true ||
				prepared.updateId !== id || prepared.targetVersion !== request.targetVersion || prepared.previousVersion !== request.previousVersion || prepared.configFingerprint !== initialFiles || prepared.serviceFingerprint !== baseline.hash ||
				!Number.isFinite(Date.parse(prepared.expiresAt)) || Date.parse(prepared.expiresAt) <= now()) throw new Error('Prepared deployment changed or expired');
			images = prepared.images; if (!Array.isArray(images) || images.length !== 3) throw new Error('Invalid prepared images');
			images.forEach((image, i) => assertImage(image, COMPONENTS[i]));
		}
		const release = JSON.parse(await job(`${mode}-release`, images[2], ['node', '-e', "process.stdout.write(require('fs').readFileSync('/app/release/swarm-update.json','utf8'))"], false));
		assertRelease(release, request.previousVersion, request.targetVersion, driver);
		await stageImages(images);
		await step('planning');
		const migrationArgs = ['node', '/app/packages/core/dist/migrate/cli.js', '--driver', driver, '--rolling'];
		const plan = JSON.parse(await job(`${mode}-plan`, images[2], [...migrationArgs, '--plan', '--format', 'json']));
		if (plan.driver !== driver || !/^[a-f0-9]{64}$/.test(plan.planFingerprint) || !Array.isArray(plan.pendingFiles)) throw new Error('Invalid migration plan');
		if (initialFiles !== await fingerprint() || baseline.hash !== (await snapshot()).hash) throw new Error('Deployment changed during preparation');
		if (mode === 'prepare') {
			const preparedAt = new Date(now()).toISOString();
			const data = { protocol: 3, updateId: id, previousVersion: request.previousVersion, targetVersion: request.targetVersion, images, configFingerprint: initialFiles,
				serviceFingerprint: baseline.hash, plan, release, preparedAt, expiresAt: new Date(now() + 86400_000).toISOString() };
			const preparedHash = digest(JSON.stringify(data)); await atomicJson(file('prepared.json'), { ...data, fingerprint: preparedHash });
			await save({ state: 'ready', step: 'awaiting_confirmation', phase: 'confirmation', preparedAt, expiresAt: data.expiresAt, preparedFingerprint: preparedHash }); await releaseLock(); return status;
		}
		if (prepared.plan.planFingerprint !== plan.planFingerprint || JSON.stringify(prepared.release) !== JSON.stringify(release)) throw new Error('Migration plan or release review changed');
		await maintenance(); await verifyDeployment();
		// Prefetch and planning can take minutes. Recheck every old replica at the
		// mutation boundary instead of relying on readiness from execution startup.
		for (const [i, old] of baseline.services.entries()) {
			for (const task of assertTasks(await api('GET', `/tasks?filters=${encodeURIComponent(JSON.stringify({ service: [old.ID] }))}`), old, old.Spec.TaskTemplate.ContainerSpec.Image)) await verifyTask(task, COMPONENTS[i], request.previousVersion);
		}
		await step('migrating'); await owned();
		// Mark uncertainty before starting a potentially mutating operation, including a lost CLI response.
		changed = true; await save({ migrationContainerId: `${project}-migrate-${id}`, phase: 'cutover' });
		await job('migrate', images[2], migrationArgs);
		const applied = JSON.parse(await job('verify-plan', images[2], [...migrationArgs, '--plan', '--format', 'json']));
		if (applied.driver !== driver || applied.pendingFiles?.length !== 0) throw new Error('Target migrations are not fully applied');
		const expected = baseline.services.map(s => structuredClone(s));
		for (const [i, kind] of ['proxy', 'admin'].entries()) {
			await step(`rolling_${kind}`); await maintenance(); await owned();
			await verifyDeployment(expected);
			assertIndependentDeployment(await api('GET', '/services'), project, databaseUrl);
			if (initialFiles !== await fingerprint()) throw new Error('Deployment files changed during installation');
			if ((await service('ingress')).Version.Index !== baseline.ingress.Version.Index) throw new Error('Ingress changed during installation');
			const current = await service(kind);
			if (current.Version.Index !== expected[i].Version.Index || JSON.stringify(current.Spec) !== JSON.stringify(expected[i].Spec)) throw new Error('Service changed outside this update');
			await atomicJson(file(`${kind}.before.json`), current);
			const targetSpec = nextServiceSpec(current, images[i]);
			await api('POST', `/services/${current.ID}/update?version=${current.Version.Index}`, targetSpec, registryHeaders);
			await retry(async () => {
				const actual = await service(kind);
				if (['paused', 'rollback_started', 'rollback_paused', 'rollback_completed'].includes(actual.UpdateStatus?.State)) throw Object.assign(new Error('Service update paused or rolled back'), { fatal: true });
				if (JSON.stringify(actual.Spec) !== JSON.stringify(targetSpec)) throw Object.assign(new Error('Service spec drift'), { fatal: true });
				if (actual.UpdateStatus?.State !== 'completed') throw new Error('Rollout in progress');
				const tasks = await api('GET', `/tasks?filters=${encodeURIComponent(JSON.stringify({ service: [current.ID] }))}`);
				for (const task of assertTasks(tasks, actual, images[i])) {
					await verifyTask(task, kind, request.targetVersion.slice(1));
				}
				expected[i] = actual;
			}, maximum.rollout);
			await verifyDeployment(expected);
			await step('observing'); const observeUntil = now() + maximum.observe;
			do {
				await maintenance(); const actual = await service(kind);
				if (actual.Version.Index !== expected[i].Version.Index || actual.UpdateStatus?.State !== 'completed') throw new Error('Service changed during observation');
				for (const task of assertTasks(await api('GET', `/tasks?filters=${encodeURIComponent(JSON.stringify({ service: [actual.ID] }))}`), actual, images[i])) {
					await verifyTask(task, kind, request.targetVersion.slice(1));
				}
				await sleep(1000);
			} while (now() < observeUntil);
			await atomicJson(file(`${kind}.after.json`), expected[i]);
		}
		await step('verifying'); await maintenance(); await verifyDeployment(expected);
		if ((await service('ingress')).Version.Index !== baseline.ingress.Version.Index || initialFiles !== await fingerprint()) throw new Error('Final deployment or ingress drift');
		for (const [i, kind] of ['proxy', 'admin'].entries()) {
			const actual = await service(kind); if (actual.Version.Index !== expected[i].Version.Index || actual.UpdateStatus?.State !== 'completed' || JSON.stringify(actual.Spec) !== JSON.stringify(expected[i].Spec)) throw new Error('Final deployment drift');
			// The first service can regress while the second one rolls. Recheck
			// every replica now; one healthy response through ingress is not proof.
			for (const task of assertTasks(await api('GET', `/tasks?filters=${encodeURIComponent(JSON.stringify({ service: [actual.ID] }))}`), actual, images[i])) {
				await verifyTask(task, kind, request.targetVersion.slice(1));
			}
			const result = kind === 'proxy' ? await get(`http://${serviceName(project, 'ingress')}:8787/`) : await get(`http://${serviceName(project, 'ingress')}:8789/api/admin/updates/status?updateId=${id}`, { headers: { Authorization: `Bearer ${key}` } });
			if ((kind === 'proxy' ? result.version : result.data?.adminVersion) !== request.targetVersion.slice(1)) throw new Error('Business version mismatch');
		}
		// Prove inference admission is live without invoking or charging any upstream model.
		await get(`http://${serviceName(project, 'ingress')}:8787/v1/chat/completions`, {
			method: 'POST', expectedStatus: 401, headers: { 'Content-Type': 'application/json' }, body: '{}',
		});
		await atomicJson(path.join(home, 'images.current.yml'), imageOverride(images));
		await save({ state: 'succeeded', step: 'done', maintenanceState: 'disabled', finishedAt: new Date(now()).toISOString(), error: null }); await releaseLock(); return status;
	} catch {
		let uncertain = changed || staging.size > 0;
		for (const name of containers) {
			try { const c = await inspect('containers', name); if (!['exited', 'created'].includes(c.State.Status)) uncertain = true; }
			catch { uncertain = true; }
		}
		await save({ state: 'failed', manualReviewRequired: uncertain, executionUncertain: uncertain, finishedAt: new Date(now()).toISOString(),
			error: { code: `UPDATE_${status.step.toUpperCase()}_FAILED`, message: 'Update stopped. Inspect retained jobs, service/task evidence and database; do not rerun migrations or clear the lock before reconciliation.' } });
		if (!uncertain) await releaseLock(); return status;
	}
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	if (process.argv[2] === '--protocol') console.log('octafuse-update:3');
	else try {
		const result = await runUpdate({ home: process.env.OCTAFUSE_UPDATE_HOME, project: process.env.OCTAFUSE_UPDATE_PROJECT, network: process.env.OCTAFUSE_UPDATE_NETWORK, mode: process.argv[2], id: process.argv[3] });
		process.exitCode = ['ready', 'succeeded'].includes(result.state) ? 0 : 1;
	} catch { console.error('Update result unknown; inspect the retained lock and jobs.'); process.exitCode = 1; }
}
