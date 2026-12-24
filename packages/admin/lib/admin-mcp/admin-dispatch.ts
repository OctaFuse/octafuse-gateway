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
} as const;
type Operation = keyof typeof adminOperations;
type Arguments = { id?: string; query?: { vendor?: string }; body?: Record<string, unknown> };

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
	const path = template.includes(':id') ? template.replace(':id', resourceSegment(args.id ?? '')) : template;
	const url = new URL(path, 'http://admin.internal');
	if (args.query?.vendor !== undefined) url.searchParams.set('vendor', args.query.vendor);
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
	const moduleId = operation.startsWith('model_') ? 'models' : 'providers';
	const effect = method === 'GET' ? 'read' : 'write';
	const backend = moduleId === 'models' && effect === 'write' ? ' Model writes require Postgres.' : '';
	return { moduleId, description: `${description}${backend}`, annotations,
		input, output, effect,
		permissionRefs: [{ method, path: path.replace(':id', 'mcp-target') } as PermissionRef],
		execute: async (value, context) => {
			if (moduleId === 'models' && effect === 'write' && context.storage.client.driver !== 'postgres') throw new McpToolError('MCP_WRITES_UNAVAILABLE_FOR_BACKEND', 503);
			return dispatch(operation, map(value as T, context), context);
		},
	};
}
