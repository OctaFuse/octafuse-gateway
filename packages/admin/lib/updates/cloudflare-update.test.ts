import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { d1 } from '../../../core/test-support/sqlite-d1';
import { signUpdateRequest, UPDATE_CONTROL_KEY } from '@octafuse/core/lib/update-control';
import type { AdminBindings } from '../admin-env';
import { adminAppVersion } from '../app-version';
import { CloudflareUpdateStore, type CloudflareTask } from './cloudflare-update-store';
import { startCloudflarePhase, cloudflareStatus } from './cloudflare-provider';
import { handleCloudflareControl } from './cloudflare-control';
import { cloudflareConfigFingerprint } from './cloudflare-config';
import { cloudflareReleaseStatus } from './cloudflare-release-cache';
import { handleUpdateHealth } from '@octafuse/core/lib/update-health';
import { prepareAdminConfigRows } from '../admin-config-secrets';
import { updateAdminSystemConfigService } from '../services/admin/dashboard-service';
import type { UpdateStatus } from './types';

const id = '12345678-1234-4123-8123-123456789abc';
const other = '12345678-1234-4123-8123-123456789abd';
const principal = { type: 'console' as const, id: 'console:test' as const, username: 'test' };
const confirmation = (fingerprint: string) => ({ installationConfirmed: true, backupConfirmed: true, downtimeConfirmed: true, maintenanceTakeoverConfirmed: false, preparedFingerprint: fingerprint });
function fixture(t: TestContext) {
	const sqlite = new DatabaseSync(':memory:');
	sqlite.exec(`CREATE TABLE system_config(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT); INSERT INTO system_config VALUES('MAINTENANCE_MODE','{"enabled":false}',NULL); CREATE TABLE d1_migrations(id INTEGER PRIMARY KEY,name TEXT); INSERT INTO d1_migrations VALUES(1,'0001.sql');`);
	t.after(() => sqlite.close());
	const env: AdminBindings = { DB: d1(sqlite), OCTAFUSE_UPDATE_ENABLED: 'true', OCTAFUSE_UPDATE_PROVIDER: 'cloudflare', OCTAFUSE_UPDATE_INSTANCE: 'test',
		OCTAFUSE_UPDATE_REPOSITORY: 'example-org/deploy', OCTAFUSE_UPDATE_WORKFLOW_REF: 'main', OCTAFUSE_UPDATE_WORKFLOW_SHA: 'a'.repeat(40), OCTAFUSE_UPDATE_CONFIG_REVISION: '1',
		OCTAFUSE_UPDATE_GITHUB_TOKEN: 'fixture-only', OCTAFUSE_UPDATE_CONTROL_SECRET: 'fixture-only-'.repeat(4) };
	const store = new CloudflareUpdateStore(env.DB!, 'test');let dispatched = 0;let lost = false;let releaseCalls = 0;
	t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
		const url = String(input);
		if (url.endsWith('/dispatches')) { dispatched++; if (lost) throw new Error('lost response'); return new Response(null, { status: 204 }); }
		if (url.endsWith('/actions/runs/1')) return Response.json({ repository: { full_name: 'example-org/deploy' }, workflow_id: 7, head_sha: 'a'.repeat(40), head_branch: 'main', event: 'workflow_dispatch', status: 'in_progress', run_attempt: 1 });
		if (url.includes('/actions/workflows/')) return Response.json({ id: 7 });
		if (url.includes('/commits/')) return Response.json({ sha: 'b'.repeat(40) });
		if (url.includes('/releases/tags/')) return Response.json({ draft: false, prerelease: false, tag_name: 'v999.0.0' });
		if (url.includes('/releases?')) { releaseCalls++; return Response.json([{ draft: false, prerelease: false, tag_name: 'v999.0.0' }], { headers: { ETag: 'fixture' } }); }
		throw new Error('Unexpected external request');
	});
	const task = async () => (await store.load()).value.tasks[id];
	const send = async (action: string, extra: Record<string, unknown> = {}, options: { mode?: 'prepare' | 'install'; runId?: string; revision?: number; messageId?: string } = {}) => {
		const current = await task();
		const body = JSON.stringify({ updateId: id, mode: options.mode ?? current.record.mode, runId: options.runId ?? '1', runAttempt: '1', epoch: current.run?.epoch,
			revision: options.revision ?? current.revision, messageId: options.messageId ?? crypto.randomUUID(), ...extra });
		const path = `/api/internal/updates/${action}`;
		const request = new Request(`https://admin.example.com${path}`, { method: 'POST', body, headers: await signUpdateRequest(env.OCTAFUSE_UPDATE_CONTROL_SECRET!, 'POST', path, 'test', body) });
		return handleCloudflareControl(request, env, action);
	};
	return { env, store, sqlite, task, send, dispatched: () => dispatched, releaseCalls: () => releaseCalls, lose: () => { lost = true; } };
}
test('Cloudflare prepare/claim/ready/install keeps original operation, releases ready occupancy and rejects stale runners', async t => {
	const f = fixture(t);
	await startCloudflarePhase(f.env, principal, { updateId: id, targetVersion: 'v999.0.0' }, 'prepare');
	await startCloudflarePhase(f.env, principal, { updateId: id, targetVersion: 'v999.0.0' }, 'prepare');assert.equal(f.dispatched(), 1);
	assert.equal((await f.send('claim')).status, 200);
	assert.equal((await f.send('checkpoint', { step: 'uploading' })).status, 409, 'cannot skip building');
	for (const step of ['checking_source','building','planning','uploading']) assert.equal((await f.send('checkpoint', { step })).status, 200);
	const now = Date.now();
	const prepared = { controlProtocol: 1, sourceCommit: 'b'.repeat(40), configFingerprint: await cloudflareConfigFingerprint(f.env), proxyVersionId: id, adminVersionId: other,
		proxyDeploymentId: id, adminDeploymentId: other, planFingerprint: 'c'.repeat(64), artifactId: '123', artifactDigest: 'd'.repeat(64), preparedAt: new Date(now).toISOString(), expiresAt: new Date(now + 86400000).toISOString() };
	assert.equal((await f.send('complete', { outcome: 'ready', prepared })).status, 200);
	assert.equal((await f.store.load()).value.active, null);assert.equal((await f.task()).record.state, 'ready');
	assert.equal(JSON.parse((await f.store.maintenanceRaw())!).enabled, false);
	await assert.rejects(startCloudflarePhase(f.env, principal, {}, 'install', id));
	const fingerprint = (await f.task()).record.preparedFingerprint!;
	await startCloudflarePhase(f.env, principal, confirmation(fingerprint), 'install', id);
	assert.equal((await f.send('checkpoint', { step: 'checking_source' }, { mode: 'prepare' })).status, 409);
	assert.equal((await f.send('claim')).status, 200);
	assert.equal((await f.send('checkpoint', { step: 'install_prechecking' })).status, 200);
	assert.equal((await f.send('maintenance', { enabled: false })).status, 409);
	assert.equal((await f.send('checkpoint', { step: 'enabling_maintenance' })).status, 200);
	assert.equal((await f.send('maintenance', { enabled: true })).status, 200);
	assert.equal(JSON.parse((await f.store.maintenanceRaw())!).enabled, true);
	assert.equal((await f.send('complete', { outcome: 'failed' })).status, 200);
	assert.equal((await f.store.load()).value.active?.id, id, 'failure after maintenance retains occupancy');
	assert.equal((await f.task()).record.manualReviewRequired, true);
});
test('Cloudflare atomic occupancy allows one starter; lost dispatch response never retries or clears occupancy', async t => {
	const f = fixture(t); f.lose();
	const attempts = await Promise.allSettled([id,other].map(updateId => startCloudflarePhase(f.env, principal, { updateId, targetVersion: 'v999.0.0' }, 'prepare')));
	assert.equal(attempts.filter(r => r.status === 'fulfilled').length, 0);
	assert.equal(f.dispatched(), 1);assert.ok((await f.store.load()).value.active);
	const retained = (await f.store.load()).value.active!.id;
	await startCloudflarePhase(f.env, principal, { updateId: retained, targetVersion: 'v999.0.0' }, 'prepare');assert.equal(f.dispatched(), 1);
});
test('maintenance CAS cannot commit state or maintenance after snapshot conflict', async t => {
	const f = fixture(t);await f.store.mutate(() => undefined);const original = (await f.store.load()).raw;
	await assert.rejects(f.store.mutate(c => { c.latest = id; }, { expected: 'outdated', value: '{"enabled":true}' }));
	assert.equal((await f.store.load()).raw, original);assert.equal(JSON.parse((await f.store.maintenanceRaw())!).enabled, false);
});
test('signed completion verifies actual version and maintenance; replay is idempotent and cannot rewind state', async t => {
	const f = fixture(t);
	await f.store.mutate(c => {
		c.active = { id, mode: 'install' };c.latest = id;c.tasks[id] = { revision: 0, sourceCommit: 'b'.repeat(40), configFingerprint: 'f'.repeat(64), controllerSha: 'a'.repeat(40),
			run: { id: '1', attempt: '1', epoch: id }, record: { updateId: id, previousVersion: '1.0.0', targetVersion: `v${adminAppVersion}`, state: 'running', mode: 'install', step: 'confirming_recovery', owner: 'runner', maintenanceState: 'disabled', startedAt: new Date().toISOString(), error: null } };
	});
	const current = await f.task(); const messageId = crypto.randomUUID();
	const body = JSON.stringify({updateId:id,mode:'install',runId:'1',runAttempt:'1',epoch:id,revision:current.revision,messageId,outcome:'succeeded'});
	const path = '/api/internal/updates/complete';
	const signed = await signUpdateRequest(f.env.OCTAFUSE_UPDATE_CONTROL_SECRET!,'POST',path,'test',body);
	const request = () => new Request(`https://admin.example.com${path}`,{method:'POST',body,headers:signed});
	assert.equal((await handleCloudflareControl(request(),f.env,'complete')).status,200);
	assert.equal((await handleCloudflareControl(request(),f.env,'complete')).status,200,'lost completion response can replay the exact message');
	assert.equal((await f.store.load()).value.active, null);assert.equal((await f.task()).record.state, 'succeeded');
	assert.equal((await f.send('checkpoint', { step: 'migrating' }, { revision: current.revision })).status, 409);
});
test('D1 publication cache coalesces concurrent refreshes without using installation occupancy', async t => {
	const f = fixture(t);await Promise.all([cloudflareReleaseStatus(f.env.DB!),cloudflareReleaseStatus(f.env.DB!)]);assert.equal(f.releaseCalls(), 1);
	const cached = await cloudflareReleaseStatus(f.env.DB!);assert.equal(cached.availableRelease?.version, 'v999.0.0');assert.equal(f.releaseCalls(), 1);
	assert.equal((await f.store.load()).value.active, null);
});
test('probe checks the actual DB binding; missing maintenance/history fails; control keys cannot use public config APIs', async t => {
	const f = fixture(t);await startCloudflarePhase(f.env, principal, { updateId: id, targetVersion: 'v999.0.0' }, 'prepare');
	const body = JSON.stringify({ updateId: id }); const path = '/internal/update-health';
	const request = () => new Request(`https://proxy.example.com${path}`, { method: 'POST', body, headers: {} });
	assert.equal((await handleUpdateHealth(request(), { db: f.env.DB, instance: 'test', secret: f.env.OCTAFUSE_UPDATE_CONTROL_SECRET, version: '2.22.0' })).status, 403);
	const signed = async () => new Request(`https://proxy.example.com${path}`, { method: 'POST', body, headers: await signUpdateRequest(f.env.OCTAFUSE_UPDATE_CONTROL_SECRET!, 'POST', path, 'test', body) });
	const good = await handleUpdateHealth(await signed(), { db: f.env.DB, instance: 'test', secret: f.env.OCTAFUSE_UPDATE_CONTROL_SECRET, version: '2.22.0' });
	assert.equal(good.status, 200);assert.equal((await good.json() as { challenge: string }).challenge, (await f.task()).challenge);
	f.sqlite.exec("DELETE FROM system_config WHERE key='MAINTENANCE_MODE'");
	assert.equal((await handleUpdateHealth(await signed(), { db: f.env.DB, instance: 'test', secret: f.env.OCTAFUSE_UPDATE_CONTROL_SECRET, version: '2.22.0' })).status, 503);
	assert.equal(prepareAdminConfigRows([{key: UPDATE_CONTROL_KEY,value:'private',description:null}], true).length, 0);
	await assert.rejects(updateAdminSystemConfigService({systemConfig:{getConfig:async()=>null,upsertSystemConfigValue:async()=>{throw Error('must not write')}}}, {key:UPDATE_CONTROL_KEY,value:'forged'}));
});
