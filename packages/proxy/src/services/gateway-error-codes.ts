/**
 * Gateway 错误细分类 code（点分层级）。
 *
 * - `gateway.*` — 请求未出网关
 * - `circuit.*` — 熔断短路（未打上游）
 * - `upstream.*` — 已打上游，网关分类后透传
 *
 * 约定：body 顶层 `code`（仅网关自造错误）+ 响应头 `X-OctaFuse-Error-Code`（所有非 2xx）。
 * body 中 `error` 字段形状保持不变（字符串或既有嵌套对象），纯增量。
 */

export const GATEWAY_ERROR_CODE_HEADER = 'X-OctaFuse-Error-Code';

/** 与 `api_key_request_logs.id` 相同。成功和失败都会返回，用来对上请求日志。 */
export const GATEWAY_REQUEST_ID_HEADER = 'X-OctaFuse-Request-Id';

export const GatewayErrorCode = {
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
	routeResolutionFailed: 'gateway.route_resolution_failed',
	invalidRequest: 'gateway.invalid_request',
	/** 带图片请求但模型无可用视觉路由（AUTO_VISION_MODE=route_filter）；400。 */
	noVisionRoute: 'gateway.no_vision_route',
	mcpItemDisabled: 'gateway.mcp_item_disabled',
	mcpPricingInvalid: 'gateway.mcp_pricing_invalid',
	mcpSettlementFailed: 'gateway.mcp_settlement_failed',
	upstreamRequestFailed: 'gateway.upstream_request_failed',
	/** 维护模式开启，推理入口被拒绝；503 + `Retry-After`。 */
	maintenance: 'gateway.maintenance',
	responsesStateRouteUnavailable: 'responses.state_route_unavailable',
	responsesUnsupportedStateOperation: 'responses.unsupported_state_operation',

	// circuit.*
	circuitSensitiveContent: 'circuit.sensitive_content',
	circuitClientError: 'circuit.client_error',
	circuitUpstreamCapacityExhausted: 'circuit.upstream_capacity_exhausted',

	// upstream.*
	upstreamContentFilter: 'upstream.content_filter',
	upstreamInvalidRequest: 'upstream.invalid_request',
	upstreamRateLimited: 'upstream.rate_limited',
	upstreamAuthFailed: 'upstream.auth_failed',
	upstreamNotFound: 'upstream.not_found',
	upstreamServerError: 'upstream.server_error',
	upstreamTimeout: 'upstream.timeout',
} as const;

export type GatewayErrorCodeValue = (typeof GatewayErrorCode)[keyof typeof GatewayErrorCode];

/** 模型存在但当前入口没有可用上游目标时的统一 `error` 文案。 */
export const NO_AVAILABLE_ROUTE_MESSAGE = 'No available route';
