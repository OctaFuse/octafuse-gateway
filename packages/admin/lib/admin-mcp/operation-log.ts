import type { Commit, McpContext, ModuleResult } from './types';
import { byteLength } from './result';
import { LIMITS } from './config';

export type LogStatus = 'recorded' | 'failed' | 'unknown';
export type OperationEvent = {
	tool: string | null; effect: 'read' | 'write' | 'protocol'; outcome: string; commit: Commit;
	code?: string; result?: ModuleResult;
};

export async function recordMcpOperation(event: OperationEvent, context: McpContext): Promise<LogStatus> {
	if (context.logged) return 'failed';
	context.logged = true;
	const durationMs = Date.now() - context.startedAt;
	const ms = Math.min(1000, context.deadline - Date.now());
	// No unbounded background insert when the driver cannot enforce a local deadline.
	if (ms < 10 || context.storage.client.driver !== 'postgres') return 'failed';
	const summary = {
		http_status: event.result?.httpStatus,
		returned_count: typeof event.result?.data.count === 'number' ? event.result.data.count : undefined,
	};
	if (byteLength(summary) > LIMITS.logBytes - 2048) return 'failed';
	let insertStarted = false;
	try {
		await context.storage.client.raw.begin(async (tx) => {
			const remaining = Math.min(ms, context.deadline - Date.now());
			if (remaining < 10) throw new Error('log_budget');
			await tx`SELECT set_config('statement_timeout', ${String(remaining)}, true), set_config('lock_timeout', ${String(remaining)}, true)`;
			insertStarted = true;
			await tx`INSERT INTO mcp_admin_operation_logs
				(id, request_id, started_at, key_id, module_id, tool_name, operation_type, outcome, business_commit, duration_ms, error_code, summary_json)
				VALUES (${crypto.randomUUID()}, ${context.requestId}, ${new Date(context.startedAt).toISOString()}, ${context.identity.keyId},
				${event.effect === 'protocol' ? null : context.moduleId ?? null}, ${event.tool && /^[a-z][a-z0-9_]{1,63}$/.test(event.tool) ? event.tool : null},
				${event.effect}, ${event.outcome}, ${event.commit}, ${durationMs}, ${event.code ?? null}, ${JSON.stringify(summary)})`;
		});
		return 'recorded';
	} catch (error) {
		console.warn('admin_mcp.log_unavailable', { request_id: context.requestId });
		return !insertStarted || /^[0-9A-Z]{5}$/.test((error as { code?: string })?.code ?? '') ? 'failed' : 'unknown';
	}
}
