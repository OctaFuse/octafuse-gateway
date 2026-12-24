import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { buildAffinityKey, hashAffinityKey } from '@octafuse/core/db/route-affinity-key';
import { invalidateMaintenanceModeCache } from '@octafuse/core/lib/maintenance-mode';
import { postgresFixture } from './postgres-fixture';
import { projectRestEnvelope } from './projection';
import type { ModuleResult } from './types';

const url = process.env.MCP_ADMIN_TEST_DATABASE_URL;
const integration = url ? test : test.skip;
let f: Awaited<ReturnType<typeof postgresFixture>>;
const suffix = crypto.randomUUID();
const model = 'mcp-route-model-'+suffix, provider = 'mcp-route-provider-'+suffix, user = crypto.randomUUID();
const create = { model_id: model, provider_id: provider, provider_model_name: 'fixture-upstream', request_protocol: 'openai', request_operation: 'chat', upstream_protocol: 'openai', upstream_operation: 'chat', adapter: 'passthrough' };

before(async () => {
	if (!url) return;
	f = await postgresFixture(url, 'routes');
	await f.sql`INSERT INTO models (id,vendor,pricing_profile,created_at) VALUES (${model},'openai','{"tiers":[{"upto":null,"input_price":1,"output_price":2}]}',NOW())`;
	await f.sql`INSERT INTO providers (id,name,kind,endpoints,api_key,status,created_at)
		VALUES (${provider},${provider},'__custom__','{"openai":{"base":"https://fixture.example/v1"}}','fixture-value','active',NOW())`;
	await f.sql`INSERT INTO users (id,email,created_at,updated_at) VALUES (${user},${user+'@example.com'},NOW(),NOW())`;
});
after(async () => {
	if (!f) return;
	await f.sql`DELETE FROM route_pool_sticky_bindings WHERE route_pool_id IN (SELECT id FROM route_pools WHERE model_id=${model})`;
	await f.sql`DELETE FROM model_routes WHERE model_id=${model}`;
	await f.sql`DELETE FROM model_surfaces WHERE model_id=${model}`;
	await f.sql`DELETE FROM route_pools WHERE model_id=${model}`;
	await f.sql`DELETE FROM models WHERE id=${model}`;
	await f.sql`DELETE FROM providers WHERE id=${provider}`;
	await f.sql`DELETE FROM users WHERE id=${user}`;
	await f.sql`DELETE FROM system_config WHERE key='MAINTENANCE_MODE'`;
	invalidateMaintenanceModeCache();
	await f.close();
});
type Route = { id: string; route_pool_id: string; status: string; priority: number; weight: number; surfaces?: string; custom_params: string | null };
function data<T>(result: { data: Record<string, unknown> }): T { return result.data.data as T; }
function success(result: Record<string, unknown>) { assert.ok(result.ok === true || result.isError === false, JSON.stringify(result)); }

integration('official SDK discovers twelve route tools and performs real route CRUD, options and topology validation', async () => {
	const client = await f.connect();
	let id: string | undefined;
	try {
		assert.equal((await client.listTools()).tools.length, 12);
		const options = await client.callTool({ name: 'route_options', arguments: {} }); success(options);
		const candidates = (options.structuredContent as { data: { data: { providers: { id: string; endpoints?: string }[] } } }).data.data.providers;
		assert.equal(candidates.find((row) => row.id === provider)!.endpoints, undefined, 'routes.write does not imply providers.read');
		const made = await client.callTool({ name: 'route_create', arguments: create }); success(made);
		id = (made.structuredContent as { data: { data: { id: string } } }).data.data.id;
		const list = await f.call('route_list', { model_id: model, provider_id: provider }); success(list);
		assert.deepEqual(list.data, projectRestEnvelope('route_list', (await f.rest('/admin/routes?model_id='+model+'&provider_id='+provider)).body));
		assert.equal(data<Route[]>(list).length, 1);
		assert.equal(data<Route[]>(await f.call('route_list', { model_id: model, provider_id: 'missing' })).length, 0);
		assert.equal(data<Route[]>(list)[0].status, 'active');
		assert.equal(data<Route[]>(list)[0].priority, 0);
		assert.equal(data<Route[]>(list)[0].weight, 1);
		assert.ok(data<Route[]>(list)[0].surfaces);
		const detail = await f.call('route_get', { id }); success(detail);
		assert.deepEqual(detail.data, projectRestEnvelope('route_get', (await f.rest('/admin/routes/'+id)).body));
		assert.equal('surfaces' in data<Route>(detail), false);
		success(await client.callTool({ name: 'route_update', arguments: { id, patch: { status: 'disabled', custom_params: { body: { temperature: 0.5 } } } } }));
		assert.equal(data<Route>(await f.call('route_get', { id })).status, 'disabled');
		const missingContext = await f.call('route_update', { id, patch: { route_group: 'other' } });
		assert.equal(missingContext.meta.http_status, 400);
		success(await f.call('route_update', { id, patch: { route_group: 'other', request_protocol: 'openai', request_operation: 'chat', custom_params: null } }));
		assert.equal(data<Route>(await f.call('route_get', { id })).custom_params, null);
		success(await client.callTool({ name: 'route_delete', arguments: { id } }));
		assert.equal((await f.call('route_get', { id })).meta.http_status, 404);
		assert.equal((await f.sql`SELECT id FROM route_pools WHERE model_id=${model}`).length, 0);
		assert.equal((await f.call('route_delete', { id })).meta.http_status, 404);
	} finally {
		if (id && (await f.sql`SELECT id FROM model_routes WHERE id=${id}`).length) await f.call('route_delete', { id });
		await client.close();
	}
});

integration('real Postgres pool policy and all six sticky tools retain pagination, privacy, epoch and clear semantics', async () => {
	const made = await f.call('route_create', { ...create, status: 'disabled' }); success(made);
	const id = data<{ id: string }>(made).id;
	const pool = data<Route>(await f.call('route_get', { id })).route_pool_id;
	const client = await f.connect();
	async function call(name: string, args: Record<string, unknown>) {
		const result = await client.callTool({ name, arguments: args }); success(result);
		return result.structuredContent as { data: ModuleResult['data'] };
	}
	try {
		await call('route_pool_update', { pool_id: pool, patch: { strategy: 'weighted_random', tier_strategies: { '0': 'weight_priority' }, sticky_routing: { enabled: true, idle_ttl_seconds: 600 } } });
		const [{ sticky_epoch: epoch }] = await f.sql`SELECT sticky_epoch FROM route_pools WHERE id=${pool}`;
		const context = { pool_id: pool, user_id: user, model_id: model, protocol: 'openai', request_operation: 'chat' };
		assert.equal(data<{ binding: unknown }>(await call('route_sticky_lookup', context)).binding, null);
		const affinity = buildAffinityKey(user, model, 'default', 'openai'), hash = await hashAffinityKey(affinity);
		async function bind() {
			await f.sql`INSERT INTO route_pool_sticky_bindings (route_pool_id,affinity_hash,affinity_key,route_target_id,binding_token,pool_epoch,expires_at,created_at,updated_at)
				VALUES (${pool},${hash},${affinity},${id},'private-binding-token',${epoch},NOW()+INTERVAL '10 minutes',NOW(),NOW())`;
		}
		await bind();
		const summary = data<{ total_active: number }>(await call('route_sticky_summary', { pool_id: pool }));
		assert.equal(summary.total_active, 1);
		const page = await call('route_sticky_list', { pool_id: pool, page: 1, page_size: 1, route_target_id: id });
		assert.equal(data<{ total: number }>(page).total, 1);
		assert.doesNotMatch(JSON.stringify(page), /@example.com|email|binding_token|affinity_key/);
		assert.equal(data<{ items: unknown[] }>(await call('route_sticky_list', { pool_id: pool, page: 2, page_size: 1 })).items.length, 0);
		const lookup = await call('route_sticky_lookup', context);
		assert.equal(data<{ affinity_hash: string }>(lookup).affinity_hash, hash);
		assert.equal(data<{ binding: { epoch_valid: boolean } }>(lookup).binding.epoch_valid, true);
		assert.doesNotMatch(JSON.stringify(lookup), /affinity_key|binding_token/);
		const emailLookup = await call('route_sticky_lookup', { ...context, user_id: undefined, email: user+'@example.com' });
		assert.equal(data<{ affinity_hash: string }>(emailLookup).affinity_hash, hash);
		assert.equal(data<{ cleared: boolean }>(await call('route_sticky_clear', { pool_id: pool, affinity_hash: hash })).cleared, true);
		assert.equal(data<{ cleared: boolean }>(await call('route_sticky_clear', { pool_id: pool, affinity_hash: hash })).cleared, false);
		await bind();
		const reset = data<{ sticky_epoch: number }>(await call('route_sticky_reset', { pool_id: pool }));
		assert.equal(reset.sticky_epoch, Number(epoch)+1);
		assert.equal((await f.sql`SELECT affinity_hash FROM route_pool_sticky_bindings WHERE route_pool_id=${pool}`).length, 1, 'reset does not delete historical bindings');
		assert.equal(data<{ binding: { epoch_valid: boolean } }>(await call('route_sticky_lookup', context)).binding.epoch_valid, false);
		assert.equal(data<{ total_active: number; stale_count: number }>(await call('route_sticky_summary', { pool_id: pool })).stale_count, 1);
		await call('route_pool_update', { pool_id: pool, patch: { strategy: null, tier_strategies: '' } });
		const [policy] = await f.sql`SELECT strategy,tier_strategies FROM route_pools WHERE id=${pool}`;
		assert.equal(policy.strategy, null); assert.equal(policy.tier_strategies, null);
	} finally {
		await client.close();
		success(await f.call('route_delete', { id }));
	}
});

integration('route writes retain original validation and maintenance freeze; protocol calls reauthenticate permission changes', async () => {
	const invalid = await f.call('route_create', { ...create, upstream_protocol: 'invalid' });
	assert.equal(invalid.meta.http_status, 400);
	assert.equal((await f.call('route_pool_update', { pool_id: 'missing', patch: { strategy: 'invalid' } })).meta.http_status, 400);
	await f.sql`INSERT INTO system_config (key,value,updated_at) VALUES ('MAINTENANCE_MODE','{"enabled":true,"block_admin_writes":true}',NOW())
		ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`;
	invalidateMaintenanceModeCache();
	try {
		const frozen = await f.call('route_create', create);
		assert.equal(frozen.meta.http_status, 503);
		assert.equal(frozen.error?.code, 'gateway.maintenance');
		success(await f.call('route_list'));
	} finally { await f.sql`DELETE FROM system_config WHERE key='MAINTENANCE_MODE'`; invalidateMaintenanceModeCache(); }
	try {
		await f.sql`UPDATE admin_api_keys SET permissions_json='[]' WHERE id=${f.keyId}`;
		assert.equal((await (await f.rpc('route_list')).json() as { result: { isError: boolean } }).result.isError, true);
		await f.sql`UPDATE admin_api_keys SET status='revoked' WHERE id=${f.keyId}`;
		assert.equal((await f.rpc('route_list')).status, 401);
	} finally { await f.sql`UPDATE admin_api_keys SET status='active',permissions_json='["routes.write"]' WHERE id=${f.keyId}`; }
});
