import { z } from 'zod';

// Protocol shape only. Existing REST owns business validation and defaults.
export const idSchema = z.string().min(1).max(256);
const json = z.union([z.string(), z.record(z.string(), z.unknown())]).nullable();
const fields = {
	display_name: z.string().nullable().optional(), vendor: z.string().optional(),
	context_window: z.number().nullable().optional(), max_tokens: z.number().nullable().optional(),
	input_modalities: z.union([z.string(), z.array(z.string())]).nullable().optional(),
	output_modalities: z.union([z.string(), z.array(z.string())]).nullable().optional(),
	released_at: z.string().nullable().optional(), pricing_profile: json.optional(),
	tags: z.array(z.string()).optional(), note: z.string().nullable().optional(),
};
export const createSchema = z.strictObject({ id: idSchema, ...fields, pricing_profile: json, metadata: json.optional() });
export const patchSchema = z.strictObject(fields).refine((patch) => Object.keys(patch).length > 0, 'Empty patch');
export const updateSchema = z.strictObject({ id: idSchema, patch: patchSchema });
export const syncFields = z.enum(['display_name', 'vendor', 'context_window', 'max_tokens', 'released_at', 'input_modalities', 'output_modalities', 'pricing_profile']);
