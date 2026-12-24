/**
 * Cross-repository contract check between `octafuse-website/catalog/` and Gateway parsers.
 *
 * Run via `npm run check:website-catalog` (uses sibling `../octafuse-website` by default,
 * or `OCTAFUSE_WEBSITE_ROOT`). Kept outside `packages/admin` unit tests so Gateway builds
 * and unit tests remain 100% self-contained.
 */
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ADAPTER_REGISTRY, getAdapterByOptionKey, matchAdapterUpstreamModel } from '../../packages/core/src/adapters/registry';
import { resolveModelKind, validateModelKindConsistency } from '../../packages/core/src/db/model-kind';
import { listProviderQuotaKinds } from '../../packages/core/src/provider-quota';
import { parseAndNormalizeProviderCustomParams } from '../../packages/core/src/provider-custom-params';
import { DEFAULT_USD_TO_CNY_RATE } from '../../packages/core/src/lib/billing-currency';
import { resolveModelLifecycle } from '../../packages/admin/lib/model-lifecycle';
import type { StaticModelPresetRow } from '../../packages/admin/lib/model-preset';
import { diffModelAgainstPreset } from '../../packages/admin/lib/model-sync-diff';
import { createProviderCatalog } from '../../packages/admin/lib/provider-catalog';
import { parseProviderCatalogRow, type StaticProviderModelsRow } from '../../packages/admin/lib/catalog/catalog-loader';
import { buildProviderSyncPatch, diffProviderAgainstPreset } from '../../packages/admin/lib/provider-sync-diff';
import { requireModelCatalogPricingProfile } from '../../packages/admin/lib/services/admin/models-service';
import { websiteModelCatalogDir, websiteProviderCatalogFile, websiteProviderModelsCatalogDir } from './website-catalog-root.mjs';

const modelDir = websiteModelCatalogDir();
const modelFiles = readdirSync(modelDir)
	.filter((file) => file.endsWith('.json'))
	.sort();

const modelRowsByFile = new Map<string, StaticModelPresetRow[]>();
const allModels: StaticModelPresetRow[] = [];
const seenModelIds = new Set<string>();
const modelRetiredById = new Map<string, string>();

for (const file of modelFiles) {
	const parsed = JSON.parse(readFileSync(join(modelDir, file), 'utf8')) as StaticModelPresetRow[];
	assert.ok(Array.isArray(parsed), `${file} must be a JSON array`);
	modelRowsByFile.set(file, parsed);
	for (const preset of parsed) {
		const id = String(preset.id ?? '').trim();
		assert.ok(id.length > 0, `${file}: model preset missing id`);
		assert.equal(seenModelIds.has(id), false, `duplicate model id: ${id}`);
		seenModelIds.add(id);
		const retired = preset.retired?.trim();
		if (retired) modelRetiredById.set(id, retired);
		allModels.push(preset);
	}
}

const imageVendorDocs = new Map([
	['openai', 'openai-compatible-image'],
	['zhipu', 'openai-compatible-image'],
	['xai', 'openai-compatible-image'],
	['google', 'gemini-image'],
	['bytedance', 'volcengine-image'],
	['aliyun', 'dashscope-image'],
	['minimax', 'minimax-image'],
]);

const failures: string[] = [];

for (const [file, rows] of modelRowsByFile) {
	for (const preset of rows) {
		if (preset.retired != null && !/^\d{4}-\d{2}-\d{2}$/.test(preset.retired)) {
			failures.push(`${preset.id}: invalid retired date "${preset.retired}"`);
		}
		if (preset.pricing?.usd == null && preset.pricing?.cny == null) {
			failures.push(`${preset.id}: must provide pricing in at least one currency (usd or cny)`);
			continue;
		}
		if (preset.modalities?.output?.includes('image')) {
			const doc = imageVendorDocs.get(preset.vendor ?? '');
			if (!doc || !existsSync(`docs/developers/architecture/${doc}.md`)) {
				failures.push(`${preset.id}: missing image vendor documentation for ${preset.vendor}`);
			}
			const modes = new Set<string>();
			for (const currency of ['usd', 'cny'] as const) {
				const price = preset.pricing[currency];
				if (price == null) continue;
				const mode = typeof price === 'object' && 'image_billing_mode' in price ? price.image_billing_mode : null;
				if (mode !== 'token' && mode !== 'per_image') {
					failures.push(`${preset.id} (${currency}): missing or invalid image_billing_mode`);
				} else {
					modes.add(mode);
				}
			}
			if (modes.size > 1) failures.push(`${preset.id}: expected one image_billing_mode across currencies`);
		}
		for (const billing of ['USD', 'CNY'] as const) {
			let pricingJson: string;
			try {
				pricingJson = requireModelCatalogPricingProfile(preset, billing, DEFAULT_USD_TO_CNY_RATE);
			} catch (error) {
				failures.push(`${preset.id} (${billing}): ${error instanceof Error ? error.message : String(error)}`);
				continue;
			}
			const problem = validateModelKindConsistency({
				input_modalities: preset.modalities?.input ?? null,
				output_modalities: preset.modalities?.output ?? null,
				pricing_profile: pricingJson,
			});
			if (problem) failures.push(`${preset.id} (${billing}): ${problem}`);

			if (billing === 'USD') {
				const kind = resolveModelKind({
					input_modalities: preset.modalities?.input ?? null,
					output_modalities: preset.modalities?.output ?? null,
					pricing_profile: pricingJson,
				});
				if (file.endsWith('-image.json') && kind !== 'image') {
					failures.push(`${preset.id} (${file}): expected kind=image, got ${kind}`);
				}
				if (file.endsWith('-audio-asr.json') && kind !== 'asr') {
					failures.push(`${preset.id} (${file}): expected kind=asr, got ${kind}`);
				}
				if (file.endsWith('-audio-tts.json') && kind !== 'tts') {
					failures.push(`${preset.id} (${file}): expected kind=tts, got ${kind}`);
				}
				if (file.endsWith('-embedding.json') && kind !== 'embedding') {
					failures.push(`${preset.id} (${file}): expected kind=embedding, got ${kind}`);
				}
				const diff = diffModelAgainstPreset(
					{
						display_name: preset.display_name ?? null,
						vendor: preset.vendor ?? null,
						context_window: preset.context_window ?? null,
						max_tokens: preset.max_tokens ?? 8192,
						released_at: preset.released ?? null,
						input_modalities: preset.modalities ? JSON.stringify(preset.modalities.input) : null,
						output_modalities: preset.modalities ? JSON.stringify(preset.modalities.output) : null,
						pricing_profile: pricingJson,
					},
					{
						display_name: preset.display_name ?? null,
						vendor: preset.vendor ?? null,
						context_window: preset.context_window ?? null,
						max_tokens: preset.max_tokens ?? null,
						released: preset.released ?? null,
						input_modalities: preset.modalities?.input ?? null,
						output_modalities: preset.modalities?.output ?? null,
						pricing_profile: pricingJson,
					},
				);
				if (diff.length > 0) {
					failures.push(`${preset.id}: freshly imported row still reports sync diff (${diff.map((d) => d.key).join(', ')})`);
				}
			}
		}
	}
}

const geminiImageAdapter = getAdapterByOptionKey('gemini-image');
assert.ok(geminiImageAdapter, 'missing gemini-image adapter');
for (const row of modelRowsByFile.get('google-image.json') ?? []) {
	if (matchAdapterUpstreamModel(geminiImageAdapter, row.id) !== 'match') {
		failures.push(`google-image.json: ${row.id} did not match gemini image adapter`);
	}
}

for (const file of ['aliyun-audio-asr.json', 'aliyun-audio-tts.json', 'aliyun-image.json']) {
	for (const row of modelRowsByFile.get(file) ?? []) {
		const matched = ADAPTER_REGISTRY.some((adapter) => matchAdapterUpstreamModel(adapter, row.id) === 'match');
		if (!matched) {
			failures.push(`${file}: ${row.id} matched no adapter in ADAPTER_REGISTRY`);
		}
	}
}

const providerFile = websiteProviderCatalogFile();
const rawProviders: unknown = JSON.parse(readFileSync(providerFile, 'utf8'));
assert.ok(Array.isArray(rawProviders) && rawProviders.length > 0, 'providers.json must be a non-empty array');
const providers = rawProviders.map((raw, index) => {
	const row = parseProviderCatalogRow(raw);
	assert.ok(row, `providers.json: invalid provider at index ${index} (${raw?.name})`);
	return row;
});

const providerCatalog = createProviderCatalog(providers);
const providerNames = new Set<string>();
for (const row of providers) {
	if (providerNames.has(row.name)) {
		failures.push(`providers.json: duplicate provider name "${row.name}"`);
	}
	providerNames.add(row.name);
	const custom_params = parseAndNormalizeProviderCustomParams(row.custom_params);
	const diff = diffProviderAgainstPreset({ endpoints: row.endpoints, custom_params }, row);
	if (diff.length > 0) {
		failures.push(`providers.json (${row.name}): self-diff is not empty`);
	}
	if (custom_params) {
		const existing = { endpoints: row.endpoints };
		const keys = diffProviderAgainstPreset(existing, row).filter(f => f.default_apply).map(f => f.key);
		const patch = buildProviderSyncPatch(existing, row, keys);
		assert.deepEqual(patch, { custom_params: JSON.parse(custom_params) }, `${row.name}: sync must match import`);
	}
	if (row.name === 'MiniMax' || row.name === 'MiniMax (International)') {
		const eps = row.endpoints as {
			openai?: { endpoints?: Record<string, unknown> };
			minimax?: { base?: string };
		};
		if (eps?.openai?.endpoints?.['images.generations'] || eps?.openai?.endpoints?.['images.edits']) {
			failures.push(`providers.json (${row.name}): MiniMax image endpoints must live under minimax protocol, not openai`);
		}
		if (!eps?.minimax?.base?.trim()) {
			failures.push(`providers.json (${row.name}): missing endpoints.minimax.base`);
		}
	}
}

for (const kind of listProviderQuotaKinds()) {
	if (!providerCatalog.isKnownProviderKind(kind)) {
		failures.push(`provider-quota: registered kind "${kind}" is missing from providers.json`);
	}
}

const providerModelsDir = websiteProviderModelsCatalogDir();
const providerModelsFiles = readdirSync(providerModelsDir)
	.filter((file) => file.endsWith('.json'))
	.sort();
const seenProviderModelsKeys = new Set<string>();
let providerModelsCount = 0;

for (const file of providerModelsFiles) {
	const rows = JSON.parse(readFileSync(join(providerModelsDir, file), 'utf8')) as StaticProviderModelsRow[];
	assert.ok(Array.isArray(rows), `${file} must be a JSON array`);
	for (const row of rows) {
		const provider = String(row.provider ?? '').trim();
		if (!provider || !providerNames.has(provider)) {
			failures.push(`provider-models/${file}: unknown provider "${provider}"`);
			continue;
		}
		if (seenProviderModelsKeys.has(provider)) {
			failures.push(`provider-models/${file}: duplicate provider "${provider}"`);
			continue;
		}
		seenProviderModelsKeys.add(provider);
		const seenIds = new Set<string>();
		for (const entry of row.models ?? []) {
			const id = String(entry.id ?? '').trim();
			if (!id) {
				failures.push(`provider-models/${file} (${provider}): model entry missing id`);
				continue;
			}
			if (seenIds.has(id)) {
				failures.push(`provider-models/${file} (${provider}): duplicate model id "${id}"`);
			}
			seenIds.add(id);
			if (entry.model_id && !seenModelIds.has(entry.model_id)) {
				failures.push(`provider-models/${file} (${provider}): unknown model_id "${entry.model_id}"`);
			}
			const retired = entry.model_id ? modelRetiredById.get(entry.model_id) : undefined;
			if (retired && resolveModelLifecycle(retired) === 'retired') {
				failures.push(`provider-models/${file} (${provider}): retired model_id "${entry.model_id}" (retired ${retired})`);
			}
			if (provider === 'ElevenLabs') {
				for (const op of entry.operations ?? []) {
					const passthrough = getAdapterByOptionKey(`passthrough:elevenlabs:${op}`);
					if (!passthrough) {
						failures.push(`provider-models/${file} (${provider}): ${id} references unknown ElevenLabs op "${op}"`);
						continue;
					}
					if (matchAdapterUpstreamModel(passthrough, id) !== 'match') {
						failures.push(`provider-models/${file} (${provider}): ${id} did not match passthrough:elevenlabs:${op}`);
					}
					if (op === 'audio.speech') {
						const tts = getAdapterByOptionKey('elevenlabs-tts');
						if (!tts || matchAdapterUpstreamModel(tts, id) !== 'match') {
							failures.push(`provider-models/${file} (${provider}): ${id} did not match elevenlabs-tts`);
						}
					} else if (op === 'audio.transcriptions') {
						const asr = getAdapterByOptionKey('elevenlabs-asr-file');
						const asrRealtime = getAdapterByOptionKey('passthrough:elevenlabs:audio.transcriptions.realtime');
						if (!asr || matchAdapterUpstreamModel(asr, id) !== 'match') {
							failures.push(`provider-models/${file} (${provider}): ${id} did not match elevenlabs-asr-file`);
						}
						if (!asrRealtime || matchAdapterUpstreamModel(asrRealtime, id) !== 'mismatch') {
							failures.push(`provider-models/${file} (${provider}): ${id} unexpectedly matched audio.transcriptions.realtime`);
						}
					} else if (op === 'audio.transcriptions.realtime') {
						const asr = getAdapterByOptionKey('elevenlabs-asr-file');
						const asrPassthrough = getAdapterByOptionKey('passthrough:elevenlabs:audio.transcriptions');
						if (!asr || matchAdapterUpstreamModel(asr, id) !== 'mismatch') {
							failures.push(`provider-models/${file} (${provider}): ${id} unexpectedly matched elevenlabs-asr-file`);
						}
						if (!asrPassthrough || matchAdapterUpstreamModel(asrPassthrough, id) !== 'mismatch') {
							failures.push(`provider-models/${file} (${provider}): ${id} unexpectedly matched audio.transcriptions`);
						}
					}
				}
			} else if (provider === 'MiniMax' || provider === 'MiniMax (International)') {
				for (const op of entry.operations ?? []) {
					if (op === 'images.generations') {
						const pt = getAdapterByOptionKey('passthrough:minimax:images.generations');
						const conv = getAdapterByOptionKey('minimax-image-generation');
						const legacyConv = getAdapterByOptionKey('minimax-image');
						const legacyPt = getAdapterByOptionKey('passthrough:minimax:images.generations.legacy');
						if (!pt || matchAdapterUpstreamModel(pt, id) !== 'match') {
							failures.push(`provider-models/${file} (${provider}): ${id} did not match passthrough:minimax:images.generations`);
						}
						if (!conv || matchAdapterUpstreamModel(conv, id) !== 'match') {
							failures.push(`provider-models/${file} (${provider}): ${id} did not match minimax-image-generation`);
						}
						if (!legacyConv || matchAdapterUpstreamModel(legacyConv, id) !== 'mismatch') {
							failures.push(`provider-models/${file} (${provider}): ${id} unexpectedly matched minimax-image`);
						}
						if (!legacyPt || matchAdapterUpstreamModel(legacyPt, id) !== 'mismatch') {
							failures.push(`provider-models/${file} (${provider}): ${id} unexpectedly matched passthrough:minimax:images.generations.legacy`);
						}
					} else if (op === 'images.edits') {
						const pt = getAdapterByOptionKey('passthrough:minimax:images.edits');
						const conv = getAdapterByOptionKey('minimax-image-edit');
						const legacyConv = getAdapterByOptionKey('minimax-image');
						if (!pt || matchAdapterUpstreamModel(pt, id) !== 'match') {
							failures.push(`provider-models/${file} (${provider}): ${id} did not match passthrough:minimax:images.edits`);
						}
						if (!conv || matchAdapterUpstreamModel(conv, id) !== 'match') {
							failures.push(`provider-models/${file} (${provider}): ${id} did not match minimax-image-edit`);
						}
						if (!legacyConv || matchAdapterUpstreamModel(legacyConv, id) !== 'mismatch') {
							failures.push(`provider-models/${file} (${provider}): ${id} unexpectedly matched minimax-image`);
						}
					} else if (op === 'images.generations.legacy') {
						const pt = getAdapterByOptionKey('passthrough:minimax:images.generations.legacy');
						const conv = getAdapterByOptionKey('minimax-image');
						const genConv = getAdapterByOptionKey('minimax-image-generation');
						const editConv = getAdapterByOptionKey('minimax-image-edit');
						const genPt = getAdapterByOptionKey('passthrough:minimax:images.generations');
						const editPt = getAdapterByOptionKey('passthrough:minimax:images.edits');
						if (!pt || matchAdapterUpstreamModel(pt, id) !== 'match') {
							failures.push(`provider-models/${file} (${provider}): ${id} did not match passthrough:minimax:images.generations.legacy`);
						}
						if (!conv || matchAdapterUpstreamModel(conv, id) !== 'match') {
							failures.push(`provider-models/${file} (${provider}): ${id} did not match minimax-image`);
						}
						if (!genConv || matchAdapterUpstreamModel(genConv, id) !== 'mismatch') {
							failures.push(`provider-models/${file} (${provider}): ${id} unexpectedly matched minimax-image-generation`);
						}
						if (!editConv || matchAdapterUpstreamModel(editConv, id) !== 'mismatch') {
							failures.push(`provider-models/${file} (${provider}): ${id} unexpectedly matched minimax-image-edit`);
						}
						if (!genPt || matchAdapterUpstreamModel(genPt, id) !== 'mismatch') {
							failures.push(`provider-models/${file} (${provider}): ${id} unexpectedly matched passthrough:minimax:images.generations`);
						}
						if (!editPt || matchAdapterUpstreamModel(editPt, id) !== 'mismatch') {
							failures.push(`provider-models/${file} (${provider}): ${id} unexpectedly matched passthrough:minimax:images.edits`);
						}
					}
				}
			}
			providerModelsCount++;
		}
	}
}

if (failures.length > 0) {
	console.error(`Website catalog contract check failed (${failures.length} issue(s)):`);
	for (const item of failures) console.error(`  - ${item}`);
	process.exit(1);
}

console.log(
	`Website catalog contract check passed: ${allModels.length} models (${modelFiles.length} files), ${providers.length} providers, ${providerModelsCount} provider-model mappings (${seenProviderModelsKeys.size} providers).`,
);
