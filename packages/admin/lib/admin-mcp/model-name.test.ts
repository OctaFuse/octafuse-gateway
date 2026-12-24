import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixture, pricing } from './test-fixture';
import { modelGetTool } from './modules/models/tools';
import { projectRestEnvelope } from './projection';
import { getAdminApp } from '@/lib/admin-app';
import { acquireSlot } from './guards';
import type { AdminBindings } from '@/lib/admin-env';

test('model reads match real Hono REST and encoded IDs cannot escape a resource path', async (t) => {
	const f = fixture(t);
	for (const id of ['vendor/model?x#y%', '%2e%2e', 'import', 'sync', '模型', 'm/a/quota']) {
		f.seedModel(id);
		const rest = await f.rest('/admin/models/' + encodeURIComponent(id), {}, f.context(['models.read']));
		const mcp = await f.call('model_get', { id }, f.context(['models.read']));
		assert.equal(mcp.meta.http_status, rest.status);
		assert.deepEqual(mcp.data, projectRestEnvelope('model_get', rest.body));
		if (rest.status === 200) assert.equal((mcp.data.data as { id: string }).id, id);
		else assert.equal(mcp.error?.code, 'ADMIN_PERMISSION_DENIED');
	}
	for (const id of ['.', '..', '\u0000']) assert.equal((await f.call('model_get', { id })).error?.code, 'MCP_INVALID_RESOURCE_ID');
	const full = await f.call('model_list');
	assert.deepEqual(full.data, projectRestEnvelope('model_list', (await f.rest('/admin/models')).body));
	assert.equal(full.meta.contract_version, '2');
	assert.equal('business_commit' in full.meta, false);
});

test('Hono authorizes the real target even when a tool is executed without discovery prechecks', async (t) => {
	const f = fixture(t); f.seedModel();
	const result = await modelGetTool.execute({ id: 'one' }, f.context(['providers.read']));
	assert.equal(result.httpStatus, 403);
	assert.equal(result.error?.code, 'ADMIN_PERMISSION_DENIED');
});

test('Node and Cloudflare dispatch preserve storage, real identity, signal and execution context', async (t) => {
	const f = fixture(t); f.seedModel();
	const app = getAdminApp(), original = app.fetch;
	const ctx = f.context(['models.read']);
	ctx.ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
	let seen = false;
	t.mock.method(app, 'fetch', (...[request, bindings, executionContext]: Parameters<typeof app.fetch>) => {
		seen = true;
		assert.equal((bindings as AdminBindings)?.STORAGE_CONTEXT, f.storage);
		assert.equal((bindings as AdminBindings)?.ADMIN_IDENTITY, ctx.identity);
		assert.equal(executionContext, ctx.ctx);
		assert.equal(request.headers.get('authorization'), null);
		assert.equal(request.headers.get('cookie'), null);
		assert.equal(request.headers.get('origin'), null);
		assert.equal(new URL(request.url).pathname, '/admin/models/one');
		return original(request, bindings, executionContext);
	});
	assert.equal((await f.call('model_get', { id: 'one' }, ctx)).ok, true);
	assert.equal(seen, true);
});

test('Hono write errors keep actual failure semantics; no rollback receipt or replay', async (t) => {
	const f = fixture(t, 'postgres');
	const created = await f.call('model_create', { id: 'custom', pricing_profile: pricing, tags: ['x'] });
	assert.equal(created.ok, true, JSON.stringify(created));
	const update = await f.call('model_update', { id: 'custom', patch: { tags: ['new'], note: null } });
	assert.equal(update.ok, true);
	assert.deepEqual(JSON.parse(f.db.prepare('SELECT tags FROM models WHERE id=?').get('custom').tags), ['new']);
	const original = f.repositories.models.replaceModelTags;
	t.mock.method(f.repositories.models, 'replaceModelTags', async () => { throw new Error('tags failure'); });
	const failed = await f.call('model_update', { id: 'custom', patch: { note: 'already written', tags: ['x'] } });
	assert.equal(failed.ok, false);
	assert.equal(failed.meta.http_status, 500);
	assert.equal('business_commit' in failed.meta, false);
	assert.equal(f.db.prepare('SELECT note FROM models WHERE id=?').get('custom').note, 'already written');
	t.mock.method(f.repositories.models, 'replaceModelTags', original);
	assert.equal((await f.call('model_delete', { id: 'custom' })).ok, true);
});

test('disconnect/deadline during a write retains admission until real handler completion and never replays', async (t) => {
	const f = fixture(t, 'postgres');
	f.seedModel();
	let finish!: () => void, entered!: () => void;
	const started = new Promise<void>((resolve) => { entered = resolve; });
	const wait = new Promise<void>((resolve) => { finish = resolve; });
	const original = f.repositories.models.updateModelByPatch;
	let calls = 0;
	t.mock.method(f.repositories.models, 'updateModelByPatch', async (id: string, patch: Record<string, unknown>) => { calls++; entered(); await wait; return original(id, patch); });
	const ctx = f.context(), controller = new AbortController(); ctx.signal = controller.signal;
	const pending = f.call('model_update', { id: 'one', patch: { note: 'write once' } }, ctx);
	await started;
	ctx.deadline = Date.now()-1; controller.abort();
	assert.throws(() => acquireSlot('write'), /MCP_BUSY/);
	finish(); await pending;
	assert.equal(calls, 1);
	acquireSlot('write')();
});
