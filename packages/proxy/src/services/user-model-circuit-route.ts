/**
 * v1 代理路由共用的 user+model 熔断：请求前短路 + 上游触发写入 + 成功清零 + 短路请求记账。
 */
import type { Context } from 'hono';
import type { GatewayRepositories, UpstreamProtocol } from '@octafuse/core';
import type { ApiKeyContext } from '../middleware/auth';
import { scheduleBackgroundWork } from '../runtime/schedule-background-work';
import { EMPTY_USAGE } from './proxy';
import {
	buildUserModelCircuitOpenResponse,
	formatUserModelCircuitOpenErrorMessage,
	getUserModelCircuitOpen,
	markUserModelSuccess,
	recordUserModelCircuitTrigger,
} from './user-model-circuit-breaker';
import type { GatewayCircuitAlertEvent } from './circuit-alert-types';
import { allocateRequestLogId } from './accounting';
import { GatewayErrorCode } from './gateway-error-codes';
import { withGatewayRequestIdHeader } from './gateway-error-response';
import { normalizeUpstreamError } from './upstream-error-normalizer';
import { recordUsage } from './usage-tracker';
import type { RequestTimingCollector } from './request-timing';

const GATEWAY_PROVIDER_ID = 'gateway';

export type UserModelCircuitRouteContext = {
	baseModelId: string;
	modelNameForLog: string;
	requestBodyForLog: string | null;
	requestProtocol: UpstreamProtocol;
	startMs: number;
	timing?: RequestTimingCollector | null;
	/**
	 * 是否因普通上游 400（`client_error`）短路。省略视为 true。
	 * images / audio 设为 false，避免 agent 修正参数后重试被误挡；
	 * 仍会因 `sensitive_content` 短路。
	 */
	clientErrorCircuitEnabled?: boolean;
	/** 入口类别（`text` | `images` | `audio`），用于匹配策略 `exclude_surfaces`。 */
	surfaceCategory?: string;
};

export type UserModelCircuitTriggerOptions = {
	/**
	 * 是否因普通上游 400 写入 `client_error` 熔断。省略视为 true。
	 * images / audio 设为 false；敏感内容仍会触发。
	 */
	clientErrorCircuitEnabled?: boolean;
	apiKeyId?: string | null;
	surfaceCategory?: string;
	/** 网关自造错误（`gateway.*` / `circuit.*`）不应写入 user+model 上游熔断。 */
	isGatewaySelfError?: boolean;
};

/**
 * 若当前 user+model 处于熔断窗口，记录短路日志并返回短路 Response；否则 null。
 */
export function maybeBlockUserModelCircuit(
	c: Context,
	repos: GatewayRepositories,
	apiKey: ApiKeyContext,
	ctx: UserModelCircuitRouteContext
): Response | null {
	const open = getUserModelCircuitOpen(apiKey.userId, ctx.baseModelId, Date.now(), {
		apiKeyId: apiKey.keyId,
		surfaceCategory: ctx.surfaceCategory,
		clientErrorCircuitEnabled: ctx.clientErrorCircuitEnabled,
	});
	if (!open) {
		return null;
	}
	const latencyMs = Date.now() - ctx.startMs;
	const requestLogId = allocateRequestLogId();
	const circuitGatewayCode =
		open.reason === 'sensitive_content'
			? GatewayErrorCode.circuitSensitiveContent
			: GatewayErrorCode.circuitClientError;
	ctx.timing?.markGatewayComplete();
	scheduleBackgroundWork(
		c,
		recordUsage(repos, {
			requestLogId,
			api_key_id: apiKey.keyId,
			user_id: apiKey.userId,
			user_email: apiKey.userEmail,
			ingress_host: apiKey.ingressHost ?? null,
			model_id: ctx.baseModelId,
			provider_id: GATEWAY_PROVIDER_ID,
			model_name: ctx.modelNameForLog,
			request_body: ctx.requestBodyForLog,
			request_protocol: ctx.requestProtocol,
			upstream_protocol: ctx.requestProtocol,
			usage: EMPTY_USAGE,
			user_charged_cost_factors_json: apiKey.chargedCostFactors,
			request_started_at_ms: ctx.startMs,
			route_group: 'default',
			status: 'error',
			latency_ms: latencyMs,
			timing: ctx.timing?.snapshot() ?? null,
			error_message: formatUserModelCircuitOpenErrorMessage(open),
			gateway_error_code: circuitGatewayCode,
			suppress_error_alert: true,
		}).catch((err) => {
			console.error(
				'[Gateway] user-model circuit open recordUsage failed',
				err instanceof Error ? err.message : String(err)
			);
		})
	);
	return withGatewayRequestIdHeader(buildUserModelCircuitOpenResponse(open), requestLogId);
}

/**
 * 上游非 2xx：通过统一异常分类器判断 `userModelCircuitCode` 并按策略写入 user+model 熔断。
 * `options.isGatewaySelfError === true` 时跳过。
 */
export function maybeTriggerUserModelCircuitFromUpstream(
	userId: string,
	modelId: string,
	status: number,
	contentType: string | null,
	errorBodyText: string | null | undefined,
	errorMessageForLog?: string,
	options?: UserModelCircuitTriggerOptions
): GatewayCircuitAlertEvent | null {
	if (errorBodyText == null || options?.isGatewaySelfError) {
		return null;
	}

	const normalized = normalizeUpstreamError({
		status,
		contentType,
		bodyText: errorBodyText,
	});
	const targetCode = normalized.userModelCircuitCode;
	if (!targetCode) {
		return null;
	}

	const info = recordUserModelCircuitTrigger(
		userId,
		modelId,
		targetCode,
		errorMessageForLog,
		Date.now(),
		{
			apiKeyId: options?.apiKeyId,
			surfaceCategory: options?.surfaceCategory,
			clientErrorCircuitEnabled: options?.clientErrorCircuitEnabled,
		}
	);
	if (!info) {
		return null;
	}
	return {
		kind: 'user_model',
		userId,
		modelId,
		reason: info.reason,
		errorCode: info.errorCode,
		openUntil: info.blockedUntil,
		cooldownMs: info.retryAfterSeconds * 1000,
	};
}

export { markUserModelSuccess };
