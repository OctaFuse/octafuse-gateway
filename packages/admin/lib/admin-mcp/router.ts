import { z } from 'zod';
import { ErrorCode, McpError, type Tool } from '@modelcontextprotocol/sdk/types.js';
import { acquireSlot, authorizeMcpTool, checkBudget, checkDepth } from './guards';
import { errorResult, McpToolError, resultSchema, safeError, toolResult } from './result';
import { inputErrorMessage } from './input-error';
import type { McpContext, ToolDefinition } from './types';
import type { adminOperations } from './admin-dispatch';
import { modelListTool, modelGetTool, modelImportCatalogTool, modelSyncDiffTool, modelImportTool, modelSyncApplyTool, modelCreateTool, modelUpdateTool, modelDeleteTool } from './modules/models/tools';
import { providerListTool, providerGetTool, providerQuotaTool, providerImportCatalogTool, providerImportTool, providerUpdateTool } from './modules/providers/tools';
import { routeListTool, routeGetTool, routeOptionsTool, routeCreateTool, routeUpdateTool, routeDeleteTool, routePoolUpdateTool, routeStickySummaryTool, routeStickyListTool, routeStickyLookupTool, routeStickyClearTool, routeStickyResetTool } from './modules/routes/tools';
import { serverListTool, serverGetTool, serverUpdateTool, serverTestTool, serverSyncTool, itemStatusTool, itemPricingTool, itemAcceptTool, itemsAcceptTool } from './modules/mcp-servers/tools';

export const toolRoutes: Readonly<Record<string, ToolDefinition>> = Object.freeze({
	model_list: modelListTool, model_get: modelGetTool, model_import_catalog: modelImportCatalogTool,
	model_sync_diff: modelSyncDiffTool, model_import: modelImportTool, model_sync_apply: modelSyncApplyTool,
	model_create: modelCreateTool, model_update: modelUpdateTool, model_delete: modelDeleteTool,
	provider_list: providerListTool, provider_get: providerGetTool, provider_quota: providerQuotaTool,
	provider_import_catalog: providerImportCatalogTool, provider_import: providerImportTool,
	provider_update: providerUpdateTool,
	route_list: routeListTool, route_get: routeGetTool, route_options: routeOptionsTool,
	route_create: routeCreateTool, route_update: routeUpdateTool, route_delete: routeDeleteTool, route_pool_update: routePoolUpdateTool,
	route_sticky_summary: routeStickySummaryTool, route_sticky_list: routeStickyListTool, route_sticky_lookup: routeStickyLookupTool,
	route_sticky_clear: routeStickyClearTool, route_sticky_reset: routeStickyResetTool,
	mcp_server_list: serverListTool, mcp_server_get: serverGetTool,
	mcp_server_update: serverUpdateTool, mcp_server_test: serverTestTool, mcp_server_sync: serverSyncTool,
	mcp_item_set_status: itemStatusTool, mcp_item_set_pricing: itemPricingTool, mcp_item_accept: itemAcceptTool, mcp_items_accept: itemsAcceptTool,
} satisfies Record<keyof typeof adminOperations, ToolDefinition>);

export async function listVisibleTools(context: McpContext) {
	const tools = [];
	for (const [name, tool] of Object.entries(toolRoutes).sort(([a], [b]) => a.localeCompare(b))) {
		if (!await authorizeMcpTool(tool, context)) continue;
		const inputSchema = z.toJSONSchema(tool.input, { io: 'input' }) as Tool['inputSchema'];
		const outputSchema = { ...z.toJSONSchema(resultSchema(tool.output)), type: 'object' as const } as NonNullable<Tool['outputSchema']>;
		tools.push({ name, ...(tool.title ? { title: tool.title } : {}), description: tool.description, inputSchema, outputSchema, annotations: { ...tool.annotations } });
	}
	checkBudget(context);
	return { tools };
}

export async function callTool(name: string, raw: unknown, context: McpContext) {
	const tool = Object.hasOwn(toolRoutes, name) ? toolRoutes[name] : undefined;
	if (!tool) throw new McpError(ErrorCode.InvalidParams, 'Unknown tool');
	context.moduleId = tool.moduleId;
	const isWrite = tool.effect === 'write';
	try {
		checkDepth(raw);
		const parsed = tool.input.safeParse(raw);
		if (!parsed.success) throw new McpToolError('MCP_INVALID_ARGUMENTS', 400, undefined, inputErrorMessage(tool.input, parsed.error));
		if (!await authorizeMcpTool(tool, context)) throw new McpToolError('MCP_PERMISSION_DENIED', 403);
		checkBudget(context);
		const releaseWrite = isWrite ? acquireSlot('write') : undefined;
		// Await the Hono handler without racing it against a timeout.
		let result;
		try { result = await tool.execute(parsed.data, context); }
		finally { releaseWrite?.(); }
		if (!isWrite) checkBudget(context);
		if (!tool.output.safeParse(result.data).success) throw new McpToolError('MCP_INVALID_OUTPUT', 500);
		checkDepth(result.data);
		const response = toolResult(name, context, result);
		context.retryAfter = result.retryAfter;
		return response;
	} catch (error) {
		const result = errorResult(safeError(error), isWrite && context.dispatched === true, context.operation);
		context.retryAfter = result.retryAfter;
		return toolResult(name, context, result);
	}
}
