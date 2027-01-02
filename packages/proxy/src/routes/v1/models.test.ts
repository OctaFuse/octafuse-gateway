import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { createD1StorageContext } from '@octafuse/core';
import { applyMigration, d1, migrations } from '../../../../core/test-support/sqlite-d1';
import { createProxyApp } from '../../app';
import { resetPublicModelListContextCacheForTests } from '../../services/public-models';

function setupRealD1App(options?: { userChargedFactorMode?: 'multiply' | 'min' }) {
	const sqlite = new DatabaseSync(':memory:');
	for (const name of migrations) {
		applyMigration(sqlite, name);
	}

	// Users & API keys with distinct charged_cost_factors
	sqlite.prepare(
		`INSERT INTO users (id, email, budget_max, budget_base, budget_spent, budget_period, status, charged_cost_factors)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
	).run('user-a', 'a@example.com', 100, 100, 0, 'none', 'active', JSON.stringify({ 'gpt-4o': { default: 0.5 } }));
	sqlite.prepare(
		`INSERT INTO users (id, email, budget_max, budget_base, budget_spent, budget_period, status, charged_cost_factors)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
	).run('user-b', 'b@example.com', 100, 100, 0, 'none', 'active', JSON.stringify({ 'gpt-4o': { default: 0.8 } }));

	sqlite.prepare(
		`INSERT INTO api_keys (id, key, user_id, name, status) VALUES (?, ?, ?, ?, ?)`
	).run('key-a', 'sk-user-a', 'user-a', 'key-a', 'active');
	sqlite.prepare(
		`INSERT INTO api_keys (id, key, user_id, name, status) VALUES (?, ?, ?, ?, ?)`
	).run('key-b', 'sk-user-b', 'user-b', 'key-b', 'active');

	// Providers, models, tags, pools, surfaces & routes (multi-group + disabled route/surface + large custom_params)
	sqlite.prepare(
		`INSERT INTO providers (id, name, api_key, status) VALUES (?, ?, ?, ?)`
	).run('prov-1', 'OpenAI', 'sk-upstream-secret', 'active');

	sqlite.prepare(
		`INSERT INTO models (id, display_name, vendor, context_window, max_tokens, pricing_profile, note, input_modalities, output_modalities, released_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
	).run(
		'gpt-4o',
		'GPT-4o',
		'openai',
		128000,
		4096,
		JSON.stringify({ tiers: [{ upto: null, input_price: 2.5, output_price: 10 }] }),
		'admin internal note',
		JSON.stringify(['text', 'image']),
		JSON.stringify(['text']),
		'2024-05-13'
	);
	sqlite.prepare(
		`INSERT INTO models (id, display_name, vendor, context_window, max_tokens, pricing_profile)
		 VALUES (?, ?, ?, ?, ?, ?)`
	).run('disabled-model', 'Disabled', 'other', 8192, 2048, null);

	sqlite.prepare(`INSERT INTO model_tags (model_id, tag) VALUES (?, ?)`).run('gpt-4o', 'flagship');
	sqlite.prepare(
		`INSERT INTO route_pools (id, model_id, route_group, name, status) VALUES (?, ?, ?, ?, ?)`
	).run('pool-default', 'gpt-4o', 'default', 'Default Pool', 'active');
	sqlite.prepare(
		`INSERT INTO route_pools (id, model_id, route_group, name, status) VALUES (?, ?, ?, ?, ?)`
	).run('pool-free', 'gpt-4o', 'free', 'Free Pool', 'active');
	sqlite.prepare(
		`INSERT INTO route_pools (id, model_id, route_group, name, status) VALUES (?, ?, ?, ?, ?)`
	).run('pool-web', 'gpt-4o', 'web', 'Web Pool', 'active');

	sqlite.prepare(
		`INSERT INTO model_surfaces (id, model_id, route_group, request_protocol, request_operation, route_pool_id, status)
		 VALUES (?, ?, ?, ?, ?, ?, ?)`
	).run('surf-chat', 'gpt-4o', 'default', 'openai', 'chat', 'pool-default', 'active');
	sqlite.prepare(
		`INSERT INTO model_surfaces (id, model_id, route_group, request_protocol, request_operation, route_pool_id, status)
		 VALUES (?, ?, ?, ?, ?, ?, ?)`
	).run('surf-resp-disabled', 'gpt-4o', 'default', 'openai', 'responses', 'pool-default', 'disabled');
	sqlite.prepare(
		`INSERT INTO model_surfaces (id, model_id, route_group, request_protocol, request_operation, route_pool_id, status)
		 VALUES (?, ?, ?, ?, ?, ?, ?)`
	).run('surf-free-chat', 'gpt-4o', 'free', 'openai', 'chat', 'pool-free', 'active');
	sqlite.prepare(
		`INSERT INTO model_surfaces (id, model_id, route_group, request_protocol, request_operation, route_pool_id, status)
		 VALUES (?, ?, ?, ?, ?, ?, ?)`
	).run('surf-web-chat', 'gpt-4o', 'web', 'openai', 'chat', 'pool-web', 'active');

	sqlite.prepare(
		`INSERT INTO model_routes (id, model_id, provider_id, provider_model_name, upstream_protocol, route_group, priority, weight, status, price_override, custom_params, route_pool_id, upstream_operation, adapter)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
	).run(
		'route-default',
		'gpt-4o',
		'prov-1',
		'gpt-4o-2024',
		'openai',
		'default',
		10,
		1,
		'active',
		JSON.stringify({ charged_factor: 0.8 }),
		JSON.stringify({ body: { large_unused: 'x'.repeat(256) } }),
		'pool-default',
		'chat.completions',
		'passthrough'
	);
	sqlite.prepare(
		`INSERT INTO model_routes (id, model_id, provider_id, provider_model_name, upstream_protocol, route_group, priority, weight, status, price_override, route_pool_id, upstream_operation, adapter)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
	).run(
		'route-free',
		'gpt-4o',
		'prov-1',
		'gpt-4o-free',
		'openai',
		'free',
		5,
		1,
		'active',
		JSON.stringify({ charged_factor: 0 }),
		'pool-free',
		'chat.completions',
		'passthrough'
	);
	sqlite.prepare(
		`INSERT INTO model_routes (id, model_id, provider_id, provider_model_name, upstream_protocol, route_group, priority, weight, status, price_override, route_pool_id, upstream_operation, adapter)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
	).run(
		'route-web',
		'gpt-4o',
		'prov-1',
		'gpt-4o-web',
		'openai',
		'web',
		5,
		1,
		'active',
		JSON.stringify({ charged_factor: 1 }),
		'pool-web',
		'chat.completions',
		'passthrough'
	);
	sqlite.prepare(
		`INSERT INTO model_routes (id, model_id, provider_id, provider_model_name, upstream_protocol, route_group, priority, status, route_pool_id)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
	).run('route-disabled', 'disabled-model', 'prov-1', 'disabled', 'openai', 'default', 1, 'disabled', 'pool-default');

	sqlite.prepare(
		`INSERT INTO system_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`
	).run('BUSINESS_TIMEZONE', 'Asia/Shanghai');
	sqlite.prepare(
		`INSERT INTO system_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`
	).run('BILLING_CURRENCY', 'CNY');
	sqlite.prepare(
		`INSERT INTO system_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`
	).run('USER_CHARGED_COST_FACTOR_MODE', options?.userChargedFactorMode ?? 'multiply');

	const rawD1 = d1(sqlite);
	let batchCount = 0;
	const origBatch = rawD1.batch.bind(rawD1);
	rawD1.batch = (async (statements: Parameters<typeof origBatch>[0]) => {
		batchCount += 1;
		return origBatch(statements);
	}) as typeof rawD1.batch;

	const storage = createD1StorageContext(rawD1);
	let maintenanceLookups = 0;
	let extraGetConfigLookups = 0;
	const origGetConfig = storage.repositories.systemConfig.getConfig.bind(storage.repositories.systemConfig);
	storage.repositories.systemConfig.getConfig = async (key: string) => {
		if (key === 'MAINTENANCE_MODE') maintenanceLookups += 1;
		else extraGetConfigLookups += 1;
		return origGetConfig(key);
	};

	const app = createProxyApp(async () => storage);
	return {
		app,
		sqlite,
		counts: () => ({ batchCount, maintenanceLookups, extraGetConfigLookups }),
	};
}

describe('GET /v1/models & GET /catalog/models (real D1 SQLite)', () => {
	beforeEach(() => {
		resetPublicModelListContextCacheForTests();
	});

	it('serves GET /v1/models via a single D1 batch, shares the 45s snapshot across keys without mixing user discounts, and serves /catalog/models from the same snapshot', async () => {
		const { app, counts } = setupRealD1App();

		// 1) Key A (0.5 user factor); do not expose public Cache-Control on user-specific discounts
		const resA = await app.request('/v1/models', {
			headers: { Authorization: 'Bearer sk-user-a' },
		});
		assert.equal(resA.status, 200);
		assert.equal(resA.headers.get('cache-control'), null);
		assert.deepEqual(counts(), { batchCount: 1, maintenanceLookups: 0, extraGetConfigLookups: 0 });

		const bodyA = (await resA.json()) as {
			object: string;
			billing_currency: string;
			data: Array<{
				id: string;
				model_info: {
					tags: string[];
					route_groups: string[];
					inbound: Array<{ protocol: string; operation: string }>;
					discounts: Record<string, { current: { route_factor: number; composite_factor: number } }>;
				};
			}>;
		};
		assert.equal(bodyA.object, 'list');
		assert.equal(bodyA.billing_currency, 'CNY');
		assert.equal(bodyA.data.length, 1);
		assert.equal(bodyA.data[0]!.id, 'gpt-4o');
		assert.deepEqual(bodyA.data[0]!.model_info.tags, ['flagship']);
		// Default query keeps only default & free (excludes web)
		assert.deepEqual(bodyA.data[0]!.model_info.route_groups, ['default', 'free']);
		// Disabled responses surface is excluded
		assert.deepEqual(bodyA.data[0]!.model_info.inbound, [{ protocol: 'openai', operation: 'chat' }]);
		assert.equal(bodyA.data[0]!.model_info.discounts.default?.current.route_factor, 0.4);
		assert.equal(bodyA.data[0]!.model_info.discounts.free?.current.route_factor, 0);

		// 2) Key B (0.8 user factor) — hits shared 45s snapshot (no extra batch), keeps Key B's own discount
		const resB = await app.request('/v1/models', {
			headers: { Authorization: 'Bearer sk-user-b' },
		});
		assert.equal(resB.status, 200);
		assert.deepEqual(counts(), { batchCount: 1, maintenanceLookups: 0, extraGetConfigLookups: 0 });
		const bodyB = (await resB.json()) as typeof bodyA;
		assert.equal(bodyB.data[0]!.model_info.discounts.default?.current.route_factor, 0.64);
		assert.equal(bodyB.data[0]!.model_info.discounts.default?.current.composite_factor, 0.64);

		// 3) Public catalog — reuses the same snapshot and exposes all active route_groups including web
		const catalogRes = await app.request('/catalog/models');
		assert.equal(catalogRes.status, 200);
		assert.deepEqual(counts(), { batchCount: 1, maintenanceLookups: 0, extraGetConfigLookups: 0 });
		const catalogBody = (await catalogRes.json()) as {
			object: string;
			data: Array<{
				id: string;
				route_groups: string[];
				discounts: Record<string, { current: { route_factor: number } }>;
			}>;
		};
		assert.equal(catalogBody.data.length, 1);
		assert.deepEqual(catalogBody.data[0]!.route_groups, ['default', 'free', 'web']);
		assert.equal(catalogBody.data[0]!.discounts.default?.current.route_factor, 0.8);
	});

	it('applies USER_CHARGED_COST_FACTOR_MODE=min from the single D1 batch snapshot', async () => {
		const { app, counts } = setupRealD1App({ userChargedFactorMode: 'min' });

		// Key A: route=0.8, user=0.5 → min(0.8, 0.5) = 0.5
		const resA = await app.request('/v1/models', {
			headers: { Authorization: 'Bearer sk-user-a' },
		});
		assert.equal(resA.status, 200);
		assert.deepEqual(counts(), { batchCount: 1, maintenanceLookups: 0, extraGetConfigLookups: 0 });
		const bodyA = (await resA.json()) as {
			data: Array<{
				model_info: {
					discounts: Record<string, { current: { route_factor: number; composite_factor: number } }>;
				};
			}>;
		};
		assert.equal(bodyA.data[0]!.model_info.discounts.default?.current.route_factor, 0.5);
		assert.equal(bodyA.data[0]!.model_info.discounts.default?.current.composite_factor, 0.5);

		// Key B: route=0.8, user=0.8 → min(0.8, 0.8) = 0.8
		const resB = await app.request('/v1/models', {
			headers: { Authorization: 'Bearer sk-user-b' },
		});
		assert.equal(resB.status, 200);
		assert.deepEqual(counts(), { batchCount: 1, maintenanceLookups: 0, extraGetConfigLookups: 0 });
		const bodyB = (await resB.json()) as typeof bodyA;
		assert.equal(bodyB.data[0]!.model_info.discounts.default?.current.route_factor, 0.8);
		assert.equal(bodyB.data[0]!.model_info.discounts.default?.current.composite_factor, 0.8);
	});

	it('filters GET /v1/models by input_modality and output_modality alongside kind and route_groups', async () => {
		const { app, sqlite } = setupRealD1App();
		const addModel = (
			id: string,
			inputModalities: string[] | null,
			outputModalities: string[] | null,
			routeGroup = 'default',
		) => {
			sqlite.prepare(
				`INSERT INTO models (id, display_name, vendor, context_window, max_tokens, pricing_profile, input_modalities, output_modalities)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
			).run(
				id,
				id,
				'openai',
				128000,
				4096,
				JSON.stringify({ tiers: [{ upto: null, input_price: 1, output_price: 2 }] }),
				inputModalities ? JSON.stringify(inputModalities) : null,
				outputModalities ? JSON.stringify(outputModalities) : null,
			);
			sqlite.prepare(
				`INSERT INTO route_pools (id, model_id, route_group, name, status) VALUES (?, ?, ?, ?, ?)`
			).run(`pool-${id}-${routeGroup}`, id, routeGroup, `${id} pool`, 'active');
			sqlite.prepare(
				`INSERT INTO model_routes (id, model_id, provider_id, provider_model_name, upstream_protocol, route_group, priority, weight, status, route_pool_id, upstream_operation, adapter)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
			).run(
				`route-${id}-${routeGroup}`,
				id,
				'prov-1',
				id,
				'openai',
				routeGroup,
				10,
				1,
				'active',
				`pool-${id}-${routeGroup}`,
				'chat.completions',
				'passthrough',
			);
		};

		addModel('text-llm', ['text'], ['text']);
		addModel('omni-llm', ['text', 'image', 'audio', 'video'], ['text', 'audio']);
		addModel('img-edit', ['text', 'image'], ['image']);
		addModel('legacy-llm', null, null);
		addModel('web-vlm', ['text', 'image'], ['text'], 'web');

		const fetchIds = async (query: string) => {
			const res = await app.request(`/v1/models${query}`, {
				headers: { Authorization: 'Bearer sk-user-a' },
			});
			assert.equal(res.status, 200);
			const body = (await res.json()) as { data: Array<{ id: string }> };
			return body.data.map((item) => item.id).sort();
		};

		// Unfiltered default & explicit kind=llm keep all default/free LLMs including missing modalities.
		assert.deepEqual(await fetchIds(''), ['gpt-4o', 'legacy-llm', 'omni-llm', 'text-llm']);
		assert.deepEqual(await fetchIds('?kind=llm'), ['gpt-4o', 'legacy-llm', 'omni-llm', 'text-llm']);

		// Vision LLM + text output includes multimodal output (omni-llm) and excludes text-only, image-gen, and missing-modality models.
		assert.deepEqual(
			await fetchIds('?kind=llm&input_modality=image&output_modality=text'),
			['gpt-4o', 'omni-llm'],
		);

		// Cross-kind search for image input & image-to-image editing.
		assert.deepEqual(await fetchIds('?kind=all&input_modality=image'), ['gpt-4o', 'img-edit', 'omni-llm']);
		assert.deepEqual(
			await fetchIds('?kind=all&input_modality=image&output_modality=image'),
			['img-edit'],
		);

		// Multi-value within one dimension requires ALL selected modalities (supports CSV and repeated params).
		assert.deepEqual(await fetchIds('?input_modality=image,video'), ['omni-llm']);
		assert.deepEqual(await fetchIds('?input_modality=image&input_modality=video'), ['omni-llm']);
		assert.deepEqual(await fetchIds('?output_modality=text&output_modality=audio'), ['omni-llm']);

		// Combines with route_groups filter.
		assert.deepEqual(await fetchIds('?input_modality=image&route_groups=web'), ['gpt-4o', 'web-vlm']);

		// Unknown modality matches nothing rather than returning unfiltered models.
		assert.deepEqual(await fetchIds('?input_modality=3d'), []);
	});
});
