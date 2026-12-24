import { z } from 'zod';
import { routeTool } from '../../admin-dispatch';
import { createSchema, idSchema, syncFields, updateSchema } from './validation';

export const modelListTool = routeTool('model_list', 'Read the full REST model list. No search, filters or pagination. Resolve a user name from returned IDs in the Agent; oversized output fails explicitly.',
	z.strictObject({}), () => ({}));
export const modelGetTool = routeTool('model_get', 'Read one model by exact ID. No related routes, global settings or name resolution. Sensitive fields are projected; JSON strings retain REST representation.',
	z.strictObject({ id: idSchema }), ({ id }) => ({ id }));
export const modelImportCatalogTool = routeTool('model_import_catalog', 'Read the full import catalog; optional vendor uses exactly the REST vendor query. No lifecycle, kind, search or paging filters.',
	z.strictObject({ vendor: z.string().optional() }), ({ vendor }) => ({ query: { vendor } }));
export const modelSyncDiffTool = routeTool('model_sync_diff', 'Read the full REST model difference report. No per-name, per-ID, vendor or paging selection.',
	z.strictObject({}), () => ({}));
export const modelImportTool = routeTool('model_import', 'Import explicit catalog IDs through the existing batch endpoint. Existing IDs are skipped. Read the actual created/skipped/failed counts; this is not an all-or-nothing transaction.',
	z.strictObject({ ids: z.array(idSchema).min(1).max(50) }), (body) => ({ body }));
export const modelSyncApplyTool = routeTool('model_sync_apply', 'Apply selected catalog fields through the existing REST batch endpoint. The service recalculates differences. No catalog revision, conditional-update or additional transaction promise.',
	z.strictObject({ items: z.array(z.strictObject({ model_id: idSchema, fields: z.array(syncFields).min(1).max(8) })).min(1).max(50) }), (body) => ({ body }));
export const modelCreateTool = routeTool('model_create', 'Create a model through REST. Business validation and omitted defaults are owned by the existing endpoint. No additional transaction for tags.',
	createSchema, (body) => ({ body }));
export const modelUpdateTool = routeTool('model_update', 'PATCH only explicit fields; tags replace the set, pricing replaces the profile. ID, metadata and route_policy are not exposed for update. Existing REST price linkage and failure behavior apply.',
	updateSchema, ({ id, patch }) => ({ id, body: patch }));
export const modelDeleteTool = routeTool('model_delete', 'Delete through the existing REST endpoint and its route-reference checks. No extra MCP pool/surface checks, locks or cascading guarantees.',
	z.strictObject({ id: idSchema }), ({ id }) => ({ id }));
