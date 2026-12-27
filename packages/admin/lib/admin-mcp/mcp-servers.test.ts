import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';
import { invalidateMaintenanceModeCache } from '@octafuse/core/lib/maintenance-mode';
import { getAdminApp } from '@/lib/admin-app';
import { adminOperations } from './admin-dispatch';
import { callTool, listVisibleTools, toolRoutes } from './router';
import { projectRestEnvelope } from './projection';
import { resultSchema } from './result';
import { fixture } from './test-fixture';
import type { McpContext } from './types';

const price = { v: 2, unit: 'request', standard: 0.01, chargedFactor: 1, meteredFactor: 0.5, config: {} };
const server = { id: 'server', slug: 'sample', name: 'Sample', description: null, status: 'disabled', pricing: price,
	timeoutMs: 30000, maxResponseBytes: 1048576, serverInfo: null, lastSyncedAt: null, lastSyncSummary: null,
	createdAt: '2026-12-24T00:00:00Z', updatedAt: '2026-12-24T00:00:00Z', authHeaderNames: ['X-Custom-Auth'] };
const cases: [string, Record<string, unknown>, string, string, unknown?, unknown?][] = [
	['mcp_server_list', {}, 'GET', '/admin/mcp-servers', [server]],
	['mcp_server_get', { server_id: 'server' }, 'GET', '/admin/mcp-servers/server', { server, items: [] }],
	['mcp_server_update', { server_id: 'server', patch: { status: 'disabled', description: null } }, 'PATCH', '/admin/mcp-servers/server', { id: 'server' }, { status: 'disabled', description: null }],
	['mcp_server_test', { server_id: 'server' }, 'POST', '/admin/mcp-servers/server/test', { ok: true, protocolVersion: '2025-11-25', serverInfo: { name: 'sample', version: '1' }, counts: { tools: 1, prompts: 1, resources: 1 } }],
	['mcp_server_sync', { server_id: 'server' }, 'POST', '/admin/mcp-servers/server/sync', { added: ['tool:search'], changed: [], removed: [], unchanged: 0 }],
	['mcp_item_set_status', { server_id: 'server', ids: ['item'], status: 'enabled' }, 'POST', '/admin/mcp-servers/server/items/status', { updated: 1 }, { ids: ['item'], status: 'enabled' }],
	['mcp_item_set_pricing', { server_id: 'server', item_id: 'item', pricing: null }, 'PATCH', '/admin/mcp-servers/server/items/item', { id: 'item' }, { pricing: null }],
	['mcp_item_accept', { server_id: 'server', item_id: 'item' }, 'POST', '/admin/mcp-servers/server/items/item/accept', { id: 'item' }],
	['mcp_items_accept', { server_id: 'server', ids: ['item', 'missing'] }, 'POST', '/admin/mcp-servers/server/items/accept', { accepted: 1, skipped: 1 }, { ids: ['item', 'missing'] }],
];
test('MCP servers default to enabled with nine definitions, original permissions and stable SDK schemas', async (t) => {
	const f = fixture(t);
	const definitions = (await listVisibleTools(f.context(['mcp.write']))).tools;
	assert.equal(definitions.length, 9);
	assert.deepEqual(definitions, (await listVisibleTools(f.context(['mcp.write']))).tools);
	assert.equal((await listVisibleTools(f.context(['mcp.read']))).tools.length, 2);
	assert.equal((await listVisibleTools(f.context(['mcp.write']))).tools.length, 9);
	assert.equal((await listVisibleTools(f.context(['mcp.secrets.read']))).tools.length, 0);
	assert.equal((await f.call('mcp_server_list', {}, f.context(['models.write']))).error?.code, 'MCP_PERMISSION_DENIED');
	for (const name of ['mcp_server_reveal', 'mcp_server_create', 'mcp_server_delete']) {
		await assert.rejects(f.call(name, { server_id: 'server' }, f.context(['mcp.write'])), /Unknown tool/);
	}
	function fields(schema: Record<string, unknown>) {
		for (const value of Object.values(schema.properties ?? {})) {
			const field = value as Record<string, unknown>;
			assert.equal(typeof field.description, 'string', JSON.stringify(field));
			assert.equal(Object.hasOwn(field, 'default'), false);
			fields(field);
		}
		for (const branch of (schema.anyOf ?? []) as Record<string, unknown>[]) fields(branch);
	}
	const validator = new AjvJsonSchemaValidator();
	for (const tool of definitions) {
		fields(tool.inputSchema);
		assert.equal(tool.inputSchema.additionalProperties, false);
		assert.equal(toolRoutes[tool.name].moduleId, 'mcp_servers');
		const read = toolRoutes[tool.name].effect === 'read';
		assert.deepEqual(tool.annotations, { readOnlyHint: read, destructiveHint: !read, idempotentHint: read, openWorldHint: true });
		if (!read) assert.match(tool.description, /never automatically retry writes/i);
		assert.equal(validator.getValidator(tool.outputSchema)({}).valid, false);
	}
	const all = f.context();
	assert.equal((await listVisibleTools(all)).tools.length, 36);
});

test('all nine tools dispatch one fixed Hono request, without reveal or extra calls, and validate both output forms', async (t) => {
	const f = fixture(t, 'postgres');
	const definitions = (await listVisibleTools(f.context(['mcp.write']))).tools;
	const validator = new AjvJsonSchemaValidator();
	const requests: Request[] = [];
	let response: Record<string, unknown> = {};
	t.mock.method(getAdminApp(), 'fetch', async (request: Request, bindings: Record<string, unknown>) => {
		requests.push(request);
		assert.equal(bindings.STORAGE_CONTEXT, f.storage);
		assert.equal(bindings.ADMIN_IDENTITY, context.identity);
		return Response.json(response);
	});
	let context = f.context(['mcp.write']);
	for (const [name, args, method, path, data, body] of cases) {
		response = { success: true, ...(data === undefined ? {} : { data }) };
		context = f.context(['mcp.write']);
		const before = requests.length;
		const result = await callTool(name, args, context);
		assert.equal(result.isError, false, JSON.stringify(result));
		assert.equal(requests.length, before + 1, name);
		assert.equal(requests.at(-1)!.method, method);
		assert.equal(requests.at(-1)!.url, 'http://admin.internal'+path);
		const serialized = await requests.at(-1)!.text();
		assert.deepEqual(serialized ? JSON.parse(serialized) : undefined, body);
		assert.deepEqual(result.structuredContent.data, projectRestEnvelope(name, response));
		assert.equal(resultSchema(toolRoutes[name].output).safeParse(result.structuredContent).success, true);
		assert.equal(validator.getValidator(definitions.find((tool) => tool.name === name)!.outputSchema)(result.structuredContent).valid, true, name);
		assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
		assert.doesNotMatch(JSON.stringify(result), /synthetic-secret|authHeaderNames|X-Custom-Auth/);
	}
	assert.equal(cases.length, Object.keys(adminOperations).filter((name) => name.startsWith('mcp_')).length);
});

test('invalid inputs and raw connection fields fail before dispatch; all backends use fixed encoded paths', async (t) => {
	const f = fixture(t, 'postgres');
	const dispatch = t.mock.method(getAdminApp(), 'fetch', async () => Response.json({ success: false }, { status: 404 }));
	for (const [name, args] of [
		['mcp_server_list', { limit: 1 }],
		['mcp_server_update', { server_id: 's', patch: { name: 'new', url: 'https://example.com' } }],
		['mcp_server_update', { server_id: 's', patch: { name: 'new', connection_ref: 'sample' } }],
		['mcp_server_update', { server_id: 's', patch: {} }], ['mcp_server_update', { server_id: 's', patch: { slug: 'new' } }],
		['mcp_server_update', { server_id: 's', patch: { authHeaders: { Authorization: 'private' } } }],
		['mcp_item_set_status', { server_id: 's', ids: [], status: 'enabled' }], ['mcp_items_accept', { server_id: 's', ids: Array(51).fill('item') }],
		['mcp_item_set_status', { server_id: 's', ids: ['item'], status: 'active' }],
		['mcp_item_set_pricing', { server_id: 's', item_id: 'i' }],
		['mcp_server_update', { server_id: 's', patch: { pricing: { secret: '[REDACTED]' } } }],
	] as const) {
		const result = await f.call(name, args, f.context(['mcp.write']));
		assert.equal(result.error?.code, 'MCP_INVALID_ARGUMENTS', JSON.stringify(result));
		assert.doesNotMatch(result.error.message, /private/);
	}
	assert.equal(dispatch.mock.callCount(), 0);
	for (const [name, args, method, path] of cases.filter((row) => toolRoutes[row[0]].effect === 'write')) {
		for (const driver of ['d1', 'postgres', 'mysql']) {
			const context = f.context(['mcp.write']);
			context.storage = { ...context.storage, client: { ...context.storage.client, driver } } as McpContext['storage'];
			const before = dispatch.mock.callCount();
			assert.equal((await f.call(name, args, context)).meta.http_status, 404);
			assert.equal(dispatch.mock.callCount(), before + 1);
			const request = dispatch.mock.calls.at(-1)!.arguments[0] as Request;
			assert.equal(request.method, method);
			assert.equal(request.url, 'http://admin.internal' + path);
		}
	}
	for (const [server_id, item_id] of [['a/b?c#d', 'item/one'], ['%2e%2e', 'item & two']]) {
		await f.call('mcp_item_accept', { server_id, item_id }, f.context(['mcp.write']));
		assert.equal((dispatch.mock.calls.at(-1)!.arguments[0] as Request).url,
			`http://admin.internal/admin/mcp-servers/${encodeURIComponent(server_id)}/items/${encodeURIComponent(item_id)}/accept`);
	}
});

test('real Hono enforces mcp.read/write and maintenance', async (t) => {
	const f = fixture(t, 'postgres');
	Object.assign(f.storage.repositories, { mcpServers: { listServers: async () => [] } });
	const read = f.context(['mcp.read']);
	assert.equal((await f.call('mcp_server_list', {}, read)).ok, true);
	const bypass = await toolRoutes.mcp_server_test.execute({ server_id: 'server' }, f.context(['mcp.read']));
	assert.equal(bypass.httpStatus, 403);
	f.setMaintenance(JSON.stringify({ enabled: true, block_admin_writes: true, message: 'Maintenance' }));
	invalidateMaintenanceModeCache(); t.after(() => invalidateMaintenanceModeCache());
	assert.equal((await f.call('mcp_server_test', { server_id: 'server' }, f.context(['mcp.write']))).meta.http_status, 503);
	assert.equal((await f.call('mcp_server_list', {}, f.context(['mcp.write']))).ok, true);
});

test('projections hide connection paths, opaque errors, hashes and illustrative secrets while retaining schema property names and serialized storage', () => {
	const projected = projectRestEnvelope('mcp_server_get', { success: true, data: {
		server: { ...server, pricing: null, serverInfo: '{"name":"sample","endpoint":"https://example.com/private-path"}', url: 'https://example.com/private-path', urlMasked: 'https://example.com/private-path', authHeaders: { 'X-Custom-Auth': 'private-header' }, lastSyncError: 'private-error' },
		items: [{ id: 'i', serverId: 'server', kind: 'tool', upstreamKey: 'search', exposedName: 'octafuse://sample/https%3A%2F%2Fexample.com%2Fprivate-path', definition: {
			inputSchema: { type: 'object', properties: { api_token: { type: 'string', default: 'private-default', examples: ['private-example'] }, query: { type: 'string' } } },
			description: 'Docs https://example.com/private-path', headers: { 'X-Custom-Auth': 'private-header' },
		}, pendingDefinition: null, status: 'disabled', reviewState: 'new', pricing: null, syncedAt: 'now', contentHash: 'private-hash', pendingHash: 'private-hash' }],
	} });
	assert.doesNotMatch(JSON.stringify(projected), /private-|urlMasked|contentHash|pendingHash|lastSyncError/);
	const detail = projected.data as { server: { serverInfo: unknown; enabledCount?: number }; items: { definition: { inputSchema: { properties: { api_token: { type: string } } } } }[] };
	assert.equal(detail.items[0].definition.inputSchema.properties.api_token.type, 'string');
	assert.equal(typeof detail.server.serverInfo, 'string');
	assert.equal(detail.server.enabledCount, undefined);
	assert.deepEqual(projectRestEnvelope('mcp_server_sync', { success: false, message: 'private-header private-path', data: { error: 'private' } }), { success: false });
	assert.equal(toolRoutes.mcp_server_get.output.safeParse(projected).success, true);
});

test('output failure and opaque upstream errors preserve observed outcome without replaying writes', async (t) => {
	const f = fixture(t, 'postgres');
	let response = { success: true, data: { updated: 'invalid' } } as Record<string, unknown>;
	const dispatch = t.mock.method(getAdminApp(), 'fetch', async () => Response.json(response, { status: response.success ? 200 : 400 }));
	const failed = await f.call('mcp_item_set_status', { server_id: 's', ids: ['i'], status: 'enabled' }, f.context(['mcp.write']));
	assert.equal(failed.error?.code, 'MCP_INVALID_OUTPUT'); assert.equal(failed.outcome, 'success');
	assert.equal(resultSchema(toolRoutes.mcp_item_set_status.output).safeParse(failed).success, true);
	response = { success: false, message: 'https://example.com/path-private X-Custom-Auth private-value' };
	const error = await f.call('mcp_server_sync', { server_id: 's' }, f.context(['mcp.write']));
	assert.equal(error.meta.http_status, 400); assert.equal(error.outcome, 'failed');
	assert.doesNotMatch(JSON.stringify(error), /path-private|private-value/);
	assert.equal(dispatch.mock.callCount(), 2);
});
