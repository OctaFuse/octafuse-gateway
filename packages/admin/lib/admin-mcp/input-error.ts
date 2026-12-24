import { z } from 'zod';

/** Only fixed schema property names may appear in feedback, never user keys or values. */
export function inputErrorMessage(input: z.ZodType, error: z.ZodError): string {
	const schema = z.toJSONSchema(input, { io: 'input' });
	const hints = error.issues.slice(0, 3).map((issue) => {
		let node: Record<string, unknown> = schema;
		let path = 'arguments';
		for (const part of issue.path.slice(0, 6)) {
			if (typeof part === 'number' && node.items && typeof node.items === 'object') {
				path += '[item]'; node = node.items as Record<string, unknown>;
			} else if (typeof part === 'string' && node.properties && Object.hasOwn(node.properties, part)) {
				path += `.${part}`; node = (node.properties as Record<string, Record<string, unknown>>)[part];
			} else break;
		}
		const rule = issue.code === 'unrecognized_keys' ? 'remove unsupported fields; use only documented fields'
			: issue.code === 'too_small' ? `provide at least ${String(issue.minimum)} ${issue.origin === 'array' ? 'item(s)' : 'character(s)'}`
			: issue.code === 'too_big' ? `provide at most ${String(issue.maximum)} ${issue.origin === 'array' ? 'item(s)' : 'character(s)'}`
			: issue.code === 'custom' && issue.params?.mcpRule === 'exclusive_user_identifier' ? 'provide exactly one of user_id or email'
			: issue.code === 'custom' && path.endsWith('.patch') ? 'provide at least one supported field; omitted fields remain unchanged'
			: issue.code === 'custom' ? 'use valid configuration without redacted placeholders'
			: issue.code === 'invalid_type' ? `expected ${issue.expected}; see this field in inputSchema`
			: 'use the format and allowed values in inputSchema';
		return `${path}: ${rule}.`;
	});
	return `Invalid arguments. ${hints.join(' ')}`.slice(0, 600);
}
