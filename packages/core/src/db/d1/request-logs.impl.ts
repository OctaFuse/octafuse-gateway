import { queryDashboardOverview } from '../dashboard-overview';
import { sqliteUtcTimestamp } from './time-compat';
/**
 * D1：`api_key_request_logs` 读路径与插入语句构造。
 */
import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types';
import { roundGatewayMoney, sqlMoneyRound } from '../../lib/money-precision';
import { normalizeApiTimeString } from '../../lib/time-format';
import {
	mapRequestStatsByRangeRow,
	mapRequestTimeseriesRows,
	mapThroughputSnapshot,
	mapUserTokenTimeseriesRows,
	REQUEST_STATS_SELECT_SQL,
	REQUEST_TIMESERIES_SELECT_SQL,
} from '../../lib/dashboard-request-stats';
import type { RequestLogRow } from '../../types';
import type { D1DatabaseClient } from '../../storage/database-client';
import type { RequestLogSummaryRow, RequestLogsRepository } from '../../storage/gateway-repository-interfaces';
import type { RequestLogsD1Statements } from './d1-repository-extras';
import type { InsertRequestLogParams } from '../request-logs-types';
import { filterAllowedRequestLogStatuses } from '../request-log-status-filter';
import {
	appendAnyOfCondition,
	appendModelIdPrefixCondition,
	appendModelScopeCondition,
	appendProviderScopeCondition,
	type RequestLogMatchGroup,
} from '../request-log-filters';
import { buildRequestLogSummaryQuery, mapRequestLogSummaryRows } from '../request-log-summary';
import {
	sqliteBusinessTimezoneModifier,
	sqliteTimeseriesBucketExpr,
	timeseriesOffsetAnchor,
} from '../request-timeseries-bucket';

export function buildInsertRequestLogStatement(db: D1Database, params: InsertRequestLogParams): D1PreparedStatement {
	return db
		.prepare(
			`INSERT INTO api_key_request_logs (id, user_id, api_key_id, user_email, model_id, provider_id, provider_model_name, model_name, provider_name, request_body, upstream_request_body, request_protocol, request_operation, upstream_protocol, upstream_operation, model_surface_id, route_pool_id, route_target_id, adapter, route_trace, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens, total_tokens, metered_cost, standard_cost, charged_cost, charged_wallet_cost, route_group, status, latency_ms, gateway_overhead_ms, upstream_response_ms, final_upstream_headers_ms, first_reasoning_token_ms, first_token_ms, stream_duration_ms, upstream_attempt_count, upstream_failover_count, timing_metadata, error_message, raw_usage, pricing_audit, provider_key_id, provider_key_label, provider_key_fingerprint, upstream_request_id, upstream_message_id, billing_kind, input_image_count, output_image_count, audio_duration_seconds, audio_characters, ingress_host, oauth_access_token_id, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`
		)
		.bind(
			params.id,
			params.userId,
			params.apiKeyId,
			params.userEmail,
			params.modelId,
			params.providerId,
			params.providerModelName,
			params.modelName,
			params.providerName,
			params.requestBody,
			params.upstreamRequestBody,
			params.requestProtocol,
			params.requestOperation ?? null,
			params.upstreamProtocol,
			params.upstreamOperation ?? null,
			params.modelSurfaceId ?? null,
			params.routePoolId ?? null,
			params.routeTargetId ?? null,
			params.adapter ?? null,
			params.routeTrace ?? null,
			params.inputTokens,
			params.outputTokens,
			params.cacheReadTokens,
			params.cacheWriteTokens,
			params.reasoningTokens,
			params.totalTokens,
			roundGatewayMoney(params.meteredCost),
			roundGatewayMoney(params.standardCost),
			roundGatewayMoney(params.chargedCost),
			roundGatewayMoney(params.chargedWalletCost ?? 0),
			params.routeGroup,
			params.status,
			params.latencyMs,
			params.gatewayOverheadMs ?? null,
			params.upstreamResponseMs ?? null,
			params.finalUpstreamHeadersMs ?? null,
			params.firstReasoningTokenMs ?? null,
			params.firstTokenMs ?? null,
			params.streamDurationMs ?? null,
			params.upstreamAttemptCount ?? null,
			params.upstreamFailoverCount ?? null,
			params.timingMetadata ?? null,
			params.errorMessage,
			params.rawUsage,
			params.pricingAudit ?? null,
			params.providerKeyId ?? null,
			params.providerKeyLabel ?? null,
			params.providerKeyFingerprint ?? null,
			params.upstreamRequestId ?? null,
			params.upstreamMessageId ?? null,
			params.billingKind ?? null,
			params.inputImageCount ?? 0,
			params.outputImageCount ?? 0,
			params.audioDurationSeconds ?? null,
			params.audioCharacters ?? null,
			params.ingressHost ?? null,
			params.oauthAccessTokenId ?? null
		);
}

export function createD1RequestLogsRepository(db: D1DatabaseClient): RequestLogsRepository & RequestLogsD1Statements {
	const raw = db.raw;
	return {
		async getDashboardOverview(options) {
			return queryDashboardOverview(async (sql, binds) => {
				const { results } = await raw.prepare(sql).bind(...binds.map(normalizeApiTimeString)).all<Record<string, unknown>>();
				return results ?? [];
			}, options, sqliteUtcTimestamp());
		},
		buildInsertRequestLogStatement,

		async getRequestLogSummary(options): Promise<RequestLogSummaryRow[]> {
			const { sql, binds } = buildRequestLogSummaryQuery(options, 'd1');
			const result = await raw
				.prepare(sql)
				.bind(...binds)
				.all<Record<string, unknown>>();
			return mapRequestLogSummaryRows(result.results ?? [], options.groupBy, options.includeLabels);
		},

		async getRequestLogsByKeyId(
			apiKeyId: string,
			page: number,
			pageSize: number,
			filter?: { excludeStatus?: string; includeStatuses?: string[] }
		): Promise<{ logs: RequestLogRow[]; total: number }> {
			const offset = (page - 1) * pageSize;
			const include = filterAllowedRequestLogStatuses(filter?.includeStatuses);
			if (include.length > 0) {
				const placeholders = include.map(() => '?').join(', ');
				const countWhere = `api_key_id = ? AND status IN (${placeholders})`;
				const countBind = raw
					.prepare(`SELECT COUNT(*) as total FROM api_key_request_logs WHERE ${countWhere}`)
					.bind(apiKeyId, ...include);
				const countRow = await countBind.first<{ total: number }>();
				const total = countRow?.total ?? 0;

				const selectBind = raw
					.prepare(
						`SELECT * FROM api_key_request_logs WHERE ${countWhere} ORDER BY ${sqliteUtcTimestamp()} DESC, id DESC LIMIT ? OFFSET ?`
					)
					.bind(apiKeyId, ...include, pageSize, offset);
				const rows = await selectBind.all<RequestLogRow>();
				return { logs: rows.results ?? [], total };
			}

			const excludeStatus = filter?.excludeStatus;
			const countWhere = excludeStatus
				? 'api_key_id = ? AND (status IS NULL OR status != ?)'
				: 'api_key_id = ?';
			const countBind = excludeStatus
				? raw.prepare(`SELECT COUNT(*) as total FROM api_key_request_logs WHERE ${countWhere}`).bind(apiKeyId, excludeStatus)
				: raw.prepare(`SELECT COUNT(*) as total FROM api_key_request_logs WHERE ${countWhere}`).bind(apiKeyId);
			const countRow = await countBind.first<{ total: number }>();
			const total = countRow?.total ?? 0;

			const selectWhere = excludeStatus
				? 'api_key_id = ? AND (status IS NULL OR status != ?)'
				: 'api_key_id = ?';
			const selectBind = excludeStatus
				? raw
						.prepare(`SELECT * FROM api_key_request_logs WHERE ${selectWhere} ORDER BY ${sqliteUtcTimestamp()} DESC, id DESC LIMIT ? OFFSET ?`)
						.bind(apiKeyId, excludeStatus, pageSize, offset)
				: raw
						.prepare(`SELECT * FROM api_key_request_logs WHERE ${selectWhere} ORDER BY ${sqliteUtcTimestamp()} DESC, id DESC LIMIT ? OFFSET ?`)
						.bind(apiKeyId, pageSize, offset);
			const rows = await selectBind.all<RequestLogRow>();
			return { logs: rows.results ?? [], total };
		},

		async getRequestLogs(options: {
			page?: number;
			pageSize?: number;
			id?: string;
			apiKeyId?: string;
			userId?: string;
			userEmail?: string;
			modelId?: string;
			providerId?: string;
			serviceName?: string;
			providerIds?: string[];
			providerKinds?: string[];
			modelIds?: string[];
			modelVendors?: string[];
			anyOf?: RequestLogMatchGroup[];
			modelIdPrefix?: string;
			routeGroup?: string;
			protocol?: string;
			status?: string;
			startDate?: string;
			endDate?: string;
		}): Promise<{ logs: RequestLogRow[]; total: number }> {
			const page = options.page || 1;
			const pageSize = Math.min(options.pageSize || 20, 100);
			const offset = (page - 1) * pageSize;
			const conditions: string[] = [];
			const conditionsRl: string[] = [];
			const bindValues: unknown[] = [];

			if (options.id) {
				conditions.push('id = ?');
				conditionsRl.push('rl.id = ?');
				bindValues.push(options.id);
			}
			if (options.apiKeyId) {
				conditions.push('api_key_id = ?');
				conditionsRl.push('rl.api_key_id = ?');
				bindValues.push(options.apiKeyId);
			}
			if (options.userId) {
				conditions.push('user_id = ?');
				conditionsRl.push('rl.user_id = ?');
				bindValues.push(options.userId);
			}
			if (options.userEmail) {
				conditions.push('user_email = ?');
				conditionsRl.push('rl.user_email = ?');
				bindValues.push(options.userEmail);
			}
			if (options.modelId) {
				conditions.push('model_id = ?');
				conditionsRl.push('rl.model_id = ?');
				bindValues.push(options.modelId);
			}
			if (options.serviceName !== undefined) {
				conditions.push("COALESCE(provider_model_name, '') = ?");
				conditionsRl.push("COALESCE(rl.provider_model_name, '') = ?");
				bindValues.push(options.serviceName);
			}
			if (options.providerId) {
				conditions.push('provider_id = ?');
				conditionsRl.push('rl.provider_id = ?');
				bindValues.push(options.providerId);
			}
			// 两条查询共用一份绑定值，带别名的条件单独生成，不用字符串替换补表别名。
			const providerScope = { providerIds: options.providerIds, kinds: options.providerKinds };
			appendProviderScopeCondition(conditions, bindValues, '', providerScope);
			appendProviderScopeCondition(conditionsRl, [], 'rl.', providerScope);
			const modelScope = { modelIds: options.modelIds, vendors: options.modelVendors };
			appendModelScopeCondition(conditions, bindValues, '', modelScope);
			appendModelScopeCondition(conditionsRl, [], 'rl.', modelScope);
			appendAnyOfCondition(conditions, bindValues, '', options.anyOf);
			appendAnyOfCondition(conditionsRl, [], 'rl.', options.anyOf);
			const modelPrefixConditions: string[] = [];
			const modelPrefixBinds: unknown[] = [];
			appendModelIdPrefixCondition(modelPrefixConditions, modelPrefixBinds, 'model_id', options.modelIdPrefix);
			if (modelPrefixConditions[0]) {
				conditions.push(modelPrefixConditions[0]);
				conditionsRl.push(modelPrefixConditions[0].replace('model_id', 'rl.model_id'));
				bindValues.push(...modelPrefixBinds);
			}
			if (options.routeGroup) {
				conditions.push('route_group = ?');
				conditionsRl.push('rl.route_group = ?');
				bindValues.push(options.routeGroup);
			}
			if (options.protocol) {
				conditions.push("COALESCE(NULLIF(request_protocol, ''), upstream_protocol) = ?");
				conditionsRl.push("COALESCE(NULLIF(rl.request_protocol, ''), rl.upstream_protocol) = ?");
				bindValues.push(options.protocol);
			}
			if (options.status) {
				conditions.push('status = ?');
				conditionsRl.push('rl.status = ?');
				bindValues.push(options.status);
			}
			if (options.startDate) {
				conditions.push(`${sqliteUtcTimestamp()} >= ?`);
				conditionsRl.push(`${sqliteUtcTimestamp('rl.created_at')} >= ?`);
				bindValues.push(normalizeApiTimeString(options.startDate));
			}
			if (options.endDate) {
				conditions.push(`${sqliteUtcTimestamp()} <= ?`);
				conditionsRl.push(`${sqliteUtcTimestamp('rl.created_at')} <= ?`);
				bindValues.push(normalizeApiTimeString(options.endDate));
			}

			const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
			const whereClauseRl = conditionsRl.length > 0 ? `WHERE ${conditionsRl.join(' AND ')}` : '';

			const countRow = await raw
				.prepare(`SELECT COUNT(*) as total FROM api_key_request_logs ${whereClause}`)
				.bind(...bindValues)
				.first<{ total: number }>();
			const total = Number(countRow?.total ?? 0);

			const rows = await raw
				.prepare(
					`SELECT rl.*, u.external_system AS external_system
					 FROM api_key_request_logs rl
					 LEFT JOIN users u ON u.id = rl.user_id
					 ${whereClauseRl}
					 ORDER BY ${sqliteUtcTimestamp('rl.created_at')} DESC, rl.id DESC LIMIT ? OFFSET ?`
				)
				.bind(...bindValues, pageSize, offset)
				.all<RequestLogRow>();
			return { logs: rows.results ?? [], total };
		},

		async getRequestStatsByRange(options: {
			startDate: string;
			endDate: string;
			endExclusive?: boolean;
		}) {
			const comparator = options.endExclusive ? '<' : '<=';
			const row = await raw
				.prepare(
					`SELECT
				${REQUEST_STATS_SELECT_SQL},
				COALESCE(${sqlMoneyRound('SUM(charged_cost)')}, 0) as charged_cost,
				COALESCE(${sqlMoneyRound('SUM(metered_cost)')}, 0) as metered_cost,
				COALESCE(${sqlMoneyRound('SUM(standard_cost)')}, 0) as standard_cost
			 FROM api_key_request_logs WHERE ${sqliteUtcTimestamp()} >= ? AND ${sqliteUtcTimestamp()} ${comparator} ?`
				)
				.bind(normalizeApiTimeString(options.startDate), normalizeApiTimeString(options.endDate))
				.first();

			return mapRequestStatsByRangeRow(row);
		},

		async queryRequestTimeseries(options: {
			startDate: string;
			endDate: string;
			granularity: 'hour' | 'day';
			timeZone: string;
		}) {
			const bucketExpr = sqliteTimeseriesBucketExpr(options.granularity);
			const shift = sqliteBusinessTimezoneModifier(options.timeZone, timeseriesOffsetAnchor(options.endDate));
			const rows = await raw
				.prepare(
					`SELECT
				${bucketExpr} as bucket,
				${REQUEST_TIMESERIES_SELECT_SQL},
				COALESCE(${sqlMoneyRound('SUM(charged_cost)')}, 0) as charged_cost
			 FROM api_key_request_logs
			 WHERE ${sqliteUtcTimestamp()} >= ? AND ${sqliteUtcTimestamp()} <= ?
			 GROUP BY bucket
			 ORDER BY bucket ASC`
				)
				.bind(shift, normalizeApiTimeString(options.startDate), normalizeApiTimeString(options.endDate))
				.all();
			return mapRequestTimeseriesRows(rows.results ?? []);
		},

		async queryUserTokenTimeseries(options: {
			startDate: string;
			endDate: string;
			granularity: 'hour' | 'day';
			userEmails: string[];
		}) {
			if (options.userEmails.length === 0) return [];
			const bucketExpr =
				options.granularity === 'hour'
					? "strftime('%Y-%m-%d %H:00:00', created_at)"
					: "strftime('%Y-%m-%d', created_at)";
			const placeholders = options.userEmails.map(() => '?').join(', ');
			const rows = await raw
				.prepare(
					`SELECT
				${bucketExpr} as bucket,
				user_email,
				COALESCE(SUM(total_tokens), 0) as total_tokens
			 FROM api_key_request_logs
			 WHERE ${sqliteUtcTimestamp()} >= ? AND ${sqliteUtcTimestamp()} <= ?
			   AND user_email IN (${placeholders})
			 GROUP BY bucket, user_email
			 ORDER BY bucket ASC`
				)
				.bind(normalizeApiTimeString(options.startDate), normalizeApiTimeString(options.endDate), ...options.userEmails)
				.all();
			return mapUserTokenTimeseriesRows(rows.results ?? []);
		},

		async getThroughputLastMinute() {
			const end = new Date();
			const start = new Date(end.getTime() - 60 * 1000);
			const startDate = start.toISOString();
			const endDate = end.toISOString();
			const row = await raw
				.prepare(
					`SELECT
				COUNT(*) as request_count,
				COALESCE(SUM(total_tokens), 0) as total_tokens
			 FROM api_key_request_logs
			 WHERE ${sqliteUtcTimestamp()} >= ? AND ${sqliteUtcTimestamp()} <= ?`
				)
				.bind(startDate, endDate)
				.first();
			return mapThroughputSnapshot(row);
		},

		async getRecentLogs(limit: number): Promise<RequestLogRow[]> {
			const rows = await raw
				.prepare(`SELECT * FROM api_key_request_logs ORDER BY ${sqliteUtcTimestamp()} DESC, id DESC LIMIT ?`)
				.bind(limit)
				.all<RequestLogRow>();
			return rows.results ?? [];
		},

		async getRecentErrors(limit: number): Promise<RequestLogRow[]> {
			const rows = await raw
				.prepare(`SELECT * FROM api_key_request_logs WHERE status = 'error' ORDER BY ${sqliteUtcTimestamp()} DESC, id DESC LIMIT ?`)
				.bind(limit)
				.all<RequestLogRow>();
			return rows.results ?? [];
		},

		async getDistinctActiveUsersCount(options: { startDate: string; endDate: string; endExclusive?: boolean }): Promise<number> {
			const comparator = options.endExclusive ? '<' : '<=';
			const row = await raw
				.prepare(
					`SELECT
				COUNT(DISTINCT CASE WHEN user_email IS NOT NULL AND user_email != '' THEN user_email END) as active_users
			 FROM api_key_request_logs WHERE ${sqliteUtcTimestamp()} >= ? AND ${sqliteUtcTimestamp()} ${comparator} ?`
				)
				.bind(normalizeApiTimeString(options.startDate), normalizeApiTimeString(options.endDate))
				.first<{ active_users: number }>();
			return Number(row?.active_users ?? 0);
		},
	};
}
