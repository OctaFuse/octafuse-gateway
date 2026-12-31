import { z } from 'zod';
export const serverId = z.string().min(1).max(256).describe('Database server ID from mcp_server_list, not slug.');
export const itemId = z.string().min(1).max(256).describe('Database item ID from mcp_server_get, not upstream name or sync summary label.');
export const ids = z.array(itemId).min(1).max(50).describe('1–50 database item IDs from this server detail; no automatic batching. Status updates count duplicates; batch acceptance counts unique IDs.');
// Pricing compatibility and billing validation remain owned by the original REST parser.
export const pricing = z.record(z.string(), z.unknown()).refine((value) => !/\[REDACTED\]|%5BREDACTED%5D/i.test(JSON.stringify(value)), 'Do not save redacted output')
	.describe('Complete REST pricing object in configured billing currency per request; v2 standard/chargedFactor/meteredFactor or legacy v1 prices. Replaces the entire rule; REST validates modes and fields.');
const fields = {
	name: z.string().optional().describe('Display name; REST trims and validates, omitted PATCH keeps it.'),
	description: z.string().nullable().optional().describe('Operator description; null/empty clears, omitted PATCH keeps it.'),
	status: z.enum(['active', 'disabled']).optional().describe('Server status, distinct from item enabled/disabled. Omitted PATCH keeps it.'),
	pricing: pricing.optional(),
	timeoutMs: z.number().optional().describe('Upstream request timeout in milliseconds, REST range 1000–120000. Does not extend the management MCP budget.'),
	maxResponseBytes: z.number().optional().describe('Upstream response budget in bytes, REST range 1000–8000000. Does not extend the management MCP output budget.'),
};
export const patchInput = z.strictObject(fields).refine((patch) => Object.keys(patch).length > 0, 'Empty patch')
	.describe('At least one field; omitted fields remain unchanged. Slug cannot be changed.');
