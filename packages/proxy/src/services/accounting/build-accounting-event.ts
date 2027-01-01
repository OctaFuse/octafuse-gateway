/** 将协议解读结果与请求上下文合成记账事件，不执行数据库或网络操作。 */
import type { UpstreamProtocol } from '@octafuse/core';
import type { ApiKeyContext } from '../../middleware/auth';
import { GatewayErrorCode } from '../gateway-error-codes';
import type { GatewayCircuitAlertEvent } from '../circuit-alert-types';
import type { RouteResult } from '../model-router';
import type { UsageFromStream } from '../proxy';
import {
	computeRequestLogStatus,
	formatHttpErrorTextForRequestLog,
} from '../request-log-record-status';
import type { RequestTimingSnapshot } from '../request-timing';
import type { DescribedOutcome } from './describe-outcome';
import { allocateRequestLogId, type AccountingEvent } from './types';

export type BuildAccountingEventInput = {
	/** 复用流水线分配的 ID，让响应头与请求日志对应。未传入时才分配。 */
	requestLogId?: string;
	apiKey: Pick<ApiKeyContext, 'keyId' | 'userId' | 'userEmail' | 'chargedCostFactors' | 'ingressHost'>;
	described: DescribedOutcome;
	usage: UsageFromStream;
	usageTimedOut?: boolean;
	responseOk: boolean;
	errorBodyText: string | null;
	responseStatus: number;
	responseContentType: string | null;
	gatewayErrorCode?: import('../gateway-error-codes').GatewayErrorCodeValue | null;
	baseModelId: string;
	modelName: string;
	modelPricingProfile: string | null;
	requestProtocol: Extract<UpstreamProtocol, 'openai' | 'anthropic' | 'gemini'>;
	requestOperation: string;
	requestBodyForLog: string | null;
	upstreamRequestBody: string | null;
	requestParameterSources?: AccountingEvent['request_parameter_sources'];
	chosenRoute: Pick<
		RouteResult,
		| 'providerId'
		| 'providerModelName'
		| 'providerName'
		| 'providerKind'
		| 'upstreamProtocol'
		| 'upstreamOperation'
		| 'modelSurfaceId'
		| 'routePoolId'
		| 'targetId'
		| 'adapter'
		| 'priceOverrideRaw'
		| 'routeMeteredProfileJson'
		| 'routeChargedProfileJson'
		| 'routeGroup'
		| 'providerKeyId'
		| 'providerKeyLabel'
		| 'providerKeyFingerprint'
	>;
	stickyTrace: AccountingEvent['sticky_trace'];
	/** 三期 P3-4：两段式视觉路由分阶段明细（route_trace.two_stage） */
	twoStageTrace?: AccountingEvent['two_stage_trace'];
	requestStartedAtMs: number;
	latencyMs: number;
	timing: RequestTimingSnapshot | null;
	circuitEvents: GatewayCircuitAlertEvent[];
	suppressErrorAlert: boolean;
};

export function resolveAccountingErrorMessage(input: {
	status: AccountingEvent['status'];
	described: DescribedOutcome;
	errorBodyText: string | null;
	responseStatus: number;
	responseContentType: string | null;
	gatewayErrorCode?: import('../gateway-error-codes').GatewayErrorCodeValue | null;
}): string | undefined {
	if (input.status === 'success') return undefined;
	if (input.status === 'cancelled') return 'Client disconnected (e.g. user cancelled)';
	if (input.status === 'incomplete') return input.described.incompleteErrorMessage;
	if (input.errorBodyText != null) {
		return formatHttpErrorTextForRequestLog(
			input.responseStatus,
			input.responseContentType,
			input.errorBodyText
		);
	}
	return input.described.httpErrorFallback;
}

export function buildAccountingEvent(input: BuildAccountingEventInput): AccountingEvent {
	const requestLogId = input.requestLogId ?? allocateRequestLogId();
	const incomplete = input.usageTimedOut || !input.described.hasUsage;
	const status = computeRequestLogStatus({
		cancelled: Boolean(input.usage.cancelled),
		responseOk: input.responseOk,
		incomplete,
		streamError: Boolean(input.usage.stream_error),
	});
	const errorMessage = status === 'incomplete' && input.usageTimedOut && input.described.hasUsage
		? 'Stream usage timeout (partial usage recorded)'
		: resolveAccountingErrorMessage({
			status,
			described: input.described,
			errorBodyText: input.errorBodyText,
			responseStatus: input.responseStatus,
			responseContentType: input.responseContentType,
		});
	return {
		requestLogId,
		api_key_id: input.apiKey.keyId,
		user_id: input.apiKey.userId,
		user_email: input.apiKey.userEmail,
		model_id: input.baseModelId,
		provider_id: input.chosenRoute.providerId,
		provider_model_name: input.chosenRoute.providerModelName,
		model_name: input.modelName,
		provider_name: input.chosenRoute.providerName,
		provider_kind: input.chosenRoute.providerKind ?? null,
		request_body: input.requestBodyForLog,
		upstream_request_body: input.upstreamRequestBody,
		request_parameter_sources: input.requestParameterSources,
		request_protocol: input.requestProtocol,
		request_operation: input.requestOperation,
		upstream_protocol: input.chosenRoute.upstreamProtocol,
		upstream_operation: input.chosenRoute.upstreamOperation,
		model_surface_id: input.chosenRoute.modelSurfaceId,
		route_pool_id: input.chosenRoute.routePoolId,
		route_target_id: input.chosenRoute.targetId,
		adapter: input.chosenRoute.adapter,
		sticky_trace: input.stickyTrace,
		usage: input.usage,
		model_pricing_profile: input.modelPricingProfile,
		route_price_override_json: input.chosenRoute.priceOverrideRaw,
		user_charged_cost_factors_json: input.apiKey.chargedCostFactors,
		route_metered_profile_json: input.chosenRoute.routeMeteredProfileJson,
		route_charged_profile_json: input.chosenRoute.routeChargedProfileJson,
		request_started_at_ms: input.requestStartedAtMs,
		route_group: input.chosenRoute.routeGroup,
		status,
		latency_ms: input.latencyMs,
		timing: input.timing,
		error_message: errorMessage,
		gateway_error_code: status === 'cancelled' ? GatewayErrorCode.clientCancelled : input.gatewayErrorCode ?? null,
		provider_key_id: input.chosenRoute.providerKeyId ?? null,
		provider_key_label: input.chosenRoute.providerKeyLabel ?? null,
		provider_key_fingerprint: input.chosenRoute.providerKeyFingerprint ?? null,
		upstream_request_id: input.described.loggedRequestId,
		upstream_message_id: input.usage.upstreamMessageId ?? null,
		circuit_events: input.circuitEvents.length > 0 ? input.circuitEvents : undefined,
		suppress_error_alert: status === 'cancelled' || input.suppressErrorAlert || undefined,
		ingress_host: input.apiKey.ingressHost ?? null,
		two_stage_trace: input.twoStageTrace ?? undefined,
		...input.described.extraRecordUsage,
	};
}
