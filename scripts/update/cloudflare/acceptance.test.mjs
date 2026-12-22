import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, mkdir, rm, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { d1 } from '../../../packages/core/test-support/sqlite-d1.ts';
import { ControlClient } from './control-client.mjs';
import { executeUpdate } from './execute.mjs';
import { inspectUpdate, recoverUpdate } from './recovery.mjs';
import { buildD1Plan, hash } from './protocol.mjs';
import { UpdateBusinessStore } from '../../../packages/core/src/lib/update-business.ts';
import { CloudflarePlatform } from './platform.mjs';
import { catalogResponse } from '../test-catalog.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const components = ['proxy', 'admin'];
const principal = { type: 'console', id: 'console:acceptance', username: 'acceptance' };
let compiled;
async function controllers() {
	if (compiled) return compiled;
	compiled = (async () => {
		const cache = path.join(root, 'node_modules/.cache');
		await mkdir(cache, { recursive: true });
		const dir = await mkdtemp(path.join(cache, 'issue300-acceptance-'));
		const outputs = [];
		for (const version of ['2.22.0', '2.22.1']) {
			const outfile = path.join(dir, `control-${version}.mjs`);
			await build({
				stdin: {
					contents: `export {handleCloudflareControl} from './packages/admin/lib/updates/cloudflare-control.ts'; export {startCloudflarePhase,authorizeCloudflareRecovery,cancelCloudflareQueued} from './packages/admin/lib/updates/cloudflare-provider.ts'; export {CloudflareUpdateStore} from './packages/admin/lib/updates/cloudflare-update-store.ts';`,
					resolveDir: root,
					loader: 'ts',
				},
				outfile,
				bundle: true,
				format: 'esm',
				platform: 'node',
				packages: 'external',
				tsconfig: path.join(root, 'packages/admin/tsconfig.json'),
				plugins: [
					{
						name: 'simulated-worker-version',
						setup(b) {
							b.onResolve({ filter: /\/app-version$/ }, () => ({ path: 'version', namespace: 'acceptance' }));
							b.onLoad({ filter: /.*/, namespace: 'acceptance' }, () => ({
								contents: `export const adminAppVersion=${JSON.stringify(version)};`,
								loader: 'js',
							}));
						},
					},
				],
			});
			outputs.push(await import(pathToFileURL(outfile).href));
		}
		return { old: outputs[0], fresh: outputs[1], dir };
	})();
	return compiled;
}
test.after(async () => {
	if (compiled) await rm((await compiled).dir, { recursive: true, force: true });
});

async function fixture(t) {
	const code = await controllers(),
		home = await mkdtemp(path.join(root, 'node_modules/.cache/issue300-task-'));
	const sqlite = new DatabaseSync(':memory:');
	sqlite.exec(
		`CREATE TABLE system_config(key TEXT PRIMARY KEY,value TEXT,description TEXT,updated_at TEXT); INSERT INTO system_config(key,value) VALUES('MAINTENANCE_MODE','{"enabled":false}'); CREATE TABLE d1_migrations(id INTEGER PRIMARY KEY,name TEXT); INSERT INTO d1_migrations(name) VALUES('0001_init.sql');`
	);
	t.after(async () => {
		sqlite.close();
		await rm(home, { recursive: true, force: true });
	});
	const instance = 'acceptance',
		executorId = 'acceptance-cli',
		secret = 'acceptance-control-secret-'.repeat(3),
		secrets = { control: secret };
	const env = {
		DB: d1(sqlite),
		UPDATE_STATIC_ARCHIVE: {},
		OCTAFUSE_UPDATE_PROVIDER: 'cloudflare',
		OCTAFUSE_UPDATE_ENABLED: 'true',
		OCTAFUSE_UPDATE_STRATEGY: 'workers-gradual',
		OCTAFUSE_UPDATE_CONTROL_PROTOCOL: '2',
		OCTAFUSE_UPDATE_INSTANCE: instance,
		OCTAFUSE_UPDATE_EXECUTOR_ID: executorId,
		OCTAFUSE_UPDATE_CONFIG_REVISION: '1',
		OCTAFUSE_UPDATE_CONTROL_SECRET: secret,
	};
	const config = { instance, executorId, adminUrl: 'https://admin.example.com' };
	const store = new code.old.CloudflareUpdateStore(env.DB, instance),
		updateId = randomUUID();
	const old = Object.fromEntries(components.map((k) => [k, randomUUID()])),
		versions = Object.fromEntries(components.map((k) => [k, randomUUID()]));
	const original = Object.fromEntries(
		components.map((k) => [
			k,
			{
				settings: 'stable-' + k,
				configuration: hash('config-old-' + k),
				deployment: { id: randomUUID(), versions: [{ versionId: old[k], percentage: 100 }] },
			},
		])
	);
	const snapshot = structuredClone(original),
		writes = [],
		messages = [];
	let latest = 'v2.22.1', releaseMode = 'online', commit = 'b'.repeat(40);
	let fault = '',
		lostControl = false,
		failOnce = false;
	let onBusinessStatus;
	const transport = async (url, options) => {
		const action = new URL(url).pathname.split('/').at(-1);
		messages.push(action);
		const fresh = snapshot.admin.deployment.versions.some(
			(v) => v.versionId === versions.admin && v.percentage === 100
		);
		const response = await (fresh ? code.fresh : code.old).handleCloudflareControl(
			new Request(url, options),
			env,
			action
		);
		if (action === 'business-status' && onBusinessStatus) {
			try { await onBusinessStatus(); } catch (error) { error.rejected = true; throw error; }
		}
		if (fault === 'lost-control' && action === 'checkpoint' && !lostControl) {
			lostControl = true;
			throw Error('Simulated lost control reply');
		}
		if (fault === 'lost-complete' && action === 'complete' && fresh && !lostControl) {
			lostControl = true;
			throw Error('Simulated lost terminal reply');
		}
		return response;
	};
	const client = () => new ControlClient(config, secrets, home, transport);
	const officialFetch = async (input) => catalogResponse(input, {
		entries: [{ to: latest, mode: releaseMode, description: 'Acceptance notes' }],
		artifact: { sourceCommit: commit, automaticUpdate: 'allowed' },
	});
	const official = async (action) => {
		const saved = globalThis.fetch;
		globalThis.fetch = officialFetch;
		try { return await action(); } finally { globalThis.fetch = saved; }
	};
	let control = client();
	const plan = buildD1Plan([{ name: '0001_init.sql', sha256: hash('SELECT 1;') }], ['0001_init.sql']);
	const platform = {
		config: {},
		target: path.join(home, 'target'),
		async snapshot() {
			return structuredClone(snapshot);
		},
		async probe(k, id) {
			return { version: '2.22.0', commit: 'c'.repeat(40), versionId: id };
		},
		async build() {},
		async catalog() { return {}; },
		async plan() {
			return buildD1Plan(plan.files, await this.history());
		},
		async history() {
			return sqlite.prepare('SELECT name FROM d1_migrations ORDER BY id').all().map((r) => r.name);
		},
		async release() {
			return { updateProfile: releaseMode === 'offline' ? 'S2-offline-d1' : 'S0-code-only' };
		},
		async businessBaseline() { return env.OCTAFUSE_UPDATE_BUSINESS_PROTOCOL; },
		async adminProbe() {},
		async inferenceProbe() { return { requestId: updateId, durationMs: 1 }; },
		async query(sql) {
			if (sql === 'PRAGMA quick_check') return [{ quick_check: 'ok' }];
			return [{ id: updateId, status: 'success', charged_cost: 0, metered_cost: 0 }];
		},
		async assertRuntimeContracts() {},
		async support() {},
		async checkMigrationReport() {},
		async applyOne(file) {
			const cfg = JSON.parse(await readFile(file, 'utf8'));
			const sqlDir = path.join(path.dirname(file), cfg.d1_databases[0].migrations_dir);
			const names = await (await import('node:fs/promises')).readdir(sqlDir);
			assert.equal(names.length, 1);
			writes.push(['migration', names[0]]);
			sqlite.exec('BEGIN');
			try {
				sqlite.exec(await readFile(path.join(sqlDir, names[0]), 'utf8'));
				sqlite.prepare('INSERT INTO d1_migrations(name) VALUES(?)').run(names[0]);
				sqlite.exec('COMMIT');
				for (const k of components) snapshot[k].configuration = hash('config-new-' + k);
			} catch (error) { sqlite.exec('ROLLBACK'); throw error; }
		},
		async archive() {
			return { files: [], digest: hash('[]') };
		},
		async verifyResources() {},
		async checkVersions() {},
		async upload(k) {
			writes.push(['upload', k]);
			return versions[k];
		},
		async deploy(k, oldId, newId, percentage) {
			writes.push(['deploy', k, percentage]);
			if (fault === 'rejected-deploy' && k === 'proxy' && percentage === 10)
				throw Error('Connection lost before deployment reached platform');
			snapshot[k].deployment = {
				id: randomUUID(),
				versions:
					percentage === 100
						? [{ versionId: newId, percentage: 100 }]
						: [
								{ versionId: oldId, percentage: 100 - percentage },
								{ versionId: newId, percentage },
						  ],
			};
			if (fault === 'lost-deploy' && k === 'proxy' && percentage === 10)
				throw Error('Deployment applied but response lost');
			return structuredClone(snapshot[k].deployment);
		},
	};
	const observation = {
		identityHealthy: true,
		probesHealthy: true,
		collectionHealthy: true,
		accountingHealthy: true,
		absoluteSloHealthy: true,
		probeSamples: 100,
		samples: 100,
		comparisonHealthy: true,
		durationMs: 120000,
	};
	const observe = async ({ component, percentage }) => {
		if (fault === 'observe-50' && !failOnce && component === 'proxy' && percentage === 50) {
			failOnce = true;
			throw Object.assign(Error('Collector lost'), { code: 'OBSERVABILITY_UNRELIABLE' });
		}
		return { ...observation };
	};
	const register = async () => {
		await control.heartbeat();
		await official(() => code.old.startCloudflarePhase(env, principal, { updateId, targetVersion: 'v2.22.1' }, 'prepare'));
		await control.claim(updateId, 'prepare');
	};
	const prepare = async (now) => {
		await register();
		await executeUpdate({ mode: 'prepare', control, platform, home, observe, now });
	};
	const install = async (extra = {}) => {
		const task = (await store.load()).value.tasks[updateId];
		await official(() => code.old.startCloudflarePhase(
			env,
			principal,
			{
				strategy: 'workers-gradual',
				installationConfirmed: true,
				backupConfirmed: true,
				...(releaseMode === 'offline' ? { downtimeConfirmed: true, manualHandlingConfirmed: true } : { gradualConfirmed: true }),
				preparedFingerprint: task.record.preparedFingerprint,
				...extra,
			},
			'install',
			updateId
		));
		control = client();
		await control.claim(updateId, 'install');
		return executeUpdate({ mode: 'install', control, platform, home, observe });
	};
	const recover = async (action) => {
		const replacement = client();
		const report = await inspectUpdate({ control: replacement, platform, home, updateId });
		for (const r of report.reconciliations) {
			r.resolution = fault === 'rejected-deploy' ? 'not-applied' : 'applied';
			r.evidenceDigest = hash(JSON.stringify({ deployment: report.deployments, history: report.history }));
		}
		const authorizationId = randomUUID();
		await code.old.authorizeCloudflareRecovery(env, principal, updateId, {
			authorizationId,
			action,
			recoveryMode: 'transfer',
			executionId: replacement.executionId,
			phaseRevision: report.phaseRevision,
			evidenceDigest: hash(JSON.stringify(report)),
			previousExecutionStopped: true,
			platformOperationsReconciled: true,
			reconciliations: report.reconciliations,
			deployments: report.deployments,
		});
		control = replacement;
		fault = '';
		await recoverUpdate({ action, authorizationId, report, control, platform, home, observe });
	};
	return {
		sqlite,
		onBusinessStatus(fn) { onBusinessStatus = fn; },
		async addMigrations(sqls) {
			const directory = path.join(platform.target, 'packages/core/migrations-d1');
			await mkdir(directory, { recursive: true });
			for (let i = 0; i < sqls.length; i++) {
				const name = `000${i + 2}_test.sql`;
				await writeFile(path.join(directory, name), sqls[i]);
				plan.files.push({ name, sha256: hash(sqls[i]) });
			}
		},
		async enroll() {
			config.businessProtocol = 'counter-v1';
			env.OCTAFUSE_UPDATE_BUSINESS_PROTOCOL = 'counter-v1';
			env.VERSION_METADATA = { id: old.admin };
			env.OCTAFUSE_BUILD_COMMIT = 'c'.repeat(40);
			await control.request('initialize-business', { firstDeploymentConfirmed: true, versions: old });
			platform.config.slo = { maxProbeMs: 1000 };
		},
		register,
		setRelease(value) { latest = value.latest ?? latest; releaseMode = value.mode ?? releaseMode; commit = value.commit ?? commit; },
		home,
		env,
		code,
		principal,
		store,
		updateId,
		old,
		versions,
		original,
		snapshot,
		writes,
		messages,
		observation,
		prepare,
		install,
		recover,
		client,
		platform,
		observe,
		get control() {
			return control;
		},
		setFault(v) {
			fault = v;
		},
		async task() {
			return (await store.load()).value.tasks[updateId];
		},
	};
}

test('acceptance: real signed CLI/client + real control/D1 complete preparation and dual-worker version iteration', async (t) => {
	const f = await fixture(t);
	await f.prepare();
	assert.deepEqual(f.snapshot, f.original);
	assert.equal((await f.task()).record.state, 'ready');
	assert.equal((await f.store.load()).value.active, null);
	await f.install();
	assert.equal((await f.task()).record.state, 'succeeded');
	assert.equal((await f.store.load()).value.active, null);
	assert.deepEqual(
		f.writes.filter((w) => w[0] === 'deploy'),
		components.flatMap((k) => [0, 10, 50, 100].map((p) => ['deploy', k, p]))
	);
	assert.ok(f.messages.every((a) => !['maintenance', 'dispatch'].includes(a)));
});
test('acceptance: lost control response retries the identical operation with no duplicate side effect', async (t) => {
	const f = await fixture(t);
	f.setFault('lost-control');
	await f.prepare();
	assert.equal((await f.task()).record.state, 'ready');
	assert.equal(f.writes.filter((w) => w[0] === 'upload').length, 2);
});

test('capacity: a lost success response replays after automatic compaction without repeating deployments', async (t) => {
	const f = await fixture(t);
	await f.prepare();
	f.setFault('lost-complete');
	await f.install();
	const completed = await f.task();
	assert.equal(completed.record.state, 'succeeded');
	assert.equal(completed.operations.length, 0);
	assert.equal(completed.receipts.length, 1);
	assert.equal(completed.prepared, undefined);
	assert.equal(f.writes.filter((w) => w[0] === 'deploy').length, 8);
	assert.equal((await f.store.load()).value.active, null);
});
test('acceptance: collector failure at 50% keeps lock; transfer resumes exact task and artifact', async (t) => {
	const f = await fixture(t);
	await f.prepare();
	f.setFault('observe-50');
	await assert.rejects(f.install(), /Collector/);
	assert.equal((await f.task()).record.rolloutState, 'paused');
	assert.equal((await f.store.load()).value.active.id, f.updateId);
	await f.recover('resume');
	assert.equal((await f.task()).record.state, 'succeeded');
	assert.equal(f.writes.filter((w) => w[0] === 'upload').length, 2);
	assert.equal(f.writes.filter((w) => w[0] === 'deploy' && w[1] === 'proxy' && w[2] === 50).length, 1);
});
test('acceptance: uncertain applied deployment reconciles before rollback, restoring admin then proxy', async (t) => {
	const f = await fixture(t);
	await f.prepare();
	f.setFault('lost-deploy');
	await assert.rejects(f.install(), /response lost/);
	assert.equal((await f.task()).record.rolloutState, 'needs_review');
	await f.recover('rollback');
	assert.equal((await f.task()).record.terminalOutcome, 'rolled_back');
	assert.equal((await f.store.load()).value.active, null);
});
test('acceptance: proven non-applied deployment resumes from actual previous allocation', async (t) => {
	const f = await fixture(t);
	await f.prepare();
	f.setFault('rejected-deploy');
	await assert.rejects(f.install(), /before deployment/);
	await f.recover('resume');
	assert.equal((await f.task()).record.state, 'succeeded');
});

test('acceptance: modified prepared bundle cannot deploy or migrate', async (t) => {
	const f = await fixture(t);
	await f.prepare();
	const file = path.join(f.home, 'bundle.json');
	const data = JSON.parse(await readFile(file, 'utf8'));
	data.versions.proxy = randomUUID();
	await (await import('node:fs/promises')).writeFile(file, JSON.stringify(data));
	await assert.rejects(f.install(), /changed/);
	assert.equal(f.writes.filter((w) => w[0] === 'deploy').length, 0);
	assert.equal((await f.task()).record.rolloutState, 'paused');
});
test('acceptance: expired ready requires new preparation and acquires no install occupancy', async (t) => {
	const f = await fixture(t);
	await f.prepare();
	await f.store.mutate((c) => {
		c.tasks[f.updateId].prepared.expiresAt = new Date(0).toISOString();
	});
	await assert.rejects(f.install(), /expired/);
	assert.equal((await f.store.load()).value.active, null);
	assert.equal(f.writes.filter((w) => w[0] === 'deploy').length, 0);
});
test('acceptance: stopped independent deployment cannot prevent another deployment completing', async (t) => {
	const broken = await fixture(t),
		healthy = await fixture(t);
	await broken.prepare();
	await healthy.prepare();
	broken.setFault('observe-50');
	await assert.rejects(broken.install());
	await healthy.install();
	assert.equal((await broken.store.load()).value.active.id, broken.updateId);
	assert.equal((await healthy.task()).record.state, 'succeeded');
	assert.equal((await healthy.store.load()).value.active, null);
});
test('acceptance: inspect changes no deployment, history, revision or occupancy', async (t) => {
	const f = await fixture(t);
	await f.prepare();
	const before = JSON.stringify((await f.store.load()).value),
		writes = f.writes.length;
	await inspectUpdate({ control: f.client(), platform: f.platform, home: f.home, updateId: f.updateId });
	assert.equal(JSON.stringify((await f.store.load()).value), before);
	assert.equal(f.writes.length, writes);
});
test('acceptance: install stopped before any platform mutation can be safely finalized', async (t) => {
	const f = await fixture(t);
	await f.prepare();
	let first = true;
	f.platform.support = async () => {
		if (first) {
			first = false;
			throw Error('Preflight failure');
		}
	};
	await assert.rejects(f.install(), /Preflight/);
	await f.recover('finalize');
	assert.equal((await f.task()).record.terminalOutcome, 'aborted');
	assert.equal((await f.store.load()).value.active, null);
});

test('acceptance: preparation expiry remains exactly 24 hours even when the clock advances between reads', async (t) => {
	const f = await fixture(t);
	let clock = Date.now();
	await f.prepare(() => clock++);
	const prepared = (await f.task()).prepared;
	assert.equal(Date.parse(prepared.expiresAt) - Date.parse(prepared.preparedAt), 86400000);
});

test('admission: an old target cannot prepare, and a superseded ready cannot install', async (t) => {
	const old = await fixture(t);
	old.setRelease({ latest: 'v2.22.2' });
	await assert.rejects(old.prepare(), (e) => e.code === 'UPDATE_TARGET_SUPERSEDED');
	assert.equal(old.writes.length, 0);
	assert.equal((await old.store.load()).value.active, null);
	const ready = await fixture(t);
	await ready.prepare();
	ready.setRelease({ latest: 'v2.22.2' });
	await assert.rejects(ready.install(), (e) => e.code === 'UPDATE_TARGET_SUPERSEDED');
	assert.equal(ready.writes.filter((w) => w[0] === 'deploy').length, 0);
	assert.equal((await ready.task()).record.state, 'ready');
});

test('admission: moving a release tag after preparation requires preparing again', async (t) => {
	const f = await fixture(t);
	await f.prepare();
	f.setRelease({ commit: 'd'.repeat(40) });
	await assert.rejects(f.install(), (e) => e.code === 'UPDATE_SOURCE_CHANGED');
	assert.equal(f.writes.filter((w) => w[0] === 'deploy').length, 0);
	assert.equal((await f.store.load()).value.active, null);
});

test('admission: declared downtime cannot enter SQL or rollout without proven old-execution isolation', async (t) => {
	const f = await fixture(t);
	f.setRelease({ mode: 'offline' });
	await assert.rejects(f.prepare(), (e) => e.code === 'UPDATE_OFFLINE_BASELINE_REQUIRED');
	assert.equal(f.writes.length, 0);
	assert.equal((await f.store.load()).value.active, null);
});

test('offline: enrolled first deployment drains, replaces both versions, verifies while closed and atomically opens only candidates', async (t) => {
	const f = await fixture(t);
	await f.enroll();
	f.setRelease({ mode: 'offline' });
	await f.prepare();
	assert.equal((await f.task()).prepared.businessProtocol, 'counter-v1');
	await f.install();
	assert.equal((await f.task()).record.state, 'succeeded');
	assert.deepEqual(f.writes.filter((w) => w[0] === 'deploy'), [['deploy', 'proxy', 100], ['deploy', 'admin', 100]]);
	const state = JSON.parse(f.sqlite.prepare('SELECT value FROM system_config WHERE key=?').get('__OCTAFUSE_UPDATE_BUSINESS_V1').value);
	assert.equal(state.phase, 'open');
	assert.equal(state.updateId, null);
	assert.deepEqual(Object.keys(state.versions).sort(), Object.values(f.versions).sort());
	assert.equal((await f.store.load()).value.active, null);
	assert.equal((await f.store.load()).value.live.length, 2);
});

test('baseline: repeated first enrollment never clears an active invocation; an older CLI cannot claim the protected task', async (t) => {
	const f = await fixture(t); await f.enroll();
	const business = new UpdateBusinessStore(f.env.DB, 'acceptance');
	const finish = await business.enter(f.old.proxy, 'proxy');
	await f.enroll();
	assert.equal((await business.load()).value.versions[f.old.proxy].active, 1);
	await finish();
	await f.register();
	const oldClient = f.client();
	oldClient.config = { ...oldClient.config, businessProtocol: undefined };
	await assert.rejects(oldClient.heartbeat(), /business protocol differs/);
	await assert.rejects(oldClient.claim(f.updateId, 'prepare'), /Upgrade the independent CLI/);
});

test('offline: lost final response replays after the same atomic opening and success compaction', async (t) => {
	const f = await fixture(t); await f.enroll(); f.setRelease({ mode: 'offline' });
	await f.prepare(); f.setFault('lost-complete'); await f.install();
	assert.equal((await f.task()).record.state, 'succeeded');
	assert.equal((await f.task()).receipts.length, 1);
	assert.equal(f.writes.filter((w) => w[0] === 'deploy').length, 2);
	assert.equal((await new UpdateBusinessStore(f.env.DB, 'acceptance').load()).value.phase, 'open');
});

test('offline: a probe entering after idle observation prevents terminal opening and preserves protection', async (t) => {
	const f = await fixture(t); await f.enroll(); f.setRelease({ mode: 'offline' }); await f.prepare();
	const business = new UpdateBusinessStore(f.env.DB, 'acceptance');
	let finish;
	f.onBusinessStatus(async () => {
		if (!finish && (await business.load()).value.phase === 'verifying')
			finish = await business.enter(f.versions.proxy, 'proxy', false, true);
	});
	await assert.rejects(f.install(), /finish all probes/);
	assert.equal((await business.load()).value.phase, 'verifying');
	assert.equal((await f.store.load()).value.active.id, f.updateId);
	assert.notEqual((await f.task()).record.state, 'succeeded');
	await finish();
});

test('offline: old invocation and settlement finish before original D1 SQL; late old versions remain fenced after success', async (t) => {
	const f = await fixture(t);
	await f.enroll(); f.setRelease({ mode: 'offline' });
	await f.addMigrations(['CREATE TABLE business_result(id INTEGER); INSERT INTO business_result VALUES(7);']);
	const business = new UpdateBusinessStore(f.env.DB, 'acceptance');
	const finish = await business.enter(f.old.proxy, 'proxy');
	await f.prepare();
	let observed = false;
	f.onBusinessStatus(async () => {
		const state = (await business.load()).value;
		if (!observed && state.phase === 'draining') {
			observed = true;
			assert.equal(state.versions[f.old.proxy].active, 1);
			assert.equal(f.writes.filter((w) => ['migration', 'deploy'].includes(w[0])).length, 0);
			await assert.rejects(business.enter(f.old.admin, 'admin'));
			await finish();
		}
	});
	await f.install();
	assert.equal(observed, true);
	assert.equal(f.sqlite.prepare('SELECT id FROM business_result').get().id, 7);
	assert.equal((await f.task()).record.state, 'succeeded');
	await assert.rejects(business.enter(f.old.proxy, 'proxy'));
	await assert.rejects(business.enter(f.old.admin, 'admin'));
	const complete = await business.enter(f.versions.proxy, 'proxy'); await complete();
});

test('offline: impact consent is separate; a failed later SQL retains earlier result, protection and lock without deployment or recovery', async (t) => {
	const f = await fixture(t);
	await f.enroll(); f.setRelease({ mode: 'offline' });
	await f.addMigrations(['CREATE TABLE completed_step(id INTEGER);', 'INVALID SQL;']);
	await f.prepare();
	await assert.rejects(f.install({ manualHandlingConfirmed: false }), /consent|required/i);
	assert.equal((await f.store.load()).value.active, null);
	await assert.rejects(f.install());
	assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name='completed_step'").get().n, 1);
	assert.deepEqual(await f.platform.history(), ['0001_init.sql', '0002_test.sql']);
	assert.equal(f.writes.filter((w) => w[0] === 'deploy').length, 0);
	assert.equal((await f.task()).record.rolloutState, 'needs_review');
	assert.equal((await f.store.load()).value.active.id, f.updateId);
	const state = (await new UpdateBusinessStore(f.env.DB, 'acceptance').load()).value;
	assert.equal(state.phase, 'migrating');
	await assert.rejects(f.recover('rollback'), /manual handling|manual handling|Downtime/i);
});

test('offline: admin deployment failure keeps proxy candidate, original admin and closed business; it never rolls back automatically', async (t) => {
	const f = await fixture(t);
	await f.enroll(); f.setRelease({ mode: 'offline' }); await f.prepare();
	const deploy = f.platform.deploy.bind(f.platform);
	f.platform.deploy = async (k, ...args) => { if (k === 'admin') throw Error('Platform response lost'); return deploy(k, ...args); };
	await assert.rejects(f.install(), /response lost/);
	assert.equal(f.snapshot.proxy.deployment.versions[0].versionId, f.versions.proxy);
	assert.deepEqual(f.snapshot.admin, f.original.admin);
	assert.equal((await f.task()).record.rolloutState, 'needs_review');
	assert.equal((await new UpdateBusinessStore(f.env.DB, 'acceptance').load()).value.phase, 'migrating');
	assert.equal((await f.store.load()).value.active.id, f.updateId);
});

test('online S1: first enrolled baseline migrates in place, waits for config saves and leaves ordinary old requests available', { timeout: 5000 }, async (t) => {
	const f = await fixture(t);
	await f.enroll();
	await f.addMigrations(['CREATE TABLE expanded_schema(id INTEGER);']);
	f.platform.release = async () => ({ updateProfile: 'S1-bounded-d1', businessProtocol: 'counter-v1' });
	const business = new UpdateBusinessStore(f.env.DB, 'acceptance');
	const configSave = await business.enter(f.old.admin, 'admin', true);
	const oldRequest = await business.enter(f.old.proxy, 'proxy');
	await f.prepare();
	let checked = false;
	f.onBusinessStatus(async () => {
		if (checked) return;
		checked = true;
		const state = (await business.load()).value;
		assert.equal(state.phase, 'open'); assert.equal(state.configFrozen, true);
		await assert.rejects(business.enter(f.old.admin, 'admin', true));
		const concurrent = await business.enter(f.old.proxy, 'proxy'); await concurrent();
		await configSave();
	});
	await f.install();
	assert.equal(checked, true);
	assert.equal((await f.task()).record.state, 'succeeded');
	assert.equal((await business.load()).value.versions[f.old.proxy].active, 1);
	assert.equal((await business.load()).value.configFrozen, false);
	await oldRequest();
	const newSave = await business.enter(f.versions.admin, 'admin', true); await newSave();
});

test('online S1: a paused post-migration resume uses the persisted migrated configuration baseline', async (t) => {
	const f = await fixture(t);
	await f.enroll();
	f.sqlite.exec("CREATE TABLE providers(id TEXT PRIMARY KEY); INSERT INTO providers VALUES('provider');");
	for (const name of ['models', 'model_routes', 'model_surfaces', 'route_pools'])
		f.sqlite.exec(`CREATE TABLE ${name}(id TEXT PRIMARY KEY)`);
	const fingerprint = () => CloudflarePlatform.prototype.configurationFingerprint.call({
		query: async (sql) => f.sqlite.prepare(sql).all(),
	});
	const before = await fingerprint();
	f.platform.snapshot = async () => {
		const configuration = await fingerprint();
		return Object.fromEntries(components.map((k) => [k, { ...structuredClone(f.snapshot[k]), configuration }]));
	};
	const report = { expiresAt: new Date(Date.now() + 3600000).toISOString(), businessProtocol: 'counter-v1',
		sharedCounterAtomic: true, streamAndSettlement: true, webSocketLifecycle: true, lateVersionFencing: true,
		peakLoadVerified: true, tailVersionAttribution: true, collectionCompleteness: true, probeAccounting: true,
		authorizedAdminProbe: true, supportProfile: 'S1-embeddings-single-upstream', capabilityFingerprint: before,
		maxExecutionMs: 60000, maxSettlementMs: 25000 };
	const reportFile = path.join(f.home, 'observation-validation.json');
	await writeFile(reportFile, JSON.stringify(report));
	Object.assign(f.platform.config, { businessProtocol: 'counter-v1', nonBillableProbeConfirmed: true,
		smokeModel: 'probe', slo: { maxProbeMs: 1000, maxNaturalP95Ms: 1000, maxErrorRate: 0.02 },
		validation: { observationReportFile: reportFile, observationReportHash: hash(JSON.stringify(report)) } });
	f.platform.secrets = { smokeKey: 'fixture', adminProbeKey: 'fixture' };
	f.platform.configurationFingerprint = fingerprint;
	f.platform.support = CloudflarePlatform.prototype.support;
	await f.addMigrations(['ALTER TABLE providers ADD COLUMN update_probe TEXT;']);
	f.platform.release = async () => ({ updateProfile: 'S1-bounded-d1', businessProtocol: 'counter-v1' });
	f.setFault('observe-50');
	await f.prepare();
	await assert.rejects(f.install(), /Collector/);
	assert.equal((await f.task()).record.rolloutState, 'paused');
	assert.notEqual(await fingerprint(), before);
	await f.recover('resume');
	assert.equal((await f.task()).record.state, 'succeeded');
	assert.equal(f.writes.filter((w) => w[0] === 'migration').length, 1);
	assert.equal((await new UpdateBusinessStore(f.env.DB, 'acceptance').load()).value.configFrozen, false);
});

test('online S1: missing or modified migration evidence and subsequent drift stop recovery', async (t) => {
	for (const fault of ['missing', 'tampered', 'configuration', 'settings']) await t.test(fault, async (t) => {
		const f = await fixture(t);
		await f.enroll();
		await f.addMigrations(['CREATE TABLE update_probe(id INTEGER);']);
		f.platform.release = async () => ({ updateProfile: 'S1-bounded-d1', businessProtocol: 'counter-v1' });
		await f.prepare();
		f.setFault('observe-50');
		await assert.rejects(f.install(), /Collector/);
		const checkpoint = path.join(f.home, 'migrated-snapshot.json');
		if (fault === 'missing') await rm(checkpoint);
		if (fault === 'tampered') {
			const saved = JSON.parse(await readFile(checkpoint, 'utf8'));
			saved.proof.configuration.proxy = hash('tampered');
			await writeFile(checkpoint, JSON.stringify(saved));
		}
		if (fault === 'configuration') f.snapshot.proxy.configuration = hash('external edit');
		if (fault === 'settings') f.snapshot.admin.settings = 'external edit';
		const writes = f.writes.length;
		await assert.rejects(f.recover('resume'), /baseline|drift/);
		assert.equal(f.writes.length, writes);
		assert.equal((await f.store.load()).value.active.id, f.updateId);
		assert.equal((await new UpdateBusinessStore(f.env.DB, 'acceptance').load()).value.configFrozen, true);
	});
});

test('online S1: confirmed migration baseline also permits the existing rollback and unfreezes config', async (t) => {
	const f = await fixture(t);
	await f.enroll();
	await f.addMigrations(['CREATE TABLE update_probe(id INTEGER);']);
	f.platform.release = async () => ({ updateProfile: 'S1-bounded-d1', businessProtocol: 'counter-v1' });
	await f.prepare();
	f.setFault('observe-50');
	await assert.rejects(f.install(), /Collector/);
	await f.recover('rollback');
	assert.equal((await f.task()).record.terminalOutcome, 'rolled_back');
	assert.equal((await f.store.load()).value.active, null);
	assert.equal(f.writes.filter((w) => w[0] === 'migration').length, 1);
	assert.equal((await new UpdateBusinessStore(f.env.DB, 'acceptance').load()).value.configFrozen, false);
});

test('capacity: both Worker slots are required before accepting installation', async (t) => {
	const f = await fixture(t);
	await f.store.mutate((c) => {
		c.live = Array.from({ length: 61 }, (_, i) => ({
			component: i % 2 ? 'admin' : 'proxy', versionId: randomUUID(),
			contract: '2.21.0', retireNotBefore: null,
		}));
	});
	await f.prepare();
	assert.equal((await f.store.load()).value.live.length, 63);
	await assert.rejects(f.install(), (e) => e.code === 'UPDATE_STATE_FULL');
	assert.deepEqual(f.snapshot.proxy, f.original.proxy);
	assert.deepEqual(f.snapshot.admin, f.original.admin);
	assert.equal((await f.store.load()).value.live.length, 63);
	assert.equal((await f.store.load()).value.active, null);
	assert.equal((await f.task()).record.state, 'ready');
});

test('capacity: receipt pressure rejects before deployment and preserves rollback capacity', async (t) => {
	const f = await fixture(t);
	await f.prepare();
	f.platform.checkVersions = async () => f.store.mutate((c) => {
		const task = c.tasks[f.updateId];
		while (task.receipts.length < 160) task.receipts.push({
			id: randomUUID(), digest: hash('retained prior control receipt'),
			revision: task.phaseRevision, result: 'observe',
		});
	});
	await assert.rejects(f.install(), (e) => e.code === 'UPDATE_STATE_FULL');
	assert.equal(f.writes.filter((w) => w[0] === 'deploy').length, 0);
	assert.equal((await f.task()).operations.length, 0);
	assert.equal((await f.task()).record.executionUncertain, false);
	assert.equal((await f.store.load()).value.active.id, f.updateId);
	await f.recover('rollback');
	assert.equal((await f.task()).record.terminalOutcome, 'rolled_back');
	assert.equal((await f.store.load()).value.active, null);
});
