/**
 * D1：推理路径模型/路由查询。
 */
import type { ModelRow, ModelRouteRow } from '../../types';
import type { ResolvedModelSurfaceRow } from '../../route-topology';
import type { D1DatabaseClient } from '../../storage/database-client';
import type { ModelRoutingRepository } from '../../storage/gateway-repository-interfaces';
import type { PublicModelListSnapshot } from '../../storage/repository-dtos';
import {
	assemblePublicModelListSnapshot,
	PUBLIC_SNAPSHOT_MODELS_SQL,
	PUBLIC_SNAPSHOT_ROUTES_SQL,
	PUBLIC_SNAPSHOT_SURFACES_SQL,
	PUBLIC_SNAPSHOT_TAGS_SQL,
	type PublicActiveRouteRawRow,
	type PublicConfigRawRow,
	type PublicModelRawRow,
	type PublicModelSurfaceRawRow,
	type PublicModelTagRawRow,
} from '../public-model-list-snapshot';

const LIST_MODELS_WITH_ACTIVE_ROUTES_SQL = `SELECT m.id, m.display_name, m.vendor, m.context_window, m.max_tokens, m.pricing_profile,
  (SELECT json_group_array(mt.tag) FROM model_tags mt WHERE mt.model_id = m.id) AS tags,
  (SELECT json_group_array(r.route_group) FROM model_routes r WHERE r.model_id = m.id AND r.status = 'active') AS route_groups,
  m.note, m.metadata, m.input_modalities, m.output_modalities, m.released_at, m.created_at
FROM models m
WHERE EXISTS (SELECT 1 FROM model_routes r WHERE r.model_id = m.id AND r.status = 'active')
ORDER BY m.id`;

export function createD1ModelRoutingRepository(db: D1DatabaseClient): ModelRoutingRepository {
	const raw = db.raw;
	return {
		async getModelById(id: string): Promise<ModelRow | null> {
			return raw
				.prepare(
					`SELECT m.id, m.display_name, m.vendor, m.context_window, m.max_tokens, m.pricing_profile,
       (SELECT json_group_array(tag) FROM model_tags WHERE model_id = m.id) AS tags,
       m.note, m.metadata, m.input_modalities, m.output_modalities, m.released_at, m.route_policy, m.created_at
       FROM models m WHERE m.id = ?`
				)
				.bind(id)
				.first<ModelRow>();
		},

		async listModelsWithActiveRoutes(): Promise<ModelRow[]> {
			try {
				const rows = await raw.prepare(LIST_MODELS_WITH_ACTIVE_ROUTES_SQL).all<ModelRow>();
				return rows.results ?? [];
			} catch (error) {
				console.warn('[D1 ModelRouting] listModelsWithActiveRoutes fell back to row-by-row query', error);
				const list: ModelRow[] = [];
				let offset = 0;
				const sqlWithLimit = `${LIST_MODELS_WITH_ACTIVE_ROUTES_SQL} LIMIT 1 OFFSET ?`;
				while (true) {
					const row = await raw.prepare(sqlWithLimit).bind(offset).first<ModelRow>();
					if (!row) break;
					list.push(row);
					offset += 1;
				}
				return list;
			}
		},

		async loadPublicModelListSnapshot(configKeys: readonly string[]): Promise<PublicModelListSnapshot> {
			const uniqueKeys = [...new Set(configKeys)];
			const statements = [
				raw.prepare(PUBLIC_SNAPSHOT_MODELS_SQL),
				raw.prepare(PUBLIC_SNAPSHOT_TAGS_SQL),
				raw.prepare(PUBLIC_SNAPSHOT_ROUTES_SQL),
				raw.prepare(PUBLIC_SNAPSHOT_SURFACES_SQL),
			];
			if (uniqueKeys.length > 0) {
				const placeholders = uniqueKeys.map(() => '?').join(', ');
				statements.push(
					raw
						.prepare(`SELECT key, value FROM system_config WHERE key IN (${placeholders})`)
						.bind(...uniqueKeys)
				);
			}
			const results = await raw.batch(statements);
			return assemblePublicModelListSnapshot({
				models: (results[0]?.results ?? []) as PublicModelRawRow[],
				tags: (results[1]?.results ?? []) as PublicModelTagRawRow[],
				routes: (results[2]?.results ?? []) as PublicActiveRouteRawRow[],
				surfaces: (results[3]?.results ?? []) as PublicModelSurfaceRawRow[],
				configKeys: uniqueKeys,
				configRows: (results[4]?.results ?? []) as PublicConfigRawRow[],
			});
		},

		async getModelRoutesByModelId(modelId: string): Promise<ModelRouteRow[]> {
			const rows = await raw
				.prepare('SELECT * FROM model_routes WHERE model_id = ? AND status = \'active\' ORDER BY priority DESC')
				.bind(modelId)
				.all<ModelRouteRow>();
			return rows.results ?? [];
		},

		async resolveModelSurface(params): Promise<ResolvedModelSurfaceRow | null> {
			return raw
				.prepare(
					`SELECT ms.*, rp.name AS pool_name, rp.strategy AS pool_strategy,
					        rp.tier_strategies AS pool_tier_strategies, rp.status AS pool_status,
					        rp.sticky_enabled AS pool_sticky_enabled,
					        rp.sticky_idle_ttl_seconds AS pool_sticky_idle_ttl_seconds,
					        rp.sticky_epoch AS pool_sticky_epoch
					 FROM model_surfaces ms
					 JOIN route_pools rp ON rp.id = ms.route_pool_id
					 WHERE ms.model_id = ?
					   AND lower(ms.route_group) = lower(?)
					   AND lower(ms.request_protocol) = lower(?)
					   AND ms.request_operation IN (?, '*')
					   AND ms.status = 'active'
					   AND rp.status = 'active'
					 ORDER BY CASE WHEN ms.request_operation = ? THEN 0 ELSE 1 END
					 LIMIT 1`
				)
				.bind(
					params.modelId,
					params.routeGroup,
					params.requestProtocol,
					params.requestOperation,
					params.requestOperation
				)
				.first<ResolvedModelSurfaceRow>();
		},

		async getModelRoutesByPoolId(poolId: string): Promise<ModelRouteRow[]> {
			const rows = await raw
				.prepare(
					`SELECT * FROM model_routes
					 WHERE route_pool_id = ? AND status = 'active'
					 ORDER BY priority DESC`
				)
				.bind(poolId)
				.all<ModelRouteRow>();
			return rows.results ?? [];
		},
	};
}
