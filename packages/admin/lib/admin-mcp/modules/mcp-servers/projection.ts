import { checkDepth } from '../../guards';

const serverFields = ['id', 'slug', 'name', 'description', 'status', 'pricing', 'timeoutMs', 'maxResponseBytes', 'serverInfo', 'lastSyncedAt', 'lastSyncSummary', 'createdAt', 'updatedAt', 'authHeaderNames', 'enabledCount', 'pendingCount'];
const itemFields = ['id', 'serverId', 'kind', 'upstreamKey', 'exposedName', 'definition', 'pendingDefinition', 'reviewState', 'status', 'pricing', 'syncedAt'];
const sensitive = /(?:authorization|password|secret|credential|api[_-]?key|(?:^|[_-])token(?:$|[_-])|access[_-]?token|refresh[_-]?token|private[_-]?key|authHeaders|headers)/i;
function pick(value: unknown, fields: readonly string[]): unknown {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
	return Object.fromEntries(fields.filter((key) => Object.hasOwn(value, key)).map((key) => [key, (value as Record<string, unknown>)[key]]));
}
function rows(value: unknown, fields: readonly string[]) {
	return Array.isArray(value) ? value.map((row) => pick(row, fields)) : value;
}
/** Review-only projection: hide URLs including path secrets and illustrative values.
 * Schema property maps keep names such as api_token; those names are not credentials.
 */
function review(value: unknown, depth = 0, propertyMap = false): unknown {
	checkDepth(null, depth);
	if (typeof value === 'string') {
		if (/\bBearer\s+\S+|\bsk-[A-Za-z0-9_-]{8,}|-----BEGIN [A-Z ]*PRIVATE KEY-----/i.test(value)) return '[REDACTED]';
		if (/^\s*[\[{]/.test(value)) {
			try { return JSON.stringify(review(JSON.parse(value), depth + 1)); } catch { return '[REDACTED]'; }
		}
		return value.replace(/\b(?:[a-z][a-z0-9+.-]*:\/\/|https?%3a%2f%2f)[^\s<>"']+/gi, '[REDACTED]');
	}
	if (Array.isArray(value)) return value.map((entry) => review(entry, depth + 1));
	if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key,
		!propertyMap && (sensitive.test(key) || /^(?:default|examples?|const|enum)$/i.test(key)) ? '[REDACTED]'
			: review(entry, depth + 1, !propertyMap && ['properties', 'patternProperties', '$defs', 'definitions'].includes(key)),
	]));
	return value;
}

export function projectMcpServerEnvelope(operation: string, envelope: Record<string, unknown>): Record<string, unknown> {
	// Opaque upstream errors can carry connection paths and arbitrary header values.
	// Keep failure status/code without exposing original error message or data.
	if (envelope.success !== true) return { success: false, ...(typeof envelope.code === 'string' && /^[A-Za-z][A-Za-z0-9_.-]{0,79}$/.test(envelope.code) ? { code: envelope.code } : {}) };
	const projected: Record<string, unknown> = { success: true };
	if (!Object.hasOwn(envelope, 'data')) return projected;
	const data = envelope.data;
	if (operation === 'mcp_server_list') projected.data = rows(data, serverFields);
	else if (operation === 'mcp_server_get' && data && typeof data === 'object' && !Array.isArray(data)) {
		const detail = data as Record<string, unknown>;
		projected.data = { server: pick(detail.server, serverFields), items: rows(detail.items, itemFields) };
	} else if (operation === 'mcp_server_test' && data && typeof data === 'object' && !Array.isArray(data)) {
		const test = data as Record<string, unknown>;
		projected.data = { ...pick(test, ['ok', 'protocolVersion']) as object,
			serverInfo: pick(test.serverInfo, ['name', 'version', 'title']), counts: pick(test.counts, ['tools', 'prompts', 'resources']) };
	} else {
		const fields = operation === 'mcp_server_create' ? ['id', 'slug']
			: operation === 'mcp_server_sync' ? ['added', 'changed', 'removed', 'unchanged']
			: operation === 'mcp_item_set_status' ? ['updated']
			: operation === 'mcp_items_accept' ? ['accepted', 'skipped'] : ['id'];
		projected.data = pick(data, fields);
	}
	return review(projected) as Record<string, unknown>;
}
