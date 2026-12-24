import { z } from 'zod';
import { McpToolError } from '../../result';
import type { McpContext } from '../../types';

export const providerId = z.string().min(1).max(256);
const config = z.union([z.string(), z.record(z.string(), z.unknown())]).nullable()
	.refine((value) => !/\[REDACTED\]|%5BREDACTED%5D/i.test(JSON.stringify(value)), 'Do not save redacted output');
const credential = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/);
const fields = {
	name: z.string().optional(), kind: z.string().optional(), note: z.string().nullable().optional(),
	endpoints: config.optional(), custom_params: config.optional(),
	credential_ref: credential.optional(), status: z.enum(['active', 'disabled']).optional(),
};
export const createInput = z.strictObject({ ...fields, id: providerId.optional(), name: z.string(), kind: z.string(), credential_ref: credential });
export const patchInput = z.strictObject(fields).refine((patch) => Object.keys(patch).length > 0, 'Empty patch');
export function credentialBody<T extends { credential_ref?: string }>(input: T, context: McpContext): Omit<T, 'credential_ref'> & { api_key?: string } {
	const { credential_ref, ...body } = input;
	if (credential_ref === undefined) return body;
	const value = context.resolveProviderCredential?.(credential_ref);
	if (typeof value !== 'string' || !value.trim()) throw new McpToolError('PROVIDER_CREDENTIAL_UNAVAILABLE', 409);
	return { ...body, api_key: value };
}
