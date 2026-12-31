import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixture, pricing } from './test-fixture';
import { modelGetTool } from './modules/models/tools';
import { projectRestEnvelope } from './projection';
import { getAdminApp } from '@/lib/admin-app';
import { acquireSlot } from './guards';
import { listVisibleTools } from './router';
import type { AdminBindings } from '@/lib/admin-env';

test('model_get exposes only the model detail API and requires only models.read', async (t) => {
	const f = fixture(t); f.seedModel();
	assert.deepEqual(modelGetTool.permissionRefs, [{ method: 'GET', path: '/admin/models/mcp-target' }]);
	t.mock.method(f.repositories.routes, 'listModelRoutesWithJoins', async () => { throw new Error('Unexpected route lookup'); });
	const app = getAdminApp(), original = app.fetch;
	const requests: string[] = [];
	t.mock.method(app, 'fetch', (...args: Parameters<typeof app.fetch>) => {
		requests.push(`${args[0].method} ${new URL(args[0].url).pathname}`);
		return original(...args);
	});
	const ctx = f.context(['models.read']);
	const tool = (await listVisibleTools(ctx)).tools.find(({ name }) => name === 'model_get');
	assert.ok(tool);
	assert.match(tool.description!, /models\.read/);
	assert.doesNotMatch(tool.description!, /route_list|routes\.read|\/admin\/routes/);
	const result = await f.call('model_get', { id: 'one' }, ctx);
	assert.equal(result.ok, true);
	assert.equal((result.data.data as { id: string }).id, 'one');
	assert.deepEqual(requests, ['GET /admin/models/one']);
	const routeOnly = f.context(['routes.read']);
	assert.equal((await listVisibleTools(routeOnly)).tools.some(({ name }) => name === 'model_get'), false);
	assert.equal((await f.call('model_get', { id: 'one' }, routeOnly)).error?.code, 'MCP_PERMISSION_DENIED');
	assert.equal(requests.length, 1);
});

test('model writes dispatch exactly once to the same REST endpoint on every supported backend', async (t) => {
	const f = fixture(t);
	const dispatch = t.mock.method(getAdminApp(), 'fetch', async () => Response.json({ success: false }, { status: 404 }));
	const writes = [
		['model_create', { id: 'one', pricing_profile: pricing }, 'POST', '/admin/models'],
		['model_update', { id: 'one', patch: { note: 'updated' } }, 'PATCH', '/admin/models/one'],
		['model_delete', { id: 'one' }, 'DELETE', '/admin/models/one'],
		['model_import', { ids: ['one'] }, 'POST', '/admin/models/import'],
		['model_sync_apply', { items: [{ model_id: 'one', fields: ['display_name'] }] }, 'POST', '/admin/models/sync/apply'],
	] as const;
	for (const driver of ['d1', 'postgres', 'mysql'] as const) {
		for (const [name, args, method, path] of writes) {
			const context = f.context();
			context.storage = { ...context.storage, client: { ...context.storage.client, driver } } as typeof context.storage;
			const before = dispatch.mock.callCount();
			const result = await f.call(name, args, context);
			assert.equal(result.meta.http_status, 404, `${driver}: ${name}`);
			assert.equal(result.outcome, 'failed');
			assert.equal(dispatch.mock.callCount(), before + 1);
			const request = dispatch.mock.calls.at(-1)!.arguments[0] as Request;
			assert.equal(request.method, method);
			assert.equal(new URL(request.url).pathname, path);
		}
	}
});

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
	assert.equal(failed.outcome, 'failed');
	assert.match(failed.error!.message, /Verify the object state/);
	assert.equal(failed.meta.http_status, 500);
	assert.equal('business_commit' in failed.meta, false);
	assert.equal(f.db.prepare('SELECT note FROM models WHERE id=?').get('custom').note, 'already written');
	t.mock.method(f.repositories.models, 'replaceModelTags', original);
	assert.equal((await f.call('model_delete', { id: 'custom' })).ok, true);
});

test('disconnect/deadline during a write retains admission until real handler completion and never replays', async (t) => {
	const f = fixture(t, 'postgres');
	f.seedModel(); f.seedProvider();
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
	try {
		assert.throws(() => acquireSlot('write'), /MCP_BUSY/);
		const blocked = await f.call('provider_update', { provider_id: 'one', patch: { status: 'active' } });
		assert.equal(blocked.error?.code, 'MCP_BUSY');
		assert.equal(blocked.meta.retry_after_seconds, 1);
		assert.equal(f.db.prepare('SELECT status FROM providers WHERE id=?').get('one').status, 'disabled');
		assert.equal((await f.call('model_get', { id: 'one' })).ok, true);
		assert.equal((await f.rest('/admin/models/one')).status, 200);
	} finally { finish(); }
	const result = await pending;
	assert.equal(result.outcome, 'unknown');
	assert.equal(result.error?.code, 'MCP_REQUEST_CANCELLED');
	assert.equal(result.meta.http_status, 200);
	assert.match(result.error!.message, /Verify the object state/);
	assert.equal(calls, 1);
	assert.equal(f.db.prepare('SELECT note FROM models WHERE id=?').get('one').note, 'write once');
	assert.equal((await f.call('provider_update', { provider_id: 'one', patch: { status: 'active' } })).ok, true);
});

test('stalled Hono response body reads stop on cancellation and deadline, even when stream cleanup stalls', { timeout: 2000 }, async (t) => {
	const f = fixture(t);
	const app = getAdminApp(), original = app.fetch;
	for (const reason of ['cancel', 'deadline'] as const) {
		const ctx = f.context();
		const controller = new AbortController();
		ctx.signal = controller.signal;
		const { promise: reading, resolve: entered } = Promise.withResolvers<void>();
		let cancelled = false;
		const body = new ReadableStream<Uint8Array>({
			pull() { entered(); return new Promise<void>(() => {}); },
			cancel() { cancelled = true; return new Promise<void>(() => {}); },
		}, { highWaterMark: 0 });
		const dispatch = t.mock.method(app, 'fetch', async () => {
			if (reason === 'deadline') ctx.deadline = Date.now() + 30;
			return new Response(body);
		});
		try {
			const pending = f.call('model_get', { id: 'one' }, ctx);
			if (reason === 'cancel') {
				await reading;
				controller.abort();
			}
			const result = await pending;
			assert.equal(result.outcome, 'failed');
			assert.equal(result.error?.code, reason === 'cancel' ? 'MCP_REQUEST_CANCELLED' : 'MCP_DEADLINE_EXCEEDED');
			assert.equal(result.meta.http_status, 200);
			assert.equal(dispatch.mock.callCount(), 1);
			assert.equal(cancelled, true);
			assert.equal(body.locked, false);
		} finally { dispatch.mock.restore(); }
	}
	f.seedModel();
	assert.equal((await f.call('model_get', { id: 'one' })).ok, true);
	assert.equal(app.fetch, original);
});

test('ordinary notes survive MCP read and write round trips', async (t) => {
	const f = fixture(t); f.seedModel();
	for (const note of ['[preview] model', '{draft} model', '[ "literal text" ]']) {
		assert.equal((await f.call('model_update', { id: 'one', patch: { note } })).ok, true);
		const read = await f.call('model_get', { id: 'one' });
		const projected = (read.data.data as { note: string }).note;
		assert.equal(projected, note);
		assert.equal((await f.call('model_update', { id: 'one', patch: { note: projected } })).ok, true);
		assert.equal(f.db.prepare('SELECT note FROM models WHERE id=?').get('one').note, note);
	}
});
