import { z } from 'zod';
import { readAnnotations, routeTool, writeAnnotations } from '../../admin-dispatch';
import { messageOutput, providerCatalogOutput, providerGetOutput, providerImportOutput, providerListOutput, providerQuotaOutput } from '../../outputs';
import { providerId, patchInput } from './validation';

export const providerListTool = routeTool('provider_list', 'Find configured provider accounts or resolve account IDs; returns all accounts with names, status and route counts; credentials are excluded or redacted. Use when: The user asks which provider accounts exist or needs an account ID. Do not use for: Account details (provider_get), live quota (provider_quota), or import templates (provider_import_catalog). Need: No arguments; no filtering or pagination.',
	z.strictObject({}), providerListOutput, readAnnotations, () => ({}));
export const providerGetTool = routeTool('provider_get', 'Inspect one configured provider account; returns account details without stored connection settings or credentials. Use when: The user asks to inspect one account. Do not use for: Live quota (provider_quota), templates (provider_import_catalog), or associated routes (route_list). Need: Account ID from provider_list, not a template ID; no raw credentials; never save redacted values back.',
	z.strictObject({ provider_id: providerId }), providerGetOutput, readAnnotations, ({ provider_id }) => ({ id: provider_id }));
export const providerQuotaTool = routeTool('provider_quota', 'Check live upstream balance or quota for a provider account; returns state, balances, quota windows and checkedAt; results may be unknown. Use when: The user asks about provider balance, remaining quota or exhaustion. Do not use for: Stored account configuration (provider_get) or changing status (provider_update). Need: Account ID from provider_list, supported kind and configured credentials; interpret amounts by currency and windows by unit; account status is unchanged.',
	z.strictObject({ provider_id: providerId }), providerQuotaOutput, readAnnotations, ({ provider_id }) => ({ id: provider_id }));
export const providerImportCatalogTool = routeTool('provider_import_catalog', 'Find provider templates and their regional endpoints before importing or creating accounts; returns template IDs, names and endpoint information. Use when: The user asks which provider templates or regional endpoints are available. Do not use for: Configured accounts (provider_list). Need: No arguments; no filtering or pagination; template IDs are not account IDs.',
	z.strictObject({}), providerCatalogOutput, readAnnotations, () => ({}));
export const providerImportTool = routeTool('provider_import', 'Create provider accounts from templates with credentials to configure later; returns counts, skipped IDs and failures, not new account IDs. Use when: The user requests importing provider templates and configuring credentials later. Do not use for: manual creation or credential entry in the Admin console. Need: 1–50 template IDs from provider_import_catalog; creates active accounts, including duplicates on repeat; partial success is possible. Never automatically retry writes.',
	z.strictObject({
		ids: z.array(z.string().min(1).max(256).describe('Template id from provider_import_catalog, not an account ID.')).min(1).max(50).describe('1–50 explicit template IDs; importing again creates additional accounts.'),
		locale: z.string().optional().describe('Name language: zh/ja/ko use localized names, any other value or omission uses English.'),
	}), providerImportOutput, writeAnnotations, (body) => ({ body }));
export const providerUpdateTool = routeTool('provider_update', 'Edit a provider account name, kind, note or status; returns an operation acknowledgement. Use when: The user requests changing account details or active status. Do not use for: Changing credentials or connection settings, which are managed in the Admin console. Need: Account ID from provider_list and a nonempty patch. Never automatically retry writes.',
	z.strictObject({ provider_id: providerId, patch: patchInput }), messageOutput, writeAnnotations,
	({ provider_id, patch }) => ({ id: provider_id, body: patch }));
