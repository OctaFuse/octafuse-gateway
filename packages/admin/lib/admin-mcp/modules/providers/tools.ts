import { z } from 'zod';
import { routeTool } from '../../admin-dispatch';
import { providerId, createInput, patchInput, credentialBody } from './validation';

export const providerListTool = routeTool('provider_list', 'Read the full REST provider list with sensitive-field projection. No private filters or pagination.',
	z.strictObject({}), () => ({}));
export const providerGetTool = routeTool('provider_get', 'Read one provider by exact ID. No api_key, route details or live quota. Configuration retains its REST JSON string representation; never save redacted values back.',
	z.strictObject({ provider_id: providerId }), ({ provider_id }) => ({ id: provider_id }));
export const providerQuotaTool = routeTool('provider_quota', 'Read the existing live-quota endpoint as-is, including its upstream requests, limits and uncertain results. Does not change account status. No MCP-specific upstream timeout or extra scope fields.',
	z.strictObject({ provider_id: providerId }), ({ provider_id }) => ({ id: provider_id }));
export const providerCreateTool = routeTool('provider_create', 'Create through REST; optional id is auto-generated when absent. Required credential_ref resolves to api_key server-side. Omitted status uses REST default active. No MCP pending-key fallback or extra activation rules.',
	createInput, (body, context) => ({ body: credentialBody(body, context) }));
export const providerImportCatalogTool = routeTool('provider_import_catalog', 'Read the full existing provider template catalog. No vendor filter, locale, paging or catalog revision.',
	z.strictObject({}), () => ({}));
export const providerImportTool = routeTool('provider_import', 'Import selected template IDs using the existing endpoint: auto-generated account IDs, unique names, active status and pending credentials. Response reports counts/failures, not new account IDs. Repeated import creates more accounts.',
	z.strictObject({ ids: z.array(z.string().min(1).max(256)).min(1).max(50), locale: z.string().optional() }), (body) => ({ body }));
export const providerUpdateTool = routeTool('provider_update', 'PATCH explicit fields. Use patch.status to activate/disable; no separate status tool. Configuration replaces complete values; null clears. credential_ref is a server-side api_key mapping. Existing REST defaults/validation apply; no extra readiness or concurrency rules.',
	z.strictObject({ provider_id: providerId, patch: patchInput }), ({ provider_id, patch }, context) => ({ id: provider_id, body: credentialBody(patch, context) }));
export const providerSyncDiffTool = routeTool('provider_sync_diff', 'Read the full existing provider difference report. No private ID/kind filters, pagination or snapshot version.',
	z.strictObject({}), () => ({}));
export const providerSyncApplyTool = routeTool('provider_sync_apply', 'Apply explicitly selected endpoint fields using the existing REST recalculation and update logic. No catalog_revision or conditional compare-and-swap guarantee.',
	z.strictObject({ items: z.array(z.strictObject({ provider_id: providerId, fields: z.array(z.string().min(1).max(128)).min(1).max(32) })).min(1).max(50) }), (body) => ({ body }));
