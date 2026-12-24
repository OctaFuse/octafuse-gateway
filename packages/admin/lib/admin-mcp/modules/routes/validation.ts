import { z } from 'zod';

export const routeId = z.string().min(1).max(256).describe('Exact route target ID from route_list; not a model or provider ID.');
export const poolId = z.string().min(1).max(256).describe('Exact route_pool_id from route_list; route_get does not provide pool policy or surfaces.');
const modelId = z.string().min(1).max(256).describe('Configured model ID from route_options or model_list; not a display name.');
const providerId = z.string().min(1).max(256).describe('Configured provider account ID from route_options or provider_list; not a template ID.');
const json = z.union([z.string(), z.record(z.string(), z.unknown())]).nullable()
	.refine((value) => !/\[REDACTED\]|%5BREDACTED%5D/i.test(JSON.stringify(value)), 'Do not save redacted output');
const fields = {
	provider_id: providerId,
	provider_model_name: z.string().min(1).describe('Upstream model name; catalog_models offers suggestions, not proof of upstream access.'),
	request_protocol: z.string().describe('Request surface protocol. Supply this and request_operation together for topology updates; validated by REST.'),
	request_operation: z.string().describe('Request surface operation; supply with request_protocol for topology updates, without guessing from the target.'),
	upstream_protocol: z.string().describe('Upstream protocol supported by the account endpoints; REST validates compatibility. Creation defaults to openai.'),
	upstream_operation: z.string().describe('Upstream operation; REST validates the protocol, model and adapter combination.'),
	adapter: z.string().describe('Exact compatible adapter ID; creation defaults to passthrough. Changing it requires complete request surface context.'),
	route_group: z.string().describe('Request surface group; creation defaults to default. Changing it requires complete request surface context.'),
	priority: z.number().describe('Priority tier; creation defaults to 0. No MCP reordering or rounding.'),
	weight: z.number().describe('Relative weight within a priority tier; creation defaults to 1. REST validates >= 1 and floors fractions.'),
	status: z.enum(['active', 'disabled']).describe('Creation defaults to active; explicitly use disabled for a staged target. Omitted PATCH keeps status.'),
	price_override: json.describe('Complete price override JSON object/string or null to clear. Factors are multipliers, not currency amounts; REST validates schedules and catalog compatibility.'),
	custom_params: json.describe('Complete headers/body/force_override configuration as object/string, or null to clear. Replaces the field; never save redacted output.'),
};
export const listInput = z.strictObject({ model_id: modelId.optional(), provider_id: providerId.optional() });
export const createInput = z.strictObject({ model_id: modelId, ...z.strictObject(fields).partial().shape,
	provider_id: providerId, provider_model_name: fields.provider_model_name });
export const updateInput = z.strictObject({ id: routeId,
	patch: z.strictObject(fields).partial().refine((patch) => Object.keys(patch).length > 0, 'Empty patch')
		.describe('At least one explicit field; omitted values are unchanged. ID, model_id and route_pool_id cannot be updated.'),
});
export const poolInput = z.strictObject({ pool_id: poolId,
	patch: z.strictObject({
		strategy: z.string().nullable().optional().describe('Pool strategy validated by REST; null or empty string clears the override, omission keeps it.'),
		tier_strategies: json.optional().describe('Complete priority-to-strategy JSON map; null or empty string clears overrides, omission keeps them.'),
		sticky_routing: z.strictObject({
			enabled: z.boolean().describe('Enable or disable sticky routing; submitting sticky_routing bumps the pool epoch.'),
			idle_ttl_seconds: z.number().int().min(60).max(86400).optional().describe('Idle binding TTL in seconds, 60–86400; REST uses 3600 when omitted.'),
		}).optional().describe('Complete sticky settings; submitting them invalidates old-epoch bindings without an extra reset call.'),
	}).refine((patch) => Object.keys(patch).length > 0, 'Empty patch').describe('At least one pool policy field; omitted fields remain unchanged.'),
});
export const stickyListInput = z.strictObject({ pool_id: poolId,
	page: z.number().int().min(1).optional().describe('Server-side page number starting at 1; omit for REST default 1.'),
	page_size: z.number().int().min(1).max(100).optional().describe('Bindings per page, 1–100; omit for REST default 20.'),
	route_target_id: routeId.optional().describe('Optional route target ID to filter bindings; not a provider ID.'),
});
export const lookupInput = z.strictObject({ pool_id: poolId, model_id: modelId,
	protocol: z.string().min(1).describe('Request surface protocol from route_list surfaces; query field is protocol, not request_protocol.'),
	user_id: z.string().min(1).max(256).optional().describe('Exact user UUID or REST external-pair identifier; provide either user_id or email. Prefer UUID because original Hono logs can contain the query.'),
	email: z.string().min(1).max(320).optional().describe('Exact user email; provide either email or user_id. REST resolves ambiguity; query may enter original Hono logs.'),
	route_group: z.string().optional().describe('Surface group from route_list; REST defaults to default when omitted.'),
	request_operation: z.string().optional().describe('Surface operation from route_list; omitted value uses the original wildcard rule.'),
}).refine((value) => (value.user_id !== undefined) !== (value.email !== undefined), {
	message: 'Provide exactly one of user_id or email', path: ['user_id'], params: { mcpRule: 'exclusive_user_identifier' },
});
export const clearInput = z.strictObject({ pool_id: poolId,
	affinity_hash: z.string().regex(/^[0-9a-fA-F]{64}$/).describe('64-character hexadecimal affinity_hash from route_sticky_list or route_sticky_lookup; never the plaintext affinity key.'),
});
