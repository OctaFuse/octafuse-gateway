/**
 * Repository 层返回的强类型 DTO（替代裸 `Record<string, unknown>`）。
 * 数值列在 SQLite / PG 驱动下可能为 number 或 string，读侧统一为 `number | string` 的联合或经映射后的 number。
 */

import type { ApiKeyRateLimit, ModelRouteRow, ModelRow } from '../types';

/** 公开模型列表用精简活跃路由行（不含 custom_params / provider_name 等管理端字段）。 */
export interface PublicActiveModelRouteRow {
	model_id: string;
	status: string;
	priority: number;
	weight?: number;
	route_group: string;
	price_override: string | null;
	upstream_protocol: string;
	route_pool_id: string | null;
	/** JSON array of surfaces attached to this target's pool. */
	surfaces: string | null;
}

/** 公开模型列表（`GET /v1/models` / `GET /catalog/models`）一次批量拉取的精简快照。 */
export interface PublicModelListSnapshot {
	models: ModelRow[];
	routes: PublicActiveModelRouteRow[];
	configs: Record<string, string | null>;
}

/** 管理端密钥列表行（`getAllApiKeys`，JOIN `users`）。 */
export interface AdminApiKeyListItem {
	id: string;
	key: string;
	user_id: string;
	name: string | null;
	user_email: string | null;
	budget_max: number | null;
	/** 周期 reset 时 `budget_max` 的恢复基准；缺省 0。 */
	budget_base: number;
	budget_spent: number;
	budget_period: string;
	budget_reset_at: string | null;
	wallet_granted: number;
	wallet_spent: number;
	status: string;
	metadata: string | null;
	last_used_at?: string | null;
	rate_limit?: ApiKeyRateLimit | null;
	created_at: string;
	updated_at: string;
}

/** 模型列表 + 路由计数（`listModelsWithRouteCounts` / `getModelDetailWithRouteCounts`）。 */
export interface ModelWithRouteCountsRow {
	id: string;
	display_name: string | null;
	vendor: string;
	context_window: number | null;
	max_tokens: number;
	pricing_profile: string | null;
	/** `json_group_array` 结果 */
	tags: string;
	/** 运营备注。目录介绍由静态预设按语言解析，不入库。 */
	note: string | null;
	metadata: string | null;
	input_modalities: string | null;
	output_modalities: string | null;
	released_at: string | null;
	/** 路由策略配置 JSON；NULL=使用全局/代码默认 */
	route_policy: string | null;
	/** 1=模型上游存在请求频率限制（管理员手动标记）；0/NULL=未标记。 */
	rate_limited: number | null;
	created_at: string;
	routes_count: number;
	active_routes_count: number;
}

/** `model_routes` 列表 JOIN models / providers 名称。 */
export interface ModelRouteJoinRow {
	id: string;
	model_id: string;
	provider_id: string;
	provider_model_name: string;
	priority: number;
	status: string;
	route_group: string;
	/** 同 priority 层内权重 */
	weight?: number;
	price_override: string | null;
	custom_params: string | null;
	upstream_protocol: string;
	route_pool_id: string | null;
	upstream_operation: string;
	adapter: string;
	/** JSON array of surfaces attached to this target's pool. */
	surfaces: string | null;
	pool_name: string | null;
	pool_strategy: string | null;
	/** JSON map from `route_pools.tier_strategies` */
	pool_tier_strategies: string | null;
	pool_status: string | null;
	/** Provider sticky routing from `route_pools` */
	pool_sticky_enabled?: boolean | number | null;
	pool_sticky_idle_ttl_seconds?: number | null;
	pool_sticky_epoch?: number | null;
	model_name: string | null;
	provider_name: string | null;
}

/** `getModelRouteRowById`：`SELECT * FROM model_routes`。 */
export type ModelRouteDetailRow = ModelRouteRow & { created_at?: string };

/** Provider 列表 / 管理视图。 */
export interface ProviderAdminRow {
	id: string;
	name: string;
	/** 导入模板英文名、`__custom__`，或空字符串（尚未分类）。与 `name` 联合唯一。 */
	kind?: string | null;
	/** 协议端点 JSON（权威） */
	endpoints: string | null;
	/** 上游 API Key（管理端稍后脱敏） */
	api_key?: string;
	/** `active` | `disabled` */
	status?: string;
	/** 运营备注。类型介绍由静态模板按语言解析，不入库。 */
	note: string | null;
	created_at: string;
	/** `model_routes` 引用该 provider 的总数（列表/详情附带）。 */
	routes_count?: number;
	/** 其中 `status = active` 的数量。 */
	active_routes_count?: number;
	/** 按上游协议分组的默认 `custom_params`（headers/body），无 `force_override`；见 `@octafuse/core/provider-custom-params`。 */
	custom_params?: string | null;
}

/** 分析：按模型 + 路由组聚合。 */
export interface ModelAnalyticsRow {
	model_id: string | null;
	route_group: string;
	request_count: number;
	charged_cost: number;
	metered_cost: number;
	standard_cost: number;
	input_tokens: number;
	output_tokens: number;
	cache_read_tokens: number;
	cache_write_tokens: number;
	success_count: number;
	error_count: number;
	avg_latency_ms: number | null;
	avg_first_reasoning_token_ms: number | null;
	avg_first_token_ms: number | null;
	avg_effective_ttft_ms: number | null;
	avg_reasoning_phase_ms: number | null;
	reasoning_ttft_rate: number;
	content_ttft_rate: number;
	avg_upstream_response_ms: number | null;
	tokens_per_second: number | null;
	stream_tokens_per_second?: number | null;
	stream_sample_count?: number;
	failover_rate: number;
	/** Requests with at least one failover; legacy failover_rate counts events per 100 requests. */
	failover_request_count?: number;
	failover_request_rate?: number;
	avg_attempts: number | null;
}

/** 分析：按用户邮箱聚合。 */
export interface UserAnalyticsRow {
	user_email: string;
	/** 组内任一 `user_id`（应用层批量关联用户预算用）；日志查询本身不 JOIN `users` */
	user_id?: string | null;
	request_count: number;
	input_tokens: number;
	output_tokens: number;
	charged_cost: number;
	metered_cost: number;
	standard_cost: number;
	distinct_models: number;
	last_active_at: string | null;
	budget_max?: number | null;
	budget_spent?: number | null;
	wallet_granted?: number | null;
	wallet_spent?: number | null;
	success_count: number;
	error_count: number;
}

/** 分析：按用户下 API Key 聚合（`api_key_id` 为空表示已删除 Key 的历史日志）。 */
export interface KeyAnalyticsRow {
	api_key_id: string | null;
	key_name: string | null;
	request_count: number;
	input_tokens: number;
	output_tokens: number;
	charged_cost: number;
	metered_cost: number;
	standard_cost: number;
	distinct_models: number;
	last_active_at: string | null;
	success_count: number;
	error_count: number;
}

/** 分析：按 provider 聚合。 */
export interface ProviderAnalyticsRow {
	provider_id: string;
	provider_name: string | null;
	provider_kind?: string | null;
	service_name?: string | null;
	request_count: number;
	charged_cost: number;
	metered_cost: number;
	standard_cost: number;
	input_tokens: number;
	output_tokens: number;
	cache_read_tokens: number;
	cache_write_tokens: number;
	distinct_models: number;
	success_count: number;
	error_count: number;
	avg_latency_ms: number | null;
	avg_first_reasoning_token_ms: number | null;
	avg_first_token_ms: number | null;
	avg_effective_ttft_ms: number | null;
	avg_reasoning_phase_ms: number | null;
	reasoning_ttft_rate: number;
	content_ttft_rate: number;
	avg_upstream_response_ms: number | null;
	tokens_per_second: number | null;
	stream_tokens_per_second?: number | null;
	stream_sample_count?: number;
	failover_rate: number;
	/** Requests with at least one failover; legacy failover_rate counts events per 100 requests. */
	failover_request_count?: number;
	failover_request_rate?: number;
	avg_attempts: number | null;
}

/** 仪表盘：按时间窗聚合的请求统计（含 token / 延迟）。 */
export interface RequestStatsByRangeRow {
	totalRequests: number;
	errorCount: number;
	successCount: number;
	chargedCost: number;
	meteredCost: number;
	standardCost: number;
	inputTokens: number;
	outputTokens: number;
	cacheReadTokens: number;
	cacheWriteTokens: number;
	totalTokens: number;
	avgLatencyMs: number | null;
}

/** 仪表盘：按 bucket 聚合的时序行。 */
export interface RequestTimeseriesRow {
	bucket: string;
	requestCount: number;
	inputTokens: number;
	outputTokens: number;
	cacheReadTokens: number;
	cacheWriteTokens: number;
	totalTokens: number;
	chargedCost: number;
	avgLatencyMs: number | null;
}

/** 仪表盘：Top 用户在各 bucket 的 token 用量。 */
export interface UserTokenTimeseriesRow {
	bucket: string;
	userEmail: string;
	totalTokens: number;
}

/** 仪表盘：近 60 秒吞吐快照。 */
export interface ThroughputSnapshot {
	rpm: number;
	tpm: number;
}

/** 仪表盘：实体总数与启用数。 */
export interface EntityCountSnapshot {
	total: number;
	active: number;
}

/** 分析：provider 可靠性。 */
export interface ProviderReliabilityRow {
	provider_id: string;
	provider_name: string | null;
	provider_kind?: string | null;
	service_name?: string | null;
	request_count: number;
	success_count: number;
	error_count: number;
	avg_latency_ms: number | null;
	avg_first_reasoning_token_ms: number | null;
	avg_first_token_ms: number | null;
	avg_effective_ttft_ms: number | null;
	avg_reasoning_phase_ms: number | null;
	reasoning_ttft_rate: number;
	content_ttft_rate: number;
	avg_upstream_response_ms: number | null;
	failover_rate: number;
	/** Requests with at least one failover; legacy failover_rate counts events per 100 requests. */
	failover_request_count?: number;
	failover_request_rate?: number;
	avg_attempts: number | null;
	charged_cost: number;
	metered_cost: number;
	standard_cost: number;
}

/** 分析：模型 × provider 可靠性。 */
export interface ModelProviderReliabilityRow {
	model_id: string;
	provider_id: string;
	provider_name: string | null;
	provider_kind?: string | null;
	service_name?: string | null;
	request_count: number;
	success_count: number;
	avg_latency_ms: number | null;
	avg_first_reasoning_token_ms: number | null;
	avg_first_token_ms: number | null;
	avg_effective_ttft_ms: number | null;
	avg_reasoning_phase_ms: number | null;
	reasoning_ttft_rate: number;
	content_ttft_rate: number;
	avg_upstream_response_ms: number | null;
	failover_rate: number;
	/** Requests with at least one failover; legacy failover_rate counts events per 100 requests. */
	failover_request_count?: number;
	failover_request_rate?: number;
	avg_attempts: number | null;
	charged_cost: number;
	metered_cost: number;
	standard_cost: number;
}

/** Dashboard aggregates over all matching logs, never the recent-activity sample. */
export interface DashboardPeriodMetrics {
  requests: number; success: number; errors: number; incomplete: number; cancelled: number;
  charged: number; metered: number; standard: number; errorCost: number;
  failoverRequests: number; failoverSamples: number; attemptsSamples: number; avgAttempts: number | null;
  ttftSamples: number; ttftP50: number | null; ttftP95: number | null;
  latencySamples: number; latencyP50: number | null; latencyP95: number | null;
}
export type DashboardErrorCategory = 'rate_limit' | 'timeout' | 'auth' | 'upstream' | 'request' | 'other';
export interface DashboardOverview {
  current: DashboardPeriodMetrics;
  previous: DashboardPeriodMetrics;
  providers: Array<{ id: string; name: string | null; requests: number; errors: number; affectedUsers: number }>;
  errorCategories: Array<{ category: DashboardErrorCategory; count: number }>;
}
export interface DashboardOverviewWindow {
  startDate: string; endDate: string; previousStart: string; previousEnd: string;
}
