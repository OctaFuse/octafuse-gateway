/**
 * 公开模型列表快照组装器（供 D1 / Postgres / MySQL 仓储复用）。
 *
 * 将精简的 models、model_tags、active model_routes、model_surfaces 与 system_config
 * 在内存中拼装为 {@link PublicModelListSnapshot}，避免 SQL 端 4 表 JOIN 与每行相关子查询。
 */
import type { ModelRow } from '../types';
import type {
	PublicActiveModelRouteRow,
	PublicModelListSnapshot,
} from '../storage/repository-dtos';

export const PUBLIC_SNAPSHOT_MODELS_SQL = `SELECT m.id, m.display_name, m.vendor, m.context_window, m.max_tokens, m.pricing_profile,
  m.metadata, m.input_modalities, m.output_modalities, m.released_at
FROM models m
WHERE EXISTS (SELECT 1 FROM model_routes r WHERE r.status = 'active' AND r.model_id = m.id)
ORDER BY m.id`;

export const PUBLIC_SNAPSHOT_TAGS_SQL = `SELECT mt.model_id, mt.tag
FROM model_tags mt
WHERE EXISTS (SELECT 1 FROM model_routes r WHERE r.status = 'active' AND r.model_id = mt.model_id)
ORDER BY mt.model_id, mt.tag`;

export const PUBLIC_SNAPSHOT_ROUTES_SQL = `SELECT model_id, status, priority, weight, route_group, price_override, upstream_protocol, route_pool_id
FROM model_routes
WHERE status = 'active'
ORDER BY model_id, priority DESC`;

export const PUBLIC_SNAPSHOT_SURFACES_SQL = `SELECT ms.id, ms.route_pool_id, ms.request_protocol, ms.request_operation, ms.status
FROM model_surfaces ms
WHERE EXISTS (SELECT 1 FROM model_routes r WHERE r.status = 'active' AND r.route_pool_id = ms.route_pool_id)
ORDER BY ms.request_protocol, ms.request_operation`;

export interface PublicModelRawRow {
	id: string;
	display_name: string | null;
	vendor: string;
	context_window: number | null;
	max_tokens: number | null;
	pricing_profile: string | null;
	metadata: string | null;
	input_modalities: string | null;
	output_modalities: string | null;
	released_at: string | null;
}

export interface PublicModelTagRawRow {
	model_id: string;
	tag: string;
}

export interface PublicActiveRouteRawRow {
	model_id: string;
	status: string;
	priority: number | string | null;
	weight: number | string | null;
	route_group: string;
	price_override: string | null;
	upstream_protocol: string;
	route_pool_id: string | null;
}

export interface PublicModelSurfaceRawRow {
	id: string;
	route_pool_id: string;
	request_protocol: string;
	request_operation: string;
	status: string;
}

export interface PublicConfigRawRow {
	key: string;
	value: string | null;
}

export function assemblePublicModelListSnapshot(params: {
	models: readonly PublicModelRawRow[];
	tags: readonly PublicModelTagRawRow[];
	routes: readonly PublicActiveRouteRawRow[];
	surfaces: readonly PublicModelSurfaceRawRow[];
	configKeys: readonly string[];
	configRows: readonly PublicConfigRawRow[];
}): PublicModelListSnapshot {
	const tagsByModel = new Map<string, string[]>();
	for (const row of params.tags) {
		const list = tagsByModel.get(row.model_id);
		if (list) {
			list.push(row.tag);
		} else {
			tagsByModel.set(row.model_id, [row.tag]);
		}
	}

	const surfacesByPoolRaw = new Map<
		string,
		Array<{
			id: string;
			request_protocol: string;
			request_operation: string;
			status: string;
		}>
	>();
	for (const row of params.surfaces) {
		const entry = {
			id: row.id,
			request_protocol: row.request_protocol,
			request_operation: row.request_operation,
			status: row.status,
		};
		const list = surfacesByPoolRaw.get(row.route_pool_id);
		if (list) {
			list.push(entry);
		} else {
			surfacesByPoolRaw.set(row.route_pool_id, [entry]);
		}
	}
	const surfacesJsonByPool = new Map<string, string>();
	for (const [poolId, list] of surfacesByPoolRaw) {
		surfacesJsonByPool.set(poolId, JSON.stringify(list));
	}

	const routeGroupsByModel = new Map<string, string[]>();
	const routeGroupSeenByModel = new Map<string, Set<string>>();
	const routes: PublicActiveModelRouteRow[] = params.routes.map((row) => {
		let seen = routeGroupSeenByModel.get(row.model_id);
		if (!seen) {
			seen = new Set<string>();
			routeGroupSeenByModel.set(row.model_id, seen);
			routeGroupsByModel.set(row.model_id, []);
		}
		if (row.route_group && !seen.has(row.route_group)) {
			seen.add(row.route_group);
			routeGroupsByModel.get(row.model_id)!.push(row.route_group);
		}
		return {
			model_id: row.model_id,
			status: row.status,
			priority: Number(row.priority ?? 0),
			weight: Number(row.weight ?? 1),
			route_group: row.route_group,
			price_override: row.price_override,
			upstream_protocol: row.upstream_protocol,
			route_pool_id: row.route_pool_id,
			surfaces: row.route_pool_id ? (surfacesJsonByPool.get(row.route_pool_id) ?? null) : null,
		};
	});

	const models: ModelRow[] = params.models.map((m) => ({
		id: m.id,
		display_name: m.display_name,
		vendor: m.vendor,
		context_window: m.context_window,
		max_tokens: m.max_tokens,
		pricing_profile: m.pricing_profile,
		tags: JSON.stringify(tagsByModel.get(m.id) ?? []),
		route_groups: JSON.stringify((routeGroupsByModel.get(m.id) ?? []).sort((a, b) => a.localeCompare(b))),
		note: null,
		metadata: m.metadata,
		input_modalities: m.input_modalities,
		output_modalities: m.output_modalities,
		released_at: m.released_at,
		created_at: '',
	}));

	const configs: Record<string, string | null> = {};
	for (const key of params.configKeys) {
		configs[key] = null;
	}
	for (const row of params.configRows) {
		if (row.key in configs) {
			configs[row.key] = row.value ?? null;
		}
	}

	return { models, routes, configs };
}
