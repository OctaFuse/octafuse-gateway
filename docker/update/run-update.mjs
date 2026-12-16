import { spawn } from 'node:child_process';
import { readFile, writeFile, rename, appendFile, rm, mkdir, lstat } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const VERSION = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const SERVICES = ['gateway-proxy', 'gateway-admin', 'migrate'];
const REPOS = SERVICES.map((s) => `ghcr.io/octafuse/octafuse-gateway-${s.replace('gateway-', '')}`);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const hash = (value) => createHash('sha256').update(value).digest('hex');

export async function atomicJson(file, value) {
	const temporary = `${file}.${randomUUID()}.tmp`;
	await writeFile(temporary, JSON.stringify(value, null, 2), { flag: 'wx', mode: 0o600 });
	await rename(temporary, file);
}
/** Capture secrets-bearing command output in memory only; logs contain fixed step summaries. */
export async function command(args, timeout = 300_000) {
	return new Promise((resolve, reject) => {
		const child = spawn('docker', args, { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, DOCKER_CONFIG: '/tmp/octafuse-docker' } });
		let output = ''; let failed = false;
		const timer = setTimeout(() => { failed = true; child.kill('SIGKILL'); }, timeout);
		child.stdout.on('data', (chunk) => { output += chunk; if (output.length > 8_000_000) { failed = true; child.kill('SIGKILL'); } });
		// Do not retain stderr: Docker and Compose can include expanded credentials there.
		child.stderr.resume();
		child.on('error', () => { clearTimeout(timer); reject(new Error('Docker command could not start')); });
		child.on('close', (code) => { clearTimeout(timer); if (failed || code !== 0) reject(new Error('Docker command failed or timed out')); else resolve(output.trim()); });
	});
}
export function composeArgs(home, project, images, args) {
	return ['compose', '--project-directory', home, '-p', project, '--env-file', path.join(home, '.env.gateway'),
		'-f', path.join(home, 'gateway.compose.yml'), '-f', path.join(home, 'gateway.update.yml'), '-f', images, '--profile', 'migrate', ...args];
}
export function imageOverride(images) { return { services: Object.fromEntries(SERVICES.map((service, i) => [service, { image: images[i] }])) }; }
export function assertCompose(config, home, project, network) {
	if (config.name !== project || !SERVICES.every((s) => config.services?.[s])) throw new Error('Required Compose services missing');
	const services = SERVICES.map((s) => config.services[s]);
	const envs = services.map((s) => s.environment || {});
	if (envs.some((e) => !e.DATABASE_URL || e.DATABASE_URL !== envs[0].DATABASE_URL ||
		(e.DATABASE_DRIVER || 'postgres') !== (envs[0].DATABASE_DRIVER || 'postgres') ||
		!['postgres', 'postgresql', 'mysql', 'mysql2'].includes(e.DATABASE_DRIVER || 'postgres') ||
		(e.AUTO_MIGRATE && !['false', '0', 'off', 'no'].includes(String(e.AUTO_MIGRATE))))) throw new Error('Database configuration or automatic migrations incompatible');
	if (services.some((s) => s.build || s.entrypoint || s.command || s.container_name || s.scale > 1 || s.deploy?.replicas > 1)) throw new Error('Custom application commands, builds or replicas are unsupported');
	const volumes = services[1].volumes || [];
	if (!volumes.some((v) => v.type === 'bind' && v.source === home && v.target === home && !v.read_only) ||
		!volumes.some((v) => v.source === '/var/run/docker.sock' && v.target === '/var/run/docker.sock')) throw new Error('Deployment mounts are invalid');
	if (!services.slice(0, 2).every((s) => Object.keys(s.networks || {}).some((n) => config.networks?.[n]?.name === network))) throw new Error('Application network mismatch');
	const admin = envs[1];
	if (admin.OCTAFUSE_UPDATE_ENABLED !== 'true' || admin.OCTAFUSE_UPDATE_HOME !== home || admin.OCTAFUSE_UPDATE_PROJECT !== project || admin.OCTAFUSE_UPDATE_NETWORK !== network) throw new Error('Update configuration mismatch');
	return envs[0].DATABASE_URL;
}
export async function fixedHttp(url, options = {}) {
	const response = await fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(5000), cache: 'no-store' });
	if (!response.ok) throw new Error('Service check failed');
	return { body: await response.json(), headers: response.headers };
}
/** Injectable I/O allows failure-path testing without stopping real application containers. */
export async function runUpdate({ home, project, network, id, mode, exec = command, http = fixedHttp, sleep = delay, now = Date.now, limits = {} }) {
	if (!['prepare', 'install'].includes(mode)) throw new Error('Explicit prepare/install mode required');
	if (!UUID.test(id) || !/^\/[a-zA-Z0-9_./-]+$/.test(home) || path.resolve(home) !== home || home === '/' ||
		!project || !/^[a-z0-9][a-z0-9_-]{0,39}$/.test(project) || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]+$/.test(network)) throw new Error('Invalid fixed deployment settings');
	const dir = path.join(home, 'updates', id);
	const file = (name) => path.join(dir, name);
	const read = async (name) => JSON.parse(await readFile(file(name), 'utf8'));
	const lockFile = path.join(home, 'updates/active.lock/owner.json');
	if (JSON.parse(await readFile(lockFile, 'utf8')).updateId !== id) throw new Error('Update lock ownership mismatch');
	const request = await read('request.json');
	if (request.updateId !== id || !VERSION.test(request.targetVersion)) throw new Error('Invalid saved request');
	let status = await read('status.json');
	if (status.updateId !== id || status.state !== 'running' || status.owner !== 'admin' || status.mode !== mode || status.step !== (mode === 'prepare' ? 'preparing' : 'install_prechecking')) throw new Error('Update cannot be resumed or replayed');
	status = { ...status, owner: 'helper', executionUncertain: false, manualReviewRequired: false };
	const migrationName = `${project}-migrate-${id}`;
	const current = path.join(home, 'images.current.yml');
	const next = file('images.next.yml');
	let switched = false;
	let migrationStarted = false;
	let maintenanceAttempted = false;
	let planName;
	const max = { retry: 300_000, recovery: 30_000, migration: 600_000, ...limits };
	const save = async (patch) => { status = { ...status, ...patch }; await atomicJson(file('status.json'), status); };
	const step = async (value) => {
		await save({ step: value });
		await appendFile(file('update.log'), `${new Date().toISOString()} ${value}\n`, { mode: 0o600 });
	};
	const compose = (images, args, timeout) => exec(composeArgs(home, project, images, args), timeout);
	const inspect = async (kind, ref) => JSON.parse(await exec([kind, 'inspect', ref], 10_000))[0];
	const retry = async (action, timeout) => {
		const end = now() + timeout;
		let last;
		do { try { return await action(); } catch (error) { last = error; } if (now() >= end) break; await sleep(3000); } while (now() < end);
		throw last || new Error('Verification timed out');
	};
	let key;
	const admin = async (route, options = {}) => {
		const result = await http(`http://gateway-admin:8789/api/admin/${route}`, { ...options,
			headers: { Authorization: `Bearer ${key}`, ...options.headers } });
		if (result.body.success !== true || !result.body.data) throw new Error('Invalid admin response');
		return result.body.data;
	};
	const maintenance = async () => {
		const data = await admin('maintenance');
		if (typeof data.config?.enabled !== 'boolean') { await save({ maintenanceState: 'unknown' }); throw new Error('Invalid maintenance response'); }
		await save({ maintenanceState: data.config.enabled ? 'enabled' : 'disabled' });
		return data.config.enabled;
	};
	const processChecks = async (enabled) => {
		const health = await http('http://gateway-proxy:8787/health');
		if (health.body.service !== 'octafuse-proxy' || (enabled ? health.body.maintenance !== true || !health.headers.get('X-OctaFuse-Maintenance') : health.body.maintenance === true || health.headers.has('X-OctaFuse-Maintenance'))) throw new Error('Proxy maintenance state mismatch');
		const root = await http('http://gateway-proxy:8787/');
		const data = await admin(`updates/status?updateId=${id}`);
		if (root.body.version !== request.targetVersion.slice(1) || data.adminVersion !== request.targetVersion.slice(1)) throw new Error('Application version mismatch');
	};
	let proxyId;
	const databaseCheck = async (enabled) => {
		const output = await exec(['exec', proxyId, 'node', '/app/docker/check-update-db.mjs'], 15_000);
		if (output !== `database:ok maintenance:${enabled}`) throw new Error('Proxy database check failed');
	};
	try {
		await step(mode === 'prepare' ? 'prechecking' : 'install_prechecking');
		key = (await readFile(path.join(home, 'secrets/update-admin-key'), 'utf8')).trim();
		if (!key) throw new Error('Missing dedicated integration key');
		try {
			const credentialsFile = path.join(home, 'secrets/registry-config.json');
			const stat = await lstat(credentialsFile);
			if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o077)) throw new Error('Invalid registry credential file permissions');
			const credentials = JSON.parse(await readFile(credentialsFile, 'utf8'));
			if (credentials.credsStore || Object.keys(credentials.credHelpers || {}).length) throw new Error('Unsupported registry credential helper');
			await mkdir('/tmp/octafuse-docker', { recursive: true, mode: 0o700 });
			await atomicJson('/tmp/octafuse-docker/config.json', credentials);
		} catch (error) { if (error.code !== 'ENOENT') throw error; }
		const rawFingerprint = async () => hash(JSON.stringify(await Promise.all(['gateway.compose.yml', 'gateway.update.yml', '.env.gateway', 'images.current.yml'].map(async (name) => [name, hash(await readFile(path.join(home, name)))]))));
		const initialFingerprint = await rawFingerprint();
		let prepared;
		let pinned = [];
		let installation;
		if (mode === 'prepare') await atomicJson(next, imageOverride(REPOS.map((repo) => `${repo}:${request.targetVersion}`)));
		else {
			prepared = await read('prepared.json');
			const { fingerprint, ...data } = prepared;
			installation = await read('installation.json');
			if (hash(JSON.stringify(data)) !== fingerprint || installation.preparedFingerprint !== fingerprint || installation.installationConfirmed !== true || installation.backupConfirmed !== true || installation.downtimeConfirmed !== true || prepared.updateId !== id || prepared.previousVersion !== request.previousVersion || prepared.targetVersion !== request.targetVersion || initialFingerprint !== prepared.configFingerprint || Date.parse(prepared.expiresAt) <= now() || !Number.isFinite(Date.parse(prepared.expiresAt))) throw new Error('Prepared update cannot be installed');
			pinned = prepared.images;
			if (!Array.isArray(pinned) || pinned.length !== 3 || pinned.some((image, i) => !image.startsWith(`${REPOS[i]}@sha256:`) || !/^[a-f0-9]{64}$/.test(image.slice(REPOS[i].length + 8)))) throw new Error('Invalid prepared image digests');
			await atomicJson(next, imageOverride(pinned));
		}
		await compose(next, ['config', '--quiet'], 30_000);
		const base = JSON.parse(await compose(current, ['config', '--format', 'json'], 30_000));
		const target = JSON.parse(await compose(next, ['config', '--format', 'json'], 30_000));
		const databaseUrl = assertCompose(base, home, project, network);
		assertCompose(target, home, project, network);
		const normalize = (config) => JSON.stringify({ ...config, services: Object.fromEntries(Object.entries(config.services).map(([name, s]) => [name, { ...s, image: undefined }])) });
		if (normalize(base) !== normalize(target)) throw new Error('Target changes more than application images');
		const baseline = hash(normalize(base));
		const baseIds = {};
		for (const service of SERVICES) {
			const image = await inspect('image', base.services[service].image);
			if (image.Config?.Labels?.['org.opencontainers.image.version']?.replace(/^v/, '') !== request.previousVersion) throw new Error('Current component versions are not aligned');
			if (service === 'migrate') continue;
			const ids = (await compose(current, ['ps', '-a', '-q', service], 30_000)).split(/\s+/).filter(Boolean);
			if (ids.length !== 1) throw new Error('Unexpected application replicas');
			const container = await inspect('container', ids[0]);
			const env = Object.fromEntries(container.Config.Env.map((e) => { const at = e.indexOf('='); return [e.slice(0, at), e.slice(at + 1)]; }));
			if (!container.State.Running || container.Config.Labels?.['com.docker.compose.project'] !== project || container.Config.Labels?.['com.docker.compose.service'] !== service ||
				container.Image !== image.Id || env.DATABASE_URL !== databaseUrl || (env.AUTO_MIGRATE && !['false', '0', 'off', 'no'].includes(env.AUTO_MIGRATE))) throw new Error('Running deployment differs from Compose');
			baseIds[service] = ids[0];
		}
		await atomicJson(file('database.identity.json'), { sha256: hash(databaseUrl) });
		const unchanged = async (images) => {
			const parsed = JSON.parse(await compose(images, ['config', '--format', 'json'], 30_000));
			if (hash(normalize(parsed)) !== baseline) throw new Error('Deployment configuration changed during update');
		};
		if (mode === 'prepare') {
			await step('pulling');
			await compose(next, ['pull', ...SERVICES], 900_000);
		}
		for (let i = 0; i < SERVICES.length; i++) {
			const image = await inspect('image', mode === 'prepare' ? `${REPOS[i]}:${request.targetVersion}` : pinned[i]);
			const digest = image.RepoDigests?.find((d) => d.startsWith(`${REPOS[i]}@sha256:`) && /^[a-f0-9]{64}$/.test(d.slice(REPOS[i].length + 8)));
			if (!digest || image.Config?.Labels?.['org.opencontainers.image.version']?.replace(/^v/, '') !== request.targetVersion.slice(1)) throw new Error('Target image digest or version missing');
			if (mode === 'prepare') pinned.push(digest);
		}
		await atomicJson(next, imageOverride(pinned));
		await compose(next, ['config', '--quiet'], 30_000);
		await unchanged(next);
		const driver = ['mysql', 'mysql2'].includes(base.services.migrate.environment.DATABASE_DRIVER) ? 'mysql' : 'postgres';
		const plan = async (suffix) => {
			planName = `${project}-plan-${suffix}-${id}`;
			await compose(next, ['run', '-d', '--name', planName, '--no-deps', '--pull', 'never', '--entrypoint', 'node', 'migrate', '/app/packages/core/dist/migrate/cli.js', '--driver', driver, '--plan', '--format', 'json'], 30_000);
			await retry(async () => { const c = await inspect('container', planName); if (c.State.Running || c.State.Status !== 'exited') throw new Error('Plan not finished'); if (c.State.ExitCode !== 0) throw new Error('Plan failed'); }, 15_000);
			const result = JSON.parse(await exec(['logs', planName], 10_000));
			if (result.driver !== driver || !Array.isArray(result.pendingFiles) || !result.pendingFiles.every((f) => /^[a-zA-Z0-9_.-]+\.sql$/.test(f)) || !/^[a-f0-9]{64}$/.test(result.planFingerprint)) throw new Error('Invalid migration plan');
			return result;
		};
		if (mode === 'prepare') await step('planning');
		const migrationPlan = await plan(mode);
		if (await rawFingerprint() !== initialFingerprint) throw new Error('Deployment files changed');
		if (mode === 'prepare') {
			const preparedAt = new Date(now()).toISOString();
			const data = { protocol: 2, updateId: id, previousVersion: request.previousVersion, targetVersion: request.targetVersion, images: pinned,
				configFingerprint: initialFingerprint, databaseIdentity: hash(databaseUrl), plan: migrationPlan, preparedAt, expiresAt: new Date(now() + 86_400_000).toISOString() };
			const fingerprint = hash(JSON.stringify(data));
			await atomicJson(file('prepared.json'), { ...data, fingerprint });
			await maintenance();
			await save({ state: 'ready', phase: 'confirmation', step: 'awaiting_confirmation', preparedAt, expiresAt: data.expiresAt, preparedFingerprint: fingerprint, pendingFiles: migrationPlan.pendingFiles });
			if (JSON.parse(await readFile(lockFile, 'utf8')).updateId === id) await rm(path.dirname(lockFile), { recursive: true });
			return status;
		}
		if (prepared.databaseIdentity !== hash(databaseUrl) || prepared.plan.planFingerprint !== migrationPlan.planFingerprint) throw new Error('Migration plan changed. Prepare again.');
		const beforeMaintenance = await admin('maintenance');
		if (JSON.stringify(beforeMaintenance.config) !== JSON.stringify(installation.maintenance) || (beforeMaintenance.config.enabled && !installation.maintenanceTakeoverConfirmed)) throw new Error('Maintenance changed after confirmation');
		await step('enabling_maintenance');
		maintenanceAttempted = true;
		await save({ phase: 'cutover', maintenanceState: 'unknown', maintenanceEnableRequestedAt: new Date(now()).toISOString() });
		const maintenanceInput = { enabled: true, message: 'System update in progress', messages: { zh: '系统更新中', en: 'System update in progress', ja: 'システム更新中', ko: '시스템 업데이트 중' }, block_admin_writes: true };
		try { await admin('maintenance', { method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-OctaFuse-Update-Id': id }, body: JSON.stringify(maintenanceInput) }); } catch { /* confirm direct read below */ }
		if (!await maintenance()) throw new Error('Maintenance enable failed');
		await save({ maintenanceEnabledAt: new Date(now()).toISOString() });
		await retry(async () => {
			if (!await maintenance()) throw new Error('Maintenance disabled');
			const health = await http('http://gateway-proxy:8787/health');
			if (health.body.maintenance !== true || !health.headers.get('X-OctaFuse-Maintenance')) throw new Error('Waiting for maintenance propagation');
		}, max.recovery);
		await unchanged(next);
		if (await rawFingerprint() !== initialFingerprint) throw new Error('Deployment files changed before stopping');
		await step('stopping');
		// A timed-out stop/up can still have daemon-side effects: retain the lock from here on.
		switched = true;
		await compose(current, ['stop', '-t', '30', 'gateway-proxy', 'gateway-admin'], 120_000);
		for (const container of Object.values(baseIds)) if ((await inspect('container', container)).State.Running) throw new Error('Application failed to stop');
		if ((await plan('stopped')).planFingerprint !== migrationPlan.planFingerprint) throw new Error('Migration plan changed before execution');
		await step('migrating');
		migrationStarted = true;
		// Mark before run: lost CLI output must never hide an orphan migration.
		await save({ migrationContainerId: migrationName });
		await compose(next, ['run', '-d', '--name', migrationName, '--no-deps', '--pull', 'never', 'migrate'], 60_000);
		const migration = await inspect('container', migrationName);
		await save({ migrationContainerId: migration.Id });
		await retry(async () => {
			const c = await inspect('container', migrationName);
			if (c.State.Running || c.State.Status !== 'exited') throw new Error('Migration not finished');
			return c;
		}, max.migration).then((c) => { if (c.State.ExitCode !== 0) throw new Error('Migration failed; schema may have changed'); });
		await step('starting');
		await unchanged(next);
		// JSON is valid YAML; preserve the old file in images.previous.yml.
		await atomicJson(current, imageOverride(pinned));
		await compose(current, ['up', '-d', '--no-deps', '--no-build', '--pull', 'never', '--wait', '--wait-timeout', '300', 'gateway-proxy', 'gateway-admin'], 330_000);
		for (let i = 0; i < 2; i++) {
			const ids = (await compose(current, ['ps', '-q', SERVICES[i]], 30_000)).split(/\s+/).filter(Boolean);
			if (ids.length !== 1) throw new Error('New container missing');
			const c = await inspect('container', ids[0]);
			const expected = await inspect('image', pinned[i]);
			if (!c.State.Running || c.State.Health?.Status !== 'healthy' || c.Image !== expected.Id) throw new Error('New container image or health mismatch');
			if (i === 0) proxyId = ids[0];
		}
		await step('verifying');
		await retry(async () => { await processChecks(true); if (!await maintenance()) throw new Error('Maintenance disabled unexpectedly'); await databaseCheck(true); }, max.retry);
		await step('disabling_maintenance');
		await save({ phase: 'recovery' });
		await retry(async () => {
			// PUT response may be lost even after the write committed. Always read back.
			await save({ maintenanceState: 'unknown' });
			try { await admin('maintenance', { method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-OctaFuse-Update-Id': id }, body: JSON.stringify({ enabled: false }) }); } catch { /* read back below */ }
			if (await maintenance()) throw new Error('Maintenance remains enabled');
		}, max.recovery);
		await save({ maintenanceDisabledAt: new Date(now()).toISOString() });
		await step('confirming_recovery');
		await retry(async () => { await processChecks(false); await databaseCheck(false); if (await maintenance()) throw new Error('Maintenance re-enabled'); }, max.recovery);
		const finalMigration = await inspect('container', migrationName);
		if (finalMigration.State.Running || finalMigration.State.ExitCode !== 0) throw new Error('Migration outcome cannot be confirmed');
		await save({ state: 'succeeded', step: 'done', maintenanceState: 'disabled', recoveryConfirmedAt: new Date(now()).toISOString(), finishedAt: new Date().toISOString(), error: null });
		if (JSON.parse(await readFile(lockFile, 'utf8')).updateId === id) await rm(path.dirname(lockFile), { recursive: true });
		return status;
	} catch {
		let planUncertain = false;
		if (planName) {
			try { let c = await inspect('container', planName); if (c.State.Running) { await exec(['stop', '-t', '5', planName], 15_000); c = await inspect('container', planName); } if (c.State.Running) throw new Error(); }
			catch { planUncertain = true; }
		}
		if (migrationStarted) {
			try {
				let c = await inspect('container', migrationName);
				if (c.State.Running) { await exec(['stop', '-t', '30', migrationName], 45_000); c = await inspect('container', migrationName); }
				if (c.State.Running) throw new Error('Migration still running');
			} catch { await save({ executionUncertain: true }); }
		}
		await save({ state: 'failed', manualReviewRequired: switched || maintenanceAttempted || planUncertain, executionUncertain: status.executionUncertain || planUncertain, finishedAt: new Date().toISOString(),
			error: { code: `UPDATE_${status.step.toUpperCase()}_FAILED`, message: 'Update stopped at the recorded step. Inspect the helper and migration containers and database before resolving the lock.' } });
		await appendFile(file('update.log'), `${new Date().toISOString()} failed ${status.step}\n`, { mode: 0o600 });
		if (!switched && !maintenanceAttempted && !planUncertain && JSON.parse(await readFile(lockFile, 'utf8')).updateId === id) await rm(path.dirname(lockFile), { recursive: true });
		return status;
	}
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	if (process.argv[2] === '--protocol') console.log('octafuse-update:2');
	else {
		try {
			const result = await runUpdate({ home: process.env.OCTAFUSE_UPDATE_HOME, project: process.env.OCTAFUSE_UPDATE_PROJECT, network: process.env.OCTAFUSE_UPDATE_NETWORK, mode: process.argv[2], id: process.argv[3] });
			process.exitCode = ['ready', 'succeeded'].includes(result.state) ? 0 : 1;
		} catch { console.error('Update result cannot be confirmed. Inspect host state and retained lock.'); process.exitCode = 1; }
	}
}
