/**
 * Gateway 错误细分类 code（统一定义已收敛至 `@octafuse/core/lib/gateway-error-codes`）。
 * 本文件保留重导出以兼容 Proxy 内既有 import 路径。
 */
export {
	ALERTABLE_ERROR_CODES,
	FAILOVER_CONFIGURABLE_ERROR_CODES,
	GATEWAY_ERROR_CODE_HEADER,
	GATEWAY_REQUEST_ID_HEADER,
	GatewayErrorCode,
	NO_AVAILABLE_ROUTE_MESSAGE,
	PROVIDER_CIRCUIT_ERROR_CODES,
	UPSTREAM_INTERNAL_ERROR_CODES,
	USER_MODEL_CIRCUIT_ERROR_CODES,
	isFailoverConfigurableErrorCode,
	isProviderCircuitErrorCode,
	isUserModelCircuitErrorCode,
	type AlertableErrorCode,
	type FailoverConfigurableErrorCode,
	type GatewayErrorCodeValue,
	type ProviderCircuitErrorCode,
	type UpstreamInternalErrorCode,
	type UserModelCircuitErrorCode,
} from '@octafuse/core/lib/gateway-error-codes';
