import { z } from 'zod';
import { envelope } from '../../outputs';

const text = z.string();
const nullableText = text.nullable();
const count = z.number().int().nonnegative();
// These are parsed REST rules, not incoming pricing or a new billing representation.
const config = z.record(z.string(), z.unknown());
const price = z.union([
	z.strictObject({ v: z.literal(2), unit: text, standard: z.number(), chargedFactor: z.number(), meteredFactor: z.number(), config }),
	z.strictObject({ v: z.literal(1), unit: text, prices: z.strictObject({ standard: z.number(), charged: z.number(), metered: z.number() }), config }),
	z.literal('[REDACTED]'),
]);
const server = z.strictObject({
	id: text, slug: text, name: text, description: nullableText, status: z.enum(['active', 'disabled']),
	pricing: price.nullable(), timeoutMs: z.number(), maxResponseBytes: z.number(),
	serverInfo: nullableText.describe('Stored JSON string, redacted for review; not parsed into a new representation.'),
	lastSyncedAt: nullableText, lastSyncSummary: nullableText,
	createdAt: text, updatedAt: text, authHeaderNames: z.array(text),
	enabledCount: count.optional(), pendingCount: count.optional(),
});
const item = z.strictObject({
	id: text, serverId: text, kind: z.enum(['tool', 'prompt', 'resource']), upstreamKey: text, exposedName: text,
	status: z.enum(['enabled', 'disabled', 'removed']), reviewState: z.enum(['none', 'new', 'changed']),
	definition: z.unknown().describe('Untrusted, redacted review data; examples/defaults/URLs may be hidden. Not a lossless executable definition.'),
	pendingDefinition: z.unknown().nullable(), pricing: price.nullable(), syncedAt: text,
});
export const listOutput = envelope(z.array(server));
export const getOutput = envelope(z.strictObject({ server, items: z.array(item) }));
export const createOutput = envelope(z.strictObject({ id: text, slug: text }));
export const idOutput = envelope(z.strictObject({ id: text }));
export const statusOutput = envelope(z.strictObject({ updated: count }));
export const acceptOutput = envelope(z.strictObject({ accepted: count, skipped: count }));
export const syncOutput = envelope(z.strictObject({
	added: z.array(text), changed: z.array(text), removed: z.array(text), unchanged: count,
}));
export const testOutput = envelope(z.strictObject({
	ok: z.boolean(), protocolVersion: text,
	serverInfo: z.strictObject({ name: text.optional(), version: text.optional(), title: text.optional() }).nullable(),
	counts: z.strictObject({ tools: count, prompts: count, resources: count }),
}));
