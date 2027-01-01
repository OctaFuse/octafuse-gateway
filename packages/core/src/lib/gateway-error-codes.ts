/**
 * Gateway 错误细分类 code（点分层级）。
 *
 * - `gateway.*` — 请求未出网关，或网关自身兜底异常
 * - `circuit.*` — 熔断短路（未打上游）
 * - `upstream.*` — 已打上游，网关按统一分类处理
 * - `responses.*` — OpenAI Responses 会话路由约束
 *
 * 约定：body 顶层 `code`（仅网关自造错误）+ 响应头 `X-OctaFuse-Error-Code`（所有非 2xx）。
 * body 中 `error` 字段形状保持不变（字符串或既有嵌套对象），纯增量。
 */

export const GATEWAY_ERROR_CODE_HEADER = 'X-OctaFuse-Error-Code';

/** 与 `api_key_request_logs.id` 相同。成功和失败都会返回，用来对上请求日志。 */
export const GATEWAY_REQUEST_ID_HEADER = 'X-OctaFuse-Request-Id';

export const GatewayErrorCode = {
	// client.*
	clientCancelled: 'client.cancelled',
	// gateway.*
	invalidJson: 'gateway.invalid_json',
	missingModel: 'gateway.missing_model',
	modelNotFound: 'gateway.model_not_found',
	budgetExceeded: 'gateway.budget_exceeded',
	rateLimited: 'gateway.rate_limited',
	authFailed: 'gateway.auth_failed',
	/** Key 作用域不允许访问该路径（如仅 MCP 的 Key 调模型）；403。 */
	scopeDenied: 'gateway.scope_denied',
	noRoute: 'gateway.no_route',
	/** 带图片请求但无可用视觉路由（AUTO_VISION_MODE=route_filter）；400。 */
	noVisionRoute: 'gateway.no_vision_route',
	routeResolutionFailed: 'gateway.route_resolution_failed',
	invalidRequest: 'gateway.invalid_request',
	mcpItemDisabled: 'gateway.mcp_item_disabled',
	mcpPricingInvalid: 'gateway.mcp_pricing_invalid',
	mcpSettlementFailed: 'gateway.mcp_settlement_failed',
	upstreamRequestFailed: 'gateway.upstream_request_failed',
	/** 维护模式开启，推理入口被拒绝；503 + `Retry-After`。 */
	maintenance: 'gateway.maintenance',
	/** 未被路由捕获的网关内部异常；500。 */
	internalError: 'gateway.internal_error',
	responsesStateRouteUnavailable: 'responses.state_route_unavailable',
	responsesUnsupportedStateOperation: 'responses.unsupported_state_operation',

	// circuit.*
	circuitSensitiveContent: 'circuit.sensitive_content',
	circuitClientError: 'circuit.client_error',
	circuitUpstreamCapacityExhausted: 'circuit.upstream_capacity_exhausted',

	// upstream.*
	upstreamContentFilter: 'upstream.content_filter',
	upstreamContextLengthExceeded: 'upstream.context_length_exceeded',
	upstreamInvalidRequest: 'upstream.invalid_request',
	upstreamRateLimited: 'upstream.rate_limited',
	upstreamQuotaExhausted: 'upstream.quota_exhausted',
	upstreamAuthFailed: 'upstream.auth_failed',
	upstreamOverloaded: 'upstream.overloaded',
	upstreamNotFound: 'upstream.not_found',
	upstreamServerError: 'upstream.server_error',
	upstreamTimeout: 'upstream.timeout',
	/** 供应商自身鉴权/余额故障在 failover 耗尽后对外脱敏返回，不暴露供应商内部细节；503。 */
	upstreamProviderUnavailable: 'upstream.provider_unavailable',
} as const;

export type GatewayErrorCodeValue = (typeof GatewayErrorCode)[keyof typeof GatewayErrorCode];

/** 模型存在但当前入口没有可用上游目标时的统一 `error` 文案。 */
export const NO_AVAILABLE_ROUTE_MESSAGE = 'No available route';

/** 上游错误内部分类码（不含仅对外脱敏码 `upstream.provider_unavailable`）。 */
export const UPSTREAM_INTERNAL_ERROR_CODES = [
	GatewayErrorCode.upstreamContentFilter,
	GatewayErrorCode.upstreamContextLengthExceeded,
	GatewayErrorCode.upstreamInvalidRequest,
	GatewayErrorCode.upstreamRateLimited,
	GatewayErrorCode.upstreamQuotaExhausted,
	GatewayErrorCode.upstreamAuthFailed,
	GatewayErrorCode.upstreamOverloaded,
	GatewayErrorCode.upstreamNotFound,
	GatewayErrorCode.upstreamServerError,
	GatewayErrorCode.upstreamTimeout,
] as const;

export type UpstreamInternalErrorCode = (typeof UPSTREAM_INTERNAL_ERROR_CODES)[number];

/** User+Model 熔断策略支持的错误码。 */
export const USER_MODEL_CIRCUIT_ERROR_CODES = [
	GatewayErrorCode.upstreamContentFilter,
	GatewayErrorCode.upstreamInvalidRequest,
	GatewayErrorCode.upstreamContextLengthExceeded,
] as const;

export type UserModelCircuitErrorCode = (typeof USER_MODEL_CIRCUIT_ERROR_CODES)[number];

const USER_MODEL_CIRCUIT_ERROR_CODE_SET = new Set<string>(USER_MODEL_CIRCUIT_ERROR_CODES);

export function isUserModelCircuitErrorCode(code: string): code is UserModelCircuitErrorCode {
	return USER_MODEL_CIRCUIT_ERROR_CODE_SET.has(code);
}

/** Provider 熔断策略支持的错误码。 */
export const PROVIDER_CIRCUIT_ERROR_CODES = [
	GatewayErrorCode.upstreamRateLimited,
	GatewayErrorCode.upstreamQuotaExhausted,
	GatewayErrorCode.upstreamAuthFailed,
	GatewayErrorCode.upstreamOverloaded,
	GatewayErrorCode.upstreamServerError,
	GatewayErrorCode.upstreamTimeout,
] as const;

export type ProviderCircuitErrorCode = (typeof PROVIDER_CIRCUIT_ERROR_CODES)[number];

const PROVIDER_CIRCUIT_ERROR_CODE_SET = new Set<string>(PROVIDER_CIRCUIT_ERROR_CODES);

export function isProviderCircuitErrorCode(code: string): code is ProviderCircuitErrorCode {
	return PROVIDER_CIRCUIT_ERROR_CODE_SET.has(code);
}

/** 支持在异常策略中配置是否触发故障转移（Failover）的全部 11 类上游/网络/客户端错误码。 */
export const FAILOVER_CONFIGURABLE_ERROR_CODES = [
	// 上游故障（默认可故障转移 + 可按供应商/单模型熔断）
	GatewayErrorCode.upstreamRateLimited,
	GatewayErrorCode.upstreamQuotaExhausted,
	GatewayErrorCode.upstreamAuthFailed,
	GatewayErrorCode.upstreamOverloaded,
	GatewayErrorCode.upstreamServerError,
	GatewayErrorCode.upstreamTimeout,
	// 连接与路由（仅故障转移，不跨请求熔断）
	GatewayErrorCode.upstreamNotFound,
	GatewayErrorCode.upstreamRequestFailed,
	// 用户与请求侧（默认不故障转移；熔断作用域为 用户+模型）
	GatewayErrorCode.upstreamContentFilter,
	GatewayErrorCode.upstreamInvalidRequest,
	GatewayErrorCode.upstreamContextLengthExceeded,
] as const;

export type FailoverConfigurableErrorCode = (typeof FAILOVER_CONFIGURABLE_ERROR_CODES)[number];

const FAILOVER_CONFIGURABLE_ERROR_CODE_SET = new Set<string>(FAILOVER_CONFIGURABLE_ERROR_CODES);

export function isFailoverConfigurableErrorCode(code: string): code is FailoverConfigurableErrorCode {
	return FAILOVER_CONFIGURABLE_ERROR_CODE_SET.has(code);
}

/** 支持在 Admin 中配置错误告警规则的统一错误码列表。 */
export const ALERTABLE_ERROR_CODES = [
	// gateway.*
	GatewayErrorCode.routeResolutionFailed,
	GatewayErrorCode.noRoute,
	GatewayErrorCode.internalError,
	GatewayErrorCode.upstreamRequestFailed,
	// upstream.*
	GatewayErrorCode.upstreamAuthFailed,
	GatewayErrorCode.upstreamQuotaExhausted,
	GatewayErrorCode.upstreamTimeout,
	GatewayErrorCode.upstreamRateLimited,
	GatewayErrorCode.upstreamOverloaded,
	GatewayErrorCode.upstreamServerError,
	GatewayErrorCode.upstreamNotFound,
	GatewayErrorCode.upstreamContentFilter,
	GatewayErrorCode.upstreamInvalidRequest,
	GatewayErrorCode.upstreamContextLengthExceeded,
	// circuit.*
	GatewayErrorCode.circuitUpstreamCapacityExhausted,
	GatewayErrorCode.circuitSensitiveContent,
	GatewayErrorCode.circuitClientError,
] as const;

export type AlertableErrorCode = (typeof ALERTABLE_ERROR_CODES)[number];
