/**
 * 统一上游异常规范化内核（Single Source of Truth）。
 *
 * 将各供应商异构 HTTP 状态码 + JSON/文本错误归类为网关统一错误码：
 * - `internalCode`：精细分类（用于请求日志、熔断策略、告警规则）
 * - `clientCode` / `clientStatus` / `sanitizeClientBody`：对外响应契约
 *   - 供应商自身鉴权/余额故障（`upstream.auth_failed` / `upstream.quota_exhausted`）全部 failover 失败后，
 *     对外脱敏返回 `503` + `upstream.provider_unavailable`，避免暴露平台密钥或余额状态。
 *   - 内容风控（`upstream.content_filter`）跨 400/403/422/451 识别，HTTP 状态码归一为 `400`，Body 原样透传。
 * - `failoverAction`：是否换下一个候选供应商重试
 * - `providerCircuitCode` / `userModelCircuitCode`：驱动双层可配置熔断
 */
import {
	GatewayErrorCode,
	type ProviderCircuitErrorCode,
	type UpstreamInternalErrorCode,
	type UserModelCircuitErrorCode,
} from './gateway-error-codes';
import {
	isContextLengthExceededError,
	isSensitiveContentErrorMessage,
	isUpstreamOverloadedError,
	isUpstreamQuotaExhaustedError,
} from './sensitive-content-detector';

export type UpstreamFailoverAction = 'retry_key' | 'fail_immediately';

export type UpstreamFailureClassification = {
	action: UpstreamFailoverAction;
	alertOnKeySwitch?: boolean;
	failureKind?: ProviderCircuitErrorCode;
};

export function classifyUpstreamFetchFailure(): UpstreamFailureClassification {
	return { action: 'retry_key' };
}

export type NormalizedUpstreamError = {
	internalCode: UpstreamInternalErrorCode;
	clientCode: UpstreamInternalErrorCode | typeof GatewayErrorCode.upstreamProviderUnavailable;
	clientStatus: number;
	sanitizeClientBody: boolean;
	failoverAction: UpstreamFailoverAction;
	providerCircuitCode: ProviderCircuitErrorCode | null;
	userModelCircuitCode: UserModelCircuitErrorCode | null;
	alertOnKeySwitch: boolean;
};

export type NormalizeUpstreamErrorInput = {
	status: number;
	contentType?: string | null;
	bodyText: string;
};

export const SANITIZED_PROVIDER_UNAVAILABLE_MESSAGE =
	'Upstream service temporarily unavailable. Please try again later.';

export function buildSanitizedProviderUnavailableBody(requestProtocol?: string | null): string {
	const code = GatewayErrorCode.upstreamProviderUnavailable;
	switch (requestProtocol) {
		case 'anthropic':
			return JSON.stringify({
				type: 'error',
				error: { type: 'api_error', message: SANITIZED_PROVIDER_UNAVAILABLE_MESSAGE },
				code,
				message: SANITIZED_PROVIDER_UNAVAILABLE_MESSAGE,
			});
		case 'gemini':
			return JSON.stringify({
				error: { code: 503, message: SANITIZED_PROVIDER_UNAVAILABLE_MESSAGE, status: 'UNAVAILABLE' },
				code,
				message: SANITIZED_PROVIDER_UNAVAILABLE_MESSAGE,
			});
		default:
			return JSON.stringify({
				error: {
					message: SANITIZED_PROVIDER_UNAVAILABLE_MESSAGE,
					type: 'upstream_provider_unavailable',
					code,
				},
			});
	}
}

function contentFilterResult(): NormalizedUpstreamError {
	return {
		internalCode: GatewayErrorCode.upstreamContentFilter,
		clientCode: GatewayErrorCode.upstreamContentFilter,
		clientStatus: 400,
		sanitizeClientBody: false,
		failoverAction: 'fail_immediately',
		providerCircuitCode: null,
		userModelCircuitCode: GatewayErrorCode.upstreamContentFilter,
		alertOnKeySwitch: false,
	};
}

function providerUnavailableResult(
	internalCode: typeof GatewayErrorCode.upstreamAuthFailed | typeof GatewayErrorCode.upstreamQuotaExhausted
): NormalizedUpstreamError {
	return {
		internalCode,
		clientCode: GatewayErrorCode.upstreamProviderUnavailable,
		clientStatus: 503,
		sanitizeClientBody: true,
		failoverAction: 'retry_key',
		providerCircuitCode: internalCode,
		userModelCircuitCode: null,
		alertOnKeySwitch: true,
	};
}

function contextLengthResult(status: number): NormalizedUpstreamError {
	return {
		internalCode: GatewayErrorCode.upstreamContextLengthExceeded,
		clientCode: GatewayErrorCode.upstreamContextLengthExceeded,
		clientStatus: status,
		sanitizeClientBody: false,
		failoverAction: 'fail_immediately',
		providerCircuitCode: null,
		userModelCircuitCode: GatewayErrorCode.upstreamContextLengthExceeded,
		alertOnKeySwitch: false,
	};
}

function retryProviderResult(
	code:
		| typeof GatewayErrorCode.upstreamTimeout
		| typeof GatewayErrorCode.upstreamOverloaded
		| typeof GatewayErrorCode.upstreamRateLimited
		| typeof GatewayErrorCode.upstreamServerError,
	status: number
): NormalizedUpstreamError {
	return {
		internalCode: code,
		clientCode: code,
		clientStatus: status,
		sanitizeClientBody: false,
		failoverAction: 'retry_key',
		providerCircuitCode: code,
		userModelCircuitCode: null,
		alertOnKeySwitch: false,
	};
}

function invalidRequestResult(status: number): NormalizedUpstreamError {
	return {
		internalCode: GatewayErrorCode.upstreamInvalidRequest,
		clientCode: GatewayErrorCode.upstreamInvalidRequest,
		clientStatus: status,
		sanitizeClientBody: false,
		failoverAction: 'fail_immediately',
		providerCircuitCode: null,
		userModelCircuitCode: status === 400 ? GatewayErrorCode.upstreamInvalidRequest : null,
		alertOnKeySwitch: false,
	};
}

/**
 * 统一上游 HTTP 错误分类：按「HTTP 状态码分桶优先，桶内按结构化错误码与精确规则细分」。
 *
 * - 纯语义状态码（`401`/`402`/`404`/`408`/`413`/`451`/`504`/`524`/`529`）不依赖模糊文本猜想；
 * - 混杂状态码（`400`/`422`、`403`、`429`、`5xx`）仅在桶内允许的有限语义出口间做窄化细分。
 */
export function normalizeUpstreamError(input: NormalizeUpstreamErrorInput): NormalizedUpstreamError {
	const { status, bodyText } = input;

	switch (status) {
		case 402:
			return providerUnavailableResult(GatewayErrorCode.upstreamQuotaExhausted);

		case 401:
			return providerUnavailableResult(GatewayErrorCode.upstreamAuthFailed);

		case 404:
			return {
				internalCode: GatewayErrorCode.upstreamNotFound,
				clientCode: GatewayErrorCode.upstreamNotFound,
				clientStatus: 404,
				sanitizeClientBody: false,
				failoverAction: 'fail_immediately',
				providerCircuitCode: null,
				userModelCircuitCode: null,
				alertOnKeySwitch: false,
			};

		case 408:
		case 504:
		case 524:
			return retryProviderResult(GatewayErrorCode.upstreamTimeout, status);

		case 529:
			return retryProviderResult(GatewayErrorCode.upstreamOverloaded, 529);

		case 451:
			return contentFilterResult();

		case 413:
			return contextLengthResult(413);

		case 429:
			if (isUpstreamQuotaExhaustedError(429, bodyText)) {
				return providerUnavailableResult(GatewayErrorCode.upstreamQuotaExhausted);
			}
			return retryProviderResult(GatewayErrorCode.upstreamRateLimited, 429);

		case 403:
			if (isSensitiveContentErrorMessage(bodyText)) {
				return contentFilterResult();
			}
			if (isUpstreamQuotaExhaustedError(403, bodyText)) {
				return providerUnavailableResult(GatewayErrorCode.upstreamQuotaExhausted);
			}
			return providerUnavailableResult(GatewayErrorCode.upstreamAuthFailed);

		case 400:
		case 422:
			if (isSensitiveContentErrorMessage(bodyText)) {
				return contentFilterResult();
			}
			if (isUpstreamQuotaExhaustedError(status, bodyText)) {
				return providerUnavailableResult(GatewayErrorCode.upstreamQuotaExhausted);
			}
			if (isContextLengthExceededError(bodyText)) {
				return contextLengthResult(status);
			}
			return invalidRequestResult(status);

		default:
			if (status >= 500) {
				if (isUpstreamOverloadedError(status, bodyText)) {
					return retryProviderResult(GatewayErrorCode.upstreamOverloaded, status);
				}
				return retryProviderResult(GatewayErrorCode.upstreamServerError, status);
			}
			return invalidRequestResult(status);
	}
}
