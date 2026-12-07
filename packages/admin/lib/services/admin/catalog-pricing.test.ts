import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { GatewayRepositories } from '@octafuse/core';
import { USD_TO_CNY_RATE_KEY } from '@octafuse/core/lib/billing-currency';
import {
	pickPresetPricingRawForBillingCurrency,
	resolvePresetPricingForBillingCurrency,
} from '@/lib/model-preset';
import { updateAdminSystemConfigService } from './dashboard-service';
import { AdminServiceError } from './errors';
import { readModelCatalogPricingConfig } from './models-service';

test('the config service validates and persists the catalog exchange rate', async () => {
	const values = new Map<string, string>();
	const repos = { systemConfig: {
		getConfig: async (key: string) => values.get(key) ?? null,
		upsertSystemConfigValue: async (key: string, value: string) => { values.set(key, value); },
	} };
	const key = USD_TO_CNY_RATE_KEY;
	await updateAdminSystemConfigService(repos, { key, value: ' 7.25 ' });
	assert.equal(values.get(key), '7.25');
	for (const value of ['', '0', '-1', '100', 'Infinity', 'invalid']) {
		await assert.rejects(
			() => updateAdminSystemConfigService(repos, { key, value }),
			(error) => error instanceof AdminServiceError && error.status === 400,
		);
	}
	assert.equal(values.get(key), '7.25');
});

test('catalog conversion scales only monetary fields and keeps the source reusable', () => {
	const usd = {
		tiers: [{
			upto: 32000, input_price: '1', output_price: 0, cache_read_price: 0.125, cache_write_price: null,
			image_input_price: 2, image_input_cache_price: 3, image_output_price: 4,
		}],
		schedule: [{ start: '09:00', end: '12:00', factor: 2, weekdays: [1, 2] }],
	};
	const preset = { id: 'token-model', pricing: { usd, cny: null } };
	assert.deepEqual(pickPresetPricingRawForBillingCurrency(preset, 'CNY', 8), {
		tiers: [{
			upto: 32000, input_price: 8, output_price: 0, cache_read_price: 1, cache_write_price: null,
			image_input_price: 16, image_input_cache_price: 24, image_output_price: 32,
		}],
		schedule: usd.schedule,
	});
	assert.equal(usd.tiers[0].input_price, '1');
	assert.strictEqual(pickPresetPricingRawForBillingCurrency(preset, 'USD', 8), usd);
});

test('catalog conversion scales image and audio prices with the same rate', () => {
	const cny = {
		image_billing_mode: 'per_image',
		image: {
			default: 8, by_quality: { high: '16' }, by_size: { large: 32 }, by_quality_size: { 'high:large': 64 },
			input: { default: 4, by_quality: { high: 8 }, by_size: { large: 16 }, by_quality_size: { 'high:large': 32 } },
			uncertain_result_policy: 'requested',
		},
	};
	assert.deepEqual(pickPresetPricingRawForBillingCurrency({ id: 'image', pricing: { cny, usd: null } }, 'USD', 8), {
		image_billing_mode: 'per_image',
		image: {
			default: 1, by_quality: { high: 2 }, by_size: { large: 4 }, by_quality_size: { 'high:large': 8 },
			input: { default: 0.5, by_quality: { high: 1 }, by_size: { large: 2 }, by_quality_size: { 'high:large': 4 } },
			uncertain_result_policy: 'requested',
		},
	});
	for (const [mode, priceField, minimumField] of [
		['per_second', 'price_per_second', 'minimum_seconds'],
		['per_character', 'price_per_character', 'minimum_characters'],
	]) {
		const usd = { audio_billing_mode: mode, audio: { [priceField]: 0.0001, [minimumField]: 2 } };
		assert.deepEqual(pickPresetPricingRawForBillingCurrency({ id: 'audio', pricing: { usd } }, 'CNY'), {
			audio_billing_mode: mode, audio: { [priceField]: 0.0007, [minimumField]: 2 },
		});
	}
});

test('unsafe converted prices are unavailable', () => {
	const branch = { tiers: [{ upto: null, input_price: 1, output_price: 2 }] };
	assert.equal(pickPresetPricingRawForBillingCurrency({ id: 'both-missing', pricing: {} }, 'CNY'), null);
	assert.equal(pickPresetPricingRawForBillingCurrency({ id: 'usd-only', pricing: { usd: branch } }, 'CNY', 1e-12), null);
	assert.equal(pickPresetPricingRawForBillingCurrency({ id: 'cny-only', pricing: { cny: branch } }, 'USD', Number.MIN_VALUE), null);
});

test('conversion rejects overflow and accepts finite prices even when scaling for rounding would overflow', () => {
	const usd = { tiers: [{ upto: null, input_price: 1e300, output_price: 0, cache_read_price: null }] };
	const preset = { id: 'large-price', pricing: { usd } };
	assert.deepEqual(pickPresetPricingRawForBillingCurrency(preset, 'CNY', 2), {
		tiers: [{ upto: null, input_price: 2e300, output_price: 0, cache_read_price: null }],
	});
	usd.tiers[0].input_price = Number.MAX_VALUE;
	assert.equal(pickPresetPricingRawForBillingCurrency(preset, 'CNY', 2), null);
});

test('resolvePresetPricingForBillingCurrency reports conversion status and tolerates missing pricing', () => {
	const usd = { tiers: [{ upto: null, input_price: 2, output_price: 4 }] };
	const preset = { id: 'usd-only', pricing: { usd, cny: null } };
	assert.equal(resolvePresetPricingForBillingCurrency(preset, 'USD', 7).converted, false);
	assert.equal(resolvePresetPricingForBillingCurrency(preset, 'CNY', 7).converted, true);
	assert.deepEqual(
		resolvePresetPricingForBillingCurrency({ id: 'no-pricing' } as unknown as Parameters<typeof resolvePresetPricingForBillingCurrency>[0], 'CNY', 7),
		{ pricing: null, converted: false },
	);
});

test('readModelCatalogPricingConfig warns only on invalid stored rates, not unset default', async (t) => {
	const warn = t.mock.method(console, 'warn', () => {});
	const makeRepos = (rawRate: string | null) =>
		({
			systemConfig: {
				getConfig: async (key: string) => (key === USD_TO_CNY_RATE_KEY ? rawRate : 'CNY'),
			},
		}) as unknown as GatewayRepositories;

	assert.deepEqual(await readModelCatalogPricingConfig(makeRepos(null)), { billing: 'CNY', rate: 7 });
	assert.deepEqual(await readModelCatalogPricingConfig(makeRepos('   ')), { billing: 'CNY', rate: 7 });
	assert.equal(warn.mock.calls.length, 0);

	assert.deepEqual(await readModelCatalogPricingConfig(makeRepos('invalid')), { billing: 'CNY', rate: 7 });
	assert.equal(warn.mock.calls.length, 1);
});
