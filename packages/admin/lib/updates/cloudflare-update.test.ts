import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { d1 } from '../../../core/test-support/sqlite-d1';
import type { AdminBindings } from '../admin-env';
import {
	UPDATE_CONTROL_KEY,
	UPDATE_CONTROL_V2_KEY,
	signUpdateRequest,
} from '@octafuse/core/lib/update-control';
import { metadataDigest } from '@octafuse/core/lib/update-metadata';
import { CloudflareUpdateStore } from './cloudflare-update-store';
import { startCloudflarePhase, authorizeCloudflareRecovery } from './cloudflare-provider';
import { handleCloudflareControl } from './cloudflare-control';
import { cloudflareConfigFingerprint } from './cloudflare-config';
import { createD1SystemConfigRepository } from '../../../core/src/db/d1/system-config.impl';
import { adminAppVersion } from '../app-version';

const id = '12345678-1234-4123-8123-123456789abc',
	other = '22345678-1234-4123-8123-123456789abc';
const principal = { type: 'console' as const, id: 'console:test' as const, username: 'test' };
function fixture(t: TestContext) {
	const sqlite = new DatabaseSync(':memory:');
	sqlite.exec(
		"CREATE TABLE system_config(key TEXT PRIMARY KEY,value TEXT,description TEXT,updated_at TEXT); INSERT INTO system_config(key,value) VALUES('MAINTENANCE_MODE','{\"enabled\":false}'); CREATE TABLE d1_migrations(id INTEGER PRIMARY KEY,name TEXT)"
	);
	t.after(() => sqlite.close());
	const env: AdminBindings = {
		DB: d1(sqlite),
		UPDATE_STATIC_ARCHIVE: {} as NonNullable<AdminBindings['UPDATE_STATIC_ARCHIVE']>,
		OCTAFUSE_UPDATE_PROVIDER: 'cloudflare',
		OCTAFUSE_UPDATE_ENABLED: 'true',
		OCTAFUSE_UPDATE_STRATEGY: 'workers-gradual',
		OCTAFUSE_UPDATE_CONTROL_PROTOCOL: '2',
		OCTAFUSE_UPDATE_INSTANCE: 'test',
		OCTAFUSE_UPDATE_EXECUTOR_ID: 'test-cli',
		OCTAFUSE_UPDATE_CONFIG_REVISION: '1',
		OCTAFUSE_UPDATE_CONTROL_SECRET: 'local-fixture-'.repeat(4),
	};
	const store = new CloudflareUpdateStore(env.DB!, 'test');
	const executionId = crypto.randomUUID();
	const external: string[] = [];
	const origin = process.env.OCTAFUSE_UPDATE_CATALOG_ORIGIN ?? 'https://octafuse.dev';
	const base = new URL('/api/updates/v1/cloudflare', origin);
	const artifactUrl = `${base.href}/artifacts/v999.0.0.json`;
	const artifact = JSON.stringify({ platform: 'cloudflare', version: 'v999.0.0', sourceCommit: 'b'.repeat(40), automaticUpdate: 'allowed' });
	t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
		const url = new URL(input instanceof Request ? input.url : input);
		external.push(url.href);
		if (url.href === artifactUrl) return new Response(artifact);
		assert.equal(url.origin + url.pathname, base.href);
		assert.equal(url.searchParams.get('current'), `v${adminAppVersion}`);
		assert.equal(url.searchParams.get('fresh'), '1');
		return Response.json({
			releases: [{ to: 'v999.0.0', mode: 'online', description: '' }],
			artifacts: { 'v999.0.0': { url: artifactUrl, sha256: await metadataDigest(artifact) } },
		}, { headers: {
			'ETag': '"update-fixture"', 'X-Update-Latest': 'v999.0.0', 'X-Update-After': `v${adminAppVersion}`, 'Cache-Control': 'no-store',
		} });
	});
	const task = async () => (await store.load()).value.tasks[id];
	const message = async (action: string, extra: Record<string, unknown> = {}) => {
		// Either UUID may win concurrent registration; claim the same task whose envelope is signed.
		const taskId = typeof extra.updateId === 'string' ? extra.updateId : id;
		const current = (await store.load()).value.tasks[taskId];
		return {
			executorId: 'test-cli',
			executionId,
			mode: current?.record.mode,
			updateId: id,
			messageId: crypto.randomUUID(),
			epoch: current?.execution?.epoch,
			phaseRevision: current?.phaseRevision,
			...extra,
		};
	};
	const sendBody = async (action: string, b: Record<string, unknown>) => {
		const body = JSON.stringify(b),
			path = `/api/internal/updates/${action}`;
		return handleCloudflareControl(
			new Request('https://admin.example.com' + path, {
				method: 'POST',
				body,
				headers: await signUpdateRequest(env.OCTAFUSE_UPDATE_CONTROL_SECRET!, 'POST', path, 'test', body),
			}),
			env,
			action
		);
	};
	const send = async (action: string, extra: Record<string, unknown> = {}) =>
		sendBody(action, await message(action, extra));
	const start = async () => {
		await send('heartbeat', { updateId: undefined, sequence: 0 });
		return startCloudflarePhase(env, principal, { updateId: id, targetVersion: 'v999.0.0' }, 'prepare');
	};
	const ready = async () => {
		await start();
		assert.equal((await send('claim')).status, 200);
		for (const step of ['checking_source', 'building', 'planning', 'uploading'])
			assert.equal((await send('checkpoint', { step })).status, 200);
		const now = Date.now();
		const p = {
			controlProtocol: 2,
			profile: 'S0-code-only',
			sourceCommit: 'b'.repeat(40),
			configFingerprint: await cloudflareConfigFingerprint(env),
			bundleDigest: 'a'.repeat(64),
			planFingerprint: 'c'.repeat(64),
			resourceDigest: 'd'.repeat(64),
			liveFingerprint: 'e'.repeat(64),
			versions: { proxy: id, admin: other },
			original: {
				proxy: { id: other, versions: [{ versionId: other, percentage: 100 }] },
				admin: { id, versions: [{ versionId: id, percentage: 100 }] },
			},
			preparedAt: new Date(now).toISOString(),
			expiresAt: new Date(now + 86400000).toISOString(),
		};
		assert.equal((await send('complete', { outcome: 'ready', prepared: p })).status, 200);
		return p;
	};
	return { sqlite, env, store, external, executionId, task, message, send, sendBody, start, ready };
}
test('CLI offline refuses registration; preparation only queries the website catalog', async (t) => {
	const f = fixture(t);
	await assert.rejects(
		startCloudflarePhase(f.env, principal, { updateId: id, targetVersion: 'v999.0.0' }, 'prepare'),
		/offline/
	);
	await f.start();
	assert.equal(f.external.length, 2);
	assert.ok(f.external.every((url) => new URL(url).pathname.startsWith('/api/updates/v1/cloudflare')));
});
test('parallel starters/claimants are exclusive; prepare-ready releases occupancy without maintenance', async (t) => {
	const f = fixture(t);
	await f.send('heartbeat', { updateId: undefined, sequence: 0 });
	const r = await Promise.allSettled(
		[id, other].map((updateId) =>
			startCloudflarePhase(f.env, principal, { updateId, targetVersion: 'v999.0.0' }, 'prepare')
		)
	);
	assert.equal(r.filter((x) => x.status === 'fulfilled').length, 1);
	const active = (await f.store.load()).value.active!.id;
	const claims = await Promise.all([
		f.send('claim', { updateId: active }),
		f.send('claim', { updateId: active, executionId: crypto.randomUUID() }),
	]);
	assert.equal(claims.filter((r) => r.status === 200).length, 1);
	assert.equal(JSON.parse((await f.store.maintenanceRaw())!).enabled, false);
});
test('checkpoint replay survives heartbeat and later revision, changed body is refused', async (t) => {
	const f = fixture(t);
	await f.start();
	await f.send('claim');
	const b = await f.message('checkpoint', { step: 'checking_source' });
	assert.equal((await f.sendBody('checkpoint', b)).status, 200);
	await f.send('heartbeat', { sequence: 1 });
	await f.send('checkpoint', { step: 'building' });
	const response = await f.sendBody('checkpoint', b);
	assert.equal(response.status, 200);
	assert.equal((await f.task()).record.step, 'building');
	assert.equal((await f.sendBody('checkpoint', { ...b, step: 'planning' })).status, 409);
});
test('ready evidence binds exact versions; install requires gradual consent, never legacy downtime', async (t) => {
	const f = fixture(t);
	await f.ready();
	assert.equal((await f.store.load()).value.active, null);
	const fp = (await f.task()).record.preparedFingerprint;
	await assert.rejects(
		startCloudflarePhase(
			f.env,
			principal,
			{
				installationConfirmed: true,
				backupConfirmed: true,
				downtimeConfirmed: true,
				preparedFingerprint: fp,
			},
			'install',
			id
		)
	);
	await startCloudflarePhase(
		f.env,
		principal,
		{
			strategy: 'workers-gradual',
			installationConfirmed: true,
			backupConfirmed: true,
			gradualConfirmed: true,
			preparedFingerprint: fp,
		},
		'install',
		id
	);
	assert.equal((await f.task()).record.rolloutState, 'queued');
	assert.equal(JSON.parse((await f.store.maintenanceRaw())!).enabled, false);
});
test('unresolved platform mutation retains occupancy, stops advancement and recovery authorization', async (t) => {
	const f = fixture(t);
	await f.start();
	await f.send('claim');
	const op = crypto.randomUUID();
	assert.equal(
		(await f.send('intent', { operationId: op, kind: 'upload', intentDigest: 'a'.repeat(64) })).status,
		200
	);
	await f.send('pause', { uncertain: true, reason: 'UPLOAD_RESPONSE_LOST' });
	assert.equal((await f.store.load()).value.active?.id, id);
	assert.notEqual((await f.send('complete', { outcome: 'ready' })).status, 200);
	await assert.rejects(
		authorizeCloudflareRecovery(f.env, principal, id, {
			authorizationId: crypto.randomUUID(),
			action: 'resume',
			recoveryMode: 'transfer',
			executionId: crypto.randomUUID(),
			phaseRevision: (await f.task()).phaseRevision,
			evidenceDigest: 'a'.repeat(64),
			previousExecutionStopped: true,
			platformOperationsReconciled: true,
		})
	);
});
test('manual maintenance and install registration use the same CAS predicate', async (t) => {
	const f = fixture(t);
	await f.store.mutate(() => undefined);
	const raw = (await f.store.load()).raw;
	await assert.rejects(
		f.store.mutate(
			(c) => {
				c.latest = id;
			},
			{ expected: 'stale', value: '{"enabled":true}' }
		)
	);
	assert.equal((await f.store.load()).raw, raw);
	await f.start();
	await assert.rejects(f.store.writeMaintenance('{"enabled":true}'));
});
test('legacy occupancy and corrupt state never become an idle V2 deployment', async (t) => {
	const f = fixture(t);
	f.sqlite
		.prepare('INSERT INTO system_config(key,value) VALUES (?,?)')
		.run(UPDATE_CONTROL_KEY, JSON.stringify({ protocol: 1, active: { id } }));
	await assert.rejects(f.store.load(), /legacy execution/);
	f.sqlite.prepare('DELETE FROM system_config WHERE key=?').run(UPDATE_CONTROL_KEY);
	f.sqlite.prepare('INSERT INTO system_config(key,value) VALUES (?,?)').run(UPDATE_CONTROL_V2_KEY, '{bad');
	await assert.rejects(f.store.load(), /cannot be verified/);
});
test('old execution cannot write after transfer; same process observe preserves identity', async (t) => {
	const f = fixture(t);
	await f.start();
	await f.send('claim');
	await f.send('pause', { reason: 'HEALTH_FAILED' });
	const before = await f.task();
	const auth = crypto.randomUUID();
	await authorizeCloudflareRecovery(f.env, principal, id, {
		authorizationId: auth,
		action: 'observe',
		recoveryMode: 'same-execution',
		executionId: f.executionId,
		phaseRevision: before.phaseRevision,
		evidenceDigest: 'a'.repeat(64),
	});
	assert.equal(
		(await f.send('recover', { authorizationId: auth, evidenceDigest: 'a'.repeat(64) })).status,
		200
	);
	assert.equal((await f.task()).execution?.epoch, before.execution?.epoch);
	assert.equal((await f.task()).canAdvance, false);
});
test('internal configuration is excluded by indexed ranges, similar ordinary keys stay visible', async (t) => {
	const f = fixture(t);
	const put = f.sqlite.prepare('INSERT INTO system_config(key,value) VALUES (?,?)');
	for (let i = 0; i < 2000; i++) put.run('__OCTAFUSE_UPDATE_TEST:' + i, 'x'.repeat(1024));
	put.run('__OCTAFUSE_UPDATED', 'ordinary');
	const repo = createD1SystemConfigRepository({ raw: f.env.DB! } as never);
	assert.deepEqual(
		(await repo.listSystemConfigRows()).map((r) => r.key),
		['MAINTENANCE_MODE', '__OCTAFUSE_UPDATED']
	);
	assert.equal(Object.keys(await repo.getAllConfig()).length, 2);
	assert.equal(await repo.getConfig('__OCTAFUSE_UPDATE_TEST:1'), 'x'.repeat(1024));
});
test('state size validation rejects oversized progress before committing', async (t) => {
	const f = fixture(t);
	await f.start();
	const old = (await f.store.load()).raw;
	await assert.rejects(
		f.store.mutate((c) => {
			c.tasks[id].record.error = { code: 'large', message: '界'.repeat(30000) };
		})
	);
	assert.equal((await f.store.load()).raw, old);
});

test('both Workers must pass every stage; final CAS releases occupancy within the reserved evidence budget', async (t) => {
	const f = fixture(t);
	await f.ready();
	const fp = (await f.task()).record.preparedFingerprint;
	await startCloudflarePhase(
		f.env,
		principal,
		{
			strategy: 'workers-gradual',
			installationConfirmed: true,
			backupConfirmed: true,
			gradualConfirmed: true,
			preparedFingerprint: fp,
		},
		'install',
		id
	);
	await f.store.mutate((c) => {
		c.tasks[id].record.targetVersion = 'v' + adminAppVersion;
	});
	assert.equal((await f.send('claim')).status, 200);
	assert.equal(
		(
			await f.send('intent', {
				operationId: crypto.randomUUID(),
				kind: 'deployment',
				component: 'admin',
				percentage: 0,
				intentDigest: 'a'.repeat(64),
			})
		).status,
		409
	);
	for (const component of ['proxy', 'admin'] as const) {
		for (const percentage of [0, 10, 50, 100]) {
			const current = await f.task(),
				p = current.prepared!,
				oldId = p.original[component].versions[0].versionId,
				newId = p.versions[component],
				operationId = crypto.randomUUID();
			assert.equal(
				(
					await f.send('intent', {
						operationId,
						kind: 'deployment',
						component,
						percentage,
						intentDigest: 'a'.repeat(64),
					})
				).status,
				200
			);
			const deployment = {
				id: crypto.randomUUID(),
				versions:
					percentage === 100
						? [{ versionId: newId, percentage: 100 }]
						: [
								{ versionId: oldId, percentage: 100 - percentage },
								{ versionId: newId, percentage },
						  ],
			};
			assert.equal(
				(await f.send('confirm', { operationId, deployment, evidenceDigest: 'b'.repeat(64) })).status,
				200
			);
			const observation = {
				identityHealthy: true,
				probesHealthy: true,
				collectionHealthy: true,
				accountingHealthy: true,
				absoluteSloHealthy: true,
				durationMs: 120000,
				probeSamples: 100,
				samples: 100,
				comparisonHealthy: true,
			};
			const args = {
				component,
				percentage,
				observationGeneration: (await f.task()).observationGeneration,
				evidenceDigest: 'c'.repeat(64),
			};
			assert.equal(
				(await f.send('observe', { ...args, observation: { ...observation, collectionHealthy: false } }))
					.status,
				409
			);
			assert.equal((await f.send('observe', { ...args, observation })).status, 200);
		}
	}
	const terminalMessage = await f.message('complete', { outcome: 'succeeded', finalVerified: true });
	const complete = await f.sendBody('complete', terminalMessage);
	assert.equal(complete.status, 200, await complete.text());
	const control = (await f.store.load()).value;
	assert.equal(control.active, null);
	assert.equal(control.tasks[id].record.state, 'succeeded');
	assert.equal(control.tasks[id].operations.length, 0);
	assert.equal(control.tasks[id].receipts.length, 1);
	assert.equal(control.tasks[id].prepared, undefined);
	assert.equal((await f.sendBody('complete', terminalMessage)).status, 200);
	assert.equal((await f.sendBody('complete', { ...terminalMessage, finalVerified: false })).status, 409);
	assert.equal(control.live.length, 6);
	assert.equal(control.live.filter(v=>v.contract==='unknown-legacy').length,2);
	const archived = await f.send('archive', {
		evidenceDigest: await (
			await import('@octafuse/core/lib/update-control')
		).sha256(JSON.stringify(await f.task())),
	});
	assert.equal(archived.status, 200);
	assert.equal((await f.store.load()).value.tasks[id], undefined);
});

test('explicit transfer fences the previous epoch; broken observation never qualifies for sample waiver', async (t) => {
	const f = fixture(t);
	await f.start();
	await f.send('claim');
	await f.send('pause', { reason: 'OBSERVABILITY_UNRELIABLE' });
	const before = await f.task(),
		executionId = crypto.randomUUID(),
		authorizationId = crypto.randomUUID();
	const b = {
		authorizationId,
		action: 'observe',
		recoveryMode: 'transfer',
		executionId,
		phaseRevision: before.phaseRevision,
		evidenceDigest: 'a'.repeat(64),
		previousExecutionStopped: true,
		platformOperationsReconciled: true,
	};
	await assert.rejects(authorizeCloudflareRecovery(f.env, principal, id, { ...b, sampleWaiver: true }));
	await authorizeCloudflareRecovery(f.env, principal, id, b);
	assert.equal(
		(await f.send('recover', { executionId, authorizationId, evidenceDigest: 'a'.repeat(64) })).status,
		200
	);
	assert.notEqual((await f.task()).execution?.epoch, before.execution?.epoch);
	assert.equal((await f.send('checkpoint', { step: 'checking_source' })).status, 409);
	assert.equal(
		(
			await f.send('intent', {
				executionId,
				operationId: crypto.randomUUID(),
				kind: 'upload',
				intentDigest: 'a'.repeat(64),
			})
		).status,
		409
	);
});
