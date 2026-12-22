import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { hash } from './protocol.mjs';
import { writeJson, applyMigrationFiles } from './migrations.mjs';
import { waitBusinessIdle, verifyOffline } from './business.mjs';

export async function loadBundle(home, task, { now = Date.now(), recovery = false } = {}) {
	const bundle = JSON.parse(await readFile(path.join(home, 'bundle.json'), 'utf8'));
	if (
		!task.prepared ||
		bundle.updateId !== task.record.updateId ||
		bundle.sourceCommit !== task.sourceCommit ||
		hash(JSON.stringify(bundle)) !== task.prepared.bundleDigest ||
		(!recovery && Date.parse(task.prepared.expiresAt) <= now)
	)
		throw Error('Prepared bundle missing, changed or expired');
	return bundle;
}

/** Bind the local checkpoint to an already confirmed migration; never trust a fresh snapshot on resume. */
export async function loadMigrationBaseline(home, task, bundle) {
	const operation = task.operations.filter((o) => o.kind === 'migration' && o.state === 'confirmed').at(-1);
	if (bundle.businessProtocol !== 'counter-v1' || !operation) return null;
	let saved;
	try { saved = JSON.parse(await readFile(path.join(home, 'migrated-snapshot.json'), 'utf8')); }
	catch { throw Error('Persisted post-migration configuration baseline is missing'); }
	if (saved?.bundleDigest !== task.prepared.bundleDigest || saved.operationId !== operation.id ||
		!saved.proof || hash(JSON.stringify(saved.proof)) !== operation.evidenceDigest ||
		!['proxy', 'admin'].every((k) => /^[a-f0-9]{64}$/.test(saved.proof.configuration?.[k])))
		throw Error('Persisted post-migration configuration baseline is invalid');
	return saved.proof.configuration;
}

/** No platform write retries. Every mutation has a durable intent and read-back confirmation. */
export async function executeUpdate({
	mode,
	control,
	platform,
	home,
	observe,
	now = Date.now,
	recovery = false,
}) {
	const send = (action, value = {}) => control.request(action, value);
	const inspect = () => send('operation-result');
	const begin = async (kind, extra) => {
		const operationId = randomUUID();
		await send('intent', { operationId, kind, intentDigest: hash(JSON.stringify(extra)), ...extra });
		return operationId;
	};
	const confirm = (operationId, result, extra = {}) =>
		send('confirm', { operationId, evidenceDigest: hash(JSON.stringify(result)), ...extra });
	const intent = async (kind, extra, action) => {
		const operationId = await begin(kind, extra),
			result = await action();
		await confirm(operationId, result, kind === 'deployment' ? { deployment: result } : {});
		return result;
	};
	const fixed = async (expected, migrated = false) => {
		await inspect();
		const task = control.task;
		if (task.record.mode !== mode || task.execution?.executionId !== control.executionId)
			throw Error('Execution no longer owns task');
		const actual = await platform.snapshot();
		for (const k of ['proxy', 'admin']) {
			if (
				actual[k].settings !== expected[k].settings ||
				(!migrated && actual[k].configuration !== expected[k].configuration) ||
				JSON.stringify(actual[k].deployment) !== JSON.stringify(expected[k].deployment)
			)
				throw Error('Worker deployment/configuration drift');
			for (const version of expected[k].deployment.versions) await platform.probe(k, version.versionId);
		}
		return actual;
	};
	try {
		const task = control.task;
		const offline = task.record.installationMode === 'offline';
		if (mode === 'prepare') {
			if (recovery) throw Error('Interrupted preparation can be finalized, then prepared under a new task');
			await send('checkpoint', { step: 'checking_source' });
			const catalog = task.record.catalogFingerprint ? await platform.catalog(task) : undefined;
			const originalSnapshot = await platform.snapshot();
			const baselineCommits = {};
			for (const k of ['proxy', 'admin']) {
				const d = originalSnapshot[k].deployment;
				if (d.versions.length !== 1 || d.versions[0].percentage !== 100)
					throw Error('Existing split deployment requires reconciliation');
				const p = await platform.probe(k, d.versions[0].versionId);
				baselineCommits[k] = p.commit;
				if (p.version !== task.record.previousVersion) throw Error('Starting versions differ');
			}
			await send('checkpoint', { step: 'building' });
			await platform.build(task);
			await send('checkpoint', { step: 'planning' });
			const plan = await platform.plan();
			await inspect();
			const live = [...(control.live || [])];
			for (const k of ['proxy', 'admin']) {
				const versionId = originalSnapshot[k].deployment.versions[0].versionId;
				if (!live.some((x) => x.component === k && x.versionId === versionId))
					live.push({
						component: k,
						versionId,
						contract: task.record.previousVersion,
						retireNotBefore: null,
					});
			}
			const release = await platform.release(task, plan, live, catalog);
			await platform.assertRuntimeContracts(release, baselineCommits, task.sourceCommit);
			await platform.support(release);
			const businessProtocol = await platform.businessBaseline?.();
			if ((offline || release.businessProtocol === 'counter-v1') && businessProtocol !== 'counter-v1')
				throw Error('Verified old-execution business baseline required');
			if (release.updateProfile === 'S1-bounded-d1' || (offline && plan.pendingFiles.length)) await platform.checkMigrationReport(release, plan);
			const resources = await platform.archive();
			await send('checkpoint', { step: 'uploading' });
			const versions = {};
			for (const k of ['proxy', 'admin'])
				versions[k] = await intent('upload', { component: k }, () =>
					platform.upload(k, `octafuse:${hash(task.record.updateId + k).slice(0, 32)}`)
				);
			await fixed(originalSnapshot);
			const bundle = {
				protocol: 2,
				...(businessProtocol ? { businessProtocol } : {}),
				updateId: task.record.updateId,
				sourceCommit: task.sourceCommit,
				originalSnapshot,
				baselineCommits,
				original: Object.fromEntries(['proxy', 'admin'].map((k) => [k, originalSnapshot[k].deployment])),
				versions,
				plan,
				release,
				...(catalog ? { catalog } : {}),
				resources,
				live,
				liveFingerprint: hash(JSON.stringify(live)),
			};
			await writeJson(path.join(home, 'bundle.json'), bundle);
			const preparedAtMs = now();
			const preparedAt = new Date(preparedAtMs).toISOString();
			await send('complete', {
				outcome: 'ready',
				prepared: {
					controlProtocol: 2,
					...(businessProtocol ? { businessProtocol } : {}),
					sourceCommit: task.sourceCommit,
					configFingerprint: task.configFingerprint,
					profile: release.updateProfile,
					bundleDigest: hash(JSON.stringify(bundle)),
					versions,
					original: bundle.original,
					planFingerprint: plan.planFingerprint,
					resourceDigest: resources.digest,
					liveFingerprint: bundle.liveFingerprint,
					preparedAt,
					expiresAt: new Date(preparedAtMs + 86400000).toISOString(),
				},
			});
			return control.task;
		}
		const bundle = await loadBundle(home, task, { now: now(), recovery });
		if (!recovery && task.record.catalogFingerprint) await platform.catalog(task);
		const expected = structuredClone(bundle.originalSnapshot);
		if (recovery && task.deployments)
			for (const k of ['proxy', 'admin']) expected[k].deployment = structuredClone(task.deployments[k]);
		const migratedConfiguration = recovery ? await loadMigrationBaseline(home, task, bundle) : null;
		if (migratedConfiguration)
			for (const k of ['proxy', 'admin']) expected[k].configuration = migratedConfiguration[k];
		await send('checkpoint', { step: 'install_prechecking' });
		await fixed(expected);
		const plan = await platform.plan();
		if (
			JSON.stringify(plan.files) !== JSON.stringify(bundle.plan.files) ||
			(!recovery && plan.planFingerprint !== bundle.plan.planFingerprint)
		)
			throw Error('D1 plan changed');
		await inspect();
		if (!recovery && hash(JSON.stringify(control.live)) !== bundle.liveFingerprint)
			throw Error('Cross-task compatibility changed; prepare again');
		await platform.release(task, plan, control.live, bundle.catalog);
		await platform.assertRuntimeContracts(bundle.release, bundle.baselineCommits, task.sourceCommit);
		await platform.support(bundle.release, migratedConfiguration ? { capabilityFingerprint: bundle.originalSnapshot.proxy.configuration } : undefined);
		await platform.checkVersions(bundle.versions, bundle.original);
		if (bundle.businessProtocol === 'counter-v1') {
			if (!recovery || !control.task.businessPhase) await send('business-phase', { phase: 'begin' });
			if (offline || plan.pendingFiles.length) {
				await waitBusinessIdle(control, { phase: offline ? 'draining' : 'open', field: offline ? 'active' : 'configActive' });
				if (!recovery || control.task.businessPhase !== 'migrating') await send('business-phase', { phase: 'migrating' });
				await fixed(expected);
			}
		} else if (offline) throw Error('Offline installation requires the prepared counter baseline');
		if (plan.pendingFiles.length) {
			if (!['S1-bounded-d1', 'S2-offline-d1'].includes(bundle.release.updateProfile)) throw Error('Code-only release cannot migrate');
			await send('checkpoint', { step: 'migrating' });
			await applyMigrationFiles({
				plan,
				source: path.join(platform.target, 'packages/core/migrations-d1'),
				home,
				config: platform.config,
				check: async () => {
					await fixed(expected);
					await platform.checkMigrationReport(bundle.release, bundle.plan);
				},
				apply: async ({ file, digest }) => {
					const op = await begin('migration', { migrationDigest: digest });
					await platform.applyOne(file);
					return op;
				},
				history: () => platform.history(),
				verify: async () => {
					const actual = await fixed(expected, bundle.businessProtocol === 'counter-v1');
					if (bundle.businessProtocol === 'counter-v1')
						for (const k of ['proxy', 'admin']) expected[k].configuration = actual[k].configuration;
				},
				confirmed: async (op, proof) => {
					if (bundle.businessProtocol === 'counter-v1') {
						proof = { ...proof, configuration: Object.fromEntries(['proxy', 'admin'].map((k) => [k, expected[k].configuration])) };
						await writeJson(path.join(home, 'migrated-snapshot.json'), {
							bundleDigest: task.prepared.bundleDigest, operationId: op, proof,
						});
					}
					await confirm(op, proof);
				},
			});
		}
		if (offline) {
			for (const component of ['proxy', 'admin']) {
				await fixed(expected);
				expected[component].deployment = await intent('deployment', { component, percentage: 100 }, () =>
					platform.deploy(component, bundle.original[component].versions[0].versionId, bundle.versions[component], 100));
			}
			await send('business-phase', { phase: 'verifying' });
			await verifyOffline(platform, bundle);
			await fixed(expected);
			if ((await platform.plan()).pendingFiles.length) throw Error('Migrations incomplete');
			await waitBusinessIdle(control, { phase: 'verifying', timeoutMs: 30000 });
			await send('complete', { outcome: 'succeeded', finalVerified: true });
			return control.task;
		}
		for (const component of ['proxy', 'admin']) {
			const oldId = bundle.original[component].versions[0].versionId,
				newId = bundle.versions[component];
			const current = recovery
				? control.task.deployments?.[component]?.versions.find((v) => v.versionId === newId)?.percentage
				: undefined;
			for (const percentage of [0, 10, 50, 100]) {
				if (current !== undefined && percentage < current) continue;
				if (
					current === 100 &&
					percentage === 100 &&
					control.task.observations?.[component]?.percentage === 100
				)
					continue;
				await fixed(expected);
				if (current !== percentage)
					expected[component].deployment = await intent('deployment', { component, percentage }, () =>
						platform.deploy(component, oldId, newId, percentage)
					);
				const result = await observe({
					platform,
					component,
					percentage,
					oldId,
					newId,
					control,
					bundle,
					home,
				});
				await send('observe', {
					component,
					percentage,
					observationGeneration: control.task.observationGeneration,
					observation: result,
					evidenceDigest: hash(JSON.stringify(result)),
				});
				await writeJson(path.join(home, `sealed-${component}-${percentage}.json`), {
					deployment: expected[component].deployment,
					result,
				});
			}
		}
		await send('checkpoint', { step: 'verifying' });
		await fixed(expected);
		if ((await platform.plan()).pendingFiles.length) throw Error('Migrations incomplete');
		await platform.verifyResources(bundle.resources);
		await send('complete', { outcome: 'succeeded', finalVerified: true });
		return control.task;
	} catch (error) {
		try {
			await inspect();
			await send('pause', {
				uncertain: control.task?.operations.some((o) => o.state !== 'confirmed'),
				reason: error.code || 'EXECUTION_STOPPED',
			});
		} catch {
			/* Keep durable occupancy. */
		}
		throw error;
	}
}
