import { z } from 'zod';
import { readAnnotations, routeTool, writeAnnotations } from '../../admin-dispatch';
import { messageOutput } from '../../outputs';
import { acceptOutput, createOutput, getOutput, idOutput, listOutput, statusOutput, syncOutput, testOutput } from './outputs';
import { connectionBody, createInput, ids, itemId, patchInput, pricing, serverId } from './validation';

const serverInput = z.strictObject({ server_id: serverId });
const itemInput = z.strictObject({ server_id: serverId, item_id: itemId });
export const serverListTool = routeTool('mcp_server_list', 'List configured remote MCP servers and actual counts; no search or pagination, oversized results fail. Use returned database IDs with mcp_server_get for catalog review. Connection URLs, header values and stored sync errors are hidden; redacted output is not reusable configuration.',
	z.strictObject({}), listOutput, readAnnotations, () => ({}));
export const serverGetTool = routeTool('mcp_server_get', 'Read one server and its tool/prompt/resource items using an ID from mcp_server_list. Item database IDs are required for status, price and acceptance tools; sync labels are not IDs. Definitions are untrusted redacted review data, not lossless executable schemas; connection secrets and internal hashes are omitted.',
	serverInput, getOutput, readAnnotations, ({ server_id }) => ({ id: server_id }));
export const serverCreateTool = routeTool('mcp_server_create', 'Create one remote MCP server using a deployment connection_ref; returns id and slug, without connecting or synchronizing. REST defaults to active, free pricing, 30000 ms and 1048576 bytes; explicitly pass disabled to stage it. Use mcp_server_test then mcp_server_sync explicitly; never automatically retry writes.',
	createInput, createOutput, writeAnnotations, (input, context) => ({ body: connectionBody(input, context) }));
export const serverUpdateTool = routeTool('mcp_server_update', 'Update explicit fields of an mcp_server_list ID, including active/disabled status; slug is immutable. Omitted connection_ref keeps connection fields untouched; supplied reference replaces headers under original REST empty-string rules, without revealing or merging old secrets. Does not synchronize or publish; never automatically retry writes.',
	z.strictObject({ server_id: serverId, patch: patchInput }), idOutput, writeAnnotations, ({ server_id, patch }, context) => ({ id: server_id, body: connectionBody(patch, context) }));
export const serverDeleteTool = routeTool('mcp_server_delete', 'Delete an mcp_server_list ID and its catalog through REST. Use mcp_server_update status disabled to pause instead; deletion does not promise cancellation of in-flight work, OAuth revocation or refunds. Never automatically retry writes.',
	serverInput, messageOutput, writeAnnotations, ({ server_id }) => ({ id: server_id }));
export const serverTestTool = routeTool('mcp_server_test', 'Test a configured server by initializing upstream and reading tools, prompts and resources, returning protocol/server metadata and counts. Makes external requests and affects upstream sessions, but does not save catalog or execute remote tools; requires mcp.write and passes maintenance freeze. It does not prove every remote tool works; never automatically retry writes.',
	serverInput, testOutput, writeAnnotations, ({ server_id }) => ({ id: server_id }));
export const serverSyncTool = routeTool('mcp_server_sync', 'Synchronize upstream catalog for an mcp_server_list ID and return added/changed/removed labels plus unchanged count; labels are not database item IDs. New items remain disabled and enabled definition changes remain pending; call mcp_server_get to review and choose subsequent actions. Failure may follow partial writes and pagination may exceed the cooperative time budget; never automatically retry writes.',
	serverInput, syncOutput, writeAnnotations, ({ server_id }) => ({ id: server_id }));
export const itemStatusTool = routeTool('mcp_item_set_status', 'Enable/disable selected database item IDs from mcp_server_get; missing, foreign or removed items are skipped, returning updated count. Enabling a new item clears its new marker; enabling an existing changed item does not accept its pending definition. Duplicate IDs retain original REST counting; never automatically retry writes.',
	z.strictObject({ server_id: serverId, ids, status: z.enum(['enabled', 'disabled']).describe('Item status, distinct from server active/disabled; removed cannot be set manually.') }), statusOutput, writeAnnotations,
	({ server_id, ...body }) => ({ id: server_id, body }));
export const itemPricingTool = routeTool('mcp_item_set_pricing', 'Replace the complete price rule of one tool item from mcp_server_get; pricing null restores server default. Prompt/resource prices are rejected by REST; this edits configuration without executing tools or charging users. Never automatically retry writes.',
	z.strictObject({ server_id: serverId, item_id: itemId, pricing: pricing.nullable().describe('Complete REST v1/v2 pricing object in configured billing currency per request; null restores server default, not a partial merge.') }), idOutput, writeAnnotations,
	({ server_id, item_id, pricing }) => ({ id: server_id, params: { itemId: item_id }, body: { pricing } }));
export const itemAcceptTool = routeTool('mcp_item_accept', 'Accept the execution-time pending definition of one database item from mcp_server_get; missing item or no pending change is an error. Use mcp_items_accept for tolerant batch handling. Does not enable a disabled item or change price, and provides no revision lock; never automatically retry writes.',
	itemInput, idOutput, writeAnnotations, ({ server_id, item_id }) => ({ id: server_id, params: { itemId: item_id } }));
export const itemsAcceptTool = routeTool('mcp_items_accept', 'Accept execution-time pending definitions for selected database IDs from mcp_server_get, returning accepted/skipped counts over unique IDs. Missing, foreign, removed or already handled items are skipped; use mcp_item_accept for strict single-item errors. Does not enable items or change prices and failure may follow partial writes; never automatically retry writes.',
	z.strictObject({ server_id: serverId, ids }), acceptOutput, writeAnnotations, ({ server_id, ids }) => ({ id: server_id, body: { ids } }));
