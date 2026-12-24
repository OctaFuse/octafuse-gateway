/**
 * Postgres：推理路径模型/路由查询。
 */
import { and, desc, eq } from 'drizzle-orm';
import type { ModelRow, ModelRouteRow } from '../../types';
import type { ResolvedModelSurfaceRow } from '../../route-topology';
import type { PostgresDatabaseClient } from '../../storage/database-client';
import type { ModelRoutingRepository } from '../../storage/gateway-repository-interfaces';
import type { PublicModelListSnapshot } from '../../storage/repository-dtos';
import { modelRoutesTable as pgModelRoutesTable } from '../../storage/drizzle/schema.pg';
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

function mapPgModelRouteToRow(r: {
	id: string;
	modelId: string;
	providerId: string;
	providerModelName: string;
	priority: number;
	status: string;
	routeGroup: string;
	weight: number;
	priceOverride: string | null;
	customParams: string | null;
	upstreamProtocol: string;
	routePoolId: string | null;
	upstreamOperation: string;
	adapter: string;
	createdAt: string;
}): ModelRouteRow {
	return {
		id: r.id,
		model_id: r.modelId,
		provider_id: r.providerId,
		provider_model_name: r.providerModelName,
		priority: r.priority,
		status: r.status,
		route_group: r.routeGroup,
		weight: r.weight,
		price_override: r.priceOverride,
		custom_params: r.customParams,
		upstream_protocol: r.upstreamProtocol,
		route_pool_id: r.routePoolId,
		upstream_operation: r.upstreamOperation,
		adapter: r.adapter,
	};
}

export function createPostgresModelRoutingRepository(db: PostgresDatabaseClient): ModelRoutingRepository {
	const drizzle = db.drizzle;
	const pg = db.raw;
	return {
		async getModelById(id: string): Promise<ModelRow | null> {
			const rows = await pg<ModelRow[]>`
		SELECT m.id, m.display_name, m.vendor, m.context_window, m.max_tokens, m.pricing_profile,
			(SELECT COALESCE(json_agg(tag ORDER BY tag)::text, '[]') FROM model_tags WHERE model_id = m.id) AS tags,
			m.note, m.metadata, m.input_modalities, m.output_modalities, m.released_at, m.route_policy, m.created_at::text
		FROM models m WHERE m.id = ${id}
	`;
			return rows[0] ?? null;
		},

		async listModelsWithActiveRoutes(): Promise<ModelRow[]> {
			const rows = await pg<ModelRow[]>`
		SELECT m.id, m.display_name, m.vendor, m.context_window, m.max_tokens, m.pricing_profile,
			(SELECT COALESCE(json_agg(mt.tag ORDER BY mt.tag)::text, '[]') FROM model_tags mt WHERE mt.model_id = m.id) AS tags,
			(SELECT COALESCE(json_agg(r.route_group ORDER BY r.route_group)::text, '[]') FROM model_routes r WHERE r.model_id = m.id AND r.status = 'active') AS route_groups,
			m.note, m.metadata, m.input_modalities, m.output_modalities, m.released_at, m.created_at::text
		FROM models m
		WHERE EXISTS (SELECT 1 FROM model_routes r WHERE r.model_id = m.id AND r.status = 'active')
		ORDER BY m.id
	`;
			return rows;
		},

		async loadPublicModelListSnapshot(configKeys: readonly string[]): Promise<PublicModelListSnapshot> {
			const uniqueKeys = [...new Set(configKeys)];
			const [models, tags, routes, surfaces, configRows] = await Promise.all([
				pg.unsafe(PUBLIC_SNAPSHOT_MODELS_SQL) as Promise<PublicModelRawRow[]>,
				pg.unsafe(PUBLIC_SNAPSHOT_TAGS_SQL) as Promise<PublicModelTagRawRow[]>,
				pg.unsafe(PUBLIC_SNAPSHOT_ROUTES_SQL) as Promise<PublicActiveRouteRawRow[]>,
				pg.unsafe(PUBLIC_SNAPSHOT_SURFACES_SQL) as Promise<PublicModelSurfaceRawRow[]>,
				uniqueKeys.length > 0
					? pg<PublicConfigRawRow[]>`
						SELECT key, value
						FROM system_config
						WHERE key = ANY(${uniqueKeys})
					`
					: Promise.resolve<PublicConfigRawRow[]>([]),
			]);
			return assemblePublicModelListSnapshot({
				models,
				tags,
				routes,
				surfaces,
				configKeys: uniqueKeys,
				configRows,
			});
		},

		async getModelRoutesByModelId(modelId: string): Promise<ModelRouteRow[]> {
			const rows = await drizzle
				.select()
				.from(pgModelRoutesTable)
				.where(and(eq(pgModelRoutesTable.modelId, modelId), eq(pgModelRoutesTable.status, 'active')))
				.orderBy(desc(pgModelRoutesTable.priority));
			return rows.map(mapPgModelRouteToRow);
		},

		async resolveModelSurface(params): Promise<ResolvedModelSurfaceRow | null> {
			const rows = await pg<ResolvedModelSurfaceRow[]>`
				SELECT ms.id, ms.model_id, ms.route_group, ms.request_protocol, ms.request_operation,
					ms.route_pool_id, ms.status, ms.created_at::text, ms.updated_at::text,
					rp.name AS pool_name, rp.strategy AS pool_strategy,
					rp.tier_strategies AS pool_tier_strategies, rp.status AS pool_status,
					rp.sticky_enabled AS pool_sticky_enabled,
					rp.sticky_idle_ttl_seconds AS pool_sticky_idle_ttl_seconds,
					rp.sticky_epoch AS pool_sticky_epoch
				FROM model_surfaces ms
				JOIN route_pools rp ON rp.id = ms.route_pool_id
				WHERE ms.model_id = ${params.modelId}
				  AND lower(ms.route_group) = lower(${params.routeGroup})
				  AND lower(ms.request_protocol) = lower(${params.requestProtocol})
				  AND ms.request_operation IN (${params.requestOperation}, '*')
				  AND ms.status = 'active'
				  AND rp.status = 'active'
				ORDER BY CASE WHEN ms.request_operation = ${params.requestOperation} THEN 0 ELSE 1 END
				LIMIT 1
			`;
			return rows[0] ?? null;
		},

		async getModelRoutesByPoolId(poolId: string): Promise<ModelRouteRow[]> {
			const rows = await drizzle
				.select()
				.from(pgModelRoutesTable)
				.where(
					and(
						eq(pgModelRoutesTable.routePoolId, poolId),
						eq(pgModelRoutesTable.status, 'active')
					)
				)
				.orderBy(desc(pgModelRoutesTable.priority));
			return rows.map(mapPgModelRouteToRow);
		},
	};
}
