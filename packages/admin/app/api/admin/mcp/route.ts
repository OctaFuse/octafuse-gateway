import { resolveAdminRequestRuntime } from '@/lib/admin-request-runtime';
import { readMcpConfig, LIMITS } from '@/lib/admin-mcp/config';
import { acquireSlot, authenticateMcpRequest, checkBudget, checkDepth, readBoundedBody } from '@/lib/admin-mcp/guards';
import { byteLength, McpToolError, safeError } from '@/lib/admin-mcp/result';
import { recordMcpOperation } from '@/lib/admin-mcp/operation-log';
import type { McpContext } from '@/lib/admin-mcp/types';

export const dynamic = 'force-dynamic';
export async function POST(request: Request): Promise<Response> {
	const startedAt = Date.now();
	const requestId = crypto.randomUUID();
	const deadline = startedAt + LIMITS.durationMs;
	let release: (() => void) | undefined;
	let context: McpContext | undefined;
	try {
		const config = readMcpConfig(request);
		if (!config.enabled) return new Response(null, { status: 404 });
		const origin = request.headers.get('origin');
		if (origin && !config.origins.includes(origin)) throw new McpToolError('MCP_ORIGIN_DENIED', 403);
		if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') throw new McpToolError('MCP_UNSUPPORTED_MEDIA_TYPE', 415);
		if (!request.headers.get('accept')?.includes('application/json') || !request.headers.get('accept')?.includes('text/event-stream')) throw new McpToolError('MCP_NOT_ACCEPTABLE', 406);
		if (Number(request.headers.get('content-length')) > LIMITS.requestBytes) throw new McpToolError('MCP_BODY_TOO_LARGE', 413);
		release = acquireSlot('request');
		if (!/^Bearer\s+\S/.test(request.headers.get('authorization') ?? '')) throw new McpToolError('MCP_UNAUTHORIZED', 401);
		const runtime = await resolveAdminRequestRuntime(request);
		const identity = await authenticateMcpRequest(request, runtime);
		context = { requestId, startedAt, deadline, signal: request.signal, storage: runtime.storage, bindings: runtime.bindings, ctx: runtime.ctx, identity, modules: config.modules, logged: false, resolveProviderCredential: config.resolveProviderCredential, resolveServerConnection: config.resolveServerConnection };
		checkBudget(context);
		const bytes = await readBoundedBody(request, deadline);
		let parsed: unknown;
		try { parsed = JSON.parse(new TextDecoder().decode(bytes)); } catch { /* SDK supplies the standard parse error. */ }
		if (parsed !== undefined) {
			checkDepth(parsed);
			if (Array.isArray(parsed)) throw new McpToolError('MCP_BATCH_UNSUPPORTED');
			// Reserve a bounded protocol envelope before any business commit.
			if (parsed && typeof parsed === 'object' && 'id' in parsed && typeof parsed.id === 'string' && byteLength(parsed.id) > 1024) throw new McpToolError('MCP_REQUEST_ID_TOO_LARGE');
			if (parsed && typeof parsed === 'object' && 'method' in parsed && parsed.method === 'tools/call' && !('id' in parsed)) throw new McpToolError('MCP_TOOL_NOTIFICATION_UNSUPPORTED');
		}
		const headers = new Headers(request.headers);
		headers.delete('content-length');
		// Keep SDK initialization inside this request's error boundary. Disabled or
		// rejected requests must not load the protocol server and tool registry.
		const { handleMcpProtocol } = await import('@/lib/admin-mcp/protocol');
		return await handleMcpProtocol(new Request(request.url, { method: 'POST', headers, body: Uint8Array.from(bytes).buffer, signal: request.signal }), context, parsed);
	} catch (error) {
		const e = safeError(error);
		if (context && !context.logged) await recordMcpOperation({ tool: null, effect: 'protocol', outcome: 'failed', commit: 'not_applicable', code: e.code }, context);
		else if (!context) console.warn('admin_mcp.request_rejected', { request_id: requestId, code: e.code });
		return Response.json({ error: e.code, request_id: requestId }, { status: e.status, headers: e.retryAfter === undefined ? undefined : { 'Retry-After': String(e.retryAfter) } });
	} finally { release?.(); }
}

function methodNotAllowed() { return new Response(null, { status: 405, headers: { Allow: 'POST' } }); }
export const GET = methodNotAllowed;
export const DELETE = methodNotAllowed;
export const PUT = methodNotAllowed;
export const PATCH = methodNotAllowed;
export const HEAD = methodNotAllowed;
export const OPTIONS = methodNotAllowed;
