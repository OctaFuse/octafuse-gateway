import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { postgresFixture } from './postgres-fixture';
import { projectRestEnvelope } from './projection';

const url = process.env.MCP_ADMIN_TEST_DATABASE_URL;
const integration = url ? test : test.skip;
let f: Awaited<ReturnType<typeof postgresFixture>>;
const id = 'mcp-routing-model-' + crypto.randomUUID();
const pricing = { tiers: [{ upto: null, input_price: 1, output_price: 2 }] };
before(async () => { if (url) f = await postgresFixture(url, 'models'); });
after(async () => {
	if (!f) return;
	try { await f.sql`DELETE FROM models WHERE id IN (${id}, ${f.modelPreset})`; }
	finally { await f.close(); }
});

integration('official SDK discovers nine model tools and completes real Postgres CRUD through unchanged REST', async () => {
	const client = await f.connect();
	try {
		assert.equal((await client.listTools()).tools.length, 9);
		for (const [name, args] of [
			['model_create', { id, pricing_profile: pricing, tags: ['before'] }],
			['model_get', { id }],
			['model_update', { id, patch: { note: 'updated', tags: ['after'] } }],
		] as const) {
			const result = await client.callTool({ name, arguments: args });
			assert.equal(result.isError, false, JSON.stringify(result));
			assert.equal((result.structuredContent as { meta: { contract_version: string } }).meta.contract_version, '2');
		}
		const rest = await f.rest('/admin/models/'+id);
		const read = await f.call('model_get', { id });
		assert.deepEqual(read.data, projectRestEnvelope('model_get', rest.body));
		assert.equal('logging_status' in read.meta, false);
		assert.equal('business_commit' in read.meta, false);
		const rows = await f.sql`SELECT note FROM models WHERE id=${id}`;
		assert.equal(rows[0].note, 'updated');
		assert.equal((await client.callTool({ name: 'model_delete', arguments: { id } })).isError, false);
		assert.equal((await f.call('model_get', { id })).meta.http_status, 404);
	} finally { await client.close(); }
});

integration('real Postgres import/sync retain existing REST partial results', async () => {
	const imported = await f.call('model_import', { ids: [f.modelPreset,'missing-routing-fixture'] });
	assert.equal(imported.outcome, 'partial', JSON.stringify(imported));
	assert.equal((imported.data.data as { created: number }).created, 1);
	const sync = await f.call('model_sync_apply', { items: [{ model_id: f.modelPreset, fields: ['display_name'] }, { model_id: 'missing-routing-fixture', fields: ['vendor'] }] });
	assert.equal(sync.outcome, 'partial');
	assert.equal(sync.meta.http_status, 200);
});

integration('each protocol POST reauthenticates permission changes and key status', async () => {
	await f.sql`UPDATE admin_api_keys SET permissions_json='[]' WHERE id=${f.keyId}`;
	let response = await f.rpc('model_list');
	assert.equal(response.status, 200);
	assert.equal((await response.json() as { result: { isError: boolean } }).result.isError, true);
	await f.sql`UPDATE admin_api_keys SET status='revoked' WHERE id=${f.keyId}`;
	response = await f.rpc('model_list');
	assert.equal(response.status, 401);
	await f.sql`UPDATE admin_api_keys SET status='active', permissions_json='["models.write"]' WHERE id=${f.keyId}`;
});
