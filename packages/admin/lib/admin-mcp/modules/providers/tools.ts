import { z } from 'zod';
import { readAnnotations, routeTool, writeAnnotations } from '../../admin-dispatch';
import { createdOutput, messageOutput, providerCatalogOutput, providerDiffOutput, providerGetOutput, providerImportOutput, providerListOutput, providerQuotaOutput, providerSyncOutput } from '../../outputs';
import { providerId, createInput, patchInput, credentialBody } from './validation';

export const providerListTool = routeTool('provider_list', 'List all configured provider accounts with IDs, names, status and route counts. Use provider_get for details and provider_import_catalog for templates. Credentials are excluded or redacted; no filtering or pagination.',
	z.strictObject({}), providerListOutput, readAnnotations, () => ({}));
export const providerGetTool = routeTool('provider_get', 'Read an account ID from provider_list, with redacted configuration as JSON strings. Use provider_quota for live quota. No raw key or route details; never save redacted values back.',
	z.strictObject({ provider_id: providerId }), providerGetOutput, readAnnotations, ({ provider_id }) => ({ id: provider_id }));
export const providerQuotaTool = routeTool('provider_quota', 'Query live upstream quota for an account ID from provider_list. Requires a supported kind and configured credentials; quota may be unknown. Does not change account status.',
	z.strictObject({ provider_id: providerId }), providerQuotaOutput, readAnnotations, ({ provider_id }) => ({ id: provider_id }));
export const providerCreateTool = routeTool('provider_create', 'Create an account using a server-configured credential_ref. Omitted id is generated and omitted status defaults to active. Never pass raw credentials or automatically retry writes.',
	createInput, createdOutput, writeAnnotations, (body, context) => ({ body: credentialBody(body, context) }));
export const providerImportCatalogTool = routeTool('provider_import_catalog', 'List provider templates available to import, including template IDs and regional endpoint information. Use provider_list for existing accounts. No filtering or pagination.',
	z.strictObject({}), providerCatalogOutput, readAnnotations, () => ({}));
export const providerImportTool = routeTool('provider_import', 'Create accounts from template IDs selected from provider_import_catalog. Each import creates active accounts with pending credentials; repeated imports create more accounts. Returns counts and failures without new account IDs; never automatically retry writes.',
	z.strictObject({
		ids: z.array(z.string().min(1).max(256).describe('Template id from provider_import_catalog, not an account ID.')).min(1).max(50).describe('1–50 explicit template IDs; importing again creates additional accounts.'),
		locale: z.string().optional().describe('Name language: zh/ja/ko use localized names, any other value or omission uses English.'),
	}), providerImportOutput, writeAnnotations, (body) => ({ body }));
export const providerUpdateTool = routeTool('provider_update', 'Update an account ID from provider_list; patch.status activates or disables it. Configuration values replace complete values; null clears supported fields. Use credential_ref to change credentials; never save redacted values back or automatically retry writes.',
	z.strictObject({ provider_id: providerId, patch: patchInput }), messageOutput, writeAnnotations,
	({ provider_id, patch }, context) => ({ id: provider_id, body: credentialBody(patch, context) }));
export const providerSyncDiffTool = routeTool('provider_sync_diff', 'Compare configured accounts with catalog templates and return the full difference report. Reads only; use provider_sync_apply to write selected fields. No account filter or snapshot version.',
	z.strictObject({}), providerDiffOutput, readAnnotations, () => ({}));
export const providerSyncApplyTool = routeTool('provider_sync_apply', 'Write fields selected from provider_sync_diff using current catalog and account configuration. Previewed values are not locked and partial success is possible. Never automatically retry writes.',
	z.strictObject({ items: z.array(z.strictObject({
		provider_id: providerId,
		fields: z.array(z.string().min(1).max(128).describe('Field key from provider_sync_diff, e.g. endpoints.openai.')).min(1).max(32).describe('Only explicitly selected endpoint field keys.'),
	}).describe('One account and its selected endpoint fields.')).min(1).max(50).describe('1–50 account synchronization selections; partial success is possible.') }),
	providerSyncOutput, writeAnnotations, (body) => ({ body }));
