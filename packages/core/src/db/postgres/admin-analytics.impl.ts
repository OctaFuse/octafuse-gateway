/**
 * Postgres：管理后台分析聚合查询。
 */
import { ANALYTICS_SERVICE_SQL } from '../../lib/analytics-service-sql';
import { ANALYTICS_FAILOVER_SELECT_SQL, ANALYTICS_STREAM_SELECT_SQL } from '../../lib/analytics-quality-sql';
import { ANALYTICS_TTFT_SELECT_SQL } from '../../lib/analytics-ttft-sql';
import { sqlMoneyRound } from '../../lib/money-precision';
import type { PostgresDatabaseClient } from '../../storage/database-client';
import type { AdminAnalyticsRepository } from '../../storage/gateway-repository-interfaces';
import type {
	KeyAnalyticsRow,
	ModelAnalyticsRow,
	ModelProviderReliabilityRow,
	ProviderAnalyticsRow,
	ProviderReliabilityRow,
	UserAnalyticsRow,
} from '../../storage/repository-dtos';

export function createPostgresAdminAnalyticsRepository(db: PostgresDatabaseClient): AdminAnalyticsRepository {
	const pg = db.raw;
	return {
		async queryModelAnalytics(options: {
			start: string;
			end: string;
			modelIds?: string[];
			providerId?: string;
			serviceName?: string;
			userEmail?: string;
			userId?: string;
			apiKeyId?: string;
		}): Promise<ModelAnalyticsRow[]> {
			if (options.modelIds && options.modelIds.length === 0) return [];
			const baseSelect = `SELECT
				rl.model_id as model_id,
				rl.route_group as route_group,
				COUNT(*)::bigint as request_count,
				COALESCE(${sqlMoneyRound('SUM(rl.charged_cost)')}, 0) as charged_cost,
				COALESCE(${sqlMoneyRound('SUM(rl.metered_cost)')}, 0) as metered_cost,
				COALESCE(${sqlMoneyRound('SUM(rl.standard_cost)')}, 0) as standard_cost,
				COALESCE(SUM(rl.input_tokens), 0)::bigint as input_tokens,
				COALESCE(SUM(rl.output_tokens), 0)::bigint as output_tokens,
				COALESCE(SUM(rl.cache_read_tokens), 0)::bigint as cache_read_tokens,
				COALESCE(SUM(rl.cache_write_tokens), 0)::bigint as cache_write_tokens,
				SUM(CASE WHEN rl.status = 'success' THEN 1 ELSE 0 END)::bigint as success_count,
				SUM(CASE WHEN rl.status = 'error' THEN 1 ELSE 0 END)::bigint as error_count,
				AVG(rl.latency_ms) as avg_latency_ms,
				${ANALYTICS_TTFT_SELECT_SQL},
				${ANALYTICS_STREAM_SELECT_SQL},
				AVG(rl.upstream_response_ms) as avg_upstream_response_ms,
				CASE WHEN COALESCE(SUM(rl.stream_duration_ms), 0) > 0
					THEN COALESCE(SUM(rl.output_tokens), 0) * 1000.0 / SUM(rl.stream_duration_ms)
					ELSE NULL
				END as tokens_per_second,
				CASE WHEN COUNT(*) > 0 THEN COALESCE(SUM(rl.upstream_failover_count), 0) * 100.0 / COUNT(*) ELSE 0 END as failover_rate,
				${ANALYTICS_FAILOVER_SELECT_SQL},
				AVG(rl.upstream_attempt_count) as avg_attempts`;
			const conditions: string[] = [];
			const values: string[] = [];
			values.push(options.start);
			conditions.push(`rl.created_at >= $${values.length}`);
			values.push(options.end);
			conditions.push(`rl.created_at <= $${values.length}`);
			conditions.push('rl.model_id IS NOT NULL');
			if (options.modelIds && options.modelIds.length > 0) {
				const placeholders = options.modelIds.map((id) => {
					values.push(id);
					return `$${values.length}`;
				});
				conditions.push(`rl.model_id IN (${placeholders.join(', ')})`);
			}
			if (options.providerId) {
				values.push(options.providerId);
				conditions.push(`rl.provider_id = $${values.length}`);
			}
			if (options.serviceName !== undefined) {
				values.push(options.serviceName);
				conditions.push(`${ANALYTICS_SERVICE_SQL} = $${values.length}`);
			}
			if (options.userEmail) {
				values.push(options.userEmail);
				conditions.push(`rl.user_email = $${values.length}`);
			}
			if (options.userId) {
				values.push(options.userId);
				conditions.push(`rl.user_id = $${values.length}`);
			}
			if (options.apiKeyId) {
				values.push(options.apiKeyId);
				conditions.push(`rl.api_key_id = $${values.length}`);
			}
			const q = `${baseSelect}
		FROM api_key_request_logs rl
		WHERE ${conditions.join(' AND ')}
		GROUP BY rl.model_id, rl.route_group`;
			return (await pg.unsafe(q, values)) as ModelAnalyticsRow[];
		},

		async queryDistinctModelTags(): Promise<string[]> {
			const rows = await pg<{ tag: string }[]>`SELECT DISTINCT tag FROM model_tags ORDER BY tag ASC`;
			return rows.map((t) => t.tag);
		},

		async queryUserAnalytics(options: { start: string; end: string; email?: string }): Promise<UserAnalyticsRow[]> {
			const userSel = `SELECT
				rl.user_email as user_email,
				MAX(rl.user_id) as user_id,
				COUNT(*)::bigint as request_count,
				COALESCE(SUM(rl.input_tokens), 0)::bigint as input_tokens,
				COALESCE(SUM(rl.output_tokens), 0)::bigint as output_tokens,
				COALESCE(${sqlMoneyRound('SUM(rl.charged_cost)')}, 0) as charged_cost,
				COALESCE(${sqlMoneyRound('SUM(rl.metered_cost)')}, 0) as metered_cost,
				COALESCE(${sqlMoneyRound('SUM(rl.standard_cost)')}, 0) as standard_cost,
				COUNT(DISTINCT rl.model_id)::bigint as distinct_models,
				MAX(rl.created_at) as last_active_at,
				SUM(CASE WHEN rl.status = 'success' THEN 1 ELSE 0 END)::bigint as success_count,
				SUM(CASE WHEN rl.status = 'error' THEN 1 ELSE 0 END)::bigint as error_count
			FROM api_key_request_logs rl`;
			if (options.email) {
				const like = `%${options.email}%`;
				const q = `${userSel}
			WHERE rl.created_at >= $1 AND rl.created_at <= $2
				AND rl.user_email IS NOT NULL AND rl.user_email != ''
				AND rl.user_email LIKE $3
			GROUP BY rl.user_email`;
				return (await pg.unsafe(q, [options.start, options.end, like])) as UserAnalyticsRow[];
			}
			const q = `${userSel}
		WHERE rl.created_at >= $1 AND rl.created_at <= $2
			AND rl.user_email IS NOT NULL AND rl.user_email != ''
		GROUP BY rl.user_email`;
			return (await pg.unsafe(q, [options.start, options.end])) as UserAnalyticsRow[];
		},

		async queryKeyAnalytics(options: { start: string; end: string; userId: string }): Promise<KeyAnalyticsRow[]> {
			const logQ = `SELECT
				rl.api_key_id as api_key_id,
				NULL::text as key_name,
				COUNT(*)::bigint as request_count,
				COALESCE(SUM(rl.input_tokens), 0)::bigint as input_tokens,
				COALESCE(SUM(rl.output_tokens), 0)::bigint as output_tokens,
				COALESCE(${sqlMoneyRound('SUM(rl.charged_cost)')}, 0) as charged_cost,
				COALESCE(${sqlMoneyRound('SUM(rl.metered_cost)')}, 0) as metered_cost,
				COALESCE(${sqlMoneyRound('SUM(rl.standard_cost)')}, 0) as standard_cost,
				COUNT(DISTINCT rl.model_id)::bigint as distinct_models,
				MAX(rl.created_at) as last_active_at,
				SUM(CASE WHEN rl.status = 'success' THEN 1 ELSE 0 END)::bigint as success_count,
				SUM(CASE WHEN rl.status = 'error' THEN 1 ELSE 0 END)::bigint as error_count
			FROM api_key_request_logs rl
			WHERE rl.user_id = $1 AND rl.created_at >= $2 AND rl.created_at <= $3
			GROUP BY rl.api_key_id`;
			return (await pg.unsafe(logQ, [options.userId, options.start, options.end])) as KeyAnalyticsRow[];
		},

		async queryProviderAnalytics(options: { start: string; end: string; modelIds?: string[]; modelId?: string; routeGroup?: string }): Promise<ProviderAnalyticsRow[]> {
			if (options.modelIds && options.modelIds.length === 0) return [];
			const provSel = `SELECT
				rl.provider_id as provider_id,
				${ANALYTICS_SERVICE_SQL} AS service_name,
				MAX(rl.provider_name) as provider_name,
				MAX(rl.provider_kind) as provider_kind,
				COUNT(*)::bigint as request_count,
				COALESCE(${sqlMoneyRound('SUM(rl.charged_cost)')}, 0) as charged_cost,
				COALESCE(${sqlMoneyRound('SUM(rl.metered_cost)')}, 0) as metered_cost,
				COALESCE(${sqlMoneyRound('SUM(rl.standard_cost)')}, 0) as standard_cost,
				COALESCE(SUM(rl.input_tokens), 0)::bigint as input_tokens,
				COALESCE(SUM(rl.output_tokens), 0)::bigint as output_tokens,
				COALESCE(SUM(rl.cache_read_tokens), 0)::bigint as cache_read_tokens,
				COALESCE(SUM(rl.cache_write_tokens), 0)::bigint as cache_write_tokens,
				COUNT(DISTINCT rl.model_id)::bigint as distinct_models,
				SUM(CASE WHEN rl.status = 'success' THEN 1 ELSE 0 END)::bigint as success_count,
				SUM(CASE WHEN rl.status = 'error' THEN 1 ELSE 0 END)::bigint as error_count,
				AVG(rl.latency_ms) as avg_latency_ms,
				${ANALYTICS_TTFT_SELECT_SQL},
				${ANALYTICS_STREAM_SELECT_SQL},
				AVG(rl.upstream_response_ms) as avg_upstream_response_ms,
				CASE WHEN COALESCE(SUM(rl.stream_duration_ms), 0) > 0
					THEN COALESCE(SUM(rl.output_tokens), 0) * 1000.0 / SUM(rl.stream_duration_ms)
					ELSE NULL
				END as tokens_per_second,
				CASE WHEN COUNT(*) > 0 THEN COALESCE(SUM(rl.upstream_failover_count), 0) * 100.0 / COUNT(*) ELSE 0 END as failover_rate,
				${ANALYTICS_FAILOVER_SELECT_SQL},
				AVG(rl.upstream_attempt_count) as avg_attempts
			FROM api_key_request_logs rl`;
			const conditions: string[] = [];
			const values: string[] = [];
			values.push(options.start);
			conditions.push(`rl.created_at >= $${values.length}`);
			values.push(options.end);
			conditions.push(`rl.created_at <= $${values.length}`);
			conditions.push("rl.provider_id IS NOT NULL AND rl.provider_id <> ''");
			if (options.modelIds && options.modelIds.length > 0) {
				const placeholders = options.modelIds.map((id) => {
					values.push(id);
					return `$${values.length}`;
				});
				conditions.push(`rl.model_id IN (${placeholders.join(', ')})`);
			}
			if (options.modelId) {
				values.push(options.modelId);
				conditions.push(`rl.model_id = $${values.length}`);
			}
			if (options.routeGroup) {
				values.push(options.routeGroup);
				conditions.push(`rl.route_group = $${values.length}`);
			}
			const q = `${provSel}
		WHERE ${conditions.join(' AND ')}
		GROUP BY rl.provider_id, ${ANALYTICS_SERVICE_SQL}`;
			return (await pg.unsafe(q, values)) as ProviderAnalyticsRow[];
		},

		async queryProviderReliability(options: { start: string; end: string }): Promise<ProviderReliabilityRow[]> {
			const q = `SELECT
			rl.provider_id as provider_id,
			${ANALYTICS_SERVICE_SQL} AS service_name,
			MAX(rl.provider_name) as provider_name,
			MAX(rl.provider_kind) as provider_kind,
			COUNT(*)::bigint as request_count,
			SUM(CASE WHEN rl.status = 'success' THEN 1 ELSE 0 END)::bigint as success_count,
			SUM(CASE WHEN rl.status = 'error' THEN 1 ELSE 0 END)::bigint as error_count,
			AVG(rl.latency_ms) as avg_latency_ms,
			${ANALYTICS_TTFT_SELECT_SQL},
			AVG(rl.upstream_response_ms) as avg_upstream_response_ms,
			CASE WHEN COUNT(*) > 0 THEN COALESCE(SUM(rl.upstream_failover_count), 0) * 100.0 / COUNT(*) ELSE 0 END as failover_rate,
				${ANALYTICS_FAILOVER_SELECT_SQL},
			AVG(rl.upstream_attempt_count) as avg_attempts,
			COALESCE(${sqlMoneyRound('SUM(rl.charged_cost)')}, 0) as charged_cost,
			COALESCE(${sqlMoneyRound('SUM(rl.metered_cost)')}, 0) as metered_cost,
			COALESCE(${sqlMoneyRound('SUM(rl.standard_cost)')}, 0) as standard_cost
		FROM api_key_request_logs rl
		WHERE rl.created_at >= $1 AND rl.created_at <= $2 AND rl.provider_id IS NOT NULL AND rl.provider_id <> ''
		GROUP BY rl.provider_id, ${ANALYTICS_SERVICE_SQL}`;
			return (await pg.unsafe(q, [options.start, options.end])) as ProviderReliabilityRow[];
		},

		async queryModelProviderReliability(options: { start: string; end: string }): Promise<ModelProviderReliabilityRow[]> {
			const q = `SELECT
			rl.model_id as model_id,
			rl.provider_id as provider_id,
			${ANALYTICS_SERVICE_SQL} AS service_name,
			MAX(rl.provider_name) as provider_name,
			MAX(rl.provider_kind) as provider_kind,
			COUNT(*)::bigint as request_count,
			SUM(CASE WHEN rl.status = 'success' THEN 1 ELSE 0 END)::bigint as success_count,
			AVG(rl.latency_ms) as avg_latency_ms,
			${ANALYTICS_TTFT_SELECT_SQL},
			AVG(rl.upstream_response_ms) as avg_upstream_response_ms,
			CASE WHEN COUNT(*) > 0 THEN COALESCE(SUM(rl.upstream_failover_count), 0) * 100.0 / COUNT(*) ELSE 0 END as failover_rate,
				${ANALYTICS_FAILOVER_SELECT_SQL},
			AVG(rl.upstream_attempt_count) as avg_attempts,
			COALESCE(${sqlMoneyRound('SUM(rl.charged_cost)')}, 0) as charged_cost,
			COALESCE(${sqlMoneyRound('SUM(rl.metered_cost)')}, 0) as metered_cost,
			COALESCE(${sqlMoneyRound('SUM(rl.standard_cost)')}, 0) as standard_cost
		FROM api_key_request_logs rl
		WHERE rl.created_at >= $1 AND rl.created_at <= $2 AND rl.model_id IS NOT NULL AND rl.provider_id IS NOT NULL AND rl.provider_id <> ''
		GROUP BY rl.model_id, rl.provider_id, ${ANALYTICS_SERVICE_SQL}`;
			return (await pg.unsafe(q, [options.start, options.end])) as ModelProviderReliabilityRow[];
		},
	};
}
