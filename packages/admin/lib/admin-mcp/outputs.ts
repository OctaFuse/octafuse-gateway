import { z } from 'zod';

// Validate the existing projected REST JSON, without parsing JSON strings,
// coercing values, filling defaults or returning the validator's parsed copy.
const text = z.string();
const nullableText = text.nullable();
const count = z.number().int().nonnegative();
const kind = z.enum(['llm', 'image', 'asr', 'tts', 'embedding']);
const translations = z.strictObject({ en: nullableText, zh: nullableText, ja: nullableText.optional(), ko: nullableText.optional() });
const links = z.strictObject({ platform: text.optional(), api_keys: text.optional(), referral: text.optional() });

export const restFailure = z.strictObject({
	success: z.literal(false), message: text.optional(), code: text.optional(), data: z.unknown().optional(),
	count: count.optional(), billing_currency: text.optional(), exchange_rate: z.number().optional(),
});
const message = { message: text.optional(), code: text.optional() };
export function envelope<T extends z.ZodType>(data: T, extra = {}) {
	return z.union([z.strictObject({ success: z.literal(true), data, ...message, ...extra }), restFailure]);
}
export const messageOutput = z.union([z.strictObject({ success: z.literal(true), ...message }), restFailure]);
export const createdOutput = envelope(z.strictObject({ id: text.describe('Created object ID for subsequent calls.') }));

const model = z.strictObject({
	id: text.describe('Configured model ID.'), display_name: nullableText, vendor: text, kind: kind.optional(),
	context_window: z.number().nullable(), max_tokens: z.number().nullable(),
	pricing_profile: nullableText.describe('Serialized pricing JSON in configured billing currency and pricing units.'),
	input_modalities: nullableText, output_modalities: nullableText,
	released_at: nullableText, retired_at: nullableText.optional(), note: nullableText,
	catalog_i18n: translations.nullable().optional(), metadata: nullableText, created_at: text,
	routes_count: count.optional(), active_routes_count: count.optional().describe('Enabled route count, not recent request activity.'),
	tags: z.array(text).optional(),
});
export const modelListOutput = envelope(z.array(model), { count });
export const modelGetOutput = envelope(model);

const provider = z.strictObject({
	id: text.describe('Configured account ID, not a template ID.'), name: text, kind: text,
	status: z.enum(['active', 'disabled']), note: nullableText, created_at: text,
	endpoints: nullableText.describe('Serialized endpoint JSON; redacted values must not be saved back.'),
	custom_params: nullableText.optional(), vendor_key: text, icon_key: text,
	routes_count: count, active_routes_count: count, quota_supported: z.boolean(), has_pending_key: z.boolean(),
	kind_labels: translations.optional(), kind_descriptions: translations.optional(), catalog_links: links.optional(),
});
export const providerListOutput = envelope(z.array(provider), { count });
export const providerGetOutput = envelope(provider);

const modelCatalogRow = z.strictObject({
	id: text.describe('Catalog ID accepted by model_import.'), display_name: nullableText, vendor: text, kind,
	context_window: z.number().nullable(), max_tokens: z.number().nullable(), description: nullableText,
	i18n: translations.nullable(), released: nullableText, retired: nullableText,
	tier_count: count, pricing_label: nullableText, pricing_available: z.boolean(), pricing_converted: z.boolean(), pricing_preview: nullableText,
});
export const modelCatalogOutput = envelope(z.array(modelCatalogRow), { count, billing_currency: text, exchange_rate: z.number() });
const providerCatalogRow = z.strictObject({
	id: text.describe('Template ID accepted by provider_import; not a configured account ID.'), name: text,
	vendor_key: text, icon_key: text, vendor_label: text, protocols: z.array(text), endpoints: nullableText,
	description: nullableText,
	labels: z.strictObject({
		en: z.strictObject({ name: text, description: text }), zh: z.strictObject({ name: text, description: text }),
		ja: z.strictObject({ name: text, description: text }), ko: z.strictObject({ name: text, description: text }),
	}).optional(),
	links: links.optional(),
});
export const providerCatalogOutput = envelope(z.array(providerCatalogRow), { count });

const batchImport = {
	created: count, updated: count, skipped_existing: z.array(text),
	failed: z.array(z.strictObject({ id: text, message: text })),
};
export const modelImportOutput = envelope(z.strictObject({ ...batchImport, billing_currency_used: text }));
export const providerImportOutput = envelope(z.strictObject(batchImport));
export const modelSyncOutput = envelope(z.strictObject({
	updated: count, skipped: count, failed: z.array(z.strictObject({ model_id: text, message: text })),
}));
export const providerSyncOutput = envelope(z.strictObject({
	updated: count, skipped: count, failed: z.array(z.strictObject({ provider_id: text, message: text })),
}));

const diffStatus = z.enum(['added', 'changed', 'removed']);
const modelStatus = z.enum(['added', 'changed']);
const scalarField = z.strictObject({
	key: z.enum(['display_name', 'vendor', 'context_window', 'max_tokens', 'released_at', 'input_modalities', 'output_modalities']),
	status: modelStatus, current: nullableText, official: text, default_apply: z.boolean(),
});
const priceField = z.strictObject({
	key: z.literal('pricing_profile'), status: modelStatus,
	rows: z.array(z.strictObject({ path: text, status: diffStatus, current: nullableText, official: nullableText })),
	converted: z.boolean().optional(), default_apply: z.literal(false),
});
export const modelDiffOutput = envelope(z.strictObject({
	billing_currency: text, exchange_rate: z.number().optional(), models_with_diff: count,
	groups: z.array(z.strictObject({
		vendor: text, vendor_label: text,
		models: z.array(z.strictObject({
			model_id: text, display_name: nullableText, kind, routes_count: count, active_routes_count: count,
			fields: z.array(z.union([scalarField, priceField])), pricing_error: text.optional(),
		})),
	})),
}));
const providerKindLabels = { kind: text, label_en: text, label_zh: text, label_ja: text, label_ko: text, vendor_key: text, icon_key: text };
export const providerDiffOutput = envelope(z.strictObject({
	groups: z.array(z.strictObject({
		...providerKindLabels,
		providers: z.array(z.strictObject({
			provider_id: text, provider_name: text, status: z.enum(['active', 'disabled']), routes_count: count, active_routes_count: count,
			fields: z.array(z.strictObject({
				key: text.describe('Endpoint field key accepted by provider_sync_apply.'), protocol: text, status: diffStatus, default_apply: z.boolean(),
				rows: z.array(z.strictObject({ slot: text, status: diffStatus, current: nullableText, official: nullableText })),
			})),
		})),
	})),
	orphans: z.array(z.strictObject({ provider_id: text, provider_name: text, kind: text, routes_count: count, suggested_kind: nullableText })),
	kind_choices: z.array(z.strictObject(providerKindLabels)), providers_with_diff: count,
}));

export const providerQuotaOutput = envelope(z.strictObject({
	adapter: text, checkedAt: text, state: z.enum(['ok', 'low', 'exhausted', 'unknown']),
	balances: z.array(z.strictObject({ currency: text, total: z.number(), granted: z.number().optional(), paid: z.number().optional() })),
	windows: z.array(z.strictObject({
		id: text, unit: z.enum(['tokens', 'requests', 'currency', 'percent', 'credits']),
		used: z.number().optional(), limit: z.number().optional(), remaining: z.number().optional(),
		usedPercent: z.number().optional(), resetsAt: nullableText.optional(),
	})),
}));
