import type { StorageContext } from '@octafuse/core';
import type { z } from 'zod';
import type { AdminBindings } from '@/lib/admin-env';
import type { AdminIdentity } from '@/lib/auth';

// Only for the existing log column. REST does not provide transaction receipts.
export type Commit = 'not_applicable' | 'not_started' | 'unknown';
export type Outcome = 'success' | 'no_change' | 'partial' | 'failed' | 'unknown';
export type ModuleResult = {
	data: Record<string, unknown>;
	outcome?: Outcome;
	httpStatus?: number;
	error?: { code: string; message: string };
	retryAfter?: number;
};
export type PermissionRef = { method: 'GET' | 'POST' | 'PATCH' | 'DELETE'; path: string };
export type McpContext = {
	requestId: string;
	startedAt: number;
	deadline: number;
	signal: AbortSignal;
	storage: StorageContext;
	bindings: AdminBindings;
	ctx?: ExecutionContext;
	identity: Extract<AdminIdentity, { type: 'api_key' }>;
	modules: readonly string[];
	logged: boolean;
	retryAfter?: number;
	moduleId?: string;
	resolveProviderCredential?: (reference: string) => string | undefined;
	resolveServerConnection?: (reference: string) => { url: string; authHeaders: Record<string, string> } | undefined;
	/** Dispatch may have written even if the response cannot be read. */
	dispatched?: boolean;
	operation?: ModuleResult;
};
export type ToolDefinition = {
	moduleId: string;
	title?: string;
	description: string;
	annotations: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean };
	effect: 'read' | 'write';
	permissionRefs: readonly PermissionRef[];
	input: z.ZodType;
	output: z.ZodType;
	execute: (input: unknown, context: McpContext) => Promise<ModuleResult>;
};
