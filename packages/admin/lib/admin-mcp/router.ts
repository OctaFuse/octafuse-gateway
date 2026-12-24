import { z } from 'zod';
import { ErrorCode, McpError, type Tool } from '@modelcontextprotocol/sdk/types.js';
import { acquireSlot, authorizeMcpTool, checkBudget, checkDepth } from './guards';
import { McpToolError, resultSchema, safeError, toolResult } from './result';
import { recordMcpOperation } from './operation-log';
import { inputErrorMessage } from './input-error';
import type { McpContext, ModuleResult, ToolDefinition } from './types';
import { modelListTool, modelGetTool, modelImportCatalogTool, modelSyncDiffTool, modelImportTool, modelSyncApplyTool, modelCreateTool, modelUpdateTool, modelDeleteTool } from './modules/models/tools';
import { providerListTool, providerGetTool, providerQuotaTool, providerCreateTool, providerImportCatalogTool, providerImportTool, providerUpdateTool, providerSyncDiffTool, providerSyncApplyTool } from './modules/providers/tools';
import { routeListTool, routeGetTool, routeOptionsTool, routeCreateTool, routeUpdateTool, routeDeleteTool, routePoolUpdateTool, routeStickySummaryTool, routeStickyListTool, routeStickyLookupTool, routeStickyClearTool, routeStickyResetTool } from './modules/routes/tools';
import { serverListTool, serverGetTool, serverCreateTool, serverUpdateTool, serverDeleteTool, serverTestTool, serverSyncTool, itemStatusTool, itemPricingTool, itemAcceptTool, itemsAcceptTool } from './modules/mcp-servers/tools';

export const toolRoutes: Readonly<Record<string, ToolDefinition>> = Object.freeze({
	model_list: modelListTool, model_get: modelGetTool, model_import_catalog: modelImportCatalogTool,
	model_sync_diff: modelSyncDiffTool, model_import: modelImportTool, model_sync_apply: modelSyncApplyTool,
	model_create: modelCreateTool, model_update: modelUpdateTool, model_delete: modelDeleteTool,
	provider_list: providerListTool, provider_get: providerGetTool, provider_quota: providerQuotaTool,
	provider_create: providerCreateTool, provider_import_catalog: providerImportCatalogTool, provider_import: providerImportTool,
	provider_update: providerUpdateTool, provider_sync_diff: providerSyncDiffTool, provider_sync_apply: providerSyncApplyTool,
	route_list: routeListTool, route_get: routeGetTool, route_options: routeOptionsTool,
	route_create: routeCreateTool, route_update: routeUpdateTool, route_delete: routeDeleteTool, route_pool_update: routePoolUpdateTool,
	route_sticky_summary: routeStickySummaryTool, route_sticky_list: routeStickyListTool, route_sticky_lookup: routeStickyLookupTool,
	route_sticky_clear: routeStickyClearTool, route_sticky_reset: routeStickyResetTool,
	mcp_server_list: serverListTool, mcp_server_get: serverGetTool, mcp_server_create: serverCreateTool,
	mcp_server_update: serverUpdateTool, mcp_server_delete: serverDeleteTool, mcp_server_test: serverTestTool, mcp_server_sync: serverSyncTool,
	mcp_item_set_status: itemStatusTool, mcp_item_set_pricing: itemPricingTool, mcp_item_accept: itemAcceptTool, mcp_items_accept: itemsAcceptTool,
});
const enabled = (tool: ToolDefinition, context: McpContext) => context.modules.includes(tool.moduleId);

export async function listVisibleTools(context: McpContext) {
	const tools = [];
	for (const [name, tool] of Object.entries(toolRoutes).sort(([a], [b]) => a.localeCompare(b))) {
		if (!enabled(tool, context) || !await authorizeMcpTool(tool, context)) continue;
		const inputSchema = z.toJSONSchema(tool.input, { io: 'input' }) as Tool['inputSchema'];
		const outputSchema = { ...z.toJSONSchema(resultSchema(tool.output)), type: 'object' as const } as NonNullable<Tool['outputSchema']>;
		tools.push({ name, ...(tool.title ? { title: tool.title } : {}), description: tool.description, inputSchema, outputSchema, annotations: { ...tool.annotations } });
	}
	checkBudget(context);
	return { tools };
}

export async function callTool(name: string, raw: unknown, context: McpContext) {
	const tool = Object.hasOwn(toolRoutes, name) ? toolRoutes[name] : undefined;
	let result: ModuleResult = { data: {}, outcome: 'failed' };
	let errorCode: string | undefined;
	let errorMessage: string | undefined;
	let retryAfter: number | undefined;
	let unknownTool = false;
	let releaseWrite: (() => void) | undefined;
	try {
		if (!tool || !enabled(tool, context)) { unknownTool = true; throw new McpToolError('MCP_UNKNOWN_TOOL', 404); }
		context.moduleId = tool.moduleId;
		checkDepth(raw);
		const parsed = tool.input.safeParse(raw);
		if (!parsed.success) throw new McpToolError('MCP_INVALID_ARGUMENTS', 400, undefined, undefined, inputErrorMessage(tool.input, parsed.error));
		if (!await authorizeMcpTool(tool, context)) throw new McpToolError('MCP_PERMISSION_DENIED', 403);
		checkBudget(context);
		if (tool.effect === 'write') releaseWrite = acquireSlot('write');
		// No timeout race or fallback: keep the write slot until Hono actually settles.
		try { result = await tool.execute(parsed.data, context); }
		finally { releaseWrite?.(); releaseWrite = undefined; }
		context.operation = result;
		if (tool.effect === 'read') checkBudget(context);
		if (!tool.output.safeParse(result.data).success) throw new McpToolError('MCP_INVALID_OUTPUT', 500);
		checkDepth(result.data);
		const provisional = toolResult(name, context, result, 'recorded');
		if (!resultSchema(tool.output).safeParse(provisional.structuredContent).success) throw new McpToolError('MCP_INVALID_OUTPUT', 500);
		errorCode = result.error?.code;
		retryAfter = result.retryAfter;
	} catch (error) {
		const e = safeError(error);
		errorCode = e.code;
		errorMessage = e.publicMessage;
		retryAfter = e.retryAfter;
		const receipt = context.operation;
		result = {
			data: {}, outcome: receipt?.outcome ?? (tool?.effect === 'write' && context.dispatched ? 'unknown' : 'failed'),
			httpStatus: receipt?.httpStatus,
		};
	} finally { releaseWrite?.(); }
	context.retryAfter = retryAfter;
	const logging = await recordMcpOperation({
		tool: name, effect: tool?.effect ?? 'protocol', outcome: result.outcome ?? 'success',
		// The legacy log column cannot be used to invent REST transaction facts.
		commit: tool?.effect === 'write' ? context.dispatched ? 'unknown' : 'not_started' : 'not_applicable',
		code: errorCode, result,
	}, context);
	if (unknownTool) throw new McpError(ErrorCode.InvalidParams, 'Unknown or disabled tool');
	const schema = resultSchema(tool!.output);
	try {
		const response = toolResult(name, context, result, logging, errorCode, retryAfter, errorMessage);
		if (!schema.safeParse(response.structuredContent).success) throw new McpToolError('MCP_INVALID_OUTPUT', 500);
		return response;
	} catch (error) {
		// One bounded fallback, never a business replay or a claimed rollback.
		const e = safeError(error);
		const response = toolResult(name, context, { ...result, data: {} }, logging, e.code, retryAfter,
			'Unable to return a valid result. For writes, verify the object state before taking further action.');
		if (!schema.safeParse(response.structuredContent).success) throw new McpToolError('MCP_INVALID_OUTPUT', 500);
		return response;
	}
}
