import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixture } from './test-fixture';
import { projectRestEnvelope } from './projection';
import { invalidateMaintenanceModeCache } from '@octafuse/core/lib/maintenance-mode';
import { getAdminApp } from '@/lib/admin-app';
import { acquireSlot } from './guards';

test('model catalog and full differences match actual REST; only supported vendor query is forwarded', async (t) => {
	const f = fixture(t);
	for (const [name, input, path] of [
		['model_import_catalog', { vendor: 'openai' }, '/admin/models/import/catalog?vendor=openai'],
		['model_sync_diff', {}, '/admin/models/sync/diff'],
	] as const) {
		const result = await f.call(name, input);
		assert.equal(result.ok, true, JSON.stringify(result));
		assert.deepEqual(result.data, projectRestEnvelope(name, (await f.rest(path)).body));
	}
	assert.ok(f.requests.some((url) => url.includes('/api/catalog/models-by-vendor/openai')));
	assert.equal((await f.call('model_import_catalog', { vendor: 'unknown-vendor' })).meta.http_status, 400);
	assert.equal((await f.call('model_import_catalog', { search: 'test' })).error?.code, 'MCP_INVALID_ARGUMENTS');
});

test('model batch import and sync use existing REST counts and partial-failure semantics', async (t) => {
	const f = fixture(t, 'postgres');
	const result = await f.call('model_import', { ids: ['test-llm-dual', 'missing'] });
	assert.equal(result.outcome, 'partial', JSON.stringify(result));
	assert.equal((result.data.data as { created: number }).created, 1);
	const sync = await f.call('model_sync_apply', { items: [{ model_id: 'test-llm-dual', fields: ['display_name'] }, { model_id: 'missing', fields: ['vendor'] }] });
	assert.equal(sync.outcome, 'partial');
	assert.equal((sync.data.data as { failed: unknown[] }).failed.length, 1);
});

test('actual Hono maintenance middleware blocks writes and returns its stable code and Retry-After', async (t) => {
	const f = fixture(t);
	f.seedProvider();
	f.setMaintenance(JSON.stringify({ enabled: true, block_admin_writes: true, message: 'Maintenance', expected_end_at: new Date(Date.now()+3600_000).toISOString() }));
	invalidateMaintenanceModeCache();
	t.after(() => invalidateMaintenanceModeCache());
	const result = await f.call('provider_update', { provider_id: 'one', patch: { status: 'active' } });
	assert.equal(result.meta.http_status, 503, JSON.stringify(result));
	assert.equal(result.error?.code, 'gateway.maintenance');
	assert.ok(result.meta.retry_after_seconds! > 0);
	assert.equal(f.db.prepare('SELECT status FROM providers').get().status, 'disabled');
	assert.equal((await f.call('provider_list')).ok, true);
});

test('large full-list results fail explicitly without silent truncation', async (t) => {
	const f = fixture(t); f.seedModel();
	f.db.prepare('UPDATE models SET note=?').run('a'.repeat(300_000));
	const result = await f.call('model_list');
	assert.equal(result.error?.code, 'MCP_OUTPUT_TOO_LARGE');
	assert.deepEqual(result.data, {});
});

test('response stream failures after dispatch report unknown write outcome and do not replay', async (t) => {
	const f = fixture(t);
	let calls = 0;
	t.mock.method(getAdminApp(), 'fetch', async () => {
		calls++;
		return new Response(new ReadableStream({ start(controller) { controller.error(new Error('disconnected')); } }));
	});
	const result = await f.call('provider_update', { provider_id: 'one', patch: { status: 'disabled' } });
	assert.equal(result.outcome, 'unknown');
	assert.equal(result.error?.code, 'MCP_OPERATION_FAILED');
	assert.equal('business_commit' in result.meta, false);
	assert.equal(calls, 1);
	acquireSlot('write')();
});
