import { authenticateAdminRequest } from '@/lib/auth';
import { authorizeAdminRequest } from '@/lib/admin-authorize';
import type { McpContext, ToolDefinition } from './types';
import type { resolveAdminRequestRuntime } from '@/lib/admin-request-runtime';
import { LIMITS } from './config';
import { McpToolError } from './result';

let requests = 0;
let writes = 0;
export function acquireSlot(kind: 'request' | 'write'): () => void {
	if (kind === 'request' ? requests >= LIMITS.requests : writes >= LIMITS.writes) throw new McpToolError('MCP_BUSY', 429);
	if (kind === 'request') requests++; else writes++;
	let released = false;
	return () => { if (!released) { released = true; if (kind === 'request') requests--; else writes--; } };
}

export function checkBudget(context: Pick<McpContext, 'deadline' | 'signal'>, reserveMs = 0) {
	if (context.signal.aborted || Date.now() + reserveMs >= context.deadline) throw new McpToolError('MCP_DEADLINE_EXCEEDED', 503);
}

export async function authenticateMcpRequest(request: Request, runtime: Awaited<ReturnType<typeof resolveAdminRequestRuntime>>) {
	if (!/^Bearer\s+\S/.test(request.headers.get('authorization') ?? '')) throw new McpToolError('MCP_UNAUTHORIZED', 401);
	let identity;
	try { identity = await authenticateAdminRequest(request, runtime.storage.repositories, runtime.bindings.ADMIN_USERNAME); }
	catch { throw new McpToolError('MCP_AUTH_UNAVAILABLE', 503); }
	if (identity?.type !== 'api_key') throw new McpToolError('MCP_UNAUTHORIZED', 401);
	return identity;
}

export async function authorizeMcpTool(tool: ToolDefinition, context: McpContext): Promise<boolean> {
	for (const ref of tool.permissionRefs) {
		checkBudget(context);
		let result;
		try { result = await authorizeAdminRequest(new Request(`http://admin.internal${ref.path}`, { method: ref.method }), context.identity, context.storage.repositories, context.bindings.ADMIN_RBAC_PRESETS_JSON); }
		catch { throw new McpToolError('MCP_AUTH_UNAVAILABLE', 503); }
		if (result instanceof Response) {
			if (result.status === 403) return false;
			throw new McpToolError('MCP_AUTH_UNAVAILABLE', 503);
		}
	}
	return true;
}

export function checkDepth(value: unknown, depth = 0): void {
	if (depth > LIMITS.depth) throw new McpToolError('MCP_INPUT_TOO_DEEP', 400);
	if (value && typeof value === 'object') for (const item of Object.values(value)) checkDepth(item, depth + 1);
}

export async function readBoundedBody(request: Request, deadline: number): Promise<Uint8Array> {
	if (Number(request.headers.get('content-length')) > LIMITS.requestBytes) throw new McpToolError('MCP_BODY_TOO_LARGE', 413);
	const reader = request.body?.getReader();
	if (!reader) return new Uint8Array();
	const chunks: Uint8Array[] = [];
	let size = 0;
	const timer = setTimeout(() => { void reader.cancel().catch(() => {}); }, Math.max(1, deadline - Date.now()));
	try {
		while (true) {
			checkBudget({ deadline, signal: request.signal });
			const { done, value } = await reader.read();
			if (done) break;
			size += value.byteLength;
			if (size > LIMITS.requestBytes) { await reader.cancel(); throw new McpToolError('MCP_BODY_TOO_LARGE', 413); }
			chunks.push(value);
		}
		checkBudget({ deadline, signal: request.signal });
		const bytes = new Uint8Array(size);
		let offset = 0;
		for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
		return bytes;
	} finally { clearTimeout(timer); reader.releaseLock(); }
}
