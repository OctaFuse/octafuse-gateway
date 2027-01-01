/**
 * 管理后台 `models` + `model_tags`：列表/详情（含路由计数）、创建、部分更新、无路由删除、模型目录导入。
 */
import type { GatewayRepositories } from '@octafuse/core';
import { catalogScheduleKeysEqual } from '@octafuse/core/db/pricing-schedule';
import { normalizeModelRoutePolicyInput } from '@octafuse/core/db/model-route-policy';
import {
	coerceModelInputModalitiesInput,
	coerceModelOutputModalitiesInput,
	coerceModelReleasedAtInput,
	parseModelModalitiesValue,
} from '@octafuse/core/db/model-modalities';
import {
	resolveModelKind,
	validateModelKindConsistency,
	type ModelKind,
	type ModelKindFields,
} from '@octafuse/core/db/model-kind';
import {
	BILLING_CURRENCY_KEY,
	DEFAULT_BILLING_CURRENCY,
	DEFAULT_USD_TO_CNY_RATE,
	USD_TO_CNY_RATE_KEY,
	tryParseGatewaySupportedBillingCurrencyInput,
	tryParseUsdToCnyRate,
	type GatewaySupportedBillingCurrency,
} from '@octafuse/core/lib/billing-currency';
import { getGatewayCurrencySymbol } from '@/lib/format-gateway-currency';
import {
	buildModelCatalogPresentation,
	type StaticModelPresetRow,
	resolvePresetPricingForBillingCurrency,
} from '@/lib/model-preset';
import { loadModelCatalog, loadModelCatalogByVendor, optionalCatalog, requireCurrentCatalog } from '@/lib/catalog/catalog-loader';
import type { CatalogEnv } from '@/lib/catalog/catalog-config';
import { badRequest, conflict, isAdminServiceError, notFound } from './errors';
import {
	catalogScheduleFromPricingProfile,
	coerceModelPricingProfileInput,
	resetRoutePriceOverrideScheduleToCatalog,
	routePriceOverrideHasScheduleWindows,
} from './pricing-input';
import { normalizeModelVendorInput, parseTagsJson } from './shared';
import type {
	AdminCreatedIdOutput,
	AdminModelMutationInput,
	AdminModelRow,
	AdminModelsImportOutput,
	AdminStaticModelPresetCatalogItem,
} from './types';

function applyModelMutationCoercion(rest: Record<string, unknown>): Record<string, unknown> {
	const out = { ...rest };
	if ('input_modalities' in out && out.input_modalities !== undefined) {
		out.input_modalities = coerceModelInputModalitiesInput(out.input_modalities);
	}
	if ('output_modalities' in out && out.output_modalities !== undefined) {
		out.output_modalities = coerceModelOutputModalitiesInput(out.output_modalities);
	}
	if ('released_at' in out && out.released_at !== undefined) {
		out.released_at = coerceModelReleasedAtInput(out.released_at);
	}
	return out;
}

function formatPriceForPreview(value: unknown): string | null {
	const price = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
	return typeof price === 'number' && Number.isFinite(price) ? String(price) : null;
}

/** 表格短标签用：避免除法换算出现 10 位小数撑宽表格，同时保留极小单价的完整精度。 */
function formatPriceForShortLabel(value: unknown): string | null {
	const price = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
	if (typeof price !== 'number' || !Number.isFinite(price)) return null;
	if (price === 0 || Math.abs(price) < 0.001) return String(price);
	return String(Number(price.toFixed(4)));
}

type CatalogPricingPreview = {
	label: string | null;
	detail: string | null;
};

function buildTokenPricingPreview(
	rawPricing: Record<string, unknown>,
	billing: GatewaySupportedBillingCurrency
): CatalogPricingPreview | null {
	const tiers = rawPricing.tiers;
	if (!Array.isArray(tiers) || tiers.length === 0) return null;

	const sym = getGatewayCurrencySymbol(billing);
	const unit = `${sym}/M`;
	const money = (n: string | null) => (n == null ? '—' : `${sym}${n}`);

	const lines: string[] = [];
	let firstIn: string | null = null;
	let firstOut: string | null = null;
	let firstImageIn: string | null = null;
	let firstImageOut: string | null = null;
	for (let i = 0; i < tiers.length; i++) {
		const tier = tiers[i];
		if (!tier || typeof tier !== 'object' || Array.isArray(tier)) continue;
		const tierObj = tier as Record<string, unknown>;
		const inPrice = formatPriceForPreview(tierObj.input_price);
		const outPrice = formatPriceForPreview(tierObj.output_price);
		const imageIn = formatPriceForPreview(tierObj.image_input_price);
		const imageOut = formatPriceForPreview(tierObj.image_output_price);
		if (firstIn == null && inPrice != null) firstIn = formatPriceForShortLabel(tierObj.input_price);
		if (firstOut == null && outPrice != null) firstOut = formatPriceForShortLabel(tierObj.output_price);
		if (firstImageIn == null && imageIn != null) firstImageIn = formatPriceForShortLabel(tierObj.image_input_price);
		if (firstImageOut == null && imageOut != null) firstImageOut = formatPriceForShortLabel(tierObj.image_output_price);
		const cacheReadPrice = formatPriceForPreview(tierObj.cache_read_price);
		const cacheWritePrice = formatPriceForPreview(tierObj.cache_write_price);
		const imageInCache = formatPriceForPreview(tierObj.image_input_cache_price);
		const upto = tierObj.upto;
		const rangeLabel =
			typeof upto === 'number' && Number.isFinite(upto) ? `<=${upto}` : 'all tokens';
		const parts = [
			`text-in ${inPrice ?? '—'}`,
			`text-out ${outPrice ?? '—'}`,
			`cache-read ${cacheReadPrice ?? '—'}`,
		];
		if (cacheWritePrice != null) {
			parts.push(`cache-write ${cacheWritePrice}`);
		}
		if (imageIn != null || imageOut != null) {
			parts.push(`img-in ${imageIn ?? '—'}`);
			if (imageInCache != null) {
				parts.push(`img-in-cache ${imageInCache}`);
			}
			parts.push(`img-out ${imageOut ?? '—'}`);
		}
		lines.push(`Tier ${i + 1} (${rangeLabel}): ${parts.join(' · ')} (${unit})`);
	}
	if (lines.length === 0) return null;
	const hasImageToken = firstImageOut != null || firstImageIn != null;
	const label = hasImageToken
		? `${money(firstIn)} / ${money(firstImageIn)} / ${money(firstImageOut)} /M`
		: firstIn != null || firstOut != null
			? `${money(firstIn)} / ${money(firstOut)} /M`
			: `${tiers.length} tier(s)`;
	return { label, detail: lines.join('\n') };
}

function buildPerImagePricingPreview(
	rawPricing: Record<string, unknown>,
	billing: GatewaySupportedBillingCurrency
): CatalogPricingPreview | null {
	const mode = rawPricing.image_billing_mode;
	const image = rawPricing.image;
	const imageObj =
		image && typeof image === 'object' && !Array.isArray(image)
			? (image as Record<string, unknown>)
			: null;
	const defaultPrice = imageObj ? formatPriceForPreview(imageObj.default) : null;
	const shortPrice = imageObj ? formatPriceForShortLabel(imageObj.default) : null;
	if (mode !== 'per_image' && defaultPrice == null) {
		return null;
	}
	if (defaultPrice == null) {
		return null;
	}
	const sym = getGatewayCurrencySymbol(billing);
	const unit = `${sym}/image`;
	return {
		label: `${sym}${shortPrice ?? defaultPrice} ${unit}`,
		detail: `Per-image output default: ${sym}${defaultPrice} ${unit}`,
	};
}

function buildPerSecondAudioPricingPreview(
	rawPricing: Record<string, unknown>,
	billing: GatewaySupportedBillingCurrency
): CatalogPricingPreview | null {
	const mode = rawPricing.audio_billing_mode;
	const audio = rawPricing.audio;
	const audioObj =
		audio && typeof audio === 'object' && !Array.isArray(audio)
			? (audio as Record<string, unknown>)
			: null;
	const pricePerSecond = audioObj ? formatPriceForPreview(audioObj.price_per_second) : null;
	if (mode !== 'per_second' || pricePerSecond == null) {
		return null;
	}
	const sym = getGatewayCurrencySymbol(billing);
	const unit = `${sym}/s`;
	return {
		label: `${sym}${pricePerSecond} ${unit}`,
		detail: `Audio transcription: ${sym}${pricePerSecond} ${unit}`,
	};
}

function buildPerCharacterAudioPricingPreview(
	rawPricing: Record<string, unknown>,
	billing: GatewaySupportedBillingCurrency
): CatalogPricingPreview | null {
	const audio = rawPricing.audio;
	const audioObj =
		audio && typeof audio === 'object' && !Array.isArray(audio)
			? (audio as Record<string, unknown>)
			: null;
	const price = audioObj ? formatPriceForPreview(audioObj.price_per_character) : null;
	if (rawPricing.audio_billing_mode !== 'per_character' || price == null) return null;
	const sym = getGatewayCurrencySymbol(billing);
	return {
		label: `${sym}${price} ${sym}/char`,
		detail: `Speech synthesis: ${sym}${price} ${sym}/char`,
	};
}

/** 按 `BILLING_CURRENCY` 选用的目录价分支：Audio / Image / LLM 档位摘要。 */
function buildCatalogPricingPreview(
	rawPricing: unknown,
	_kind: ModelKind,
	billing: GatewaySupportedBillingCurrency
): CatalogPricingPreview {
	if (!rawPricing || typeof rawPricing !== 'object' || Array.isArray(rawPricing)) {
		return { label: null, detail: null };
	}
	const obj = rawPricing as Record<string, unknown>;
	return (
		buildPerCharacterAudioPricingPreview(obj, billing) ??
		buildPerSecondAudioPricingPreview(obj, billing) ??
		buildPerImagePricingPreview(obj, billing) ??
		buildTokenPricingPreview(obj, billing) ?? {
			label: null,
			detail: null,
		}
	);
}

/** 计费模式与模态互相矛盾时拒绝保存（规则见 `docs/developers/reference/model-kinds.md`）。 */
function assertModelKindConsistent(fields: ModelKindFields): void {
	const problem = validateModelKindConsistency(fields);
	if (problem) throw badRequest(problem);
}

const modelPresentations = new WeakMap<readonly StaticModelPresetRow[], ReturnType<typeof buildModelCatalogPresentation>>();

async function readModelPresentation(env?: CatalogEnv) {
	const snapshot = await loadModelCatalog(env).catch(optionalCatalog);
	if (!snapshot) return null;
	let presentation = modelPresentations.get(snapshot.rows);
	if (!presentation) {
		presentation = buildModelCatalogPresentation(snapshot.rows);
		modelPresentations.set(snapshot.rows, presentation);
	}
	return presentation;
}

/** 全部模型列表，`tags` 从 JSON 字符串解析为数组。 */
export async function listModelsService(repos: GatewayRepositories, env?: CatalogEnv): Promise<AdminModelRow[]> {
	const rows = await repos.models.listModelsWithRouteCounts();
	if (rows.length === 0) return [];
	const presentation = await readModelPresentation(env);
	return rows.map((m) => ({
		...m,
		tags: parseTagsJson(m.tags as string | null),
		retired_at: presentation?.retiredByModelId.get(m.id.trim()) ?? null,
		catalog_i18n: presentation?.copyByModelId.get(m.id.trim()) ?? null,
	})) as AdminModelRow[];
}

/**
 * 创建模型并写入标签。
 * LLM：`max_tokens` 缺省 8192；文生图（`output` 含 image）：`context_window` / `max_tokens` 可为 null。
 * @throws `badRequest` 缺 id
 */
export async function createModelService(repos: GatewayRepositories, body: AdminModelMutationInput): Promise<AdminCreatedIdOutput> {
	const id = String(body.id ?? '');
	if (!id) throw badRequest('Model ID is required');

	const pricingProfile =
		body.pricing_profile !== undefined ? coerceModelPricingProfileInput(body.pricing_profile) : null;
	if (!pricingProfile) {
		throw badRequest('pricing_profile is required when creating a model');
	}
	const inputModalities =
		body.input_modalities !== undefined ? coerceModelInputModalitiesInput(body.input_modalities) : null;
	const outputModalities =
		body.output_modalities !== undefined ? coerceModelOutputModalitiesInput(body.output_modalities) : null;
	const releasedAt = body.released_at !== undefined ? coerceModelReleasedAtInput(body.released_at) : null;
	const kindFields: ModelKindFields = {
		input_modalities: inputModalities,
		output_modalities: outputModalities,
		pricing_profile: pricingProfile,
	};
	assertModelKindConsistent(kindFields);
	// 非 LLM（文生图 / ASR / TTS / 向量）无 max output tokens；context_window 保持调用方传入
	const skipLlmDefaults = resolveModelKind(kindFields) !== 'llm';
	const maxTokens = skipLlmDefaults
		? body.max_tokens == null
			? null
			: Number(body.max_tokens)
		: (body.max_tokens ?? 8192);
	const contextWindow = skipLlmDefaults
		? body.context_window == null
			? null
			: Number(body.context_window)
		: body.context_window;

	await repos.models.insertModel({
		id,
		displayName: body.display_name,
		vendor: normalizeModelVendorInput(body.vendor),
		contextWindow,
		maxTokens,
		pricingProfile,
		note: body.note,
		metadata: body.metadata,
		inputModalities,
		outputModalities,
		releasedAt,
	});

	const tags = Array.isArray(body.tags) ? body.tags : [];
	await repos.models.replaceModelTags(
		id,
		tags.map((t) => String(t))
	);

	return { id };
}

/** 模型详情 + 路由计数 + 解析后的 tags。 */
export async function getModelService(repos: GatewayRepositories, id: string, env?: CatalogEnv): Promise<AdminModelRow> {
	const model = await repos.models.getModelDetailWithRouteCounts(id);
	if (!model) throw notFound('Model not found');
	const presentation = await readModelPresentation(env);
	return {
		...model,
		tags: parseTagsJson(model.tags as string | null),
		retired_at: presentation?.retiredByModelId.get(model.id.trim()) ?? null,
		catalog_i18n: presentation?.copyByModelId.get(model.id.trim()) ?? null,
	} as AdminModelRow;
}

/**
 * PATCH 模型列 + 可选全量替换 `tags`；vendor 会经 `normalizeModelVendorInput`。
 * @throws `notFound` 无此行或更新 0 行且提交了非 id 字段
 */
export async function updateModelService(repos: GatewayRepositories, id: string, body: AdminModelMutationInput): Promise<void> {
	const { tags, ...restRaw } = body;
	const rest = { ...restRaw } as Record<string, unknown>;
	if ('vendor' in rest && rest.vendor !== undefined) {
		rest.vendor = normalizeModelVendorInput(rest.vendor);
	}
	if ('pricing_profile' in rest && rest.pricing_profile !== undefined) {
		rest.pricing_profile = coerceModelPricingProfileInput(rest.pricing_profile);
	}
	if ('route_policy' in rest && rest.route_policy !== undefined) {
		try {
			rest.route_policy = normalizeModelRoutePolicyInput(
				rest.route_policy == null ? null : String(rest.route_policy)
			);
		} catch (err) {
			throw badRequest(err instanceof Error ? err.message : 'Invalid route_policy');
		}
	}
	const existing =
		'pricing_profile' in rest && rest.pricing_profile !== undefined
			? await repos.modelRouting.getModelById(id)
			: null;
	const coerced = applyModelMutationCoercion(rest);
	if ('input_modalities' in coerced || 'output_modalities' in coerced || 'pricing_profile' in coerced) {
		const current = await repos.models.getModelDetailWithRouteCounts(id);
		if (current) {
			const pick = (key: 'input_modalities' | 'output_modalities' | 'pricing_profile') =>
				key in coerced ? (coerced[key] as string | null | undefined) : (current[key] as string | null | undefined);
			assertModelKindConsistent({
				input_modalities: pick('input_modalities'),
				output_modalities: pick('output_modalities'),
				pricing_profile: pick('pricing_profile'),
			});
		}
	}
	const changes = await repos.models.updateModelByPatch(id, coerced);
	if (Object.keys(rest).some((k) => k !== 'id' && rest[k] !== undefined) && changes === 0) {
		throw notFound('Model not found');
	}
	if (tags !== undefined) {
		await repos.models.replaceModelTags(id, Array.isArray(tags) ? tags.map((t) => String(t)) : []);
	}
	if (existing && rest.pricing_profile !== undefined) {
		const previous = catalogScheduleFromPricingProfile(existing.pricing_profile);
		const next = catalogScheduleFromPricingProfile(
			typeof rest.pricing_profile === 'string' ? rest.pricing_profile : null
		);
		if (next.length > 0 && !catalogScheduleKeysEqual(previous, next)) {
			const routes = await repos.routes.listModelRoutesWithJoins({ modelId: id });
			for (const route of routes) {
				if (!routePriceOverrideHasScheduleWindows(route.price_override)) {
					continue;
				}
				const aligned = resetRoutePriceOverrideScheduleToCatalog(route.price_override, next);
				await repos.routes.updateModelRouteByPatch(route.id, { price_override: aligned });
			}
		}
	}
}

/** Require all routes, including disabled ones, to be removed explicitly before deleting a model. */
export async function deleteModelService(repos: GatewayRepositories, id: string): Promise<void> {
	const routes = await repos.routes.listModelRoutesWithJoins({ modelId: id });
	if (routes.length) throw conflict(`Cannot delete model: ${routes.length} route(s) still reference it. Delete those routes first.`);
	// The condition is checked again in the DELETE statement to cover concurrent route creation.
	const changes = await repos.models.deleteModelIfUnrouted(id);
	if (!changes) {
		if (await repos.models.getModelDetailWithRouteCounts(id))
			throw conflict('Cannot delete model: routes still reference it. Refresh the routes and try again.');
		throw notFound('Model not found');
	}
}

/**
 * 列出当前模型目录中的预设（供导入前勾选）。
 * 价格预览按 `billing`（与导入写入同源的 USD/CNY 分支）；默认 USD 便于单测。
 */
export function listStaticModelPresetCatalogForAdmin(
	presets: readonly StaticModelPresetRow[],
	billing: GatewaySupportedBillingCurrency = DEFAULT_BILLING_CURRENCY,
	rate = DEFAULT_USD_TO_CNY_RATE
): AdminStaticModelPresetCatalogItem[] {
	return presets
		.map((p) => {
			const id = String(p.id ?? '').trim();
			let pricingProfileJson: string | null = null;
			let pricingConverted = false;
			try {
				const resolved = resolveModelCatalogPricingProfile(p, billing, rate);
				pricingProfileJson = resolved.profile;
				pricingConverted = resolved.converted;
			} catch (error) {
				if (!isAdminServiceError(error)) throw error;
			}
			const pricingRaw = pricingProfileJson ? JSON.parse(pricingProfileJson) as { tiers?: unknown } : null;
			const kind: AdminStaticModelPresetCatalogItem['kind'] = resolveModelKind({
				input_modalities: p.modalities?.input ?? null,
				output_modalities: p.modalities?.output ?? null,
				pricing_profile: pricingProfileJson,
			});
			const pricing = buildCatalogPricingPreview(pricingRaw, kind, billing);
			return {
				id,
				display_name: (p.display_name != null ? String(p.display_name) : null) || null,
				vendor: normalizeModelVendorInput(p.vendor),
				kind,
				input_modalities: parseModelModalitiesValue(p.modalities?.input ?? null),
				output_modalities: parseModelModalitiesValue(p.modalities?.output ?? null),
				context_window: p.context_window ?? null,
				max_tokens: p.max_tokens ?? null,
				description: p.description ?? null,
				i18n: p.i18n ?? null,
				released: p.released ?? null,
				retired: p.retired ?? null,
				tier_count: Array.isArray(pricingRaw?.tiers) ? pricingRaw.tiers.length : 0,
				pricing_label: pricing.label,
				pricing_available: pricingProfileJson !== null,
				pricing_converted: pricingProfileJson !== null && pricingConverted,
				pricing_preview: pricing.detail,
			};
		})
		.filter((row) => row.id.length > 0);
}

/** 导入和同步在每次操作开始时读取计费币种和汇率。 */
export async function readModelCatalogPricingConfig(repos: GatewayRepositories) {
	const [rawCurrency, rawRate] = await Promise.all([
		repos.systemConfig.getConfig(BILLING_CURRENCY_KEY),
		repos.systemConfig.getConfig(USD_TO_CNY_RATE_KEY),
	]);
	const billing = tryParseGatewaySupportedBillingCurrencyInput(rawCurrency) ?? DEFAULT_BILLING_CURRENCY;
	const rate = tryParseUsdToCnyRate(rawRate);
	if (rate === null && rawRate != null && rawRate.trim() !== '') {
		console.warn('catalog.pricing.rate_fallback', {
			reason: 'invalid',
			rate: DEFAULT_USD_TO_CNY_RATE,
		});
	}
	return { billing, rate: rate ?? DEFAULT_USD_TO_CNY_RATE };
}

export function resolveModelCatalogPricingProfile(
	preset: StaticModelPresetRow,
	billing: GatewaySupportedBillingCurrency,
	rate: number
): { profile: string; converted: boolean } {
	const { pricing: raw, converted } = resolvePresetPricingForBillingCurrency(preset, billing, rate);
	const profile = coerceModelPricingProfileInput(raw);
	if (!profile) {
		throw badRequest(
			`Static preset "${preset.id}": missing or invalid pricing for ${billing}. Check catalog values and currency conversion.`
		);
	}
	return { profile, converted };
}

export function requireModelCatalogPricingProfile(
	preset: StaticModelPresetRow,
	billing: GatewaySupportedBillingCurrency,
	rate: number
): string {
	return resolveModelCatalogPricingProfile(preset, billing, rate).profile;
}

/** 列出导入目录，价格预览与写库共用选价逻辑。 */
export async function listStaticModelPresetCatalogForAdminService(
	repos: GatewayRepositories,
	env?: CatalogEnv,
	vendor?: string
): Promise<{
	billing_currency: GatewaySupportedBillingCurrency;
	exchange_rate: number;
	items: AdminStaticModelPresetCatalogItem[];
}> {
	const { billing, rate } = await readModelCatalogPricingConfig(repos);
	const presets = vendor ? await loadModelCatalogByVendor(vendor, env) : (await loadModelCatalog(env)).rows;
	return {
		billing_currency: billing,
		exchange_rate: rate,
		items: listStaticModelPresetCatalogForAdmin(presets, billing, rate),
	};
}

/**
 * 从远端目录按 **指定 id** 导入模型：按当前 `BILLING_CURRENCY`（仅 USD/CNY 合法；否则按 USD 分支取价）写入完整 `pricing_profile`（含可选 `schedule`）。
 * 介绍留在模型目录，不写入 `note`。
 * **已存在同 id 的不导入、不覆盖**（记入 `skipped_existing`）。未知 id 或校验失败记入 `failed`。
 * 导入不写入 `model_tags`（标签由运营在导入后自行维护）。
 */
export async function importModelsFromStaticPresetsService(
	repos: GatewayRepositories,
	input: { ids: string[] },
	env?: CatalogEnv
): Promise<AdminModelsImportOutput> {
	const uniqueIds = [...new Set((input.ids ?? []).map((x) => String(x).trim()).filter((x) => x.length > 0))];
	if (uniqueIds.length === 0) {
		throw badRequest('ids must be a non-empty array of preset model ids');
	}

	const { billing: billingUsed, rate } = await readModelCatalogPricingConfig(repos);

	const allPresets = requireCurrentCatalog(await loadModelCatalog(env));
	const presetById = new Map(allPresets.map((p) => [String(p.id ?? '').trim(), p]));

	let created = 0;
	const skipped_existing: string[] = [];
	const failed: Array<{ id: string; message: string }> = [];

	for (const id of uniqueIds) {
		const preset = presetById.get(id);
		try {
			if (!preset) {
				throw badRequest(`Unknown static preset id: ${id}`);
			}

			const existing = await repos.models.getModelDetailWithRouteCounts(id);
			if (existing) {
				skipped_existing.push(id);
				continue;
			}

			const pricingProfile = requireModelCatalogPricingProfile(preset, billingUsed, rate);

			const presetIsImage =
				resolveModelKind({
					input_modalities: preset.modalities?.input ?? null,
					output_modalities: preset.modalities?.output ?? null,
					pricing_profile: pricingProfile,
				}) === 'image';
			const body: AdminModelMutationInput = {
				id,
				display_name: preset.display_name ?? null,
				vendor: normalizeModelVendorInput(preset.vendor),
				context_window: preset.context_window ?? null,
				// Preserve null for image presets; LLM presets still default in createModelService
				max_tokens: presetIsImage ? (preset.max_tokens ?? null) : (preset.max_tokens ?? 8192),
				pricing_profile: pricingProfile,
				// Tags are operator-managed after import; presets do not seed model_tags.
				tags: [],
				input_modalities: preset.modalities?.input ?? null,
				output_modalities: preset.modalities?.output ?? null,
				released_at: preset.released ?? null,
			};

			await createModelService(repos, body);
			created++;
		} catch (e) {
			const message = e instanceof Error ? e.message : String(e);
			failed.push({ id, message });
		}
	}

	return {
		billing_currency_used: billingUsed,
		created,
		updated: 0,
		skipped_existing,
		failed,
	};
}
