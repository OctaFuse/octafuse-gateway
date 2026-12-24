import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { postgresFixture } from './postgres-fixture';
import { projectRestEnvelope } from './projection';

const url = process.env.MCP_ADMIN_TEST_DATABASE_URL;
const integration = url ? test : test.skip;
let f: Awaited<ReturnType<typeof postgresFixture>>;
const id = 'mcp-routing-provider-' + crypto.randomUUID();
const importedIds: string[] = [];
before(async () => { if (url) f = await postgresFixture(url, 'providers'); });
after(async () => { if (f) { for (const target of [id, ...importedIds]) await f.sql`DELETE FROM providers WHERE id=${target}`; await f.close(); } });

integration('official SDK discovers nine provider tools and writes through the existing Postgres REST handlers', async () => {
	const client = await f.connect();
	try {
		assert.equal((await client.listTools()).tools.length, 9);
		assert.equal((await client.listTools()).tools.some((tool) => tool.name === 'provider_set_status'), false);
		const created = await client.callTool({ name: 'provider_create', arguments: { id, name: id, kind: '__custom__', credential_ref: 'account' } });
		assert.equal(created.isError, false, JSON.stringify(created));
		assert.equal((await f.sql`SELECT status FROM providers WHERE id=${id}`)[0].status, 'active');
		for (const status of ['disabled','active']) assert.equal((await client.callTool({ name: 'provider_update', arguments: { provider_id: id, patch: { status } } })).isError, false);
		const detail = await f.call('provider_get', { provider_id: id });
		assert.deepEqual(detail.data, projectRestEnvelope('provider_get', (await f.rest('/admin/providers/'+id)).body));
		assert.equal(detail.meta.logging_status, 'recorded');
		assert.doesNotMatch(JSON.stringify(detail), /fixture-upstream-value/);
	} finally { await client.close(); }
});

integration('real provider import keeps original pending credentials, generated IDs and active default', async () => {
	const catalog = await f.call('provider_import_catalog');
	const template = (catalog.data.data as { id: string }[]).find((row) => row.id === 'Routing Fixture')!;
	assert.ok(template);
	const result = await f.call('provider_import', { ids: [template.id] });
	const rows = await f.sql`SELECT id,status FROM providers WHERE kind='Routing Fixture'`;
	importedIds.push(...rows.map((row) => row.id as string));
	assert.equal(result.ok, true, JSON.stringify(result));
	assert.equal((result.data.data as { created: number }).created, 1);
	assert.ok(rows.every((row) => row.status === 'active'));
	assert.equal('items' in (result.data.data as object), false);
	assert.equal((await f.call('provider_get', { provider_id: rows[0].id })).data.success, true);
});

integration('provider sync recalculates using real route and reports existing partial-failure shape', async () => {
	const target = importedIds[0];
	const updated = await f.call('provider_update', { provider_id: target, patch: { endpoints: { openai: { base: 'https://old.example/v1' } } } });
	assert.equal(updated.ok, true);
	assert.deepEqual((await f.call('provider_sync_diff')).data, projectRestEnvelope('provider_sync_diff', (await f.rest('/admin/providers/sync/diff')).body));
	const result = await f.call('provider_sync_apply', { items: [{ provider_id: target, fields: ['endpoints.openai'] }, { provider_id: 'missing-routing-fixture', fields: ['endpoints.openai'] }] });
	assert.equal(result.outcome, 'partial');
	assert.equal((result.data.data as { updated: number }).updated, 1);
	assert.equal('business_commit' in result.meta, false);
});
