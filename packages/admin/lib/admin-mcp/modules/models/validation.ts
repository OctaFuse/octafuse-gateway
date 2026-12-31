import { z } from 'zod';

// Descriptions do not change accepted values; REST owns business validation/defaults.
export const idSchema = z.string().min(1).max(256).describe('Exact configured model ID from model_list; creation specifies a new ID.');
export const catalogId = z.string().min(1).max(256).describe('Catalog model ID returned by model_import_catalog, not a display name.');
const json = z.union([z.string(), z.record(z.string(), z.unknown())]).nullable()
	.refine((value) => !/\[REDACTED\]|%5BREDACTED%5D/i.test(JSON.stringify(value)), 'Do not save redacted output');
const fields = {
	display_name: z.string().nullable().optional().describe('Model display name; omit in PATCH to keep the current value.'),
	vendor: z.string().optional().describe('Model vendor key from model_list or model_import_catalog; validated by the API.'),
	context_window: z.number().nullable().optional().describe('Context capacity in tokens; omit to use API defaults or leave unchanged in PATCH.'),
	max_tokens: z.number().nullable().optional().describe('Maximum output tokens; API defaults apply on creation (LLM: 8192); omit in PATCH to keep.'),
	input_modalities: z.union([z.string(), z.array(z.string().describe('Input modality label.'))]).nullable().optional()
		.describe('Input modalities, e.g. text/image/audio/video/file; API validates the supplied array, legacy string or null.'),
	output_modalities: z.union([z.string(), z.array(z.string().describe('Output modality label.'))]).nullable().optional()
		.describe('Output modalities, e.g. text/image/audio/embedding; API validates the supplied array, legacy string or null.'),
	released_at: z.string().nullable().optional().describe('Calendar date YYYY-MM-DD; empty string or null clears it; omit in PATCH to keep.'),
	pricing_profile: json.optional().describe('Complete pricing object or JSON string; currency and units follow billing configuration and pricing mode. PATCH replaces it; null clears.'),
	tags: z.array(z.string().describe('Model tag.')).optional().describe('Complete tag set; replaces existing tags, [] clears, omission keeps them.'),
	note: z.string().nullable().optional().describe('Operator note; empty string or null clears it, omission in PATCH keeps it.'),
};
export const createSchema = z.strictObject({ id: idSchema, ...fields,
	pricing_profile: json.describe('Required complete pricing object or JSON string; API validates mode, currency and units. Null is rejected by the creation API.'),
	metadata: json.optional().describe('Optional model metadata object or JSON string; follows creation API validation.'),
});
export const patchSchema = z.strictObject(fields).refine((patch) => Object.keys(patch).length > 0, 'Empty patch')
	.describe('At least one supported field; omitted fields remain unchanged.');
export const updateSchema = z.strictObject({ id: idSchema, patch: patchSchema });
export const syncFields = z.enum(['display_name', 'vendor', 'context_window', 'max_tokens', 'released_at', 'input_modalities', 'output_modalities', 'pricing_profile'])
	.describe('Field key from model_sync_diff; select pricing_profile only when the user requests pricing changes.');
