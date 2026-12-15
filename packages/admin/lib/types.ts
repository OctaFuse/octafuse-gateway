import type { DashboardOverview, DashboardOverviewWindow } from '@octafuse/core';
/**
 * Gateway Admin 与 Worker 代理 JSON 对齐的 TypeScript 类型（字段名与 API 一致）。
 * 行内英文注释便于与网关迁移、列名对照；业务含义以 octafuse 为准。
 */

// ============== 网关实体（Keys / Providers / Models / Routes / Logs）=============

export type BudgetPeriod = 'none' | 'daily' | 'weekly' | 'monthly';

export interface GatewayApiKey {
  id: string;
  key: string;
  user_id: string;
  /** 密钥展示名（`api_keys.name`） */
  name?: string | null;
  user_email: string | null;
  budget_max: number | null;
  /** 订阅套餐基础上限（周期 reset 后 `budget_max` 复位至此） */
  budget_base?: number;
  budget_spent: number;
  budget_period: string;
  budget_reset_at: string | null;
  wallet_granted?: number;
  wallet_spent?: number;
  status: string;
  /** JSON string; extensible key data (e.g. plan), surfaced on GET /v1/me */
  metadata: string | null;
  last_used_at?: string | null;
  rate_limit?: { rpm?: number } | null;
  created_at: string;
  updated_at: string;
}

/** `user_audit_logs` 行；全局列表 JOIN `users` 后带 `user_email`。预算周期等扩展在 `change_payload` JSON。 */
export interface GatewayApiKeyBudgetAuditLog {
  id: string;
  /** 用户删除后外键置空；身份见快照 / change_payload */
  user_id: string | null;
  api_key_id: string | null;
  event_type: string;
  actor_type: string;
  actor_id?: string | null;
  reason_code?: string | null;
  reason_text?: string | null;
  /** 由 `before_user_snapshot` / `after_user_snapshot` 派生 */
  before_spent: number;
  delta_spent: number;
  after_spent: number;
  before_budget_max: number | null;
  after_budget_max: number | null;
  /** 由快照派生 */
  before_budget_base: number;
  after_budget_base: number;
  before_budget_period?: string | null;
  after_budget_period?: string | null;
  before_budget_reset_at?: string | null;
  after_budget_reset_at?: string | null;
  request_log_id: string | null;
  /** 结构化扩展（预算周期前后、管理端 patch 等）；原 `metadata` */
  change_payload: string | null;
  /** JSON：用户行快照（`UserAuditSnapshot`） */
  before_user_snapshot?: string | null;
  after_user_snapshot?: string | null;
  /** JSON string array：变更字段名 */
  changed_fields?: string | null;
  correlation_id?: string | null;
  source?: string | null;
  created_at: string;
  user_email?: string | null;
}

/** `GET /admin/users` 列表行（含 `active_keys_count` / `keys_count`）。 */
export interface GatewayUserListItem {
  id: string;
  email: string;
  external_system: string | null;
  external_user_id: string | null;
  budget_max: number | null;
  budget_base: number;
  budget_spent: number;
  budget_period: string;
  budget_reset_at: string | null;
  wallet_granted?: number;
  wallet_spent?: number;
  status: string;
  metadata: string | null;
  /**
   * 已解析的用户专属倍率。数字覆盖该模型全部分组；
   * 对象按 route group，`*` 为未单独配置分组的兜底。未配置时为 null。
   */
  charged_cost_factors?: Record<string, number | Record<string, number>> | null;
  /** 用户层限流；`null` 表示该层不限 */
  rate_limit?: { rpm?: number } | null;
  created_at: string;
  updated_at: string;
  active_keys_count: number;
  /** 该用户全部 API Key 数（含已吊销） */
  keys_count: number;
}

/** 与 octafuse `ApiKeyBudgetAuditEventType` 对齐（筛选下拉与网关枚举一致） */
export const API_KEY_BUDGET_AUDIT_EVENT_TYPES = [
  'usage_charge',
  'period_reset',
  'admin_adjust',
  'key_created',
  'key_revoked',
  'key_deleted',
  'user_created',
  'user_deleted',
  'wallet_credit',
] as const;

/** 与 octafuse `ApiKeyBudgetAuditActorType` 对齐 */
export const API_KEY_BUDGET_AUDIT_ACTOR_TYPES = ['system', 'admin', 'service'] as const;

/**
 * 与 octafuse `USER_AUDIT_ACTOR_KINDS` 对齐：`actor_id` 的身份前缀。
 * `actor_type` 只到类别，同一类别下仍有多个身份（`admin` 既是控制台会话也是每把集成密钥）。
 */
export const USER_AUDIT_ACTOR_KINDS = ['console', 'admin_key', 'admin', 'system', 'service'] as const;

/** 与 octafuse `UserAuditSourceChannel` 对齐（筛选多选与网关枚举一致） */
export const API_KEY_BUDGET_AUDIT_SOURCE_CHANNELS = [
  'gateway_usage',
  'gateway_auth',
  'gateway_user_service',
  'gateway_key_service',
  'key_provision',
  'gateway_user_provision',
  'admin_users',
  'admin_budget_transition',
  'admin_keys',
  'admin_user_key',
  'admin_wallet',
  'usage_charge',
  'period_reset',
] as const;

export interface GatewayProvider {
  id: string;
  name: string;
  /** 导入模板英文名、`__custom__`，或空字符串（尚未分类）。 */
  kind?: string;
  /** 已保存类型的中、英、日、韩展示名。自定义与未分类时省略。 */
  kind_labels?: {
    en: string;
    zh: string;
    ja?: string;
    ko?: string;
  };
  /** 未设置 kind 时按预设 / Endpoint 推导；已设置 kind 时由模板决定。不单独写入 providers 表。 */
  vendor_key?: string;
  /** 未设置 kind 时按预设推导；已设置 kind 时由模板决定。不单独写入 providers 表。 */
  icon_key?: string;
  /** Admin API 根据供应商目录模板叠加的官网 / 密钥 / 邀请链接；不写入 providers 表。 */
  catalog_links?: {
    platform?: string;
    api_keys?: string;
    referral?: string;
  };
  /** 协议端点 JSON；见 `providers.endpoints` */
  endpoints?: string | null;
  /** 按上游协议分组的默认 custom_params（headers/body），无 force_override；见 `providers.custom_params` */
  custom_params?: string | null;
  /** 脱敏预览；明文仅经 `GET /admin/providers/:id/api-key` */
  api_key?: string;
  /** `active` | `disabled` */
  status?: string;
  /** 运营备注。类型介绍见 `kind_descriptions`。 */
  note: string | null;
  /** 已保存类型的中、英、日、韩介绍。自定义、未分类或模板没有介绍时省略。 */
  kind_descriptions?: {
    en: string;
    zh: string;
    ja?: string;
    ko?: string;
  };
  created_at: string;
  has_pending_key?: boolean;
  /** `model_routes` 引用该 provider 的总数 */
  routes_count?: number;
  /** 其中 status=active 的数量 */
  active_routes_count?: number;
  /** 当前 kind 是否有额度适配器。不落库。 */
  quota_supported?: boolean;
  /** 与官方模板存在差异的字段数；仅在管理员手动「检查官方更新」后由前端合并，不来自列表接口，不落库。 */
  official_update_count?: number;
  /** `kind` 已不在官方模板中；同上，仅检查后由前端合并。 */
  kind_orphaned?: boolean;
}

export interface GatewayModel {
  id: string;
  display_name: string | null;
  /** Vendor / manufacturer (e.g. Anthropic, OpenAI). Default stored value: other */
  vendor: string;
  context_window: number | null;
  /** Chat max output tokens; null for image-generation models */
  max_tokens: number | null;
  /** `{ "tiers": [...] }` JSON；与 `models.pricing_profile` 一致 */
  pricing_profile?: string | null;
  /** JSON array string, e.g. `["text","image"]` */
  input_modalities?: string | null;
  /** JSON array string, e.g. `["text"]` */
  output_modalities?: string | null;
  /** Model release date `YYYY-MM-DD` */
  released_at?: string | null;
  /** Vendor retirement date `YYYY-MM-DD` from the static catalog (not stored in DB); null = still offered */
  retired_at?: string | null;
  /** JSON array string from json_group_array(model_tags.tag) */
  tags: string;
  /** 运营备注。目录介绍见 `catalog_i18n`。 */
  note: string | null;
  /** 静态目录中、英、日、韩介绍。自建模型为 null。 */
  catalog_i18n?: { en: string; zh: string; ja: string; ko: string } | null;
  metadata: string | null;
  /** 路由策略 JSON（`strategy` + `rules`）；null=回退全局 ROUTE_STRATEGY */
  route_policy?: string | null;
  created_at: string;
  /** Count of active routes associated with this model */
  active_routes_count?: number;
  /** Total count of routes associated with this model */
  routes_count?: number;
}

export interface GatewayModelRoute {
  id: string;
  model_id: string;
  provider_id: string;
  provider_model_name: string;
  priority: number;
  /** Same-priority layer weight; default 1 */
  weight?: number;
  status: string;
  /** Route channel: e.g. default, free (gateway migration 0016) */
  route_group: string;
  price_override: string | null;
  /** JSON object string: envelope `{ headers, body, force_override }` or legacy flat object */
  custom_params: string | null;
  /** NOT NULL DEFAULT 'openai' after gateway migration 0011 */
  upstream_protocol: string;
  /** Provider-side capability; `*` follows the matched request operation. */
  upstream_operation?: string;
  /** Request conversion adapter. */
  adapter?: string;
  /** Stable target pool identity. */
  route_pool_id?: string | null;
  pool_name?: string | null;
  pool_strategy?: string | null;
  /** JSON map from `route_pools.tier_strategies`: {"10":"hash_affinity","0":"weight_priority"} */
  pool_tier_strategies?: string | null;
  /** Provider sticky routing from `route_pools` */
  pool_sticky_enabled?: boolean | number | null;
  pool_sticky_idle_ttl_seconds?: number | null;
  pool_sticky_epoch?: number | null;
  pool_status?: string | null;
  /** JSON array of public ingress surfaces sharing this pool. */
  surfaces?: string | null;
}

export interface GatewayRequestLog {
  id: string;
  user_id?: string | null;
  api_key_id: string | null;
  /** 走 OAuth 访问令牌（MCP）的调用：令牌 id（此时 api_key_id 为空） */
  oauth_access_token_id?: string | null;
  /** 授权应用名；令牌记录被清理后缺省 */
  oauth_access_token_name?: string | null;
  oauth_access_token_client_id?: string | null;
  user_email: string | null;
  /** 用户所属外部系统；全局日志接口通过 user_id 关联 users。 */
  external_system?: string | null;
  model_id: string | null;
  provider_id: string | null;
  /** 展示名快照（`api_key_request_logs.model_name`，读接口不 JOIN catalog） */
  model_name?: string | null;
  request_protocol?: string | null;
  request_operation?: string | null;
  /** 所选路由的上游协议快照（`model_routes.upstream_protocol`）；旧行可能缺省 */
  upstream_protocol?: string | null;
  upstream_operation?: string | null;
  model_surface_id?: string | null;
  route_pool_id?: string | null;
  route_target_id?: string | null;
  adapter?: string | null;
  route_trace?: string | null;
  /** 供应商展示名快照（`api_key_request_logs.provider_name`） */
  provider_name?: string | null;
  /** 供应商类型快照（`api_key_request_logs.provider_kind`；空串表示未分类，null 表示历史日志或非模型供应商请求） */
  provider_kind?: string | null;
  /** 最终选用的 provider key id（`provider_api_keys.id`） */
  provider_key_id?: string | null;
  provider_key_label?: string | null;
  provider_key_fingerprint?: string | null;
  /** 上游响应头中的 provider 追踪 id（如 x-request-id，传输层）；迁移前旧行为 null */
  upstream_request_id?: string | null;
  /** 上游响应 body 里的生成结果 id（chatcmpl-* / msg_* / responseId，应用层）；穿透聚合商，迁移前旧行为 null */
  upstream_message_id?: string | null;
  /** Upstream model name snapshot on the log row (Gateway writes at request time); null on legacy rows */
  provider_model_name?: string | null;
  /** 脱敏请求体 JSON（无提示词）；仅新写入 */
  request_body?: string | null;
  /** 脱敏上游 wire 体（路由合并默认参数后）；迁移前旧行为 null */
  upstream_request_body?: string | null;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  reasoning_tokens?: number;
  total_tokens?: number;
  /** Catalog / model list price valuation (no route price_override) */
  standard_cost?: number;
  /** Token-based supplier valuation (route override if set) */
  metered_cost: number;
  /** Amount applied to user budget */
  charged_cost: number;
  /** Route group snapshot on the log row (default `default` for pre-migration rows) */
  route_group?: string;
  status: string;
  latency_ms: number | null;
  gateway_overhead_ms?: number | null;
  upstream_response_ms?: number | null;
  final_upstream_headers_ms?: number | null;
  first_reasoning_token_ms?: number | null;
  first_token_ms?: number | null;
  stream_duration_ms?: number | null;
  upstream_attempt_count?: number | null;
  upstream_failover_count?: number | null;
  timing_metadata?: string | null;
  error_message: string | null;
  /** Raw usage payload from upstream/provider (JSON string) */
  raw_usage?: string | null;
  /** 计费审计 JSON（单列）；结构见 `@octafuse/core` `pricing-audit.ts` */
  pricing_audit?: string | null;
  /** Image / Audio 计费种类：`image_tokens` | `image_per_image` | `audio_per_second` | `audio_tokens` | `audio_per_character`；旧行为 null */
  billing_kind?: string | null;
  /** 按张计费：参考图张数 */
  input_image_count?: number;
  /** 按张计费：生成图张数 */
  output_image_count?: number;
  /** 按秒计费：音频时长（秒） */
  audio_duration_seconds?: number | null;
  audio_characters?: number | null;
  /** Request Host snapshot (observe only); null on legacy rows */
  ingress_host?: string | null;
  created_at: string;
}

/** `system_config` row shape (Gateway D1; admin UI loads via Gateway Worker proxy). */
export interface SystemConfigRow {
  key: string;
  value: string;
  description: string | null;
}

export interface DashboardStats {
  operations?: DashboardOverview & { window: DashboardOverviewWindow };
  gateway: {
    activeKeysCount: number;
    keysTotal: number;
    keysActive: number;
    accountsTotal: number;
    accountsActive: number;
    todayRequestsCount: number;
    todayCost: number;
    todayTokens: number;
    errorRate: number;
  };
  /** When time range is used (e.g. 24h, 7d, 30d), KPI for that range. */
  kpi?: KpiMetrics;
  modelDistribution?: DashboardModelDistributionRow[];
  topUsers?: DashboardTopUserRow[];
  timeseries?: DashboardTimeseriesRow[];
  granularity?: 'hour' | 'day';
  recentLogs: GatewayRequestLog[];
  recentErrors: GatewayRequestLog[];
}

// ============== 分析 / 仪表盘 KPI ==============

/** Common filter for analytics APIs. startDate/endDate in ISO date or datetime. */
export interface AnalyticsFilter {
  startDate?: string;
  endDate?: string;
  /** For user stats: filter by email (LIKE). */
  email?: string;
}

/**
 * Cost columns aggregated from `api_key_request_logs` in Worker analytics APIs.
 * `standard_cost` 为目录价合计；旧网关或未迁移库可能缺省。
 */
export interface AnalyticsRowCosts {
  standard_cost?: number;
  charged_cost: number;
  metered_cost: number;
}

/** KPI metrics for dashboard overview (time-bounded). */
export interface KpiMetrics {
  totalRequests: number;
  successRate: number;
  /** Sum of charged_cost (user spend) */
  totalCost: number;
  /** Sum of standard_cost (catalog / model list price); omitted on older gateways */
  standardCost?: number;
  /** Sum of metered_cost (upstream token valuation) */
  meteredCost: number;
  activeUsers: number;
  errorRate: number;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  totalTokens?: number;
  avgLatencyMs?: number | null;
  rpm?: number;
  tpm?: number;
}

export interface DashboardModelDistributionRow {
  model_id: string;
  request_count: number;
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  charged_cost: number;
  metered_cost: number;
  standard_cost: number;
}

export interface DashboardTopUserRow {
  user_email: string;
  request_count: number;
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  charged_cost: number;
  metered_cost: number;
  standard_cost: number;
}

export interface DashboardTimeseriesRow {
  bucket: string;
  request_count: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  total_tokens: number;
  charged_cost: number;
  avg_latency_ms: number | null;
  cache_hit_rate: number;
}

/** One row for model usage aggregation. */
export interface ModelUsageRow extends AnalyticsRowCosts {
  model_id: string;
  route_group: string;
  request_count: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  cache_hit_rate: number;
  success_count: number;
  error_count: number;
  success_rate: number;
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
  avg_charged_per_request: number;
}

/** One row for provider usage aggregation. */
export interface ProviderUsageRow extends AnalyticsRowCosts {
  provider_id: string;
  provider_name: string | null;
  provider_kind?: string | null;
  service_name?: string | null;
  request_count: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  cache_hit_rate: number;
  distinct_models: number;
  success_count: number;
  error_count: number;
  success_rate: number;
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
  avg_charged_per_request: number;
}

/** One row for user usage aggregation (with budget from api_keys). */
export interface UserUsageRow extends AnalyticsRowCosts {
  user_email: string;
  request_count: number;
  input_tokens: number;
  output_tokens: number;
  distinct_models: number;
  last_active_at: string | null;
  budget_max: number | null;
  budget_spent: number;
  wallet_granted?: number | null;
  wallet_spent?: number | null;
  budget_usage_rate: number | null;
  success_count?: number;
  success_rate: number;
  error_count: number;
}

/** One row for provider reliability. */
export interface ProviderReliabilityRow extends AnalyticsRowCosts {
  provider_id: string;
  provider_name: string | null;
  provider_kind?: string | null;
  service_name?: string | null;
  request_count: number;
  success_count: number;
  error_count: number;
  success_rate: number;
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
}

/** Model + provider breakdown for reliability (same model, multiple providers). */
export interface ModelProviderRow extends AnalyticsRowCosts {
  model_id: string;
  provider_id: string;
  provider_name: string | null;
  provider_kind?: string | null;
  service_name?: string | null;
  request_count: number;
  success_rate: number;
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
}

// ============== 通用 API 响应包装 ==============

export interface ApiResponse<T = unknown> {
  success: boolean;
  data?: T;
  message?: string;
  count?: number;
  total?: number;
  page?: number;
  page_size?: number;
}

// ============== 破甲策略（与 @octafuse/core db/strategy-types.ts 对齐）=============

/** 策略来源行：一条预置或自定义的破甲指令正文。 */
export interface GatewayStrategySource {
  id: string;
  name: string;
  version: string;
  sourceHash: string;
  payloadJson: string;
  createdAt: number;
  updatedAt: number;
}

/** 注入模式：replace=整段替换上游 system；prepend=前置保留原 system。 */
export type GatewayStrategyMode = 'replace' | 'prepend';

/** 策略绑定行：按客户端密钥哈希 + 实际模型 ID 绑定策略源。 */
export interface GatewayStrategyBinding {
  clientKeyHash: string;
  actualModelId: string;
  strategySourceId: string;
  templateId: string | null;
  isDefault: boolean;
  /** replace=整段替换上游 system（默认，破甲强度最高）；prepend=前置保留原 system。 */
  mode?: GatewayStrategyMode;
  createdAt: number;
  updatedAt: number;
}
