import { z } from 'zod';
export const providerId = z.string().min(1).max(256).describe('Configured provider account ID from provider_list, not a template ID.');
const fields = {
	name: z.string().optional().describe('Account display name, distinct from its template kind; omit in PATCH to keep.'),
	kind: z.string().optional().describe('Template id from provider_import_catalog, or __custom__; API validates the current catalog value.'),
	note: z.string().nullable().optional().describe('Operator note; empty string or null clears, omission in PATCH keeps it.'),
	status: z.enum(['active', 'disabled']).optional().describe('Account status; omitted PATCH leaves it unchanged.'),
};
export const patchInput = z.strictObject(fields).refine((patch) => Object.keys(patch).length > 0, 'Empty patch')
	.describe('At least one field to replace; omit fields to keep current values.');