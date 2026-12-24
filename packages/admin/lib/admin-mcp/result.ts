import type { Commit, McpContext, ModuleResult } from './types';
import { LIMITS } from './config';
import { z } from 'zod';

export const restEnvelopeSchema = z.record(z.string(), z.unknown());
export function resultSchema(data: z.ZodType) {
	return z.strictObject({
		ok: z.boolean(), outcome: z.enum(['success', 'no_change', 'partial', 'failed', 'unknown']),
		data,
		error: z.strictObject({ code: z.string(), message: z.string() }).optional(),
		meta: z.strictObject({
			contract_version: z.literal('2'), module: z.string().nullable(), tool: z.string(), request_id: z.string(),
			logging_status: z.enum(['recorded', 'failed', 'unknown']),
			http_status: z.number().int().optional(), retry_after_seconds: z.number().optional(),
		}),
	});
}
export class McpToolError extends Error {
	constructor(public readonly code: string, public readonly status = 400, public readonly commit?: Commit, public readonly retryAfter?: number) { super(code); }
}
export function safeError(error: unknown): McpToolError {
	return error instanceof McpToolError ? error : new McpToolError('MCP_OPERATION_FAILED', 503);
}
export function byteLength(value: unknown): number {
	return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}
export function toolResult(name: string, context: McpContext, result: ModuleResult, loggingStatus: string, code?: string, retryAfter?: number) {
	const outcome = result.outcome ?? 'success';
	const error = code ? { code, message: code } : result.error;
	const payload = {
		ok: !error && (outcome === 'success' || outcome === 'no_change'), outcome,
		...(error ? { error } : {}), data: result.data,
		meta: {
			contract_version: '2' as const, module: context.moduleId ?? null, tool: name, request_id: context.requestId,
			logging_status: loggingStatus,
			...(result.httpStatus === undefined ? {} : { http_status: result.httpStatus }),
			...((retryAfter ?? result.retryAfter) === undefined ? {} : { retry_after_seconds: retryAfter ?? result.retryAfter }),
		},
	};
	const response = { content: [{ type: 'text' as const, text: JSON.stringify(payload) }], structuredContent: payload, isError: !payload.ok };
	if (byteLength(response) > LIMITS.responseBytes - 4096) throw new McpToolError('MCP_OUTPUT_TOO_LARGE', 413);
	return response;
}
