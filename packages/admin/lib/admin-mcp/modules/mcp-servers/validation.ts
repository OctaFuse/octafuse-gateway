import { z } from 'zod';
import { McpToolError } from '../../result';
import type { McpContext } from '../../types';

export const serverId = z.string().min(1).max(256).describe('Database server ID from mcp_server_list, not slug.');
export const itemId = z.string().min(1).max(256).describe('Database item ID from mcp_server_get, not upstream name or sync summary label.');
export const ids = z.array(itemId).min(1).max(50).describe('1–50 database item IDs from this server detail; no automatic batching. Status updates count duplicates; batch acceptance counts unique IDs.');
const connection = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/)
	.describe('Deployment-allowlisted connection alias resolving to complete url/authHeaders; never a URL, token or environment variable name. Empty header map clears auth; existing same-name empty values keep old values under REST rules.');
// Pricing compatibility and billing validation remain owned by the original REST parser.
export const pricing = z.record(z.string(), z.unknown()).refine((value) => !/\[REDACTED\]|%5BREDACTED%5D/i.test(JSON.stringify(value)), 'Do not save redacted output')
	.describe('Complete REST pricing object in configured billing currency per request; v2 standard/chargedFactor/meteredFactor or legacy v1 prices. Replaces the entire rule; REST validates modes and fields.');
const fields = {
	name: z.string().optional().describe('Display name; REST trims and validates, omitted PATCH keeps it.'),
	description: z.string().nullable().optional().describe('Operator description; null/empty clears, omitted PATCH keeps it.'),
	connection_ref: connection.optional(),
	status: z.enum(['active', 'disabled']).optional().describe('Server status, distinct from item enabled/disabled. Creation defaults to active in REST; omitted PATCH keeps it.'),
	pricing: pricing.optional(),
	timeoutMs: z.number().optional().describe('Upstream request timeout in milliseconds, REST range 1000–120000; creation default 30000. Does not extend the management MCP budget.'),
	maxResponseBytes: z.number().optional().describe('Upstream response budget in bytes, REST range 1000–8000000; creation default 1048576. Does not extend the management MCP output budget.'),
};
export const createInput = z.strictObject({ ...fields,
	slug: z.string().describe('New immutable server slug, REST validates lowercase naming, reserved words and length 1–40.'),
	name: z.string().describe('New server display name, required and nonempty under REST validation.'),
	connection_ref: connection,
});
export const patchInput = z.strictObject(fields).refine((patch) => Object.keys(patch).length > 0, 'Empty patch')
	.describe('At least one field; omitted fields remain unchanged. Slug cannot be changed.');

export function connectionBody<T extends { connection_ref?: string }>(input: T, context: McpContext): Omit<T, 'connection_ref'> & { url?: string; authHeaders?: Record<string, string> } {
	const { connection_ref, ...body } = input;
	if (connection_ref === undefined) return body;
	const resolved = context.resolveServerConnection?.(connection_ref);
	if (!resolved) throw new McpToolError('MCP_SERVER_CONNECTION_UNAVAILABLE', 409, undefined, undefined,
		'Configure a valid deployment-allowlisted connection_ref with complete url and authHeaders, then submit explicitly.');
	return { ...body, url: resolved.url, authHeaders: resolved.authHeaders };
}
