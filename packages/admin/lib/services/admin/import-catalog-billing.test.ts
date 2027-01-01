import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { resolveModelKind, validateModelKindConsistency } from '@octafuse/core/db/model-kind';
import { pickPresetPricingRawForBillingCurrency } from '@/lib/model-preset';
import { TEST_MODEL_PRESETS } from '@/lib/catalog/test-catalog-fixtures';
import { listStaticModelPresetCatalogForAdmin } from './models-service';
import { coerceModelPricingProfileInput } from './pricing-input';

describe('import catalog pricing preview and kind derivation', () => {
	it('selects native USD/CNY branches when present and preserves tier counts', () => {
		const usd = listStaticModelPresetCatalogForAdmin(TEST_MODEL_PRESETS, 'USD');
		const cny = listStaticModelPresetCatalogForAdmin(TEST_MODEL_PRESETS, 'CNY');

		const dualUsd = usd.find((r) => r.id === 'test-llm-dual');
		const dualCny = cny.find((r) => r.id === 'test-llm-dual');
		assert.ok(dualUsd && dualCny);
		assert.equal(dualUsd.pricing_available, true);
		assert.equal(dualUsd.pricing_converted, false);
		assert.equal(dualUsd.tier_count, 2);
		assert.equal(dualUsd.pricing_label, '$2 / $8 /M');
		assert.equal(dualCny.pricing_available, true);
		assert.equal(dualCny.pricing_converted, false);
		assert.equal(dualCny.tier_count, 2);
		assert.equal(dualCny.pricing_label, '¥12 / ¥48 /M');
	});

	it('converts missing currency branches with the configured rate and flags pricing_converted', () => {
		const usd = listStaticModelPresetCatalogForAdmin(TEST_MODEL_PRESETS, 'USD', 7);
		const cny = listStaticModelPresetCatalogForAdmin(TEST_MODEL_PRESETS, 'CNY', 7);

		const cnyOnlyInUsd = usd.find((r) => r.id === 'test-llm-cny-only');
		const cnyOnlyInCny = cny.find((r) => r.id === 'test-llm-cny-only');
		assert.ok(cnyOnlyInUsd && cnyOnlyInCny);
		assert.equal(cnyOnlyInUsd.pricing_available, true);
		assert.equal(cnyOnlyInUsd.pricing_converted, true);
		assert.equal(cnyOnlyInUsd.pricing_label, '$0.8571 / $4.2857 /M');
		assert.match(cnyOnlyInUsd.pricing_preview ?? '', /0\.8571428571/);
		assert.equal(cnyOnlyInCny.pricing_converted, false);
		assert.equal(cnyOnlyInCny.pricing_label, '¥6 / ¥30 /M');

		const usdOnlyInCny = cny.find((r) => r.id === 'test-llm-usd-only-scheduled');
		assert.ok(usdOnlyInCny);
		assert.equal(usdOnlyInCny.pricing_available, true);
		assert.equal(usdOnlyInCny.pricing_converted, true);
		assert.equal(usdOnlyInCny.pricing_label, '¥3.5 / ¥14 /M');
	});

	it('preserves catalog schedule windows on converted and native profiles', () => {
		const preset = TEST_MODEL_PRESETS.find((p) => p.id === 'test-llm-usd-only-scheduled')!;
		const cnyRaw = pickPresetPricingRawForBillingCurrency(preset, 'CNY', 8);
		const coerced = coerceModelPricingProfileInput(cnyRaw);
		assert.ok(coerced);
		const parsed = JSON.parse(coerced);
		assert.equal(parsed.tiers[0].input_price, 4);
		assert.equal(parsed.tiers[0].output_price, 16);
		assert.deepEqual(parsed.schedule, [{ start: '09:00', end: '12:00', factor: 2, days: [1, 2, 3, 4, 5] }]);
	});

	it('derives llm, image, asr, tts, and embedding kinds and previews consistently', () => {
		const rows = listStaticModelPresetCatalogForAdmin(TEST_MODEL_PRESETS, 'USD', 7);
		const byId = new Map(rows.map((r) => [r.id, r]));

		assert.equal(byId.get('test-llm-dual')?.kind, 'llm');
		assert.deepEqual(byId.get('test-llm-dual')?.input_modalities, ['image', 'text']);
		assert.deepEqual(byId.get('test-llm-dual')?.output_modalities, ['text']);
		assert.equal(byId.get('test-omni-llm')?.kind, 'llm');
		assert.deepEqual(byId.get('test-omni-llm')?.output_modalities, ['audio', 'text']);
		assert.equal(byId.get('test-image-token')?.kind, 'image');
		assert.equal(byId.get('test-image-token')?.pricing_label, '$5 / $8 / $30 /M');
		assert.equal(byId.get('test-image-per-image')?.kind, 'image');
		assert.equal(byId.get('test-image-per-image')?.pricing_converted, true);
		assert.equal(byId.get('test-image-per-image')?.pricing_label, '$0.0286 $/image');
		assert.equal(byId.get('test-asr-per-second')?.kind, 'asr');
		assert.equal(byId.get('test-asr-per-second')?.pricing_label, '$0.0001 $/s');
		assert.equal(byId.get('test-asr-token')?.kind, 'asr');
		assert.equal(byId.get('test-tts-per-character')?.kind, 'tts');
		assert.equal(byId.get('test-tts-per-character')?.pricing_converted, true);
		assert.equal(byId.get('test-embedding')?.kind, 'embedding');
		assert.equal(byId.get('test-embedding')?.pricing_label, '$0.13 / $0 /M');

		for (const billing of ['USD', 'CNY'] as const) {
			for (const preset of TEST_MODEL_PRESETS) {
				const raw = pickPresetPricingRawForBillingCurrency(preset, billing, 7);
				const pricingJson = coerceModelPricingProfileInput(raw);
				assert.ok(pricingJson, `${preset.id} (${billing})`);
				assert.equal(
					validateModelKindConsistency({
						input_modalities: preset.modalities?.input ?? null,
						output_modalities: preset.modalities?.output ?? null,
						pricing_profile: pricingJson,
					}),
					null,
					`${preset.id} (${billing})`
				);
				assert.equal(
					byId.get(preset.id)?.kind,
					resolveModelKind({
						input_modalities: preset.modalities?.input ?? null,
						output_modalities: preset.modalities?.output ?? null,
						pricing_profile: pricingJson,
					}),
					preset.id
				);
			}
		}
	});
});
