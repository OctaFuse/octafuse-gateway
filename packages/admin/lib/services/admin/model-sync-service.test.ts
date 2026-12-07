import assert from 'node:assert/strict';
import { after, before, describe, it, mock } from 'node:test';
import type { GatewayRepositories } from '@octafuse/core';
import { applyModelSyncService, getModelSyncReportService } from './model-sync-service';

type Row = Record<string, unknown> & { id: string };

function fakeRepos(rows: Row[], config: Record<string, string> = { BILLING_CURRENCY: 'USD' }) {
	const patches: Array<{ id: string; patch: Record<string, unknown> }> = [];
	const tagWrites: string[] = [];
	const repos = {
		systemConfig: { getConfig: async (key: string) => config[key] ?? null },
		models: {
			listModelsWithRouteCounts: async () => rows,
			getModelDetailWithRouteCounts: async (id: string) => rows.find((r) => r.id === id) ?? null,
			updateModelByPatch: async (id: string, patch: Record<string, unknown>) => {
				patches.push({ id, patch });
				Object.assign(rows.find((row) => row.id === id)!, patch);
				return 1;
			},
			replaceModelTags: async (id: string) => {
				tagWrites.push(id);
			},
		},
		modelRouting: { getModelById: async () => null },
		routes: { listModelRoutesWithJoins: async () => [] },
	} as unknown as GatewayRepositories;
	return { repos, patches, tagWrites };
}

describe('model sync service', () => {
	const id = 'sync-test-model';
	const preset = {
		id, vendor: 'openai', display_name: 'Test Model', context_window: 8192,
		pricing: { usd: { tiers: [{ upto: null, input_price: 1, output_price: 2 }] }, cny: null },
	};
	const invalidPriceId = 'invalid-price-model';
	const invalidShapeId = 'invalid-price-shape-model';
	before(() => {
		mock.method(globalThis, 'fetch', async (url: URL) => {
			assert.equal(url.href, 'https://octafuse.dev/api/catalog/models');
			const catalog = [
				preset,
				{
					...preset, id: invalidPriceId,
					pricing: { usd: { tiers: [{ upto: null, input_price: 1, output_price: 2, cache_read_price: 'OVERFLOW' }] } },
				},
				{ ...preset, id: invalidShapeId, pricing: { usd: { tiers: [] } } },
			];
			return new Response(JSON.stringify(catalog).replace('"OVERFLOW"', '1e309'));
		});
	});

	after(() => mock.restoreAll());

	it('reports a stale imported model and ignores user-made models', async () => {
		const { repos } = fakeRepos([
			{
				id,
				display_name: 'Old Name',
				vendor: preset.vendor,
				context_window: 1,
				routes_count: 2,
				active_routes_count: 1,
			},
			{ id: 'custom-model-not-in-catalog', display_name: 'Mine', routes_count: 0, active_routes_count: 0 },
		]);
		const report = await getModelSyncReportService(repos);
		assert.equal(report.models_with_diff, 1);
		const entry = report.groups.flatMap((g) => g.models).find((m) => m.model_id === id);
		assert.ok(entry);
		assert.equal(entry.routes_count, 2);
		const keys = entry.fields.map((f) => f.key);
		assert.ok(keys.includes('display_name'));
		assert.ok(keys.includes('context_window'));
	});

	it('apply writes only the selected fields and never touches tags', async () => {
		const { repos, patches, tagWrites } = fakeRepos([
			{ id, display_name: 'Old Name', vendor: preset.vendor, context_window: 1, routes_count: 0, active_routes_count: 0 },
		]);
		const out = await applyModelSyncService(repos, { items: [{ model_id: id, fields: ['display_name'] }] });
		assert.deepEqual(out, { updated: 1, skipped: 0, failed: [] });
		assert.equal(patches.length, 1);
		assert.deepEqual(Object.keys(patches[0].patch), ['display_name']);
		assert.equal(patches[0].patch.display_name, preset.display_name);
		assert.deepEqual(tagWrites, []);
	});

	it('apply skips fields that no longer differ and rejects empty bodies', async () => {
		const { repos, patches } = fakeRepos([
			{ id, display_name: preset.display_name, vendor: preset.vendor, context_window: preset.context_window },
		]);
		const out = await applyModelSyncService(repos, {
			items: [{ model_id: id, fields: ['display_name', 'context_window'] }],
		});
		assert.equal(out.updated, 0);
		assert.equal(out.skipped, 1);
		assert.equal(patches.length, 0);
		await assert.rejects(() => applyModelSyncService(repos, { items: [] }));
	});

	it('unknown model ids are reported as failed', async () => {
		const { repos } = fakeRepos([]);
		const out = await applyModelSyncService(repos, { items: [{ model_id: 'nope', fields: ['display_name'] }] });
		assert.equal(out.failed.length, 1);
	});

	it('reports and applies the converted price, then skips reapplying it', async () => {
		const { repos, patches } = fakeRepos([{
			id, display_name: preset.display_name, vendor: preset.vendor, context_window: preset.context_window,
			pricing_profile: JSON.stringify({ tiers: [{ upto: null, input_price: 7, output_price: 14 }] }),
		}], { BILLING_CURRENCY: 'CNY', USD_TO_CNY_RATE: '7.25' });
		const report = await getModelSyncReportService(repos);
		const price = report.groups[0]?.models[0]?.fields.find((field) => field.key === 'pricing_profile');
		assert.deepEqual(price?.rows.map(({ path, current, official }) => [path, current, official]), [
			['tiers[0].input_price', '7', '7.25'], ['tiers[0].output_price', '14', '14.5'],
		]);
		assert.equal(price?.default_apply, false);
		const body = { items: [{ model_id: id, fields: ['pricing_profile'] }] };
		assert.deepEqual(await applyModelSyncService(repos, body), { updated: 1, skipped: 0, failed: [] });
		assert.deepEqual(JSON.parse(patches[0].patch.pricing_profile as string), {
			tiers: [{ upto: null, input_price: 7.25, output_price: 14.5 }],
		});
		assert.deepEqual(await applyModelSyncService(repos, body), { updated: 0, skipped: 1, failed: [] });
	});

	for (const [currency, price] of [['USD', 1], ['CNY', 8]] as const) {
		it(`shows and applies new pricing for a stored null profile in ${currency}`, async () => {
			const row = {
				id, display_name: preset.display_name, vendor: preset.vendor, context_window: preset.context_window,
				pricing_profile: null,
			};
			const { repos, patches } = fakeRepos([row], { BILLING_CURRENCY: currency, USD_TO_CNY_RATE: '8' });
			const report = await getModelSyncReportService(repos);
			const field = report.groups[0]?.models[0]?.fields.find((entry) => entry.key === 'pricing_profile');
			assert.equal(field?.status, 'added');
			assert.equal(field.default_apply, false);
			assert.ok(field.rows.every(({ current, status }) => current === null && status === 'added'));
			assert.equal(field.rows.find(({ path }) => path === 'tiers[0].input_price')?.official, String(price));
			assert.equal(row.pricing_profile, null);
			const body = { items: [{ model_id: id, fields: ['pricing_profile'] }] };
			assert.deepEqual(await applyModelSyncService(repos, body), { updated: 1, skipped: 0, failed: [] });
			assert.deepEqual(JSON.parse(patches[0].patch.pricing_profile as string), {
				tiers: [{ upto: null, input_price: price, output_price: 2 * price }],
			});
			assert.deepEqual(await applyModelSyncService(repos, body), { updated: 0, skipped: 1, failed: [] });
		});
	}

	it('fails invalid pricing per model and leaves its selected fields intact', async () => {
		const price = JSON.stringify(preset.pricing.usd);
		const badNumber = { id: invalidPriceId, display_name: 'Old name', pricing_profile: price };
		const badShape = { id: invalidShapeId, display_name: 'Old name', pricing_profile: null };
		const { repos, patches } = fakeRepos([badNumber, badShape, { id, pricing_profile: null }], {
			BILLING_CURRENCY: 'USD', USD_TO_CNY_RATE: '7',
		});
		const result = await applyModelSyncService(repos, { items: [
			{ model_id: invalidPriceId, fields: ['display_name', 'pricing_profile'] },
			{ model_id: invalidShapeId, fields: ['pricing_profile'] },
			{ model_id: id, fields: ['pricing_profile'] },
		] });
		assert.equal(result.updated, 1);
		assert.equal(result.skipped, 0);
		assert.deepEqual(result.failed.map(({ model_id }) => model_id), [invalidPriceId, invalidShapeId]);
		assert.match(result.failed[0].message, /invalid pricing for USD/);
		assert.match(result.failed[1].message, /pricing_profile/);
		assert.equal(badNumber.pricing_profile, price);
		assert.equal(badNumber.display_name, 'Old name');
		assert.equal(badShape.pricing_profile, null);
		assert.deepEqual(patches.map(({ id }) => id), [id]);
		assert.deepEqual(await applyModelSyncService(repos, {
			items: [{ model_id: invalidPriceId, fields: ['display_name'] }],
		}), { updated: 1, skipped: 0, failed: [] });
		assert.equal(badNumber.pricing_profile, price);
	});

	it('reports unusable catalog pricing even when there are no differences to apply', async () => {
		const { repos, patches } = fakeRepos([{
			id: invalidPriceId, display_name: preset.display_name, vendor: preset.vendor,
			context_window: preset.context_window, pricing_profile: null,
		}], { BILLING_CURRENCY: 'USD', USD_TO_CNY_RATE: '7' });
		const report = await getModelSyncReportService(repos);
		assert.equal(report.models_with_diff, 0);
		const entry = report.groups[0]?.models[0];
		assert.equal(entry?.model_id, invalidPriceId);
		assert.match(entry.pricing_error ?? '', /invalid pricing for USD/);
		assert.deepEqual(entry.fields, []);
		assert.deepEqual(patches, []);
	});

	it('reports failure when the rate changes after preview and conversion can no longer produce a price', async () => {
		const row = { id, pricing_profile: null };
		const config = { BILLING_CURRENCY: 'CNY', USD_TO_CNY_RATE: '8' };
		const { repos, patches } = fakeRepos([row], config);
		const report = await getModelSyncReportService(repos);
		assert.ok(report.groups[0]?.models[0]?.fields.some((field) => field.key === 'pricing_profile'));
		config.USD_TO_CNY_RATE = '1e-12';
		const out = await applyModelSyncService(repos, { items: [{ model_id: id, fields: ['pricing_profile'] }] });
		assert.equal(out.updated, 0);
		assert.equal(out.skipped, 0);
		assert.equal(out.failed[0]?.model_id, id);
		assert.match(out.failed[0].message, /currency conversion/);
		assert.equal(row.pricing_profile, null);
		assert.deepEqual(patches, []);
	});
});
