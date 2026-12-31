import { authenticateAdminRequest } from '@/lib/auth';
import { authorizeAdminRequest } from '@/lib/admin-authorize';
import type { McpContext, ToolDefinition } from './types';
import type { resolveAdminRequestRuntime } from '@/lib/admin-request-runtime';
import { LIMITS } from './config';
import { McpToolError } from './result';

let requests = 0;
let writes = 0;
export function acquireSlot(kind: 'request' | 'write'): () => void {
	if (kind === 'request' ? requests >= LIMITS.requests : writes >= LIMITS.writes) throw new McpToolError('MCP_BUSY', 429, 1);
	if (kind === 'request') requests++; else writes++;
	let released = false;
	return () => { if (!released) { released = true; if (kind === 'request') requests--; else writes--; } };
}

export function checkBudget(context: Pick<McpContext, 'deadline' | 'signal'>) {
	if (context.signal.aborted) throw new McpToolError('MCP_REQUEST_CANCELLED', 408);
	if (Date.now() >= context.deadline) throw new McpToolError('MCP_DEADLINE_EXCEEDED', 503);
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
		try { result = await authorizeAdminRequest(new Request(`http://admin.internal${ref.path}`, { method: ref.method }), context.identity, context.storage.repositories); }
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
	const budget = { deadline, signal: request.signal };
	if (request.body) return readBoundedStream(request.body, budget, LIMITS.requestBytes, 'MCP_BODY_TOO_LARGE');
	checkBudget(budget);
	return new Uint8Array();
}

export async function readBoundedStream(
	stream: ReadableStream<Uint8Array>,
	budget: Pick<McpContext, 'deadline' | 'signal'>,
	maxBytes: number,
	sizeError: 'MCP_BODY_TOO_LARGE' | 'MCP_OUTPUT_TOO_LARGE',
): Promise<Uint8Array> {
	const reader = stream.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	// cancel() settles a pending read even if the underlying source's cleanup stalls.
	const cancel = () => { void reader.cancel().catch(() => {}); };
	const timer = setTimeout(cancel, Math.max(0, budget.deadline - Date.now()));
	budget.signal.addEventListener('abort', cancel, { once: true });
	try {
		checkBudget(budget);
		while (true) {
			const { done, value } = await reader.read();
			checkBudget(budget);
			if (done) break;
			size += value.byteLength;
			if (size > maxBytes) throw new McpToolError(sizeError, 413);
			chunks.push(value);
		}
		const bytes = new Uint8Array(size);
		let offset = 0;
		for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
		return bytes;
	} catch (error) {
		cancel();
		checkBudget(budget);
		throw error;
	} finally {
		clearTimeout(timer);
		budget.signal.removeEventListener('abort', cancel);
		reader.releaseLock();
	}
}
