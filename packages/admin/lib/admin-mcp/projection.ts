import { checkDepth } from './guards';
import { projectMcpServerEnvelope } from './modules/mcp-servers/projection';

const secretKey = /(?:authorization|password|secret|credential|api[_-]?key|(?:^|[_-])token(?:$|[_-])|access[_-]?token|refresh[_-]?token|private[_-]?key)/i;
const secretText = /(?:\bBearer\s+\S+|\bsk-[A-Za-z0-9_-]{8,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/i;
const modelFields = ['id', 'display_name', 'vendor', 'kind', 'context_window', 'max_tokens', 'pricing_profile', 'input_modalities', 'output_modalities', 'released_at', 'retired_at', 'note', 'catalog_i18n', 'metadata', 'created_at', 'routes_count', 'active_routes_count', 'tags'];
const providerFields = ['id', 'name', 'kind', 'status', 'note', 'created_at', 'vendor_key', 'icon_key', 'routes_count', 'active_routes_count', 'quota_supported', 'kind_labels', 'kind_descriptions', 'catalog_links'];
const routeFields = ['id', 'model_id', 'provider_id', 'provider_model_name', 'priority', 'weight', 'status', 'route_group', 'price_override', 'upstream_protocol', 'route_pool_id', 'upstream_operation', 'adapter'];
const routeListFields = [...routeFields, 'surfaces', 'pool_name', 'pool_strategy', 'pool_tier_strategies', 'pool_status', 'pool_sticky_enabled', 'pool_sticky_idle_ttl_seconds', 'pool_sticky_epoch', 'model_name', 'provider_name'];
const stickyFields = ['affinity_hash', 'user_id', 'model_id', 'route_group', 'protocol', 'route_target_id', 'expires_at', 'remaining_seconds', 'updated_at'];
const jsonFields = new Set(['endpoints', 'price_override', 'pool_tier_strategies', 'surfaces',
	'pricing_profile', 'metadata', 'catalog_i18n', 'route_policy', 'input_modalities', 'output_modalities', 'tags']);
const redacted = '[REDACTED]';

/** Pure response projection; serialized JSON keeps its REST string representation. */
function redact(value: unknown, depth = 0, field?: string, maskHeaders = false): unknown {
	checkDepth(null, depth);
	maskHeaders ||= field === 'endpoints';
	if (typeof value === 'string') {
		if (field && jsonFields.has(field) && /^\s*[\[{]/.test(value)) {
			let json: unknown;
			try { json = JSON.parse(value); } catch { return redacted; }
			return JSON.stringify(redact(json, depth + 1, undefined, maskHeaders));
		}
		if (secretText.test(value)) return redacted;
		if (/^\s*(?:https?|wss?):/i.test(value)) {
			try {
				const url = new URL(value);
				if (url.username || url.password) return redacted;
				let changed = false;
				for (const key of [...url.searchParams.keys()]) {
					if (!secretKey.test(key) && key.toLowerCase() !== 'key') continue;
					url.searchParams.set(key, redacted);
					changed = true;
				}
				return changed ? url.toString() : value;
			} catch { return redacted; }
		}
		return value;
	}
	if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1, undefined, maskHeaders));
	if (value && typeof value === 'object') {
		return Object.fromEntries(Object.entries(value).map(([key, v]) => {
			if (secretKey.test(key)) return [key, redacted];
			if (maskHeaders && key.toLowerCase() === 'headers' && v !== null && typeof v !== 'boolean') {
				const headers = v && typeof v === 'object' && !Array.isArray(v)
					? Object.fromEntries(Object.keys(v).map((name) => [name, redacted]))
					: redacted;
				return [key, headers];
			}
			return [key, redact(v, depth + 1, key, maskHeaders)];
		}));
	}
	return value;
}
function pick(value: unknown, fields: readonly string[]) {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
	return Object.fromEntries(fields.filter((key) => Object.hasOwn(value, key)).map((key) => [key, (value as Record<string, unknown>)[key]]));
}
function rows(value: unknown, fields: readonly string[]) {
	return Array.isArray(value) ? value.map((row) => pick(row, fields)) : value;
}
function projectRouteData(operation: string, value: unknown): unknown {
	if (operation === 'route_list') return rows(value, routeListFields);
	if (operation === 'route_get') return pick(value, [...routeFields, 'created_at']);
	if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
	const data = value as Record<string, unknown>;
	if (operation === 'route_options') return {
		...pick(data, ['globalRouteStrategy']) as object,
		models: rows(data.models, ['id', 'display_name', 'vendor', 'context_window', 'max_tokens', 'tags', 'input_modalities', 'output_modalities', 'pricing_profile', 'route_policy']),
		providers: Array.isArray(data.providers) ? data.providers.map((provider) => {
			const projected = pick(provider, ['id', 'name', 'kind', 'status', 'vendor_key', 'icon_key', 'kind_labels', 'capabilities', 'catalog_models']) as Record<string, unknown>;
			if (projected && typeof projected === 'object') {
				if ('kind_labels' in projected) projected.kind_labels = pick(projected.kind_labels, ['en', 'zh', 'ja', 'ko']);
				if ('catalog_models' in projected) projected.catalog_models = rows(projected.catalog_models, ['id', 'label', 'model_id', 'operations']);
			}
			return projected;
		}) : data.providers,
	};
	if (operation === 'route_sticky_list') return { ...pick(data, ['total', 'page', 'page_size']) as object, items: rows(data.items, stickyFields) };
	if (operation === 'route_sticky_lookup') return {
		...pick(data, ['user_id', 'affinity_hash']) as object,
		binding: pick(data.binding, ['route_target_id', 'expires_at', 'pool_epoch', 'remaining_seconds', 'epoch_valid', 'expired']),
	};
	if (operation === 'route_sticky_summary') return {
		...pick(data, ['total_active', 'stale_count']) as object,
		targets: rows(data.targets, ['route_target_id', 'active_count', 'share', 'last_updated_at']),
	};
	if (operation === 'route_create') return pick(data, ['id']);
	if (operation === 'route_sticky_clear') return pick(data, ['cleared']);
	if (operation === 'route_sticky_reset') return pick(data, ['sticky_epoch']);
	return value;
}
export function projectRestEnvelope(operation: string, envelope: Record<string, unknown>): Record<string, unknown> {
	if (operation.startsWith('mcp_server_') || operation.startsWith('mcp_item_') || operation === 'mcp_items_accept') return projectMcpServerEnvelope(operation, envelope);
	const projected = pick(envelope, ['success', 'data', 'message', 'code', 'count', 'billing_currency', 'exchange_rate']) as Record<string, unknown>;
	const fields = operation === 'model_list' || operation === 'model_get' ? modelFields
		: operation === 'provider_list' || operation === 'provider_get' ? providerFields : undefined;
	if (fields && 'data' in projected) projected.data = Array.isArray(projected.data) ? projected.data.map((row) => pick(row, fields)) : pick(projected.data, fields);
	if (operation.startsWith('route_') && envelope.success === true && 'data' in projected) projected.data = projectRouteData(operation, projected.data);
	return redact(projected) as Record<string, unknown>;
}
