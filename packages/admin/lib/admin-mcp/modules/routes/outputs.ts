import { z } from 'zod';
import { envelope } from '../../outputs';

const text = z.string();
const nullableText = text.nullable();
const count = z.number().int().nonnegative();
const row = {
	id: text.describe('Route target ID for route_get/update/delete.'), model_id: text, provider_id: text, provider_model_name: text,
	priority: z.number(), status: text, route_group: text.optional(), weight: z.number().optional(),
	price_override: nullableText.describe('Serialized price override JSON; no coercion into an object.'),
	custom_params: nullableText.describe('Serialized request configuration; redacted values must not be saved back.'),
	upstream_protocol: text, route_pool_id: nullableText.optional(), upstream_operation: text.optional(), adapter: text.optional(),
};
export const routeListOutput = envelope(z.array(z.strictObject({ ...row,
	surfaces: nullableText.describe('Serialized request surface array; use its protocol/operation for topology changes and sticky lookups.'),
	pool_name: nullableText, pool_strategy: nullableText, pool_tier_strategies: nullableText, pool_status: nullableText,
	pool_sticky_enabled: z.union([z.boolean(), z.number()]).nullable().optional(),
	pool_sticky_idle_ttl_seconds: z.number().nullable().optional(), pool_sticky_epoch: z.number().nullable().optional(),
	model_name: nullableText, provider_name: nullableText,
})), { count });
export const routeGetOutput = envelope(z.strictObject({ ...row, created_at: text.optional() }));
export const routeOptionsOutput = envelope(z.strictObject({
	models: z.array(z.strictObject({
		id: text, display_name: nullableText, vendor: text, context_window: z.number().nullable(), max_tokens: z.number().nullable(),
		tags: text, input_modalities: nullableText, output_modalities: nullableText, pricing_profile: nullableText, route_policy: nullableText,
	})),
	providers: z.array(z.strictObject({
		id: text, name: text, kind: text, status: text, vendor_key: text, icon_key: text,
		kind_labels: z.strictObject({ en: nullableText, zh: nullableText, ja: nullableText.optional(), ko: nullableText.optional() }).optional(),
		capabilities: z.record(text, z.array(text)),
		catalog_models: z.array(z.strictObject({ id: text, label: text, model_id: text.optional(), operations: z.array(text).optional() })).optional(),
		endpoints: nullableText.optional().describe('Only present when the original REST permission check allows providers.read; recursively redacted.'),
	})),
	globalRouteStrategy: nullableText.describe('Original global override or null, not a computed effective strategy for each route.'),
}));
export const stickySummaryOutput = envelope(z.strictObject({
	total_active: count, stale_count: count,
	targets: z.array(z.strictObject({ route_target_id: text, active_count: count, share: z.number(), last_updated_at: nullableText })),
}));
export const stickyListOutput = envelope(z.strictObject({
	items: z.array(z.strictObject({
		affinity_hash: text, user_id: nullableText, model_id: nullableText, route_group: nullableText, protocol: nullableText,
		route_target_id: text, expires_at: text, remaining_seconds: count, updated_at: nullableText,
	})), total: count, page: count, page_size: count,
}));
export const stickyLookupOutput = envelope(z.strictObject({
	user_id: text, affinity_hash: text,
	binding: z.strictObject({ route_target_id: text, expires_at: text, pool_epoch: z.number(), remaining_seconds: count,
		epoch_valid: z.boolean(), expired: z.boolean() }).nullable().describe('Null means no binding for the resolved context, not an error.'),
}));
export const stickyClearOutput = envelope(z.strictObject({ cleared: z.boolean().describe('False is a successful no-binding result, not a missing-resource error.') }));
export const stickyResetOutput = envelope(z.strictObject({ sticky_epoch: z.number().describe('New epoch; historical binding rows are not immediately deleted.') }));
