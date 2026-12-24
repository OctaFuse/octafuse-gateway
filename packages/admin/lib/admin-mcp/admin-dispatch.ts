import { z } from 'zod';
import { checkBudget } from './guards';
import { LIMITS } from './config';
import { McpToolError } from './result';
import { projectRestEnvelope } from './projection';
import type { McpContext, ModuleResult, PermissionRef, ToolDefinition } from './types';

// A closed registry: neither URL, method, identity nor bindings are tool arguments.
export const adminOperations = {
	model_list: ['GET', '/admin/models'], model_get: ['GET', '/admin/models/:id'],
	model_import_catalog: ['GET', '/admin/models/import/catalog'], model_sync_diff: ['GET', '/admin/models/sync/diff'],
	model_create: ['POST', '/admin/models'], model_update: ['PATCH', '/admin/models/:id'], model_delete: ['DELETE', '/admin/models/:id'],
	model_import: ['POST', '/admin/models/import'], model_sync_apply: ['POST', '/admin/models/sync/apply'],
	provider_list: ['GET', '/admin/providers'], provider_get: ['GET', '/admin/providers/:id'], provider_quota: ['GET', '/admin/providers/:id/quota'],
	provider_create: ['POST', '/admin/providers'], provider_update: ['PATCH', '/admin/providers/:id'],
	provider_import_catalog: ['GET', '/admin/providers/import/catalog'], provider_import: ['POST', '/admin/providers/import'],
	provider_sync_diff: ['GET', '/admin/providers/sync/diff'], provider_sync_apply: ['POST', '/admin/providers/sync/apply'],
	route_list: ['GET', '/admin/routes'], route_get: ['GET', '/admin/routes/:id'], route_options: ['GET', '/admin/routes/options'],
	route_create: ['POST', '/admin/routes'], route_update: ['PATCH', '/admin/routes/:id'], route_delete: ['DELETE', '/admin/routes/:id'],
	route_pool_update: ['PATCH', '/admin/routes/pools/:poolId'],
	route_sticky_summary: ['GET', '/admin/routes/pools/:poolId/sticky/bindings/summary'],
	route_sticky_list: ['GET', '/admin/routes/pools/:poolId/sticky/bindings'],
	route_sticky_lookup: ['GET', '/admin/routes/pools/:poolId/sticky/bindings/lookup'],
	route_sticky_clear: ['DELETE', '/admin/routes/pools/:poolId/sticky/bindings/:affinityHash'],
	route_sticky_reset: ['POST', '/admin/routes/pools/:poolId/sticky/reset'],
	mcp_server_list: ['GET', '/admin/mcp-servers'], mcp_server_get: ['GET', '/admin/mcp-servers/:id'],
	mcp_server_create: ['POST', '/admin/mcp-servers'], mcp_server_update: ['PATCH', '/admin/mcp-servers/:id'],
	mcp_server_delete: ['DELETE', '/admin/mcp-servers/:id'], mcp_server_test: ['POST', '/admin/mcp-servers/:id/test'],
	mcp_server_sync: ['POST', '/admin/mcp-servers/:id/sync'],
	mcp_item_set_status: ['POST', '/admin/mcp-servers/:id/items/status'],
	mcp_item_set_pricing: ['PATCH', '/admin/mcp-servers/:id/items/:itemId'],
	mcp_item_accept: ['POST', '/admin/mcp-servers/:id/items/:itemId/accept'],
	mcp_items_accept: ['POST', '/admin/mcp-servers/:id/items/accept'],
} as const;
type Operation = keyof typeof adminOperations;
const operationModules: Record<Operation, 'models' | 'providers' | 'routes' | 'mcp_servers'> = {
	model_list: 'models', model_get: 'models', model_import_catalog: 'models', model_sync_diff: 'models',
	model_create: 'models', model_update: 'models', model_delete: 'models', model_import: 'models', model_sync_apply: 'models',
	provider_list: 'providers', provider_get: 'providers', provider_quota: 'providers', provider_create: 'providers',
	provider_update: 'providers', provider_import_catalog: 'providers', provider_import: 'providers', provider_sync_diff: 'providers', provider_sync_apply: 'providers',
	route_list: 'routes', route_get: 'routes', route_options: 'routes', route_create: 'routes', route_update: 'routes', route_delete: 'routes',
	route_pool_update: 'routes', route_sticky_summary: 'routes', route_sticky_list: 'routes', route_sticky_lookup: 'routes', route_sticky_clear: 'routes', route_sticky_reset: 'routes',
	mcp_server_list: 'mcp_servers', mcp_server_get: 'mcp_servers', mcp_server_create: 'mcp_servers', mcp_server_update: 'mcp_servers',
	mcp_server_delete: 'mcp_servers', mcp_server_test: 'mcp_servers', mcp_server_sync: 'mcp_servers',
	mcp_item_set_status: 'mcp_servers', mcp_item_set_pricing: 'mcp_servers', mcp_item_accept: 'mcp_servers', mcp_items_accept: 'mcp_servers',
};
const queryKeys: Partial<Record<Operation, readonly string[]>> = {
	model_import_catalog: ['vendor'], route_list: ['model_id', 'provider_id'],
	route_sticky_list: ['page', 'page_size', 'route_target_id'],
	route_sticky_lookup: ['user_id', 'email', 'model_id', 'route_group', 'protocol', 'request_operation'],
};
type Arguments = { id?: string; params?: { poolId?: string; affinityHash?: string; itemId?: string }; query?: Record<string, string | number | undefined>; body?: Record<string, unknown> };

function operationPath(template: string, args: Arguments): string {
	const params: Record<string, string | undefined> = { ...(args.id === undefined ? {} : { id: args.id }), ...args.params };
	const names = [...template.matchAll(/:([A-Za-z]+)/g)].map((match) => match[1]);
	if (Object.keys(params).some((name) => !names.includes(name))) throw new McpToolError('MCP_INVALID_RESOURCE_ID');
	return template.replace(/:([A-Za-z]+)/g, (_, name: string) => resourceSegment(params[name] ?? ''));
}

export function resourceSegment(id: string): string {
	if (!id || !id.trim() || id === '.' || id === '..' || /[\x00-\x1f\x7f]/.test(id)) throw new McpToolError('MCP_INVALID_RESOURCE_ID');
	return encodeURIComponent(id);
}
async function readResponse(response: Response): Promise<Record<string, unknown>> {
	const reader = response.body?.getReader();
	if (!reader) throw new McpToolError('MCP_INVALID_REST_RESPONSE', 502);
	const chunks: Uint8Array[] = [];
	let size = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			size += value.byteLength;
			if (size > LIMITS.responseBytes) { await reader.cancel(); throw new McpToolError('MCP_OUTPUT_TOO_LARGE', 413); }
			chunks.push(value);
		}
	} finally { reader.releaseLock(); }
	const bytes = new Uint8Array(size);
	let offset = 0;
	for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
	let json: unknown;
	try { json = JSON.parse(new TextDecoder().decode(bytes)); } catch { throw new McpToolError('MCP_INVALID_REST_RESPONSE', 502); }
	if (!json || typeof json !== 'object' || Array.isArray(json) || typeof (json as Record<string, unknown>).success !== 'boolean') throw new McpToolError('MCP_INVALID_REST_RESPONSE', 502);
	return json as Record<string, unknown>;
}

async function dispatch(operation: Operation, args: Arguments, context: McpContext): Promise<ModuleResult> {
	const [method, template] = adminOperations[operation];
	const path = operationPath(template, args);
	const url = new URL(path, 'http://admin.internal');
	for (const [key, value] of Object.entries(args.query ?? {})) {
		if (!(queryKeys[operation] ?? []).includes(key)) throw new McpToolError('MCP_INVALID_ARGUMENTS');
		if (value !== undefined) url.searchParams.set(key, String(value));
	}
	const request = new Request(url, { method, signal: context.signal,
		...(args.body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(args.body) }),
	});
	// Import inside the MCP request boundary; existing Hono code stays untouched.
	const { getAdminApp } = await import('@/lib/admin-app');
	checkBudget(context);
	const bindings = { ...context.bindings, STORAGE_CONTEXT: context.storage, ADMIN_IDENTITY: context.identity };
	context.dispatched = true;
	const app = getAdminApp();
	const response = await (context.ctx ? app.fetch(request, bindings, context.ctx) : app.fetch(request, bindings));
	const envelope = await readResponse(response);
	const failed = (envelope.data as { failed?: unknown } | undefined)?.failed;
	const outcome = !response.ok || !envelope.success ? 'failed' : Array.isArray(failed) && failed.length ? 'partial' : 'success';
	const stableCode = response.headers.get('X-OctaFuse-Error-Code') ?? envelope.code;
	const code = typeof stableCode === 'string' && /^[A-Za-z][A-Za-z0-9_.-]{0,79}$/.test(stableCode) ? stableCode : `MCP_REST_HTTP_${response.status}`;
	const retry = Number(response.headers.get('Retry-After'));
	// Save the business report before projection/serialization can fail.
	const result: ModuleResult = { data: {}, outcome, httpStatus: response.status,
		...(outcome === 'failed' ? { error: { code, message: code } } : {}),
		...(response.headers.has('Retry-After') && Number.isFinite(retry) && retry >= 0 ? { retryAfter: retry } : {}),
	};
	context.operation = result;
	result.data = projectRestEnvelope(operation, envelope);
	return result;
}

export const readAnnotations = Object.freeze({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true });
export const writeAnnotations = Object.freeze({ readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true });

export function routeTool<T>(operation: Operation, description: string, input: z.ZodType<T>, output: z.ZodType,
	annotations: ToolDefinition['annotations'], map: (input: T, context: McpContext) => Arguments): ToolDefinition {
	const [method, path] = adminOperations[operation];
	const moduleId = operationModules[operation];
	const effect = method === 'GET' ? 'read' : 'write';
	const postgresWrite = (moduleId === 'models' || moduleId === 'routes' || moduleId === 'mcp_servers') && effect === 'write';
	const backend = postgresWrite ? ` ${moduleId === 'models' ? 'Model' : moduleId === 'routes' ? 'Route' : 'MCP server'} writes require Postgres.` : '';
	return { moduleId, description: `${description}${backend}`, annotations,
		input, output, effect,
		permissionRefs: [{ method, path: path.replace(/:[A-Za-z]+/g, 'mcp-target') } as PermissionRef],
		execute: async (value, context) => {
			if (postgresWrite && context.storage.client.driver !== 'postgres') throw new McpToolError('MCP_WRITES_UNAVAILABLE_FOR_BACKEND', 503);
			return dispatch(operation, map(value as T, context), context);
		},
	};
}
