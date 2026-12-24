import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import { before, after, test } from 'node:test';
import { invalidateMaintenanceModeCache } from '@octafuse/core/lib/maintenance-mode';
import { postgresFixture } from './postgres-fixture';
import { projectRestEnvelope } from './projection';

const url = process.env.MCP_ADMIN_TEST_DATABASE_URL;
const integration = url ? test : test.skip;
let f: Awaited<ReturnType<typeof postgresFixture>>;
let upstream: Server;
let upstreamUrl: string;
let phase = 1;
let broken = false;
const methods: string[] = [];
const created = new Set<string>();
const suffix = crypto.randomUUID().slice(0, 8);
const price = { v: 2, unit: 'request', standard: 0.01, chargedFactor: 1.2, meteredFactor: 0.5, config: {} };
type Item = { id: string; kind: string; upstreamKey: string; status: string; reviewState: string; pricing: unknown; definition: unknown; pendingDefinition: unknown };
type Detail = { server: { status: string; pricing: unknown; timeoutMs: number; maxResponseBytes: number }; items: Item[] };
function data<T>(result: { data: Record<string, unknown> }): T { return result.data.data as T; }
function success(result: Record<string, unknown>) { assert.ok(result.ok === true || result.isError === false, JSON.stringify(result)); }

before(async () => {
	if (!url) return;
	upstream = createServer(async (request, response) => {
		try {
			assert.equal(request.headers['x-fixture-auth'], 'synthetic-upstream-secret');
			const chunks = []; for await (const chunk of request) chunks.push(Buffer.from(chunk));
			const rpc = JSON.parse(Buffer.concat(chunks).toString()) as { id?: number; method: string; params?: { cursor?: string } };
			methods.push(rpc.method);
			if (rpc.method === 'notifications/initialized') { response.writeHead(202).end(); return; }
			response.setHeader('content-type', 'application/json');
			if (broken) { response.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, error: { code: -32000, message: 'synthetic-upstream-secret https://upstream.example/private-path' } })); return; }
			let result: unknown;
			if (rpc.method === 'initialize') result = { protocolVersion: '2025-11-25', capabilities: { tools: {}, prompts: {}, resources: {} }, serverInfo: { name: 'synthetic-upstream', version: '1' } };
			else if (rpc.method === 'tools/list') result = rpc.params?.cursor ? { tools: [{ name: 'second', description: 'Second tool', inputSchema: { type: 'object' } }] }
				: { tools: phase === 3 ? [] : [{ name: 'search', description: 'Search phase '+phase, inputSchema: { type: 'object', properties: { api_token: { type: 'string', default: 'synthetic-example-secret' } } } }], nextCursor: 'page2' };
			else if (rpc.method === 'prompts/list') result = { prompts: [{ name: 'prompt', description: 'Prompt' }] };
			else if (rpc.method === 'resources/list') result = { resources: [{ name: 'resource', uri: 'https://upstream.example/private-resource-path' }] };
			else throw new Error('Unexpected upstream method');
			response.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result }));
		} catch { response.writeHead(500).end('Synthetic upstream assertion failed'); }
	});
	upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening');
	upstreamUrl = `http://127.0.0.1:${(upstream.address() as { port: number }).port}/mcp`;
	process.env.MCP_ADMIN_SERVER_CONNECTION_REFS = '{"local":"MCP_SERVERS_FIXTURE_CONNECTION"}';
	process.env.MCP_SERVERS_FIXTURE_CONNECTION = JSON.stringify({ url: upstreamUrl, authHeaders: { 'X-Fixture-Auth': 'synthetic-upstream-secret' } });
	f = await postgresFixture(url, 'mcp_servers');
});

after(async () => {
	try {
		if (f) {
			for (const id of created) await f.rest('/admin/mcp-servers/'+id, { method: 'DELETE' });
			await f.sql`DELETE FROM system_config WHERE key='MAINTENANCE_MODE'`;
			invalidateMaintenanceModeCache();
			await f.close();
		}
	} finally {
		upstream?.closeAllConnections();
		if (upstream?.listening) await new Promise<void>((resolve, reject) => upstream.close((error) => error ? reject(error) : resolve()));
		delete process.env.MCP_ADMIN_SERVER_CONNECTION_REFS; delete process.env.MCP_SERVERS_FIXTURE_CONNECTION;
	}
});

async function make(label: string, extra = {}) {
	const result = await f.call('mcp_server_create', { slug: 'mcp-test-'+label+'-'+suffix, name: 'Synthetic '+label, connection_ref: 'local', ...extra });
	success(result); const id = data<{ id: string }>(result).id; created.add(id); return id;
}

integration('SDK drives all eleven tools over real Hono/Postgres and real loopback MCP catalog: CRUD, pagination, pending review, status and pricing', async () => {
	const client = await f.connect();
	let id: string | undefined;
	async function call(name: string, args: Record<string, unknown>) {
		const result = await client.callTool({ name, arguments: args }); success(result);
		assert.doesNotMatch(JSON.stringify(result), /synthetic-upstream-secret|synthetic-example-secret|private-resource-path/);
		return result.structuredContent as { data: Record<string, unknown> };
	}
	try {
		assert.equal((await client.listTools()).tools.length, 11);
		const made = await call('mcp_server_create', { slug: 'mcp-test-sdk-'+suffix, name: 'Synthetic SDK', connection_ref: 'local', status: 'disabled' });
		id = data<{ id: string }>(made).id; created.add(id);
		let detail = data<Detail>(await call('mcp_server_get', { server_id: id }));
		assert.equal(detail.server.status, 'disabled'); assert.equal(detail.server.timeoutMs, 30000); assert.equal(detail.server.maxResponseBytes, 1048576);
		assert.equal(detail.items.length, 0);
		assert.deepEqual((await call('mcp_server_list', {})).data, projectRestEnvelope('mcp_server_list', (await f.rest('/admin/mcp-servers')).body));
		const tested = data<{ counts: { tools: number; prompts: number; resources: number } }>(await call('mcp_server_test', { server_id: id }));
		assert.deepEqual(tested.counts, { tools: 2, prompts: 1, resources: 1 });
		assert.equal(data<Detail>(await f.call('mcp_server_get', { server_id: id })).items.length, 0, 'test reads but does not persist catalog');
		for (const method of ['initialize', 'notifications/initialized', 'tools/list', 'prompts/list', 'resources/list']) assert.ok(methods.includes(method), method);
		const synced = data<{ added: string[] }>(await call('mcp_server_sync', { server_id: id }));
		assert.equal(synced.added.length, 4);
		detail = data<Detail>(await call('mcp_server_get', { server_id: id }));
		assert.ok(detail.items.every((item) => item.status === 'disabled' && item.reviewState === 'new'));
		const search = detail.items.find((item) => item.upstreamKey === 'search')!;
		const second = detail.items.find((item) => item.upstreamKey === 'second')!;
		const prompt = detail.items.find((item) => item.kind === 'prompt')!;
		const status = data<{ updated: number }>(await call('mcp_item_set_status', { server_id: id, ids: [search.id, search.id, 'missing'], status: 'enabled' }));
		assert.equal(status.updated, 2, 'original status endpoint does not deduplicate');
		await call('mcp_item_set_pricing', { server_id: id, item_id: search.id, pricing: price });
		assert.deepEqual(data<Detail>(await f.call('mcp_server_get', { server_id: id })).items.find((item) => item.id === search.id)!.pricing, price);
		assert.equal((await f.call('mcp_item_set_pricing', { server_id: id, item_id: prompt.id, pricing: price })).meta.http_status, 400);
		await call('mcp_item_set_pricing', { server_id: id, item_id: search.id, pricing: null });
		assert.equal(data<Detail>(await f.call('mcp_server_get', { server_id: id })).items.find((item) => item.id === search.id)!.pricing, null);
		await call('mcp_server_update', { server_id: id, patch: { pricing: price, status: 'active' } });
		phase = 2; await call('mcp_server_sync', { server_id: id });
		detail = data<Detail>(await call('mcp_server_get', { server_id: id }));
		const pending = detail.items.find((item) => item.id === search.id)!;
		assert.equal(pending.reviewState, 'changed'); assert.ok(pending.pendingDefinition);
		assert.match(JSON.stringify(pending.definition), /phase 1/);
		await call('mcp_item_set_status', { server_id: id, ids: [search.id], status: 'disabled' });
		await call('mcp_item_accept', { server_id: id, item_id: search.id });
		const accepted = data<Detail>(await f.call('mcp_server_get', { server_id: id })).items.find((item) => item.id === search.id)!;
		assert.equal(accepted.status, 'disabled'); assert.equal(accepted.reviewState, 'none'); assert.match(JSON.stringify(accepted.definition), /phase 2/);
		assert.equal((await f.call('mcp_item_accept', { server_id: id, item_id: second.id })).meta.http_status, 400);
		await call('mcp_item_set_status', { server_id: id, ids: [search.id], status: 'enabled' });
		phase = 4; await call('mcp_server_sync', { server_id: id });
		const batch = data<{ accepted: number; skipped: number }>(await call('mcp_items_accept', { server_id: id, ids: [search.id, search.id, second.id, 'missing'] }));
		assert.deepEqual(batch, { accepted: 1, skipped: 2 });
		phase = 3; await call('mcp_server_sync', { server_id: id });
		assert.equal(data<Detail>(await f.call('mcp_server_get', { server_id: id })).items.find((item) => item.id === search.id)!.status, 'removed');
		assert.deepEqual(data(await f.call('mcp_item_set_status', { server_id: id, ids: [search.id], status: 'enabled' })), { updated: 0 });
		await call('mcp_server_delete', { server_id: id }); created.delete(id);
		assert.equal((await f.sql`SELECT id FROM mcp_server_items WHERE server_id=${id}`).length, 0);
		assert.equal((await f.call('mcp_server_get', { server_id: id })).meta.http_status, 404);
		assert.equal((await f.call('mcp_server_delete', { server_id: id })).meta.http_status, 404);
		assert.equal(methods.includes('tools/call'), false);
	} finally { phase = 1; await client.close(); }
});

integration('original defaults, connection header replace/keep/clear, immutable slug and v1 prices survive MCP adaptation', async () => {
	const id = await make('defaults');
	assert.equal(data<Detail>(await f.call('mcp_server_get', { server_id: id })).server.status, 'active');
	const original = await f.storage.repositories.mcpServers.getServerById(id);
	success(await f.call('mcp_server_update', { server_id: id, patch: { name: 'Renamed' } }));
	assert.equal((await f.storage.repositories.mcpServers.getServerById(id))!.authHeaders, original!.authHeaders);
	const legacy = { v: 1, unit: 'request', prices: { standard: 0.03, charged: 0.02, metered: 0.01 }, config: {} };
	success(await f.call('mcp_server_update', { server_id: id, patch: { pricing: legacy } }));
	assert.deepEqual(data<Detail>(await f.call('mcp_server_get', { server_id: id })).server.pricing, legacy);
	process.env.MCP_SERVERS_FIXTURE_CONNECTION = JSON.stringify({ url: upstreamUrl, authHeaders: { 'X-Fixture-Auth': '', 'X-New': 'synthetic-new' } });
	success(await f.call('mcp_server_update', { server_id: id, patch: { connection_ref: 'local' } }));
	assert.deepEqual(JSON.parse((await f.storage.repositories.mcpServers.getServerById(id))!.authHeaders), { 'X-Fixture-Auth': 'synthetic-upstream-secret', 'X-New': 'synthetic-new' });
	process.env.MCP_SERVERS_FIXTURE_CONNECTION = JSON.stringify({ url: upstreamUrl, authHeaders: {} });
	success(await f.call('mcp_server_update', { server_id: id, patch: { connection_ref: 'local' } }));
	assert.deepEqual(JSON.parse((await f.storage.repositories.mcpServers.getServerById(id))!.authHeaders), {});
	process.env.MCP_SERVERS_FIXTURE_CONNECTION = JSON.stringify({ url: upstreamUrl, authHeaders: { 'X-Fixture-Auth': 'synthetic-upstream-secret' } });
	assert.equal((await f.call('mcp_server_update', { server_id: id, patch: { slug: 'other' } })).error?.code, 'MCP_INVALID_ARGUMENTS');
	assert.equal((await f.call('mcp_server_create', { slug: 'mcp-test-defaults-'+suffix, name: 'Duplicate', connection_ref: 'local' })).meta.http_status, 409);
});

integration('upstream failure and mid-sync persistence failure retain original partial effects without leaking opaque errors or automatic retry', async (t) => {
	const id = await make('failures', { status: 'disabled' });
	broken = true;
	try {
		const failure = await f.call('mcp_server_sync', { server_id: id });
		assert.equal(failure.meta.http_status, 400); assert.equal(failure.outcome, 'failed');
		assert.doesNotMatch(JSON.stringify(failure), /synthetic-upstream-secret|private-path/);
		assert.ok((await f.storage.repositories.mcpServers.getServerById(id))!.lastSyncError);
	} finally { broken = false; }
	const repos = f.storage.repositories.mcpServers;
	const originalInsert = repos.insertItem.bind(repos);
	let inserts = 0;
	const injected = t.mock.method(repos, 'insertItem', async (input: Parameters<typeof repos.insertItem>[0]) => {
		inserts++; if (inserts === 2) throw new Error('synthetic-mid-sync-failure');
		return originalInsert(input);
	});
	try {
		const result = await f.call('mcp_server_sync', { server_id: id });
		assert.equal(result.meta.http_status, 400);
		assert.equal((await repos.listItems(id)).length, 1, 'original sync is not a whole-catalog transaction');
		assert.equal(inserts, 2, 'MCP does not replay failed writes');
		assert.doesNotMatch(JSON.stringify(result), /synthetic-mid-sync-failure/);
	} finally { injected.mock.restore(); }
});

integration('maintenance, real permission revocation and cross-server item isolation preserve existing REST rules', async () => {
	const id = await make('permissions', { status: 'disabled' });
	success(await f.call('mcp_server_sync', { server_id: id }));
	const item = data<Detail>(await f.call('mcp_server_get', { server_id: id })).items[0];
	const other = await make('other', { status: 'disabled' });
	assert.deepEqual(data(await f.call('mcp_item_set_status', { server_id: other, ids: [item.id], status: 'enabled' })), { updated: 0 });
	assert.deepEqual(data(await f.call('mcp_items_accept', { server_id: other, ids: [item.id] })), { accepted: 0, skipped: 1 });
	assert.equal((await f.call('mcp_item_accept', { server_id: other, item_id: item.id })).meta.http_status, 404);
	await f.sql`INSERT INTO system_config (key,value,updated_at) VALUES ('MAINTENANCE_MODE',${JSON.stringify({ enabled: true, block_admin_writes: true, message: 'Maintenance' })},NOW()) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`;
	invalidateMaintenanceModeCache();
	try {
		assert.equal((await f.call('mcp_server_test', { server_id: id })).meta.http_status, 503);
		success(await f.call('mcp_server_get', { server_id: id }));
	} finally { await f.sql`DELETE FROM system_config WHERE key='MAINTENANCE_MODE'`; invalidateMaintenanceModeCache(); }
	await f.sql`UPDATE admin_api_keys SET status='revoked' WHERE id=${f.keyId}`;
	try { assert.equal((await f.rpc('mcp_server_list')).status, 401); }
	finally { await f.sql`UPDATE admin_api_keys SET status='active' WHERE id=${f.keyId}`; }
});
