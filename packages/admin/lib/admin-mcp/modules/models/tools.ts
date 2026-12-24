import { z } from 'zod';
import { readAnnotations, routeTool, writeAnnotations } from '../../admin-dispatch';
import { createdOutput, messageOutput, modelCatalogOutput, modelDiffOutput, modelGetOutput, modelImportOutput, modelListOutput, modelSyncOutput } from '../../outputs';
import { catalogId, createSchema, idSchema, syncFields, updateSchema } from './validation';

export const modelListTool = routeTool('model_list', 'List all configured models with IDs, names and route counts. Use model_get for details and model_import_catalog for models available to import. No filtering or pagination; oversized results fail.',
	z.strictObject({}), modelListOutput, readAnnotations, () => ({}));
export const modelGetTool = routeTool('model_get', 'Read one configured model by its exact ID from model_list. Returns projected configuration without associated route details; JSON configuration fields remain strings.',
	z.strictObject({ id: idSchema }), modelGetOutput, readAnnotations, ({ id }) => ({ id }));
export const modelImportCatalogTool = routeTool('model_import_catalog', 'List catalog models available to import, optionally for one vendor. Use model_list for configured models. No search, kind, lifecycle or pagination filters.',
	z.strictObject({ vendor: z.string().optional().describe('Catalog vendor key; omit for all vendors. The API validates supported values.') }),
	modelCatalogOutput, readAnnotations, ({ vendor }) => ({ query: { vendor } }));
export const modelSyncDiffTool = routeTool('model_sync_diff', 'Compare configured models with the catalog and return the full difference report. Reads only; use model_sync_apply to write selected fields. No per-model filter.',
	z.strictObject({}), modelDiffOutput, readAnnotations, () => ({}));
export const modelImportTool = routeTool('model_import', 'Import IDs selected from model_import_catalog; existing IDs are skipped. Returns created, skipped and failed results; the batch may partially succeed. Never automatically retry writes.',
	z.strictObject({ ids: z.array(catalogId).min(1).max(50).describe('1–50 explicit catalog model IDs to import without overwriting existing models.') }),
	modelImportOutput, writeAnnotations, (body) => ({ body }));
export const modelSyncApplyTool = routeTool('model_sync_apply', 'Write catalog fields explicitly selected from model_sync_diff. Differences are recalculated at execution; previewed values are not locked. Partial success is possible; never automatically retry writes.',
	z.strictObject({ items: z.array(z.strictObject({
		model_id: idSchema, fields: z.array(syncFields).min(1).max(8).describe('Only field keys explicitly selected from the difference report.'),
	}).describe('One configured model and its selected catalog fields.')).min(1).max(50).describe('1–50 model synchronization selections; results may partially succeed.') }),
	modelSyncOutput, writeAnnotations, (body) => ({ body }));
export const modelCreateTool = routeTool('model_create', 'Create one model with an explicit ID and complete pricing configuration. Omitted fields use existing API defaults. Never automatically retry writes.',
	createSchema, createdOutput, writeAnnotations, (body) => ({ body }));
export const modelUpdateTool = routeTool('model_update', 'Update explicit fields of an ID from model_list. Tags and pricing replace complete values; pricing changes retain API route-price linkage. ID, metadata and route_policy cannot be updated; never automatically retry writes.',
	updateSchema, messageOutput, writeAnnotations, ({ id, patch }) => ({ id, body: patch }));
export const modelDeleteTool = routeTool('model_delete', 'Delete a model by ID from model_list, subject to API route-reference checks. Removes the model rather than disabling it. Never automatically retry writes.',
	z.strictObject({ id: idSchema }), messageOutput, writeAnnotations, ({ id }) => ({ id }));
