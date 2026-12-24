import { z } from 'zod';
import { readAnnotations, routeTool, writeAnnotations } from '../../admin-dispatch';
import { createdOutput, messageOutput } from '../../outputs';
import { routeGetOutput, routeListOutput, routeOptionsOutput, stickyClearOutput, stickyListOutput, stickyLookupOutput, stickyResetOutput, stickySummaryOutput } from './outputs';
import { clearInput, createInput, listInput, lookupInput, poolId, poolInput, routeId, stickyListInput, updateInput } from './validation';

export const routeListTool = routeTool('route_list', 'List configured route targets, joined names, pool policy and serialized request surfaces. Filter by model_id and/or provider_id; no search or pagination, oversized results fail. Use route_get for the stored target row and route_options for model/provider candidates.',
	listInput, routeListOutput, readAnnotations, (query) => ({ query }));
export const routeGetTool = routeTool('route_get', 'Read the stored target row by exact ID from route_list. Does not include joined names, surfaces or pool policy; use route_list for topology context. Configuration JSON remains serialized strings.',
	z.strictObject({ id: routeId }), routeGetOutput, readAnnotations, ({ id }) => ({ id }));
export const routeOptionsTool = routeTool('route_options', 'List model/provider candidates, endpoint capabilities and the global strategy override for route configuration. Catalog model suggestions do not prove upstream access; endpoints remain hidden without providers.read. Full result with no pagination; use route_list for configured targets.',
	z.strictObject({}), routeOptionsOutput, readAnnotations, () => ({}));
export const routeCreateTool = routeTool('route_create', 'Create one route target using model/provider IDs from route_options; REST generates the ID and links the pool and surface. Omitted status defaults to active; explicitly use disabled to stage it. Validation failures may follow topology writes; never automatically retry writes.',
	createInput, createdOutput, writeAnnotations, (body) => ({ body }));
export const routeUpdateTool = routeTool('route_update', 'Update explicit fields of a route_list target ID; use patch.status to enable/disable. Topology changes require request_protocol and request_operation together; price_override/custom_params replace whole values, never save redacted output. Failures do not prove rollback; never automatically retry writes.',
	updateInput, messageOutput, writeAnnotations, ({ id, patch }) => ({ id, body: patch }));
export const routeDeleteTool = routeTool('route_delete', 'Delete a target ID from route_list and let REST clean up its empty pool and surfaces. Use route_update.patch.status to disable instead; this does not delete its model/provider. Never automatically retry writes.',
	z.strictObject({ id: routeId }), messageOutput, writeAnnotations, ({ id }) => ({ id }));
export const routePoolUpdateTool = routeTool('route_pool_update', 'Update explicit pool policy fields using route_pool_id from route_list. Null/empty strategy or tier_strategies clears the override; submitting sticky_routing also bumps the epoch, without an additional reset call. Never automatically retry writes.',
	poolInput, messageOutput, writeAnnotations, ({ pool_id, patch }) => ({ params: { poolId: pool_id }, body: patch }));
export const routeStickySummaryTool = routeTool('route_sticky_summary', 'Read active/stale sticky binding counts and target shares for a route_list pool ID. Active means current epoch and not expired, not concurrent requests or cumulative users; use route_sticky_list for paginated bindings.',
	z.strictObject({ pool_id: poolId }), stickySummaryOutput, readAnnotations, ({ pool_id }) => ({ params: { poolId: pool_id } }));
export const routeStickyListTool = routeTool('route_sticky_list', 'Read one server-side page of active sticky bindings for a route_list pool ID, optionally filtered by route target ID. Returns total/page/page_size and affinity_hash for single clears; omits email. Use route_sticky_lookup to inspect a specific user, including stale bindings.',
	stickyListInput, stickyListOutput, readAnnotations, ({ pool_id, ...query }) => ({ params: { poolId: pool_id }, query }));
export const routeStickyLookupTool = routeTool('route_sticky_lookup', 'Resolve one user binding within a pool using exact model/surface context from route_list. Supply exactly one of user_id or email; binding=null is valid, plaintext affinity keys are omitted. Original Hono logs may contain query identifiers; prefer user_id.',
	lookupInput, stickyLookupOutput, readAnnotations, ({ pool_id, ...query }) => ({ params: { poolId: pool_id }, query }));
export const routeStickyClearTool = routeTool('route_sticky_clear', 'Force-clear one binding using pool ID and affinity_hash from route_sticky_list or route_sticky_lookup. cleared=false is a valid successful result; use route_sticky_reset to invalidate the whole pool. Never automatically retry writes.',
	clearInput, stickyClearOutput, writeAnnotations, ({ pool_id, affinity_hash }) => ({ params: { poolId: pool_id, affinityHash: affinity_hash } }));
export const routeStickyResetTool = routeTool('route_sticky_reset', 'Invalidate all sticky bindings in a route_list pool by bumping its epoch. Historical rows remain and in-flight upstream requests are not interrupted; use route_sticky_clear for one binding. Never automatically retry writes.',
	z.strictObject({ pool_id: poolId }), stickyResetOutput, writeAnnotations, ({ pool_id }) => ({ params: { poolId: pool_id } }));
