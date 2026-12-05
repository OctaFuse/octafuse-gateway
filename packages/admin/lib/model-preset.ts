import {
	DEFAULT_USD_TO_CNY_RATE,
	type GatewaySupportedBillingCurrency,
} from '@octafuse/core/lib/billing-currency';

export type StaticModelPresetModalities = {
	input: string[];
	output: string[];
};

export type StaticModelPresetRow = {
	id: string;
	display_name?: string | null;
	/** English catalog summary. Shown when `i18n.en` is absent. */
	description?: string | null;
	/** Localized catalog introductions. Admin displays these; they are not stored. */
	i18n?: {
		en: string;
		zh: string;
		ja: string;
		ko: string;
	};
	vendor?: string | null;
	context_window?: number | null;
	max_tokens?: number | null;
	/** OpenRouter-style input/output modalities. */
	modalities?: StaticModelPresetModalities;
	/** Model release date `YYYY-MM-DD`. */
	released?: string | null;
	/** Vendor retirement date `YYYY-MM-DD`; omitted/null = still offered. */
	retired?: string | null;
	pricing: {
		/** Catalog branch written as `pricing_profile` (tiers / image / audio plus optional `schedule`). */
		usd?: unknown;
		cny?: unknown;
	};
};

export type ModelCatalogCopy = {
	en: string | null;
	zh: string | null;
	ja: string | null;
	ko: string | null;
};

/** 目录介绍。英文缺省时用顶层 `description`；其他语言缺省时回退英文。 */
export function modelPresetCatalogCopy(
	preset: Pick<StaticModelPresetRow, 'description' | 'i18n'>
): ModelCatalogCopy {
	const en = preset.i18n?.en?.trim() || preset.description?.trim() || '';
	const zh = preset.i18n?.zh?.trim() || en;
	const ja = preset.i18n?.ja?.trim() || en;
	const ko = preset.i18n?.ko?.trim() || en;
	return {
		en: en || null,
		zh: zh || null,
		ja: ja || null,
		ko: ko || null,
	};
}

export function buildModelCatalogPresentation(rows: readonly StaticModelPresetRow[]) {
	const retiredByModelId = new Map<string, string>();
	const copyByModelId = new Map<string, Record<keyof ModelCatalogCopy, string>>();
	for (const preset of rows) {
		const id = preset.id.trim();
		if (!id) continue;
		const retired = preset.retired?.trim();
		if (retired) retiredByModelId.set(id, retired);
		const { en, zh, ja, ko } = modelPresetCatalogCopy(preset);
		if (en || zh || ja || ko) {
			copyByModelId.set(id, { en: en ?? '', zh: zh ?? '', ja: ja ?? '', ko: ko ?? '' });
		}
	}
	return { retiredByModelId, copyByModelId };
}

const TIER_PRICE_FIELDS = [
	'input_price', 'output_price', 'cache_read_price', 'cache_write_price',
	'image_input_price', 'image_input_cache_price', 'image_output_price',
];
const AUDIO_PRICE_FIELDS = ['price_per_second', 'price_per_character'];
const IMAGE_PRICE_MAPS = ['by_quality', 'by_size', 'by_quality_size'];
const PRICE_PRECISION = 1e10;

function pricingObject(value: unknown): Record<string, unknown> | null {
	return value !== null && typeof value === 'object' && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

/** Locate a number that JSON would silently serialize as null. */
export function findNonFinitePricingNumber(value: unknown, path = 'pricing_profile'): string | null {
	if (typeof value === 'number' && !Number.isFinite(value)) return path;
	if (Array.isArray(value)) {
		for (const [index, item] of value.entries()) {
			const invalid = findNonFinitePricingNumber(item, `${path}[${index}]`);
			if (invalid) return invalid;
		}
	} else if (value !== null && typeof value === 'object') {
		for (const [key, item] of Object.entries(value)) {
			const invalid = findNonFinitePricingNumber(item, `${path}.${key}`);
			if (invalid) return invalid;
		}
	}
	return null;
}

type PricingConversion = {
	mode: 'multiply' | 'divide';
	rate: number;
};

function resolveCatalogPricingBranch(source: unknown, conversion?: PricingConversion): unknown {
	if (findNonFinitePricingNumber(source)) return null;
	const pricing = pricingObject(conversion === undefined ? source : structuredClone(source));
	if (!pricing || (conversion !== undefined && !Number.isFinite(conversion.rate))) return null;
	let valid = true;

	function scaleFields(record: Record<string, unknown>, fields: readonly string[]) {
		for (const field of fields) {
			const raw = record[field];
			const price = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
			if (typeof price !== 'number' || Number.isNaN(price)) continue;
			if (!Number.isFinite(price)) {
				valid = false;
				continue;
			}
			if (conversion === undefined) continue;

			const converted = conversion.mode === 'multiply' ? price * conversion.rate : price / conversion.rate;
			const scaled = converted * PRICE_PRECISION;
			const rounded = Number.isFinite(scaled) ? Math.round(scaled) / PRICE_PRECISION : converted;
			if (!Number.isFinite(rounded) || (rounded === 0 && price !== 0)) {
				valid = false;
				continue;
			}
			record[field] = rounded;
		}
	}

	if (Array.isArray(pricing.tiers)) {
		for (const tier of pricing.tiers) {
			const record = pricingObject(tier);
			if (record) scaleFields(record, TIER_PRICE_FIELDS);
		}
	}
	const audio = pricingObject(pricing.audio);
	if (audio) scaleFields(audio, AUDIO_PRICE_FIELDS);
	const image = pricingObject(pricing.image);
	for (const side of [image, pricingObject(image?.input)]) {
		if (!side) continue;
		scaleFields(side, ['default']);
		for (const key of IMAGE_PRICE_MAPS) {
			const prices = pricingObject(side[key]);
			if (prices) scaleFields(prices, Object.keys(prices));
		}
	}
	return valid ? pricing : null;
}

export type ResolvedPresetPricing = {
	pricing: unknown;
	/** True when the target billing currency branch was absent and converted from the other currency. */
	converted: boolean;
};

/** Resolve the catalog pricing branch for the billing currency, converting the other branch if absent. */
export function resolvePresetPricingForBillingCurrency(
	preset: StaticModelPresetRow,
	billing: GatewaySupportedBillingCurrency,
	rate = DEFAULT_USD_TO_CNY_RATE
): ResolvedPresetPricing {
	const target = billing === 'CNY' ? preset.pricing?.cny : preset.pricing?.usd;
	if (target != null) {
		return { pricing: resolveCatalogPricingBranch(target), converted: false };
	}

	const source = billing === 'CNY' ? preset.pricing?.usd : preset.pricing?.cny;
	if (source == null || !Number.isFinite(rate) || rate <= 0 || rate >= 100) {
		return { pricing: null, converted: false };
	}
	return {
		pricing: resolveCatalogPricingBranch(source, {
			mode: billing === 'CNY' ? 'multiply' : 'divide',
			rate,
		}),
		converted: true,
	};
}

/** Use the catalog's target branch when present and convert the other branch when needed. */
export function pickPresetPricingRawForBillingCurrency(
	preset: StaticModelPresetRow,
	billing: GatewaySupportedBillingCurrency,
	rate = DEFAULT_USD_TO_CNY_RATE
): unknown {
	return resolvePresetPricingForBillingCurrency(preset, billing, rate).pricing;
}
