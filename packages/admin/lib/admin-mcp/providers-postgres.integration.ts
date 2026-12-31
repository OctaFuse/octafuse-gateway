import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { postgresFixture } from './postgres-fixture';
import { projectRestEnvelope } from './projection';

const url = process.env.MCP_ADMIN_TEST_DATABASE_URL;
const integration = url ? test : test.skip;
let f: Awaited<ReturnType<typeof postgresFixture>>;
const id = 'mcp-routing-provider-' + crypto.randomUUID();
before(async () => { if (url) f = await postgresFixture(url, 'providers'); });
after(async () => {
	if (!f) return;
	try { await f.sql`DELETE FROM providers WHERE id=${id} OR kind=${f.providerPreset}`; }
	finally { await f.close(); }
});

integration('official SDK discovers six provider tools and updates business fields through the existing Postgres REST handlers', async () => {
	const client = await f.connect();
	try {
		const tools = (await client.listTools()).tools.map(({ name }) => name);
		assert.deepEqual(tools, ['provider_get', 'provider_import', 'provider_import_catalog', 'provider_list', 'provider_quota', 'provider_update']);
		const created = await f.rest('/admin/providers', { method: 'POST', headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ id, name: id, kind: '__custom__', api_key: 'fixture-upstream-value' }) });
		assert.equal(created.body.success, true);
		const [original] = await f.sql`SELECT api_key FROM providers WHERE id=${id}`;
		assert.equal((await f.sql`SELECT status FROM providers WHERE id=${id}`)[0].status, 'active');
		for (const status of ['disabled','active']) assert.equal((await client.callTool({ name: 'provider_update', arguments: { provider_id: id, patch: { status } } })).isError, false);
		const rejected = await client.callTool({ name: 'provider_update', arguments: { provider_id: id, patch: { api_key: 'replacement' } } });
		assert.equal(rejected.isError, true);
		assert.equal((await f.sql`SELECT api_key FROM providers WHERE id=${id}`)[0].api_key, original.api_key);
		const detail = await f.call('provider_get', { provider_id: id });
		assert.deepEqual(detail.data, projectRestEnvelope('provider_get', (await f.rest('/admin/providers/'+id)).body));
		assert.equal('logging_status' in detail.meta, false);
		assert.doesNotMatch(JSON.stringify(detail), /fixture-upstream-value/);
	} finally { await client.close(); }
});

integration('real provider import keeps original pending credentials, generated IDs and active default', async () => {
	const catalog = await f.call('provider_import_catalog');
	const template = (catalog.data.data as { id: string }[]).find((row) => row.id === f.providerPreset);
	assert.ok(template);
	const result = await f.call('provider_import', { ids: [template.id] });
	const rows = await f.sql`SELECT id,status FROM providers WHERE kind=${f.providerPreset}`;
	assert.equal(result.ok, true, JSON.stringify(result));
	assert.equal((result.data.data as { created: number }).created, 1);
	assert.equal(rows.length, 1);
	assert.ok(rows.every((row) => row.status === 'active'));
	assert.equal('items' in (result.data.data as object), false);
	assert.equal((await f.call('provider_get', { provider_id: rows[0].id })).data.success, true);
});
