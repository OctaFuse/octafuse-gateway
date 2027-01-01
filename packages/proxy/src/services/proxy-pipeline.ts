/**
 * Ingress 公共流水线：鉴权上下文之后的模型解析、预算、选路、策略、熔断、failover 与异步记账。
 * 各端点只提供协议相关的 parse / dispatch，以及 accounting.describeOutcome（解读口径 + 脱敏）。
 * 记账路径：dispatch → outcome → buildAccountingEvent → sink.flush（默认直接 recordUsage）。
 */
import type { Context } from 'hono';
import { hasPositiveTotalBalance, getAutoVisionMode, type GatewayRepositories, type ModelRow, type ResolvedModelSurfaceRow, type UpstreamProtocol } from '@octafuse/core';
import type { Env } from '../app';
import type { ApiKeyContext } from '../middleware/auth';
import { scheduleBackgroundWork } from '../runtime/schedule-background-work';
import {
	allocateRequestLogId,
	buildAccountingEvent,
	createDirectFlushAccountingSink,
	defaultHasUsage,
	type ProxyEndpointAccounting,
} from './accounting';
import { GatewayErrorCode, NO_AVAILABLE_ROUTE_MESSAGE } from './gateway-error-codes';
import { gatewayErrorJson, withGatewayRequestIdHeader } from './gateway-error-response';
import { resolveModelRouting } from './resolve-model-route-group';
import { resolveRoutesForSurface, type RouteResult } from './model-router';
import { filterVisionRoutes, rankVisionRoutesByContext } from './route-selection';
import {
	requestHasImage,
	buildRouteFilterVisionBody,
	estimateVisionInputTokens,
} from './request-image-detect';
import {
	buildAffinityKey,
	buildTierKeyPrefix,
	resolveRouteStrategyPlan,
} from './route-strategies';
import { stickyConfigFromSurface } from './provider-sticky-routing';
import {
	formatHttpErrorTextForRequestLog,
	materializeNonOkResponse,
} from './request-log-record-status';
import {
	maybeBlockUserModelCircuit,
	maybeTriggerUserModelCircuitFromUpstream,
	markUserModelSuccess,
} from './user-model-circuit-route';
import { EMPTY_USAGE, type ProxyResult } from './proxy';
import type { FailoverDispatchOptions } from './failover-dispatch';
import { GATEWAY_SESSION_HEADER } from '@octafuse/core/session-id';
import { getClientAbortPolicy } from '@octafuse/core/lib/client-abort-policy';
import { RequestTimingCollector } from './request-timing';
import { requestParameterSourcesForLog } from './request-log-shared';
import {
	DEFAULT_USAGE_SAFETY_TIMEOUT_MS,
	resolveStreamTimeouts,
} from './stream-timeout-env';

/** 等待用量的兜底窗口，随有效 SSE 进展续期。部署可用 `USAGE_SAFETY_TIMEOUT_MS` 覆盖。 */
export const USAGE_SAFETY_TIMEOUT_MS = DEFAULT_USAGE_SAFETY_TIMEOUT_MS;

export type AuthedEnv = Env & { Variables: { apiKey: ApiKeyContext } };

export type PipelineParseResult<TBody> = {
	body: TBody;
	rawModelId: string;
};

export type PipelineDispatchContext<TBody> = {
	repos: GatewayRepositories;
	routes: RouteResult[];
	body: TBody;
	requestSignal: AbortSignal;
	options: FailoverDispatchOptions;
	context: Context<AuthedEnv>;
};

export interface ProxyEndpointSpec<TBody> {
	requestProtocol: Extract<UpstreamProtocol, 'openai' | 'anthropic' | 'gemini'>;
	requestOperation: string;
	strategyCapability: string;
	logTag: string;
	parseRequest: (c: Context<AuthedEnv>) => Promise<PipelineParseResult<TBody> | Response>;
	dispatch: (ctx: PipelineDispatchContext<TBody>) => Promise<ProxyResult>;
	accounting: ProxyEndpointAccounting<TBody>;
	afterRoutesResolved?: (
		c: Context<AuthedEnv>,
		input: { routes: RouteResult[]; body: TBody; rawModelId: string }
	) => Response | null;
	logForward?: boolean;
	logRouteResolutionError?: boolean;
	logEmptyRoutes?: boolean;
	logRecordUsageError?: boolean;
}

export type LoadedProxyRoutes = {
	routes: RouteResult[];
	poolStrategy: string | null;
	poolTierStrategies: string | null;
	stickySurface: ResolvedModelSurfaceRow | null;
};

export type ResolvedProxySurface = {
	model: ModelRow;
	baseModelId: string;
	effectiveRouteGroup: string;
	routes: RouteResult[];
	poolStrategy: string | null;
	poolTierStrategies: string | null;
	stickySurface: ResolvedModelSurfaceRow | null;
};

/** 仅解析 Surface 路由池；调用方已完成模型解析。 */
export async function loadProxyRouteSurface(
	repos: GatewayRepositories,
	input: {
		modelId: string;
		routeGroup: string;
		requestProtocol: UpstreamProtocol;
		requestOperation: string;
	}
): Promise<{ ok: true; loaded: LoadedProxyRoutes } | { ok: false; message: string; cause: unknown }> {
	try {
		const resolvedSurface = await resolveRoutesForSurface(repos, {
			modelId: input.modelId,
			routeGroup: input.routeGroup,
			requestProtocol: input.requestProtocol,
			requestOperation: input.requestOperation,
		});
		return {
			ok: true,
			loaded: {
				routes: resolvedSurface.routes,
				poolStrategy: resolvedSurface.surface?.pool_strategy ?? null,
				poolTierStrategies: resolvedSurface.surface?.pool_tier_strategies ?? null,
				stickySurface: resolvedSurface.surface,
			},
		};
	} catch (err) {
		return {
			ok: false,
			message: err instanceof Error ? err.message : 'Model route resolution failed',
			cause: err,
		};
	}
}

/** 模型解析 + Surface 选路；images / audio 与 LLM 流水线共用。 */
export async function resolveProxySurface(
	repos: GatewayRepositories,
	input: {
		rawModelId: string;
		requestProtocol: UpstreamProtocol;
		requestOperation: string;
	}
): Promise<
	| { ok: true; surface: ResolvedProxySurface }
	| { ok: false; status: 404 | 502; message: string; cause?: unknown; baseModelId?: string }
> {
	const resolved = await resolveModelRouting(repos, input.rawModelId);
	if (!resolved) {
		return { ok: false, status: 404, message: 'Model not found' };
	}
	const { model, baseModelId, explicitGroup } = resolved;
	const effectiveRouteGroup = explicitGroup?.trim() || 'default';
	const loaded = await loadProxyRouteSurface(repos, {
		modelId: baseModelId,
		routeGroup: effectiveRouteGroup,
		requestProtocol: input.requestProtocol,
		requestOperation: input.requestOperation,
	});
	if (!loaded.ok) {
		return {
			ok: false,
			status: 502,
			message: loaded.message,
			cause: loaded.cause,
			baseModelId,
		};
	}
	return {
		ok: true,
		surface: {
			model,
			baseModelId,
			effectiveRouteGroup,
			...loaded.loaded,
		},
	};
}

export async function buildProxyFailoverOptions(input: {
	repos: GatewayRepositories;
	apiKey: ApiKeyContext;
	model: Pick<ModelRow, 'route_policy'>;
	baseModelId: string;
	effectiveRouteGroup: string;
	protocol: UpstreamProtocol;
	capability: string;
	poolStrategy: string | null;
	poolTierStrategies: string | null;
	stickySurface: ResolvedModelSurfaceRow | null;
	routes: RouteResult[];
	timing: RequestTimingCollector;
	/** 默认启用；audio.speech 历史路径未挂 sticky，保持原行为。 */
	includeSticky?: boolean;
	inboundHeaders?: Headers;
}): Promise<FailoverDispatchOptions> {
	const strategyPlan = await resolveRouteStrategyPlan({
		routePolicyRaw: input.model.route_policy ?? null,
		poolStrategy: input.poolStrategy,
		poolTierStrategies: input.poolTierStrategies,
		protocol: input.protocol,
		capability: input.capability,
		routeGroup: input.effectiveRouteGroup,
		repos: input.repos,
	});
	return {
		affinityKey: buildAffinityKey(
			input.apiKey.userId,
			input.baseModelId,
			input.effectiveRouteGroup,
			input.protocol
		),
		tierKeyPrefix: buildTierKeyPrefix(input.baseModelId, input.effectiveRouteGroup, input.protocol),
		strategy: strategyPlan.base,
		tierStrategies: strategyPlan.tierOverrides,
		timing: input.timing,
		inboundHeaders: input.inboundHeaders,
		...(input.includeSticky === false
			? {}
			: {
					routePoolId: input.stickySurface?.route_pool_id ?? input.routes[0]?.routePoolId ?? null,
					sticky: stickyConfigFromSurface(input.stickySurface),
				}),
	};
}

export { defaultHasUsage };

export function modelDisplayName(model: Pick<ModelRow, 'display_name'>, baseModelId: string): string {
	return model.display_name != null && String(model.display_name).trim() !== ''
		? String(model.display_name).trim()
		: baseModelId;
}

export async function runProxyPipeline<TBody>(
	c: Context<AuthedEnv>,
	spec: ProxyEndpointSpec<TBody>
): Promise<Response> {
	const repos = c.get('repositories');
	const apiKey = c.get('apiKey');
	const start = Date.now();
	const timing = new RequestTimingCollector();

	const parsed = await spec.parseRequest(c);
	if (parsed instanceof Response) return parsed;

	// 视觉路由 route_filter 模式会精简请求体后重新赋值，故用 let
	let { body, rawModelId } = parsed;
	const resolved = await resolveModelRouting(repos, rawModelId);
	if (!resolved) {
		return gatewayErrorJson(c, {
			status: 404,
			code: GatewayErrorCode.modelNotFound,
			message: 'Model not found',
		});
	}
	const { model, baseModelId, explicitGroup } = resolved;
	const effectiveRouteGroup = explicitGroup?.trim() || 'default';

	if (!hasPositiveTotalBalance(apiKey.budgetMax, apiKey.budgetSpent, apiKey.walletGranted, apiKey.walletSpent)) {
		return gatewayErrorJson(c, {
			status: 403,
			code: GatewayErrorCode.budgetExceeded,
			message: 'Budget exceeded',
		});
	}

	const loaded = await loadProxyRouteSurface(repos, {
		modelId: baseModelId,
		routeGroup: effectiveRouteGroup,
		requestProtocol: spec.requestProtocol,
		requestOperation: spec.requestOperation,
	});
	if (!loaded.ok) {
		if (spec.logRouteResolutionError) {
			console.error(`[Gateway ${spec.logTag}] model route resolution failed`, {
				baseModelId,
				err: loaded.cause,
			});
		}
		return gatewayErrorJson(c, {
			status: 502,
			code: GatewayErrorCode.routeResolutionFailed,
			message: loaded.message,
		});
	}

	const { routes: allRoutes, poolStrategy, poolTierStrategies, stickySurface } = loaded.loaded;
	if (allRoutes.length === 0) {
		if (spec.logEmptyRoutes) {
			if (spec.logTag === 'Responses') {
				console.warn('[Gateway Responses] no openai.responses route for model', {
					baseModelId,
					effectiveRouteGroup,
				});
			} else {
				console.warn(`[Gateway ${spec.logTag}] no openai route for model`, {
					baseModelId,
					effectiveRouteGroup,
				});
			}
		}
		return gatewayErrorJson(c, {
			status: 404,
			code: GatewayErrorCode.noRoute,
			message: NO_AVAILABLE_ROUTE_MESSAGE,
		});
	}

	// ========== 视觉路由过滤 [3.4] ==========
	// AUTO_VISION_MODE=route_filter 时，带图片请求只在具备视觉能力的上游路由中选择，
	// 避免图片被分给纯文本模型；无可用视觉路由时报 400，不降级。
	// 仅对聚合路由模型（allRoutes.length > 1）生效，单一上游模型不过滤。
	// two_stage 模式：先视觉模型分析图片，再文本模型加工结果。
	let routes = allRoutes;
	let isTwoStage = false;
	if (requestHasImage(body)) {
		const visionMode = await getAutoVisionMode(repos);
		// 三期：聚合模型在 models 表声明的模态优先判定视觉能力，未声明回退模型名推断
		const dbModalities = {
			input_modalities: model.input_modalities ?? null,
			output_modalities: model.output_modalities ?? null,
		};
		if (visionMode === 'two_stage' && allRoutes.length > 1) {
			isTwoStage = true;
			// 两段式：不在这里过滤路由，而是在 dispatch 阶段分两步调用
			// 这里只做验证：确保有视觉路由可用
			const visionRoutes = filterVisionRoutes(allRoutes, dbModalities);
			if (visionRoutes.length === 0) {
				return gatewayErrorJson(c, {
					status: 400,
					code: GatewayErrorCode.noVisionRoute,
					message: 'No vision-capable route available for two-stage dispatch',
				});
			}
		}
		if (visionMode === 'route_filter' && allRoutes.length > 1) {
			let visionRoutes = filterVisionRoutes(allRoutes, dbModalities);
			if (visionRoutes.length === 0) {
				return gatewayErrorJson(c, {
					status: 400,
					code: GatewayErrorCode.noVisionRoute,
					message: 'No vision-capable route available for image request',
				});
			}
			// 单段视觉路由：精简请求体，剥离 182 个工具定义等超长字段，避免撑爆小窗口视觉模型
			// （glm-4v-flash 16384：17644 inputs + 1024 max_new_tokens 触发 400 code 1210）。
			// 图片与多轮对话历史完整保留，视觉模型仍能完整回答；仅放弃工具调用能力。
			body = buildRouteFilterVisionBody(body as Record<string, unknown>) as TBody;
			// 根据上下文长度加权选 VLM（保持一段式 1 次调用，不引入 two_stage 的第二次调用）：
			// 精简后的请求体估算输入 token；短上下文用小窗口快模型，长上下文剔除小窗口、
			// 只在大窗口 VLM 候选里选，从根本上避开 16K 窗口超限的 1210。
			const estimatedInputTokens = estimateVisionInputTokens(body as Record<string, unknown>);
			visionRoutes = rankVisionRoutesByContext(visionRoutes, estimatedInputTokens);
			routes = visionRoutes;
			console.log(`[Gateway ${spec.logTag}] vision route_filter context-weighted`, {
				estimatedInputTokens,
				candidates: visionRoutes.map((r) => r.providerModelName),
			});
		}
	}
	// =====================================


	const blockedAfterRoutes = spec.afterRoutesResolved?.(c, { routes, body, rawModelId });
	if (blockedAfterRoutes) return blockedAfterRoutes;

	if (spec.logForward) {
		console.log(
			`[Gateway ${spec.logTag}] forwarding baseModelId=${baseModelId} clientModel=${rawModelId} providerIds=${routes.map((r) => r.providerId).join(',')} keyId=${apiKey.keyId}`
		);
	}

	const nameForLog = modelDisplayName(model, baseModelId);
	const requestBodyForLog = spec.accounting.requestBodyForLog(body);
	const circuitBlocked = maybeBlockUserModelCircuit(c, repos, apiKey, {
		baseModelId,
		modelNameForLog: nameForLog,
		requestBodyForLog,
		requestProtocol: spec.requestProtocol,
		startMs: start,
		timing,
		surfaceCategory: 'text',
	});
	if (circuitBlocked) return circuitBlocked;

	const requestLogId = allocateRequestLogId();
	const streamTimeouts = resolveStreamTimeouts(c.env);
	const sourceBody = spec.accounting.requestBodyForSources?.(body);
	const failoverOptions = {
		...(await buildProxyFailoverOptions({
			repos,
			apiKey,
			model,
			baseModelId,
			effectiveRouteGroup,
			protocol: spec.requestProtocol,
			capability: spec.strategyCapability,
			poolStrategy,
			poolTierStrategies,
			stickySurface,
			routes,
			timing,
			inboundHeaders: c.req.raw.headers,
		})),
		sessionContext: sourceBody && { body: sourceBody, userId: apiKey.userId, keyId: apiKey.keyId },
		firstChunkTimeoutMs: streamTimeouts.firstChunkTimeoutMs,
		idleTimeoutMs: streamTimeouts.idleTimeoutMs,
		headersTimeoutMs: streamTimeouts.headersTimeoutMs,
		clientAbortPolicy: await getClientAbortPolicy(repos),
	};
	timing.markGatewayComplete();

	// 两段式视觉路由：先视觉模型分析图片，再文本模型加工
	let proxyResult: Awaited<ReturnType<typeof spec.dispatch>>;
	if (isTwoStage) {
		const { twoStageDispatch } = await import('./two-stage-dispatch');
		const twoStageResult = await twoStageDispatch(
			repos,
			allRoutes,
			body as Record<string, unknown>,
			spec.requestProtocol,
			c.req.raw.signal,
			failoverOptions,
			undefined,
			{
				input_modalities: model.input_modalities ?? null,
				output_modalities: model.output_modalities ?? null,
			}
		);
		// 转换为标准 ProxyResult 格式
		proxyResult = {
			response: twoStageResult.response,
			usagePromise: twoStageResult.mergedUsage, // 视觉 + 文本阶段 usage 合并计费
			upstreamRequestId: twoStageResult.textRoute.targetId,
			chosenRoute: twoStageResult.textRoute,
			circuitEvents: [],
			suppressErrorAlert: false,
			// 三期 P3-4：分阶段明细随 route_trace.two_stage 落库
			twoStageTrace: twoStageResult.twoStageTrace,
		};
	} else {
		proxyResult = await spec.dispatch({
			repos,
			routes,
			body,
			requestSignal: c.req.raw.signal,
			options: failoverOptions,
			context: c,
		});
	}

	if (proxyResult.stickyMutationPromise) {
		scheduleBackgroundWork(c, proxyResult.stickyMutationPromise);
	}
	const {
		response,
		errorBodyText,
		internalErrorCode,
		isGatewaySelfError,
	} = await materializeNonOkResponse(proxyResult.response, {
		requestSignal: c.req.raw.signal,
		requestProtocol: spec.requestProtocol,
	});

	let userModelCircuitEvent = null;
	if (response.ok) {
		markUserModelSuccess(apiKey.userId, baseModelId);
	} else if (errorBodyText != null && !isGatewaySelfError) {
		userModelCircuitEvent = maybeTriggerUserModelCircuitFromUpstream(
			apiKey.userId,
			baseModelId,
			proxyResult.response.status,
			proxyResult.response.headers.get('content-type'),
			errorBodyText,
			formatHttpErrorTextForRequestLog(
				proxyResult.response.status,
				proxyResult.response.headers.get('content-type'),
				errorBodyText
			),
			{
				surfaceCategory: 'text',
				isGatewaySelfError,
			}
		);
	}

	const alertCircuitEvents = userModelCircuitEvent
		? [...proxyResult.circuitEvents, userModelCircuitEvent]
		: proxyResult.circuitEvents;
	// 用量先到时必须清掉兜底定时器，否则每个请求都会在进程里残留一个 usageSafetyTimeoutMs（默认 10 分钟）的 Timeout。
	let usageSafetyTimer: ReturnType<typeof setTimeout> | undefined;
	const usageOrSafety = Promise.race([
		proxyResult.usagePromise.then((usage) => ({
			usage: internalErrorCode === GatewayErrorCode.clientCancelled && c.req.raw.signal.aborted
				? { ...usage, cancelled: true }
				: usage,
			timedOut: false as const,
		})),
		new Promise<{ usage: typeof EMPTY_USAGE; timedOut: true }>((resolve) => {
			const stream = proxyResult.meta?.streamUsage;
			const timeoutMs = streamTimeouts.usageSafetyTimeoutMs;
			// 到期才检查进展，避免每个 chunk 都重建定时器。迟到的用量不能改写已结算的快照。
			function checkProgress() {
				const last = stream?.lastProgressAt();
				const remaining = last === undefined ? 0 : last + timeoutMs - Date.now();
				if (remaining > 0) {
					usageSafetyTimer = setTimeout(checkProgress, remaining);
					return;
				}
				resolve({ usage: stream ? { ...stream.usage } : EMPTY_USAGE, timedOut: true });
			}
			usageSafetyTimer = setTimeout(checkProgress, timeoutMs);
		}),
	]).finally(() => {
		if (usageSafetyTimer !== undefined) clearTimeout(usageSafetyTimer);
	});
	const accountingSink = createDirectFlushAccountingSink(repos);

	scheduleBackgroundWork(
		c,
		usageOrSafety
			.then(async ({ usage: usageCollected, timedOut }) => {
				const latencyMs = Date.now() - start;
				if (timedOut) timing.markStreamComplete();
				const described = spec.accounting.describeOutcome({
					body,
					usage: usageCollected,
					timedOut,
					headerRequestId: proxyResult.upstreamRequestId,
					httpStatus: response.status,
				});
				const stickyTrace = proxyResult.stickyTrace ? await proxyResult.stickyTrace() : null;
				const timingSnapshot = timing.snapshot();
				const upstreamRequestBody = spec.accounting.upstreamWireBodyForLog(proxyResult.chosenRoute, body);
				const event = buildAccountingEvent({
					requestLogId,
					apiKey,
					described,
					usage: usageCollected,
					usageTimedOut: timedOut,
					responseOk: response.ok,
					errorBodyText,
					responseStatus: response.status,
					responseContentType: response.headers.get('content-type'),
					gatewayErrorCode: internalErrorCode,
					baseModelId,
					modelName: nameForLog,
					modelPricingProfile: model.pricing_profile ?? null,
					requestProtocol: spec.requestProtocol,
					requestOperation: spec.requestOperation,
					requestBodyForLog,
					upstreamRequestBody,
					requestParameterSources: sourceBody && timingSnapshot.finalUpstreamHeadersMs != null
						? requestParameterSourcesForLog(proxyResult.chosenRoute, sourceBody, upstreamRequestBody, c.req.raw.headers)
						: undefined,
					chosenRoute: proxyResult.chosenRoute,
					stickyTrace,
					requestStartedAtMs: start,
					latencyMs,
					timing: timingSnapshot,
					circuitEvents: alertCircuitEvents,
					suppressErrorAlert: proxyResult.suppressErrorAlert,
					// 两段式流式：trace 是延迟 Promise（等 SSE 流消费完 usage 才全），在后台 await，不阻塞响应返回。
					twoStageTrace: (await proxyResult.twoStageTrace) ?? null,
				});
				await accountingSink.flush(event);
			})
			.catch((err) => {
				if (spec.logRecordUsageError) {
					console.error(
						`[Gateway ${spec.logTag}] recordUsage failed baseModelId=${baseModelId} keyId=${apiKey.keyId} error=${err instanceof Error ? err.message : String(err)}`
					);
				}
			})
	);

	const result = withGatewayRequestIdHeader(response, requestLogId);
	const sessionId = proxyResult.chosenRoute.generatedSessionId;
	if (sessionId) result.headers.set(GATEWAY_SESSION_HEADER, sessionId);
	else result.headers.delete(GATEWAY_SESSION_HEADER);
	return result;
}

export async function parseJsonModelBody(
	c: Context<AuthedEnv>
): Promise<PipelineParseResult<Record<string, unknown>> | Response> {
	let body: { model?: string; [k: string]: unknown };
	try {
		body = await c.req.json();
	} catch {
		return gatewayErrorJson(c, {
			status: 400,
			code: GatewayErrorCode.invalidJson,
			message: 'Invalid JSON body',
		});
	}
	const rawModelId = typeof body.model === 'string' ? body.model.trim() : '';
	if (!rawModelId) {
		return gatewayErrorJson(c, {
			status: 400,
			code: GatewayErrorCode.missingModel,
			message: 'Missing model',
		});
	}
	return { body, rawModelId };
}
