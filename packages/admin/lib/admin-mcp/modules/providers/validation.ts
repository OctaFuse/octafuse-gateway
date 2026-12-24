import { z } from 'zod';
import { McpToolError } from '../../result';
import type { McpContext } from '../../types';

export const providerId = z.string().min(1).max(256).describe('Configured provider account ID from provider_list, not a template ID.');
const config = z.union([z.string(), z.record(z.string(), z.unknown())]).nullable()
	.refine((value) => !/\[REDACTED\]|%5BREDACTED%5D/i.test(JSON.stringify(value)), 'Do not save redacted output');
const credential = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/)
	.describe('Deployment-allowlisted credential alias; never a raw key or arbitrary environment variable name.');
const fields = {
	name: z.string().optional().describe('Account display name, distinct from its template kind; omit in PATCH to keep.'),
	kind: z.string().optional().describe('Template id from provider_import_catalog, or __custom__; API validates the current catalog value.'),
	note: z.string().nullable().optional().describe('Operator note; empty string or null clears, omission in PATCH keeps it.'),
	endpoints: config.optional().describe('Complete endpoint configuration grouped by protocol, as object or JSON string; null clears, omission in PATCH keeps. Never submit redacted values.'),
	custom_params: config.optional().describe('Complete protocol-grouped headers/body defaults, as object or JSON string; null clears, omission in PATCH keeps. Never submit redacted values.'),
	credential_ref: credential.optional(),
	status: z.enum(['active', 'disabled']).optional().describe('Account status; defaults to active on creation, omitted PATCH leaves it unchanged.'),
};
export const createInput = z.strictObject({ ...fields,
	id: providerId.optional().describe('Optional new account ID; API generates one when omitted.'),
	name: z.string().describe('New account display name; must be nonempty under API validation.'),
	kind: z.string().describe('Template id from provider_import_catalog, or __custom__ for custom configuration.'),
	credential_ref: credential,
});
export const patchInput = z.strictObject(fields).refine((patch) => Object.keys(patch).length > 0, 'Empty patch')
	.describe('At least one field to replace; omit fields to keep current values.');
export function credentialBody<T extends { credential_ref?: string }>(input: T, context: McpContext): Omit<T, 'credential_ref'> & { api_key?: string } {
	const { credential_ref, ...body } = input;
	if (credential_ref === undefined) return body;
	const value = context.resolveProviderCredential?.(credential_ref);
	if (typeof value !== 'string' || !value.trim()) throw new McpToolError('PROVIDER_CREDENTIAL_UNAVAILABLE', 409);
	return { ...body, api_key: value };
}
