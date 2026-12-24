import { checkDepth } from './guards';

const secretKey = /(?:authorization|password|secret|credential|api[_-]?key|(?:^|[_-])token(?:$|[_-])|access[_-]?token|refresh[_-]?token|private[_-]?key)/i;
const secretText = /(?:\bBearer\s+\S+|\bsk-[A-Za-z0-9_-]{8,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/i;
const modelFields = ['id', 'display_name', 'vendor', 'kind', 'context_window', 'max_tokens', 'pricing_profile', 'input_modalities', 'output_modalities', 'released_at', 'retired_at', 'note', 'catalog_i18n', 'metadata', 'created_at', 'routes_count', 'active_routes_count', 'tags'];
const providerFields = ['id', 'name', 'kind', 'status', 'note', 'created_at', 'endpoints', 'custom_params', 'vendor_key', 'icon_key', 'routes_count', 'active_routes_count', 'quota_supported', 'has_pending_key', 'kind_labels', 'kind_descriptions', 'catalog_links'];

/** Pure response projection; serialized JSON keeps its REST string representation. */
export function redact(value: unknown, depth = 0): unknown {
	checkDepth(null, depth);
	if (typeof value === 'string') {
		if (secretText.test(value)) return '[REDACTED]';
		if (/^\s*[\[{]/.test(value)) {
			let json: unknown;
			try { json = JSON.parse(value); } catch { return '[REDACTED]'; }
			return JSON.stringify(redact(json, depth + 1));
		}
		if (/^https?:\/\//i.test(value)) {
			try {
				const url = new URL(value);
				let changed = Boolean(url.username || url.password);
				url.username = ''; url.password = '';
				for (const key of [...url.searchParams.keys()]) if (secretKey.test(key)) { url.searchParams.set(key, '[REDACTED]'); changed = true; }
				return changed ? url.toString() : value;
			} catch { return '[REDACTED]'; }
		}
		return value;
	}
	if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
	if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, secretKey.test(key) ? '[REDACTED]' : redact(v, depth + 1)]));
	return value;
}
function pick(value: unknown, fields: readonly string[]) {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
	return Object.fromEntries(fields.filter((key) => Object.hasOwn(value, key)).map((key) => [key, (value as Record<string, unknown>)[key]]));
}
export function projectRestEnvelope(operation: string, envelope: Record<string, unknown>): Record<string, unknown> {
	const projected = pick(envelope, ['success', 'data', 'message', 'code', 'count', 'billing_currency', 'exchange_rate']) as Record<string, unknown>;
	const fields = operation === 'model_list' || operation === 'model_get' ? modelFields
		: operation === 'provider_list' || operation === 'provider_get' ? providerFields : undefined;
	if (fields && 'data' in projected) projected.data = Array.isArray(projected.data) ? projected.data.map((row) => pick(row, fields)) : pick(projected.data, fields);
	return redact(projected) as Record<string, unknown>;
}
