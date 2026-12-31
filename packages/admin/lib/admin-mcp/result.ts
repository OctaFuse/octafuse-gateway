import type { McpContext, ModuleResult } from './types';
import { LIMITS } from './config';
import { z } from 'zod';

const errorSchema = z.strictObject({ code: z.string(), message: z.string().describe('Safe error explanation and correction guidance.') });
export function resultSchema(data: z.ZodType) {
	const common = z.strictObject({
		ok: z.boolean(), outcome: z.enum(['success', 'no_change', 'partial', 'failed', 'unknown']),
		data: z.unknown().describe('Projected REST envelope; business object or array is usually in data.data.'),
		error: errorSchema.optional(),
		meta: z.strictObject({
			contract_version: z.literal('2'), module: z.string().nullable(), tool: z.string(), request_id: z.string(),
			http_status: z.number().int().optional(), retry_after_seconds: z.number().optional(),
		}),
	});
	// Empty data is only legal with an explicit tool error. In particular an
	// output failure after a successful write can retain outcome=success.
	return z.intersection(common, z.union([
		z.looseObject({ data }),
		z.looseObject({ ok: z.literal(false), error: errorSchema, data: z.strictObject({}) }),
	]));
}
export class McpToolError extends Error {
	constructor(public readonly code: string, public readonly status = 400, public readonly retryAfter?: number,
		public readonly publicMessage?: string) { super(code); }
}
export function safeError(error: unknown): McpToolError {
	return error instanceof McpToolError ? error : new McpToolError('MCP_OPERATION_FAILED', 503);
}
export function byteLength(value: unknown): number {
	return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}
const safeMessages: Readonly<Record<string, string>> = {
	MCP_PERMISSION_DENIED: 'The integration key does not have permission for this operation.',
	MCP_INVALID_OUTPUT: 'Unable to validate the returned data. For writes, verify the object state before further action.',
	MCP_OUTPUT_TOO_LARGE: 'The full result exceeds the response limit. Use a detail tool or a supported vendor filter where available.',
	MCP_BUSY: 'MCP capacity is busy. This call was not dispatched.',
	MCP_REQUEST_CANCELLED: 'The request was cancelled before a result could be returned.',
	MCP_DEADLINE_EXCEEDED: 'The request budget expired before a result could be returned.',
};
export function toolResult(name: string, context: McpContext, result: ModuleResult) {
	const outcome = result.outcome ?? 'success';
	const error = result.error;
	const payload = {
		ok: !error && (outcome === 'success' || outcome === 'no_change'), outcome,
		...(error ? { error } : {}), data: result.data,
		meta: {
			contract_version: '2' as const, module: context.moduleId ?? null, tool: name, request_id: context.requestId,
			...(result.httpStatus === undefined ? {} : { http_status: result.httpStatus }),
			...(result.retryAfter === undefined ? {} : { retry_after_seconds: result.retryAfter }),
		},
	};
	const response = { content: [{ type: 'text' as const, text: JSON.stringify(payload) }], structuredContent: payload, isError: !payload.ok };
	if (byteLength(response) > LIMITS.responseBytes - 4096) throw new McpToolError('MCP_OUTPUT_TOO_LARGE', 413);
	return response;
}

export function errorResult(error: McpToolError, dispatchedWrite: boolean, receipt?: ModuleResult): ModuleResult {
	const message = error.publicMessage ?? safeMessages[error.code] ?? error.code;
	const outcome = dispatchedWrite ? receipt?.outcome ?? 'unknown' : 'failed';
	const guidance = outcome === 'unknown' ? ' The execution result is unknown.' : '';
	return {
		data: {},
		outcome,
		httpStatus: receipt?.httpStatus,
		retryAfter: error.retryAfter,
		error: { code: error.code, message: dispatchedWrite ? `${message}${guidance} Verify the object state before further action. Do not automatically retry writes.` : message },
	};
}
