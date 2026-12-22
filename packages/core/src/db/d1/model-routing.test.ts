import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { applyMigration, d1, migrations } from '../../../test-support/sqlite-d1';
import { createD1StorageContext } from '../../storage/context';
import { PUBLIC_SNAPSHOT_ROUTES_SQL } from '../public-model-list-snapshot';

function setupD1() {
	const sqlite = new DatabaseSync(':memory:');
	for (const name of migrations) {
		applyMigration(sqlite, name);
	}
	const rawD1 = d1(sqlite);
	let batchCount = 0;
	const origBatch = rawD1.batch.bind(rawD1);
	rawD1.batch = (async (statements: Parameters<typeof origBatch>[0]) => {
		batchCount += 1;
		return origBatch(statements);
	}) as typeof rawD1.batch;

	const ctx = createD1StorageContext(rawD1);
	return { sqlite, ctx, getBatchCount: () => batchCount };
}

describe('D1 modelRouting public snapshot', () => {
	it('loads models, tags, active routes (multi-group & shared pool), surfaces and requested configs in a single D1 batch', async () => {
		const { sqlite, ctx, getBatchCount } = setupD1();

		sqlite.prepare(
			`INSERT INTO providers (id, name, api_key, status) VALUES (?, ?, ?, ?)`
		).run('prov-1', 'OpenAI', 'sk-secret', 'active');

		sqlite.prepare(
			`INSERT INTO models (id, display_name, vendor, context_window, max_tokens, pricing_profile, note, metadata, input_modalities, output_modalities, released_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
		).run(
			'gpt-4o',
			'GPT-4o',
			'openai',
			128000,
			4096,
			JSON.stringify({ tiers: [{ upto: null, input_price: 2.5, output_price: 10 }] }),
			'internal admin note should not leak into snapshot',
			JSON.stringify({ tier: 'flagship' }),
			JSON.stringify(['text', 'image']),
			JSON.stringify(['text']),
			'2024-05-13'
		);

		sqlite.prepare(
			`INSERT INTO models (id, display_name, vendor, context_window, max_tokens, pricing_profile)
			 VALUES (?, ?, ?, ?, ?, ?)`
		).run('disabled-only-model', 'Disabled Model', 'other', 8192, 2048, null);

		sqlite.prepare(`INSERT INTO model_tags (model_id, tag) VALUES (?, ?)`).run('gpt-4o', 'flagship');
		sqlite.prepare(`INSERT INTO model_tags (model_id, tag) VALUES (?, ?)`).run('gpt-4o', 'vision');
		sqlite.prepare(`INSERT INTO model_tags (model_id, tag) VALUES (?, ?)`).run('disabled-only-model', 'hidden');

		sqlite.prepare(
			`INSERT INTO route_pools (id, model_id, route_group, name, status) VALUES (?, ?, ?, ?, ?)`
		).run('pool-default', 'gpt-4o', 'default', 'Default Pool', 'active');

		sqlite.prepare(
			`INSERT INTO model_surfaces (id, model_id, route_group, request_protocol, request_operation, route_pool_id, status)
			 VALUES (?, ?, ?, ?, ?, ?, ?)`
		).run('surf-1', 'gpt-4o', 'default', 'openai', 'chat', 'pool-default', 'active');
		sqlite.prepare(
			`INSERT INTO model_surfaces (id, model_id, route_group, request_protocol, request_operation, route_pool_id, status)
			 VALUES (?, ?, ?, ?, ?, ?, ?)`
		).run('surf-2', 'gpt-4o', 'default', 'openai', 'responses', 'pool-default', 'disabled');

		// Higher priority 'free' route inserted alongside 'default' routes sharing pool-default
		sqlite.prepare(
			`INSERT INTO model_routes (id, model_id, provider_id, provider_model_name, upstream_protocol, route_group, priority, weight, status, price_override, custom_params, route_pool_id, upstream_operation, adapter)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
		).run(
			'route-free',
			'gpt-4o',
			'prov-1',
			'gpt-4o-free',
			'openai',
			'free',
			20,
			1,
			'active',
			JSON.stringify({ charged_factor: 0 }),
			null,
			'pool-default',
			'chat.completions',
			'passthrough'
		);

		sqlite.prepare(
			`INSERT INTO model_routes (id, model_id, provider_id, provider_model_name, upstream_protocol, route_group, priority, weight, status, price_override, custom_params, route_pool_id, upstream_operation, adapter)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
		).run(
			'route-default-primary',
			'gpt-4o',
			'prov-1',
			'gpt-4o-2024',
			'openai',
			'default',
			10,
			2,
			'active',
			JSON.stringify({ charged_factor: 0.8 }),
			JSON.stringify({ body: { huge_unused_param: 'x'.repeat(200) } }),
			'pool-default',
			'chat.completions',
			'passthrough'
		);

		sqlite.prepare(
			`INSERT INTO model_routes (id, model_id, provider_id, provider_model_name, upstream_protocol, route_group, priority, weight, status, price_override, custom_params, route_pool_id, upstream_operation, adapter)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
		).run(
			'route-default-backup',
			'gpt-4o',
			'prov-1',
			'gpt-4o-backup',
			'openai',
			'default',
			5,
			1,
			'active',
			null,
			null,
			'pool-default',
			'chat.completions',
			'passthrough'
		);

		sqlite.prepare(
			`INSERT INTO model_routes (id, model_id, provider_id, provider_model_name, upstream_protocol, route_group, priority, status, route_pool_id)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
		).run('route-disabled', 'disabled-only-model', 'prov-1', 'disabled', 'openai', 'default', 5, 'disabled', 'pool-default');

		sqlite.prepare(
			`INSERT INTO system_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`
		).run('BILLING_CURRENCY', 'CNY');
		sqlite.prepare(
			`INSERT INTO system_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`
		).run('BUSINESS_TIMEZONE', 'Asia/Shanghai');

		const snapshot = await ctx.repositories.modelRouting.loadPublicModelListSnapshot!([
			'BUSINESS_TIMEZONE',
			'BILLING_CURRENCY',
			'USER_CHARGED_COST_FACTOR_MODE',
		]);

		assert.equal(getBatchCount(), 1, 'must execute all snapshot queries in one D1 batch');
		assert.equal(snapshot.models.length, 1);
		assert.equal(snapshot.models[0]!.id, 'gpt-4o');
		assert.equal(snapshot.models[0]!.note, null);
		assert.deepEqual(JSON.parse(snapshot.models[0]!.tags), ['flagship', 'vision']);
		// Deterministic alphabetical sorting even though 'free' had higher priority than 'default'
		assert.deepEqual(JSON.parse(snapshot.models[0]!.route_groups ?? '[]'), ['default', 'free']);

		assert.equal(snapshot.routes.length, 3);
		assert.equal(snapshot.routes[0]!.model_id, 'gpt-4o');
		assert.equal(snapshot.routes[0]!.priority, 20);
		assert.equal(snapshot.routes[1]!.weight, 2);
		assert.equal(snapshot.routes[1]!.price_override, JSON.stringify({ charged_factor: 0.8 }));
		// Both routes sharing pool-default receive the serialized pool surfaces JSON
		assert.equal(snapshot.routes[0]!.surfaces, snapshot.routes[1]!.surfaces);
		const surfaces = JSON.parse(snapshot.routes[1]!.surfaces ?? '[]') as Array<{
			request_protocol: string;
			request_operation: string;
			status: string;
		}>;
		assert.equal(surfaces.length, 2);
		assert.deepEqual(
			surfaces.map((s) => `${s.request_protocol}:${s.request_operation}:${s.status}`),
			['openai:chat:active', 'openai:responses:disabled']
		);

		assert.deepEqual(snapshot.configs, {
			BUSINESS_TIMEZONE: 'Asia/Shanghai',
			BILLING_CURRENCY: 'CNY',
			USER_CHARGED_COST_FACTOR_MODE: null,
		});

		const planRows = sqlite.prepare(`EXPLAIN QUERY PLAN ${PUBLIC_SNAPSHOT_ROUTES_SQL}`).all() as Array<{
			detail?: string;
		}>;
		const planDetails = planRows.map((r) => String(r.detail ?? '')).join('\n');
		assert.match(planDetails, /idx_model_routes_status_model_priority/);
		assert.doesNotMatch(planDetails, /USE TEMP B-TREE FOR ORDER BY/);
	});
});
