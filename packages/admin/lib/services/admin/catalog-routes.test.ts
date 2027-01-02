import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { Hono } from 'hono';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import type { GatewayRepositories } from '@octafuse/core';
import { resolveEffectiveCustomParams } from '@octafuse/core/provider-custom-params';
import { overlayClientHeadersOnRouteCustomParams } from '@octafuse/core/route-custom-params';
import { createD1StorageContext } from '@octafuse/core/storage/context';
import { applyMigration, d1, migrations } from '../../../../core/test-support/sqlite-d1';
import type { AdminEnv } from '@/lib/admin-env';
import type { ModelSyncApplyOutput, ModelSyncReport } from '@/lib/model-sync-diff';
import type { ProviderSyncApplyOutput, ProviderSyncReport } from '@/lib/provider-sync-diff';
import { adminMcpServersRoutes } from '@/lib/routes/admin/mcp-servers';
import { adminModelsRoutes } from '@/lib/routes/admin/models';
import { adminProvidersRoutes } from '@/lib/routes/admin/providers';
import type { StaticMcpServerPresetRow } from '@/lib/mcp-catalog';
import { TEST_MCP_SERVER_PRESETS } from '@/lib/catalog/test-catalog-fixtures';
import type { AdminModelRow, AdminModelsImportOutput, AdminProviderImportCatalogItem, AdminProviderRow, AdminProvidersImportOutput, AdminStaticModelPresetCatalogItem } from './types';

const sampleProvider = {
	name: 'First', vendor_key: 'openai', endpoints: { openai: { base: 'https://one.example/v1' } },
};

function appWithRepos(repos: Partial<GatewayRepositories>) {
	const app = new Hono<AdminEnv>();
	app.use('*', async (c, next) => {
		c.set('repositories', repos as GatewayRepositories);
		c.set('principal', { type: 'console', id: 'console:test', username: 'test' });
		await next();
	});
	return app.route('/providers', adminProvidersRoutes).route('/models', adminModelsRoutes).route('/mcp-servers', adminMcpServersRoutes);
}

function post(body: unknown): RequestInit {
	return { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
}

async function readData<T>(response: Response): Promise<T> {
	const body = await response.json() as { success: boolean; data: T };
	assert.equal(body.success, true);
	return body.data;
}

test('a provider selected before a refresh still imports the same template after reordering', async (t) => {
	let time = 1000;
	t.mock.method(Date, 'now', () => time);
	const second = { ...sampleProvider, name: 'Second', endpoints: { openai: { base: 'https://two.example/v1' } } };
	const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json([sampleProvider, second]));
	const inserts: Array<{ kind: string; endpoints: string }> = [];
	const app = appWithRepos({ providers: {
		listProviders: async () => [],
		insertProvider: async (row: typeof inserts[number]) => { inserts.push(row); },
	} as unknown as GatewayRepositories['providers'] });
	const env = { CATALOG_BASE_URL: 'https://route-reorder.example', CATALOG_TTL_MS: '1' };
	const directory = await app.request('/providers/import/catalog', {}, env);
	assert.equal(directory.status, 200);
	const key = (await readData<AdminProviderImportCatalogItem[]>(directory))[0].id;
	assert.equal(key, sampleProvider.name);

	time++;
	fetch.mock.mockImplementation(async () => Response.json([second, sampleProvider]));
	const imported = await app.request('/providers/import', post({ ids: [key] }), env);
	assert.equal(imported.status, 200);
	assert.equal((await readData<AdminProvidersImportOutput>(imported)).created, 1);
	assert.equal(inserts[0].kind, sampleProvider.name);
	assert.deepEqual(JSON.parse(inserts[0].endpoints), sampleProvider.endpoints);
	assert.equal(fetch.mock.callCount(), 2);
	assert.equal((await app.request('/providers/import', post({ ids: ['0'] }), env)).status, 409);
	assert.equal(inserts.length, 1);
});

test('provider import and sync use the same catalog headers and preserve manual edits', async (t) => {
	const db = new DatabaseSync(':memory:');
	t.after(() => db.close());
	for (const file of migrations) applyMigration(db, file);
	const { repositories } = createD1StorageContext(d1(db));
	const { providers } = repositories;
	const app = appWithRepos(repositories);
	const env = { CATALOG_BASE_URL: 'https://provider-headers.example' };
	const custom_params = { openai: { headers: { 'X-Session': '{{session_id}}', 'X-Mode': 'default' } } };
	t.mock.method(globalThis, 'fetch', async () => Response.json({
		schema_version: 2, catalog: 'providers', items: [{ ...sampleProvider, custom_params }],
	}));
	const [item] = await readData<AdminProviderImportCatalogItem[]>(await app.request('/providers/import/catalog', {}, env));
	assert.deepEqual(item.custom_params, custom_params);
	const imported = await readData<AdminProvidersImportOutput>(await app.request('/providers/import', post({ ids: [item.id] }), env));
	assert.equal(imported.created, 1);
	const [row] = await providers.listProviders();
	assert.deepEqual(JSON.parse(row.custom_params!), custom_params);
	const effective = resolveEffectiveCustomParams(row.custom_params, null, 'openai');
	assert.deepEqual(overlayClientHeadersOnRouteCustomParams(effective, { sessionId: 'dialog-1' })?.headers, {
		'X-Session': 'dialog-1', 'X-Mode': 'default',
	});

	const diff = async () => readData<ProviderSyncReport>(await app.request('/providers/sync/diff', {}, env));
	const apply = async (fields: string[]) => readData<ProviderSyncApplyOutput>(await app.request(
		'/providers/sync/apply', post({ items: [{ provider_id: row.id, fields }] }), env,
	));
	assert.equal((await diff()).providers_with_diff, 0);
	const local = { openai: { headers: { 'x-mode': 'my-value', 'X-Extra': 'private' }, body: { stream: true } } };
	await providers.updateProviderByPatch(row.id, { custom_params: JSON.stringify(local) });
	const report = await diff();
	assert.doesNotMatch(JSON.stringify(report), /my-value|private/);
	const fields = report.groups[0].providers[0].fields;
	const defaults = fields.filter(f => f.default_apply).map(f => f.key);
	assert.deepEqual(defaults, ['headers.openai.added.x-session']);
	assert.deepEqual(await apply(defaults), { updated: 1, skipped: 0, failed: [] });
	const saved = await providers.getProviderRowById(row.id);
	assert.deepEqual(JSON.parse(saved!.custom_params!), {
		openai: { ...local.openai, headers: { ...local.openai.headers, 'X-Session': '{{session_id}}' } },
	});
	assert.equal(saved?.endpoints, row.endpoints);
	assert.equal((await apply(defaults)).skipped, 1);

	// Simulate an edit after the server read the row but before it persisted the merged parameters.
	const update = providers.updateProviderByPatch.bind(providers);
	const edit = JSON.stringify({ openai: { headers: { 'X-Mode': 'another-edit' } } });
	t.mock.method(providers, 'updateProviderByPatch', async (...args: Parameters<typeof update>) => {
		await update(row.id, { custom_params: edit });
		return update(...args);
	}, { times: 1 });
	const conflict = await apply(['headers.openai.changed.x-mode']);
	assert.equal(conflict.updated, 0);
	assert.match(conflict.failed[0].message, /settings changed/i);
	assert.equal((await providers.getProviderRowById(row.id))?.custom_params, edit);
	assert.equal((await apply(fields.map(f => f.key))).updated, 1);
	assert.equal((await diff()).providers_with_diff, 0);
});

test('an empty cache and offline catalog degrade stored lists and block catalog-dependent operations', async (t) => {
	t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 403 }));
	const app = appWithRepos({
		providers: { listProviders: async () => [{ id: 'p1', name: 'Existing', kind: 'First', api_key: 'plaintext' }] } as unknown as GatewayRepositories['providers'],
		models: { listModelsWithRouteCounts: async () => [{ id: 'm1', tags: '[]' }] } as unknown as GatewayRepositories['models'],
		systemConfig: { getConfig: async () => 'USD' } as unknown as GatewayRepositories['systemConfig'],
	});
	const env = { CATALOG_BASE_URL: 'https://route-offline.example' };
	const providers = await app.request('/providers', {}, env);
	assert.equal(providers.status, 200);
	const provider = (await readData<AdminProviderRow[]>(providers))[0];
	assert.equal(provider.vendor_key, 'other');
	assert.equal(provider.icon_key, 'other');
	assert.equal(provider.catalog_links, undefined);
	assert.notEqual(provider.api_key, 'plaintext');
	const models = await app.request('/models', {}, env);
	assert.equal(models.status, 200);
	assert.equal((await readData<AdminModelRow[]>(models))[0].catalog_i18n, null);

	const operations = [
		['/providers/import/catalog', {}],
		['/models/import/catalog?vendor=openai', {}],
		['/mcp-servers/import/catalog', {}],
		['/providers/import', post({ ids: ['First'] })],
		['/providers/sync/apply', post({ items: [{ provider_id: 'p1', fields: ['endpoints.openai'] }] })],
		['/providers', post({ name: 'new', kind: 'First', api_key: 'test' })],
		['/models/import', post({ ids: ['m1'] })],
		['/models/sync/apply', post({ items: [{ model_id: 'm1', fields: ['display_name'] }] })],
	] as const;
	for (const [path, init] of operations) {
		const response = await app.request(path, init, env);
		assert.equal(response.status, 503, path);
		const error = await response.json() as { message: string };
		assert.match(error.message, /catalog service is unavailable/i);
	}
});

test('model import and preview use the configured rate for a missing currency branch', async (t) => {
	const usd = { tiers: [{ upto: null, input_price: 1, output_price: 2 }] };
	const cny = { tiers: [{ upto: null, input_price: 7, output_price: 14 }] };
	t.mock.method(globalThis, 'fetch', async () => Response.json({ items: [
		{ id: 'both', pricing: { usd, cny } },
		{ id: 'cny-only', pricing: { usd: null, cny } },
		{ id: 'usd-only', pricing: { usd, cny: null } },
	] }));
	let currency = 'USD';
	const inserted: Array<{ pricingProfile: string }> = [];
	const app = appWithRepos({
		models: {
			getModelDetailWithRouteCounts: async () => null,
			insertModel: async (row: typeof inserted[number]) => { inserted.push(row); },
			replaceModelTags: async () => {},
		} as unknown as GatewayRepositories['models'],
		systemConfig: { getConfig: async (key: string) => key === 'BILLING_CURRENCY' ? currency : '8' } as unknown as GatewayRepositories['systemConfig'],
	});
	const env = { CATALOG_BASE_URL: 'https://route-billing.example' };
	const body = post({ ids: ['both', 'cny-only', 'usd-only'] });
	const usdCatalog = await readData<AdminStaticModelPresetCatalogItem[]>(await app.request('/models/import/catalog', {}, env));
	assert.equal(usdCatalog.find((row) => row.id === 'cny-only')?.pricing_label, '$0.875 / $1.75 /M');
	const first = await app.request('/models/import', body, env);
	assert.equal(first.status, 200);
	assert.equal((await readData<AdminModelsImportOutput>(first)).created, 3);
	currency = 'CNY';
	const cnyCatalog = await readData<AdminStaticModelPresetCatalogItem[]>(await app.request('/models/import/catalog', {}, env));
	assert.equal(cnyCatalog.find((row) => row.id === 'usd-only')?.pricing_label, '¥8 / ¥16 /M');
	const second = await app.request('/models/import', body, env);
	assert.equal(second.status, 200);
	assert.equal((await readData<AdminModelsImportOutput>(second)).created, 3);
	assert.deepEqual(inserted.map((row) => JSON.parse(row.pricingProfile).tiers[0].input_price), [1, 0.875, 1, 7, 7, 8]);
});

test('catalog preview disables invalid profiles and import reports them per model', async (t) => {
	const upstream = [
		{ id: 'invalid-native', pricing: { cny: { tiers: [{ upto: null, input_price: 1, output_price: 0, cache_read_price: 'OVERFLOW' }] } } },
		{ id: 'invalid-source', pricing: { usd: { tiers: [{ upto: null, input_price: 1, output_price: 0, cache_read_price: 'OVERFLOW' }] } } },
		{ id: 'invalid-profile', pricing: { cny: { tiers: [{ upto: null, input_price: 1 }] }, usd: { tiers: [{ upto: null, input_price: 1, output_price: 0 }] } } },
		{ id: 'valid', pricing: { usd: { tiers: [{ upto: null, input_price: 1, output_price: 0, cache_read_price: null, cache_write_price: 0 }] } } },
	];
	t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify(upstream).replaceAll('"OVERFLOW"', '1e309')));
	const inserted: Array<{ pricingProfile: string }> = [];
	const app = appWithRepos({
		models: {
			getModelDetailWithRouteCounts: async () => null,
			insertModel: async (row: typeof inserted[number]) => { inserted.push(row); },
			replaceModelTags: async () => {},
		} as unknown as GatewayRepositories['models'],
		systemConfig: { getConfig: async (key: string) => key === 'BILLING_CURRENCY' ? 'CNY' : '8' } as unknown as GatewayRepositories['systemConfig'],
	});
	const env = { CATALOG_BASE_URL: 'https://route-invalid-pricing.example' };
	const preview = await readData<AdminStaticModelPresetCatalogItem[]>(
		await app.request('/models/import/catalog', {}, env)
	);
	assert.deepEqual(preview.map(({ id, pricing_available }) => [id, pricing_available]), [
		['invalid-native', false], ['invalid-source', false], ['invalid-profile', false], ['valid', true],
	]);
	const out = await readData<AdminModelsImportOutput>(
		await app.request('/models/import', post({ ids: upstream.map(({ id }) => id) }), env)
	);
	assert.equal(out.created, 1);
	assert.deepEqual(out.failed.map(({ id }) => id), ['invalid-native', 'invalid-source', 'invalid-profile']);
	assert.match(out.failed[0].message, /invalid pricing for CNY/);
	assert.match(out.failed[1].message, /invalid pricing for CNY/);
	assert.match(out.failed[2].message, /unsupported shape/);
	assert.equal(inserted.length, 1);
	assert.deepEqual(JSON.parse(inserted[0].pricingProfile).tiers[0], {
		upto: null, input_price: 8, output_price: 0, cache_read_price: null, cache_write_price: 0,
	});
});

test('remote catalog JSON imports and syncs at a configured rate of 6.53', async (t) => {
	const profile = (inputPrice: number) => ({
		tiers: [{ upto: null, input_price: inputPrice, output_price: 0, cache_read_price: null, cache_write_price: 0 }],
	});
	const overflow = {
		tiers: [{ ...profile(1).tiers[0], cache_read_price: 'OVERFLOW' }],
	};
	const items = [
		{ id: 'template-usd-only', pricing: { usd: profile(0.25), cny: null } },
		{ id: 'template-cny-only', pricing: { usd: null, cny: profile(1.5) } },
		{ id: 'template-both', pricing: { usd: profile(0.25), cny: profile(3) } },
		{ id: 'template-invalid-native', pricing: { usd: profile(1), cny: overflow } },
		{ id: 'template-invalid-source', pricing: { usd: overflow, cny: null } },
	];
	const catalogJson = JSON.stringify({
		schema_version: 2, catalog: 'models', source_path: 'catalog/models', count: items.length, items,
	})
		.replaceAll('"OVERFLOW"', '1e309');
	const env = { CATALOG_BASE_URL: 'https://null-template-catalog.example' };
	const fetch = globalThis.fetch;
	t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
		if (String(input) === `${env.CATALOG_BASE_URL}/api/catalog/models`) {
			return new Response(catalogJson, { headers: { 'content-type': 'application/json', etag: '"catalog-v2"' } });
		}
		return fetch(input, init);
	});

	const runtime = new Miniflare(convertV4MiniflareOptions({
		modules: true,
		script: 'export default { fetch() { return new Response(); } }',
		compatibilityDate: '2025-11-25',
		d1Databases: { DB: 'catalog-null-template-test' },
	}));
	t.after(() => runtime.dispose());
	const db = await runtime.getD1Database('DB');
	// Set up the model schema used by these routes without replaying early provider migrations.
	for (const file of [
		'0001_baseline.sql',
		'0003_model_modalities_released.sql',
		'0031_catalog_notes.sql',
	]) {
		const sql = await readFile(new URL(`../../../../core/migrations-d1/${file}`, import.meta.url), 'utf8');
		const statements = sql.replace(/^--.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')
			.split(';').map((statement) => statement.trim()).filter(Boolean);
		await db.batch(statements.map((statement) => db.prepare(statement)));
	}
	await db.prepare('ALTER TABLE models ADD COLUMN route_policy TEXT').run();
	const { repositories: repos } = createD1StorageContext(db as unknown as Parameters<typeof createD1StorageContext>[0]);
	const app = appWithRepos(repos);
	await repos.systemConfig.upsertSystemConfigValue('BILLING_CURRENCY', 'CNY');
	await repos.systemConfig.upsertSystemConfigValue('USD_TO_CNY_RATE', '6.53');

	const idList = items.map(({ id }) => id);
	const [usdOnly, cnyOnly, both, invalidNative, invalidSource] = idList;
	const request = (path: string, init?: RequestInit) => app.request(path, init, env);
	const readProfile = (id: string) => db.prepare('SELECT pricing_profile FROM models WHERE id = ?')
		.bind(id).first<{ pricing_profile: string | null }>();
	const clearPrice = async (id: string) => {
		const response = await request(`/models/${id}`, { ...post({ pricing_profile: null }), method: 'PATCH' });
		await readData(response);
		assert.deepEqual(await readProfile(id), { pricing_profile: null });
	};
	const syncPricing = async (...ids: string[]) => readData<ModelSyncApplyOutput>(await request(
		'/models/sync/apply', post({ items: ids.map((model_id) => ({ model_id, fields: ['pricing_profile'] })) })
	));

	const preview = await readData<AdminStaticModelPresetCatalogItem[]>(await request('/models/import/catalog'));
	assert.deepEqual(preview.map(({ pricing_available }) => pricing_available), [true, true, true, false, false]);
	assert.deepEqual(preview.slice(0, 3).map(({ pricing_label }) => pricing_label), [
		'¥1.6325 / ¥0 /M', '¥1.5 / ¥0 /M', '¥3 / ¥0 /M',
	]);
	const imported = await readData<AdminModelsImportOutput>(await request('/models/import', post({ ids: idList })));
	assert.equal(imported.created, 3);
	assert.deepEqual(imported.failed.map(({ id }) => id), [invalidNative, invalidSource]);
	for (const [id, price] of [[usdOnly, 1.6325], [cnyOnly, 1.5], [both, 3]] as const) {
		assert.deepEqual(await readProfile(id), { pricing_profile: JSON.stringify(profile(price)) });
	}
	for (const id of [invalidNative, invalidSource]) {
		assert.equal(await readProfile(id), null);
		await db.prepare('INSERT INTO models (id, pricing_profile) VALUES (?, NULL)').bind(id).run();
	}
	await clearPrice(usdOnly);
	await clearPrice(cnyOnly);

	const report = await readData<ModelSyncReport>(await request('/models/sync/diff'));
	const entries = new Map(report.groups.flatMap(({ models }) => models).map((model) => [model.model_id, model]));
	for (const [id, expected] of [[usdOnly, '1.6325'], [cnyOnly, '1.5']] as const) {
		const pricing = entries.get(id)?.fields.find(({ key }) => key === 'pricing_profile');
		assert.ok(pricing?.key === 'pricing_profile');
		assert.equal(pricing?.status, 'added');
		assert.equal(pricing.default_apply, false);
		assert.deepEqual(pricing.rows.find(({ path }) => path === 'tiers[0].input_price'), {
			path: 'tiers[0].input_price', status: 'added', current: null, official: expected,
		});
	}
	for (const id of [invalidNative, invalidSource]) assert.match(entries.get(id)?.pricing_error ?? '', /invalid pricing/);
	const synced = await syncPricing(usdOnly, invalidNative, invalidSource);
	assert.equal(synced.updated, 1);
	assert.equal(synced.skipped, 0);
	assert.deepEqual(synced.failed.map(({ model_id }) => model_id), [invalidNative, invalidSource]);
	assert.deepEqual(await readProfile(usdOnly), { pricing_profile: JSON.stringify(profile(1.6325)) });
	for (const id of [cnyOnly, invalidNative, invalidSource]) {
		assert.deepEqual(await readProfile(id), { pricing_profile: null });
	}
	assert.deepEqual(await syncPricing(usdOnly), { updated: 0, skipped: 1, failed: [] });

	await repos.systemConfig.upsertSystemConfigValue('BILLING_CURRENCY', 'USD');
	assert.deepEqual(await syncPricing(cnyOnly), { updated: 1, skipped: 0, failed: [] });
	assert.deepEqual(await readProfile(cnyOnly), { pricing_profile: JSON.stringify(profile(0.2297090352)) });

	await repos.systemConfig.upsertSystemConfigValue('BILLING_CURRENCY', 'CNY');
	await repos.systemConfig.upsertSystemConfigValue('USD_TO_CNY_RATE', '1e-12');
	const failedConversion = await syncPricing(usdOnly);
	assert.equal(failedConversion.updated, 0);
	assert.equal(failedConversion.skipped, 0);
	assert.equal(failedConversion.failed[0]?.model_id, usdOnly);
	assert.match(failedConversion.failed[0].message, /currency conversion/);
	assert.deepEqual(await readProfile(usdOnly), { pricing_profile: JSON.stringify(profile(1.6325)) });
});

test('each model vendor query fetches a fresh result from its upstream endpoint', async (t) => {
	let revision = 0;
	const upstream = t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
		const vendor = url.pathname.split('/').at(-1)!;
		assert.equal(init.cache, 'no-store');
		assert.equal(new Headers(init.headers).has('if-none-match'), false);
		return Response.json({ catalog: 'models', count: 1, items: [
			{
				id: `${vendor}-model-${++revision}`,
				vendor,
				pricing: { cny: { tiers: [{ upto: null, input_price: 1, output_price: 2 }] } },
			},
		] }, { headers: { etag: '"vendor-catalog"' } });
	});
	const app = appWithRepos({
		systemConfig: { getConfig: async () => 'CNY' } as unknown as GatewayRepositories['systemConfig'],
	});
	const env = { CATALOG_BASE_URL: 'https://vendor-live.example' };
	for (const [index, vendor] of ['openai', 'aliyun', 'openai'].entries()) {
		const response = await app.request(`/models/import/catalog?vendor=${vendor}`, {}, env);
		assert.equal(response.status, 200);
		assert.equal(response.headers.get('cache-control'), 'no-store');
		const data = await readData<AdminStaticModelPresetCatalogItem[]>(response);
		assert.deepEqual(data.map((row) => [row.id, row.vendor, row.pricing_available]), [[`${vendor}-model-${index + 1}`, vendor, true]]);
	}
	assert.deepEqual(upstream.mock.calls.map(({ arguments: [url] }) => new URL(String(url)).pathname), [
		'/api/catalog/models-by-vendor/openai', '/api/catalog/models-by-vendor/aliyun', '/api/catalog/models-by-vendor/openai',
	]);
	assert.equal((await app.request('/models/import/catalog?vendor=OpenAI', {}, env)).status, 400);
	assert.equal(upstream.mock.callCount(), 3);
});

test('model vendor catalog falls back to matching rows in the cached full remote catalog', async (t) => {
	const upstream = t.mock.method(globalThis, 'fetch', async (url: URL) => {
		switch (url.pathname) {
			case '/api/catalog/models-by-vendor/openai':
				return new Response(null, { status: 404 });
			case '/api/catalog/models-by-vendor/aliyun':
				return Response.json([{ id: 'wrong', vendor: 'openai', pricing: { usd: {} } }]);
			default:
				return Response.json({ items: ['openai', 'aliyun'].map((vendor) => ({ id: vendor, vendor, pricing: { usd: {} } })) });
		}
	});
	const app = appWithRepos({
		systemConfig: { getConfig: async () => 'USD' } as unknown as GatewayRepositories['systemConfig'],
	});
	const env = { CATALOG_BASE_URL: 'https://vendor-fallback.example' };
	for (const vendor of ['openai', 'aliyun', 'openai']) {
		const response = await app.request(`/models/import/catalog?vendor=${vendor}`, {}, env);
		assert.equal(response.status, 200);
		assert.deepEqual((await readData<AdminStaticModelPresetCatalogItem[]>(response)).map((row) => row.id), [vendor]);
	}
	assert.deepEqual(upstream.mock.calls.map(({ arguments: [url] }) => new URL(String(url)).pathname), [
		'/api/catalog/models-by-vendor/openai', '/api/catalog/models', '/api/catalog/models-by-vendor/aliyun',
		'/api/catalog/models-by-vendor/openai',
	]);
});

test('mcp-servers import catalog returns validated remote presets', async (t) => {
	const upstream = t.mock.method(globalThis, 'fetch', async (url: URL) => {
		assert.equal(url.pathname, '/api/catalog/mcp-servers');
		return Response.json({
			schema_version: 2,
			catalog: 'mcp-servers',
			count: TEST_MCP_SERVER_PRESETS.length,
			items: TEST_MCP_SERVER_PRESETS,
		});
	});
	const app = appWithRepos({});
	const env = { CATALOG_BASE_URL: 'https://mcp-route.example' };
	const response = await app.request('/mcp-servers/import/catalog', {}, env);
	assert.equal(response.status, 200);
	const body = await response.json() as { success: boolean; data: StaticMcpServerPresetRow[]; count: number };
	assert.equal(body.success, true);
	assert.equal(body.count, TEST_MCP_SERVER_PRESETS.length);
	assert.deepEqual(body.data, TEST_MCP_SERVER_PRESETS);
	assert.equal(upstream.mock.callCount(), 1);
});
