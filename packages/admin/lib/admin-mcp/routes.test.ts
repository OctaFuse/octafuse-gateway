import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';
import { invalidateMaintenanceModeCache } from '@octafuse/core/lib/maintenance-mode';
import { getAdminApp } from '@/lib/admin-app';
import { adminOperations, resourceSegment } from './admin-dispatch';
import { callTool, listVisibleTools, toolRoutes } from './router';
import { projectRestEnvelope } from './projection';
import { resultSchema } from './result';
import { fixture } from './test-fixture';
import type { McpContext } from './types';

const row = { id: 'target', model_id: 'model', provider_id: 'provider', provider_model_name: 'upstream', priority: 0, weight: 1,
	status: 'active', route_group: 'default', price_override: null, custom_params: null, upstream_protocol: 'openai', route_pool_id: 'pool', upstream_operation: 'chat', adapter: 'passthrough' };
const joined = { ...row, surfaces: '[]', pool_name: 'pool', pool_strategy: null, pool_tier_strategies: null, pool_status: 'active', model_name: null, provider_name: null };
const hash = 'a'.repeat(64);
const cases: [string, Record<string, unknown>, string, string, unknown?][] = [
	['route_list', { model_id: 'model & one', provider_id: 'provider/one' }, 'GET', '/admin/routes?model_id=model+%26+one&provider_id=provider%2Fone', [joined]],
	['route_get', { id: 'target' }, 'GET', '/admin/routes/target', row],
	['route_options', {}, 'GET', '/admin/routes/options', { models: [], providers: [], globalRouteStrategy: null }],
	['route_create', { model_id: 'model', provider_id: 'provider', provider_model_name: 'upstream' }, 'POST', '/admin/routes', { id: 'target' }],
	['route_update', { id: 'target', patch: { status: 'disabled' } }, 'PATCH', '/admin/routes/target'],
	['route_delete', { id: 'target' }, 'DELETE', '/admin/routes/target'],
	['route_pool_update', { pool_id: 'pool', patch: { strategy: null } }, 'PATCH', '/admin/routes/pools/pool'],
	['route_sticky_summary', { pool_id: 'pool' }, 'GET', '/admin/routes/pools/pool/sticky/bindings/summary', { total_active: 0, stale_count: 0, targets: [] }],
	['route_sticky_list', { pool_id: 'pool', page: 2, page_size: 3, route_target_id: 'target' }, 'GET', '/admin/routes/pools/pool/sticky/bindings?page=2&page_size=3&route_target_id=target', { items: [], total: 0, page: 2, page_size: 3 }],
	['route_sticky_lookup', { pool_id: 'pool', user_id: 'user', model_id: 'model', protocol: 'openai' }, 'GET', '/admin/routes/pools/pool/sticky/bindings/lookup?model_id=model&protocol=openai&user_id=user', { user_id: 'user', affinity_hash: hash, affinity_key: 'private', binding: null }],
	['route_sticky_clear', { pool_id: 'pool', affinity_hash: hash }, 'DELETE', '/admin/routes/pools/pool/sticky/bindings/'+hash, { cleared: false }],
	['route_sticky_reset', { pool_id: 'pool' }, 'POST', '/admin/routes/pools/pool/sticky/reset', { sticky_epoch: 2 }],
];

test('routes are enabled by default, have six read/six write definitions and original permission mapping', async (t) => {
	const f = fixture(t);
	const all = (await listVisibleTools(f.context(['routes.write']))).tools;
	assert.equal(all.length, 12);
	assert.deepEqual(all, (await listVisibleTools(f.context(['routes.write']))).tools);
	assert.equal((await listVisibleTools(f.context(['routes.read']))).tools.length, 6);
	assert.equal((await listVisibleTools(f.context(['routes.write']))).tools.length, 12);
	assert.equal((await listVisibleTools(f.context(['models.write', 'providers.write']))).tools.some(({ name }) => name.startsWith('route_')), false);
	assert.equal((await f.call('route_list', {}, f.context(['models.write']))).error?.code, 'MCP_PERMISSION_DENIED');
	const validator = new AjvJsonSchemaValidator();
	function fields(schema: Record<string, unknown>) {
		for (const value of Object.values(schema.properties ?? {})) {
			const field = value as Record<string, unknown>;
			assert.equal(typeof field.description, 'string', JSON.stringify(field));
			assert.equal(Object.hasOwn(field, 'default'), false);
			fields(field);
		}
		for (const branch of (schema.anyOf ?? []) as Record<string, unknown>[]) fields(branch);
	}
	for (const tool of all) {
		fields(tool.inputSchema);
		assert.equal(tool.inputSchema.additionalProperties, false);
		assert.equal(toolRoutes[tool.name].moduleId, 'routes');
		const read = toolRoutes[tool.name].effect === 'read';
		assert.deepEqual(tool.annotations, { readOnlyHint: read, destructiveHint: !read, idempotentHint: read, openWorldHint: true });
		if (!read) assert.match(tool.description, /never automatically retry writes/i);
		assert.equal(validator.getValidator(tool.outputSchema)({}).valid, false);
	}
});

test('all twelve route tools issue exactly one fixed request and validate the projected result with SDK JSON Schema', async (t) => {
	const f = fixture(t, 'postgres');
	const definitions = (await listVisibleTools(f.context(['routes.write']))).tools;
	const validator = new AjvJsonSchemaValidator();
	const requests: Request[] = [];
	let responseBody: Record<string, unknown> = {};
	t.mock.method(getAdminApp(), 'fetch', async (request: Request, bindings: Record<string, unknown>) => {
		requests.push(request);
		assert.equal(bindings.STORAGE_CONTEXT, f.storage);
		assert.equal((bindings.ADMIN_IDENTITY as { type: string }).type, 'api_key');
		return Response.json(responseBody);
	});
	for (const [name, args, method, path, data] of cases) {
		responseBody = { success: true, ...(data === undefined ? { message: 'Done' } : { data }), ...(name === 'route_list' ? { count: 1 } : {}) };
		const before = requests.length;
		const result = await callTool(name, args, f.context(['routes.write']));
		assert.equal(result.isError, false, JSON.stringify(result));
		assert.equal(requests.length, before + 1, name);
		const request = requests.at(-1)!;
		assert.equal(request.method, method);
		assert.equal(request.url, 'http://admin.internal'+path);
		const expectedBody = name === 'route_create' ? args : name === 'route_update' || name === 'route_pool_update' ? args.patch : undefined;
		assert.deepEqual(await request.text(), expectedBody ? JSON.stringify(expectedBody) : '');
		assert.deepEqual(result.structuredContent.data, projectRestEnvelope(name, responseBody));
		assert.equal(resultSchema(toolRoutes[name].output).safeParse(result.structuredContent).success, true);
		assert.equal(validator.getValidator(definitions.find((tool) => tool.name === name)!.outputSchema)(result.structuredContent).valid, true, name);
		assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
	}
	assert.equal(cases.length, Object.entries(adminOperations).filter(([name]) => name.startsWith('route_')).length);
});

test('route inputs reject ambiguous identities, unsupported fields, invalid pagination and redacted configuration before dispatch', async (t) => {
	const f = fixture(t, 'postgres');
	const dispatch = t.mock.method(getAdminApp(), 'fetch', async () => { throw new Error('Must not dispatch'); });
	for (const [name, args] of [
		['route_list', { limit: 1 }], ['route_create', { ...cases[3][1], id: 'external' }],
		['route_update', { id: 'target', patch: {} }], ['route_update', { id: 'target', patch: { model_id: 'other' } }],
		['route_update', { id: 'target', patch: { status: 'disabled', custom_params: null } }],
		['route_create', { ...cases[3][1], custom_params: { headers: { 'X-Custom-Auth': 'private' } } }],
		['route_pool_update', { pool_id: 'pool', patch: {} }],
		['route_sticky_list', { pool_id: 'pool', page: 0 }], ['route_sticky_list', { pool_id: 'pool', page_size: 101 }],
		['route_sticky_clear', { pool_id: 'pool', affinity_hash: '../secret' }],
		['route_sticky_lookup', { pool_id: 'pool', model_id: 'model', protocol: 'openai' }],
		['route_sticky_lookup', { pool_id: 'pool', model_id: 'model', protocol: 'openai', user_id: 'private', email: 'private@example.com' }],
	] as const) {
		const result = await f.call(name, args, f.context(['routes.write']));
		assert.equal(result.error?.code, 'MCP_INVALID_ARGUMENTS', JSON.stringify(result));
		assert.doesNotMatch(result.error.message, /private/);
		if (name === 'route_sticky_lookup') assert.match(result.error.message, /exactly one of user_id or email/);
		if (name === 'route_sticky_list') assert.match(result.error.message, /value at (least 1|most 100)\./);
	}
	assert.equal(dispatch.mock.callCount(), 0);
	assert.equal((await f.call('route_sticky_reset', { pool_id: 'pool' }, f.context(['routes.read']))).error?.code, 'MCP_PERMISSION_DENIED');
});

test('route list and detail omit request configuration in both MCP result formats', async (t) => {
	const f = fixture(t);
	const config = { headers: { 'X-Custom-Auth': 'opaque-route-value' }, body: { temperature: 0.5 }, force_override: { headers: true } };
	t.mock.method(getAdminApp(), 'fetch', async (request: Request) => {
		const detail = new URL(request.url).pathname.endsWith('/target');
		return Response.json(detail
			? { success: true, data: { ...row, custom_params: JSON.stringify(config) } }
			: { success: true, data: [{ ...joined, custom_params: JSON.stringify(config) }], count: 1 });
	});
	for (const [tool, args] of [['route_list', {}], ['route_get', { id: 'target' }]] as const) {
		const result = await callTool(tool, args, f.context(['routes.read']));
		assert.equal(result.isError, false);
		assert.doesNotMatch(JSON.stringify(result), /opaque-route-value/);
		const data = result.structuredContent.data.data;
		const target = (Array.isArray(data) ? data[0] : data) as Record<string, unknown>;
		assert.equal(Object.hasOwn(target, 'custom_params'), false);
		assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
	}
	const projected = projectRestEnvelope('route_get', { success: true, data: { ...row, custom_params: config } });
	assert.doesNotMatch(JSON.stringify(projected), /opaque-route-value/);
});

test('path parameters are independently encoded and route writes dispatch on every supported backend', async (t) => {
	const f = fixture(t);
	for (const bad of ['.', '..', '\u0000', ' ']) assert.throws(() => resourceSegment(bad));
	const requests: string[] = [];
	const dispatch = t.mock.method(getAdminApp(), 'fetch', async (request: Request) => { requests.push(request.url); return Response.json({ success: false, message: 'Not found' }, { status: 404 }); });
	for (const driver of ['d1', 'postgres', 'mysql'] as const) {
		for (const [name, args, method, path] of cases.filter((item) => toolRoutes[item[0]].effect === 'write')) {
			const context = f.context(['routes.write']);
			context.storage = { ...context.storage, client: { ...context.storage.client, driver } } as McpContext['storage'];
			const before = requests.length;
			assert.equal((await f.call(name, args, context)).meta.http_status, 404, `${driver}: ${name}`);
			assert.equal(requests.length, before + 1);
			assert.equal(requests.at(-1), 'http://admin.internal' + path);
			assert.equal((dispatch.mock.calls.at(-1)!.arguments[0] as Request).method, method);
		}
	}
	for (const id of ['a/b?c#d', '%2e%2e', 'pool & space']) {
		await f.call('route_sticky_summary', { pool_id: id }, f.context(['routes.write']));
		assert.equal(requests.at(-1), 'http://admin.internal/admin/routes/pools/'+encodeURIComponent(id)+'/sticky/bindings/summary');
	}
});

test('real Hono retains route authorization and maintenance freeze; reads remain available', async (t) => {
	const f = fixture(t, 'postgres');
	Object.assign(f.repositories.routes, { listModelRoutesWithJoins: async () => [joined] });
	assert.equal((await f.call('route_list', {}, f.context(['routes.read']))).ok, true);
	const ctx = f.context(['routes.read']);
	const result = await toolRoutes.route_sticky_reset.execute({ pool_id: 'pool' }, ctx);
	assert.equal(result.httpStatus, 403, 'Hono must still authorize when discovery is bypassed');
	f.setMaintenance(JSON.stringify({ enabled: true, block_admin_writes: true, message: 'Maintenance' }));
	invalidateMaintenanceModeCache();
	t.after(() => invalidateMaintenanceModeCache());
	const frozen = await f.call('route_create', cases[3][1], f.context(['routes.write']));
	assert.equal(frozen.meta.http_status, 503);
	assert.equal(frozen.outcome, 'failed');
	assert.equal((await f.call('route_list', {}, f.context(['routes.write']))).ok, true);
});

test('route projections remove private binding fields and omit serialized configuration without inventing output', () => {
	const options = projectRestEnvelope('route_options', { success: true, data: { models: [], providers: [{
		id: 'provider', capabilities: { openai: ['chat'] }, endpoints: '{"openai":{"base":"https://api.example/private-path"}}',
	}], globalRouteStrategy: null } });
	assert.deepEqual(options.data, { models: [], providers: [{ id: 'provider', capabilities: { openai: ['chat'] } }], globalRouteStrategy: null });
	const list = projectRestEnvelope('route_sticky_list', { success: true, data: { items: [{ affinity_hash: hash, email: 'private@example.com', binding_token: 'private' }], total: 1, page: 1, page_size: 20 } });
	assert.doesNotMatch(JSON.stringify(list), /private|email|binding_token/);
	const lookup = projectRestEnvelope('route_sticky_lookup', { success: true, data: { user_id: 'user', affinity_hash: hash, affinity_key: 'private', binding: { route_target_id: 'target', binding_token: 'private' } } });
	assert.doesNotMatch(JSON.stringify(lookup), /private|affinity_key|binding_token/);
	const detail = projectRestEnvelope('route_get', { success: true, data: { ...row, custom_params: '{"headers":{"Authorization":"secret"},"body":{"temperature":0.5}}', unexpected: 'private' } });
	assert.equal(Object.hasOwn(detail.data as object, 'custom_params'), false);
	assert.doesNotMatch(JSON.stringify(detail), /secret|private/);
	assert.doesNotMatch(JSON.stringify(detail), /temperature/);
	assert.deepEqual(projectRestEnvelope('route_update', { success: true, message: 'Done' }), { success: true, message: 'Done' });
});

test('route output failure after dispatch keeps observed success and does not replay writes', async (t) => {
	const f = fixture(t, 'postgres');
	const dispatch = t.mock.method(getAdminApp(), 'fetch', async () => Response.json({ success: true, data: { sticky_epoch: 'invalid' } }));
	const result = await f.call('route_sticky_reset', { pool_id: 'pool' }, f.context(['routes.write']));
	assert.equal(result.error?.code, 'MCP_INVALID_OUTPUT');
	assert.equal(result.outcome, 'success');
	assert.equal(result.ok, false);
	assert.equal(dispatch.mock.callCount(), 1);
	assert.equal(resultSchema(toolRoutes.route_sticky_reset.output).safeParse(result).success, true);
});
