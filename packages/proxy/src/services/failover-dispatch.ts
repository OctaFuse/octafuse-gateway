/**
 * 粘性目标可以跨优先级前置。计划生成后仍需逐次复查熔断状态，
 * 因为前一次失败可能刚刚熔断同供应商的其他候选。
 * 策略说明见 docs/developers/architecture/error-handling-matrix.md。
 */
import type { GatewayRepositories, RouteStrategyName, UpstreamProtocol } from '@octafuse/core';
import { DEFAULT_ROUTE_STRATEGY, fingerprintProviderApiKey } from '@octafuse/core';
import { overlayClientHeadersOnRouteCustomParams } from '@octafuse/core/route-custom-params';
import { hasSessionIdTemplate, resolveSessionId } from '@octafuse/core/session-id';
import type { RoutePoolStickyRoutingConfig } from '@octafuse/core/db/route-pool-sticky-types';
import type { ClientAbortPolicy } from '@octafuse/core/lib/client-abort-policy';
import type { RouteResult } from './model-router';
import type { UsageFromStream } from './proxy';
import { EMPTY_USAGE } from './proxy';
import { buildRouteAttemptPlan } from './route-attempt-planner';
import {
	getProviderCircuitRemainingMs,
	markProviderFailure,
	markProviderSuccess,
	parseRetryAfterMs,
} from './provider-circuit-breaker';
import type { GatewayCircuitAlertEvent } from './circuit-alert-types';
import {
	classifyUpstreamFetchFailure,
	normalizeUpstreamError,
	type UpstreamFailureClassification,
} from './upstream-error-normalizer';
import type { RequestTimingAttempt, RequestTimingCollector } from './request-timing';
import {
	isUpstreamClientAbortError,
	isUpstreamHeadersTimeoutError,
	upstreamHeadersTimeoutResponse,
} from './egress/upstream-fetch-timeout';
import {
	GatewayErrorCode,
	NO_AVAILABLE_ROUTE_MESSAGE,
	isFailoverConfigurableErrorCode,
	type FailoverConfigurableErrorCode,
} from './gateway-error-codes';
import { getCurrentCircuitBreakerPolicy } from './circuit-policy-store';
import { clientCancelledResponse, gatewayErrorResponse, gatewayNestedErrorResponse } from './gateway-error-response';
import { formatHttpErrorTextForRequestLog } from './request-log-record-status';
import {
	clearStickyBindingSync,
	mergeStickyIntoAttempts,
	resolveStickySession,
	resolveStickyTrace,
	scheduleStickyBind,
	scheduleStickyTouchIfNeeded,
	shouldInvalidateStickyBinding,
	stickyMutationPromise,
	type StickySession,
	type StickyTraceSnapshot,
} from './provider-sticky-routing';

/** Opportunistic hygiene: ~1/500 sticky-enabled requests purge expired rows. */
const STICKY_STALE_GC_PROBABILITY = 1 / 500;
const STICKY_STALE_GC_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const STICKY_STALE_GC_LIMIT = 500;

function maybeScheduleStickyStaleGc(
	repos: GatewayRepositories,
	session: StickySession,
	nowMs = Date.now()
): void {
	if (Math.random() >= STICKY_STALE_GC_PROBABILITY) return;
	const cutoffIso = new Date(nowMs - STICKY_STALE_GC_MAX_AGE_MS).toISOString();
	session.mutations.push(
		repos.routePoolSticky.deleteStaleBefore(cutoffIso, STICKY_STALE_GC_LIMIT).catch((err) => {
			console.warn('[Gateway Sticky] stale GC failed', err);
		})
	);
}

/** Images 合成 abort（Gateway 超时 / 客户端取消）——禁止 failover 再打上游。 */
export type ImageDispatchAbortReason = 'client_abort' | 'gateway_timeout';

/** 协议 driver 可选透传（如 Images / Audio 已解析的 body / usage，避免 route 侧重复 parse）。 */
export type ProxyDispatchMeta = {
	/** 只观察选中流的有效进展；用量在 pump 结束前仍会更新。 */
	streamUsage?: { usage: Readonly<UsageFromStream>; lastProgressAt: () => number | undefined };
	imageUsage?: import('@octafuse/core').ImageTokenUsage | null;
	parsedBody?: unknown;
	/** 仅 Images：上游 wait 被 abort 时由 driver 写入（见 openai-images-driver） */
	imageAbortReason?: ImageDispatchAbortReason;
	/** 仅 DashScope 生图：由上游 usage 推导的 per_image 档位（如 `1k` / `2k`） */
	imageBillingSize?: string | null;
	/** 仅 DashScope 原生生图透传：计费参考图张数 */
	imageReferenceCount?: number | null;
	/** 仅 Audio transcriptions：计费时长（秒） */
	audioDurationSeconds?: number | null;
	/** TTS 透传：上游 `usage.characters`；缺失时不按输入长度补算。 */
	audioCharacters?: number | null;
	/** 生图透传：从原生 `output.choices` 数出的图片张数。 */
	imageCount?: number | null;
	/** 仅 Audio：duration 来源 */
	audioDurationSource?: 'upstream' | 'media' | 'client' | 'estimated' | null;
	/** 仅 Audio：上传文件字节数 */
	audioFileBytes?: number;
	/** 仅 Audio token 计费：上游 `usage.type=tokens` */
	audioTokenUsage?: import('@octafuse/core').AudioTokenUsage | null;
	/** 客户端额外字段命中受保护路径后被改回的点路径。 */
	restoredUpstreamPaths?: string[];
};

/** Images abort 的 504 不得换 provider / 换路由（避免客户端取消或超时后二次打 OpenAI）。 */
export function shouldFailImmediatelyForImageAbort(meta?: ProxyDispatchMeta | null): boolean {
	const reason = meta?.imageAbortReason;
	return reason === 'client_abort' || reason === 'gateway_timeout';
}

export type ProxyDispatchResult = {
	response: Response;
	usagePromise: Promise<UsageFromStream>;
	upstreamRequestId: string | null;
	meta?: ProxyDispatchMeta;
};

export type ProxyFailoverResult = {
	response: Response;
	usagePromise: Promise<UsageFromStream>;
	upstreamRequestId: string | null;
	chosenRoute: RouteResult;
	/** 本次请求触发的 provider 熔断事件（仅 openedOrExtended） */
	circuitEvents: GatewayCircuitAlertEvent[];
	/** 因已有 provider 熔断短路、无需重复 webhook 告警 */
	suppressErrorAlert: boolean;
	meta?: ProxyDispatchMeta;
	/**
	 * Lazy sticky observation for `route_trace`.
	 * Await inside request-log background work so CAS outcomes are visible.
	 */
	stickyTrace?: (() => Promise<StickyTraceSnapshot>) | undefined;
	/** Background bind/touch mutations (schedule via waitUntil) */
	stickyMutationPromise?: Promise<unknown> | null;
};

export type FailoverDispatchOptions = {
	affinityKey: string;
	tierKeyPrefix: string;
	strategy: RouteStrategyName;
	/** Per-priority overrides from `route_pools.tier_strategies` */
	tierStrategies?: ReadonlyMap<number, RouteStrategyName> | null;
	timing?: RequestTimingCollector | null;
	/** Route pool id for sticky bindings (null disables sticky) */
	routePoolId?: string | null;
	/** Pool sticky config from surface join */
	sticky?: RoutePoolStickyRoutingConfig | null;
	/** Incoming user request headers; used to overlay route `custom_params.headers` when force override is off. */
	inboundHeaders?: Headers;
	sessionContext?: { body: Record<string, unknown>; userId: string; keyId: string };
	/** 首次 SSE 进展的等待上限，空行和注释心跳不计。 */
	firstChunkTimeoutMs?: number;
	/** 首次进展后，两次 SSE 进展之间的空闲上限。 */
	idleTimeoutMs?: number;
	/** 流式请求等待上游响应头的上限；未设则不限时。最后一个候选会放宽到首包预算。 */
	headersTimeoutMs?: number;
	/** 文本流断开策略见 docs/developers/reference/streaming-billing.md。 */
	clientAbortPolicy?: ClientAbortPolicy;
	/** 非 LLM 协议按模型类型解析的上游单次等待上限；未设则由 driver 读环境默认值。 */
	upstreamTimeoutMs?: number;
};

/** failover 循环传给 driver 的本次尝试上下文。 */
export type DispatchAttemptContext = {
	/** 还有可用候选且超时规则允许切换时，驱动才可采用快速失败超时。 */
	canFailover: boolean;
};

type DispatchFn = (
	route: RouteResult,
	requestSignal?: AbortSignal,
	timing?: RequestTimingCollector | null,
	attempt?: RequestTimingAttempt,
	context?: DispatchAttemptContext
) => Promise<ProxyDispatchResult>;

function emptyRoute(protocol: UpstreamProtocol): RouteResult {
	return {
		targetId: '',
		modelSurfaceId: null,
		routePoolId: '',
		providerId: '',
		providerName: '',
		providerModelName: '',
		upstreamProtocol: protocol,
		upstreamOperation: '*',
		adapter: 'passthrough',
		providerEndpoints: {},
		providerApiKey: '',
		priceOverrideRaw: null,
		routeMeteredProfileJson: null,
		routeChargedProfileJson: null,
		customParams: null,
		routeGroup: 'default',
		routePriority: 0,
		routeWeight: 1,
		providerKeyId: null,
		providerKeyLabel: null,
		providerKeyFingerprint: null,
	};
}

/** 故障转移前最多读这么多错误体，避免把大响应整段拉进日志。 */
const FAILOVER_ERROR_BODY_CHARS = 8192;
/** 错误体迟迟不结束时放弃等待，先切下一候选。 */
const FAILOVER_ERROR_BODY_READ_MS = 300;
const FAILOVER_LOG_REASON_CHARS = 240;

function providerLabel(route: RouteResult): string {
	const name = route.providerName?.trim();
	return name || route.providerId;
}

function clipLogReason(reason: string): string {
	const collapsed = reason.replace(/\s+/g, ' ').trim();
	const clipped =
		collapsed.length > FAILOVER_LOG_REASON_CHARS
			? `${collapsed.slice(0, FAILOVER_LOG_REASON_CHARS)}…`
			: collapsed;
	return JSON.stringify(clipped);
}

/**
 * 只读错误体的前一段。用 clone，不消耗返回给客户端的原响应。
 * 读超时或 body 已锁定时返回已读到的文本，调用方退回 `HTTP <status>`。
 */
async function readResponsePrefix(
	response: Response,
	maxChars: number,
	timeoutMs: number,
	signal?: AbortSignal
): Promise<string> {
	const body = response.body;
	if (!body) return '';
	const reader = body.getReader();
	// clone 与原响应共享底层流。等待其中一支的 cancel() 可能阻塞另一支的消费。
	// cancel 会立即结束挂起的 read，底层释放可以在后台完成。
	const stopReading = () => {
		void reader.cancel().catch(() => {});
	};
	signal?.addEventListener('abort', stopReading, { once: true });
	const decoder = new TextDecoder();
	let text = '';
	const timer = setTimeout(stopReading, timeoutMs);
	try {
		while (text.length < maxChars && !signal?.aborted) {
			const next = await reader.read().catch(() => null);
			if (!next || next.done) break;
			text += decoder.decode(next.value, { stream: true });
		}
		text += decoder.decode();
		return text.length > maxChars ? text.slice(0, maxChars) : text;
	} finally {
		clearTimeout(timer);
		signal?.removeEventListener('abort', stopReading);
		stopReading();
	}
}

async function readErrorBodyPrefixSafe(response: Response, signal?: AbortSignal): Promise<string> {
	if (signal?.aborted) return '';
	try {
		return await readResponsePrefix(
			response.clone(),
			FAILOVER_ERROR_BODY_CHARS,
			FAILOVER_ERROR_BODY_READ_MS,
			signal
		);
	} catch {
		return '';
	}
}

function discardErrorBody(response: Response | null): void {
	// 不等待供应商确认取消，否则挂起的清理仍可能阻塞下一次尝试。
	void response?.body?.cancel().catch(() => {});
}

type FailoverCircuitNote = 'none' | 'closed' | `open:${number}`;

function logFailoverDecision(input: {
	headline: string;
	candidateIndex: number;
	candidateCount: number;
	route: RouteResult;
	next: RouteResult | null;
	status: number | 'fetch';
	kind: string;
	reason: string;
	sticky: boolean;
	stickyCleared: boolean;
	circuit: FailoverCircuitNote;
}): void {
	const circuit =
		input.circuit === 'none'
			? ' circuit=none'
			: input.circuit === 'closed'
				? ' circuit=closed'
				: ` circuit=open cooldownMs=${input.circuit.slice('open:'.length)}`;
	const next = input.next
		? ` nextProviderId=${input.next.providerId} nextProvider=${providerLabel(input.next)} nextTarget=${input.next.targetId}`
		: ' next=none';
	const sticky = input.sticky ? ' sticky=1' : '';
	const stickyCleared = input.stickyCleared ? ' stickyCleared=1' : '';
	console.warn(
		`[Gateway Proxy] ${input.headline} candidate=${input.candidateIndex + 1}/${input.candidateCount} providerId=${input.route.providerId} provider=${providerLabel(input.route)} target=${input.route.targetId} model=${input.route.providerModelName} priority=${input.route.routePriority} key=${input.route.providerKeyFingerprint ?? '-'} status=${input.status} kind=${input.kind}${circuit}${sticky}${stickyCleared}${next} reason=${clipLogReason(input.reason)}`
	);
}

function allProvidersBusyDueToCircuitOnly(plan: {
	attempts: { length: number };
	skippedByCircuit: number;
}): boolean {
	return plan.attempts.length === 0 && plan.skippedByCircuit > 0;
}

function allProvidersBusyResponse(retryAfterMs: number | null): Response {
	const retryAfterSeconds = Math.max(1, Math.ceil((retryAfterMs ?? 30_000) / 1000));
	const code = GatewayErrorCode.circuitUpstreamCapacityExhausted;
	return gatewayNestedErrorResponse({
		status: 429,
		code,
		error: {
			message: `All upstream providers are cooling down. Please retry after ${retryAfterSeconds} seconds.`,
			type: 'upstream_capacity_exhausted',
			retry_after_seconds: retryAfterSeconds,
		},
		headers: { 'Retry-After': String(retryAfterSeconds) },
	});
}

/** HTTP 2xx 与 Cloudflare WebSocket 101 都表示 driver 已成功建立上游请求。 */
export function isSuccessfulDispatchResponse(response: Response): boolean {
	return response.ok || (response.status === 101 && response.webSocket != null);
}

/**
 * 按「可选 sticky → provider priority 层 → route strategy」调度上游请求。
 */
export async function failoverDispatch(
	repos: GatewayRepositories,
	routes: RouteResult[],
	expectedProtocol: UpstreamProtocol | readonly UpstreamProtocol[],
	dispatch: DispatchFn,
	requestSignal?: AbortSignal,
	options?: FailoverDispatchOptions
): Promise<ProxyFailoverResult> {
	const timing = options?.timing ?? null;
	timing?.markUpstreamDispatchStart();
	const expectedProtocols = Array.isArray(expectedProtocol)
		? expectedProtocol
		: [expectedProtocol];
	const fallbackProtocol = expectedProtocols[0]!;
	const candidates = routes.filter((route) => {
		if (expectedProtocols.includes(route.upstreamProtocol)) return true;
		console.warn(
			`[Gateway Proxy] unsupported protocol, skipping providerId=${route.providerId} protocol=${route.upstreamProtocol}`
		);
		return false;
	});
	// Resolve once before retries, including the random fallback when no history is available.
	const context = options?.sessionContext;
	const session = candidates.some((route) => hasSessionIdTemplate(route.customParams))
		? await resolveSessionId({
				headers: options?.inboundHeaders,
				body: context?.body,
				scope: context && JSON.stringify([context.userId, context.keyId]),
			})
		: undefined;
	const protocolRoutes = candidates.map((route) => {
		const customParams = overlayClientHeadersOnRouteCustomParams(route.customParams, {
			clientHeaders: options?.inboundHeaders,
			sessionId: session?.id,
		});
		if (customParams === route.customParams) return route;
		const headers = customParams?.headers;
		const generatedSessionId = session?.generated && headers && Object.values(headers).includes(session.id)
			? session.id : undefined;
		return { ...route, customParams, generatedSessionId };
	});

	if (protocolRoutes.length === 0) {
		return {
			response: gatewayErrorResponse({
				status: 404,
				code: GatewayErrorCode.noRoute,
				message: NO_AVAILABLE_ROUTE_MESSAGE,
			}),
			usagePromise: Promise.resolve(EMPTY_USAGE),
			upstreamRequestId: null,
			chosenRoute: emptyRoute(fallbackProtocol),
			circuitEvents: [],
			suppressErrorAlert: false,
		};
	}

	const affinityKey = options?.affinityKey ?? '';
	const tierKeyPrefix = options?.tierKeyPrefix ?? '';
	const strategy: RouteStrategyName = options?.strategy ?? DEFAULT_ROUTE_STRATEGY;
	const tierStrategies = options?.tierStrategies ?? null;
	const stickyConfig = options?.sticky ?? null;
	const routePoolId =
		options?.routePoolId ?? protocolRoutes.find((r) => r.routePoolId)?.routePoolId ?? null;

	const { session: stickySession, stickyRoute } = stickyConfig?.enabled
		? await resolveStickySession(repos, {
				routePoolId,
				affinityKey,
				config: stickyConfig,
				candidates: protocolRoutes,
			})
		: { session: null, stickyRoute: null };

	if (stickySession) {
		maybeScheduleStickyStaleGc(repos, stickySession);
	}

	const circuitEvents: GatewayCircuitAlertEvent[] = [];
	const plan = buildRouteAttemptPlan(
		protocolRoutes,
		{ affinityKey, tierKeyPrefix },
		strategy,
		Date.now(),
		tierStrategies
	);
	const attempts = mergeStickyIntoAttempts(plan.attempts, stickyRoute);

	if (attempts.length === 0) {
		return {
			response: allProvidersBusyResponse(plan.earliestRetryAfterMs),
			usagePromise: Promise.resolve(EMPTY_USAGE),
			upstreamRequestId: null,
			chosenRoute: protocolRoutes[0]!,
			circuitEvents: [],
			suppressErrorAlert: allProvidersBusyDueToCircuitOnly(plan),
			stickyTrace: () => resolveStickyTrace(stickySession),
			stickyMutationPromise: stickyMutationPromise(stickySession),
		};
	}

	let lastResponse: Response | null = null;
	let lastRoute: RouteResult = protocolRoutes[0]!;
	let lastUpstreamRequestId: string | null = null;
	let lastTimingAttempt: RequestTimingAttempt | undefined;
	let stickyAttemptCleared = false;

	const policy = getCurrentCircuitBreakerPolicy();
	const failoverPolicy = policy.failover;
	const failoverSwitchesByCode = new Map<FailoverConfigurableErrorCode, number>();

	const canSwitchOnErrorCode = (code: FailoverConfigurableErrorCode): boolean => {
		if (!failoverPolicy.enabled) return false;
		const rule = failoverPolicy.rules[code];
		if (!rule || !rule.enabled) return false;
		if (rule.max_switches > 0) {
			const used = failoverSwitchesByCode.get(code) ?? 0;
			if (used >= rule.max_switches) return false;
		}
		return true;
	};
	const recordFailoverSwitch = (code: FailoverConfigurableErrorCode): void => {
		failoverSwitchesByCode.set(code, (failoverSwitchesByCode.get(code) ?? 0) + 1);
	};
	const findNextActiveRoute = (fromIndex: number): RouteResult | null =>
		attempts
			.slice(fromIndex + 1)
			.find(
				(candidate) =>
					getProviderCircuitRemainingMs(candidate.providerId, Date.now(), candidate.providerModelName) <= 0
			) ?? null;

	const finish = (result: ProxyFailoverResult): ProxyFailoverResult => ({
		...result,
		stickyTrace: () => resolveStickyTrace(stickySession),
		stickyMutationPromise: stickyMutationPromise(stickySession),
	});

	/**
	 * 客户端已取消：不是供应商故障，不再打后续候选、不写熔断、不告警。
	 * 请求日志按 `cancelled` 记，与各 driver 里流内断连一致。
	 */
	const finishClientAborted = (route: RouteResult): ProxyFailoverResult =>
		finish({
			response: clientCancelledResponse(),
			usagePromise: Promise.resolve({ ...EMPTY_USAGE, cancelled: true }),
			upstreamRequestId: null,
			chosenRoute: route,
			circuitEvents,
			suppressErrorAlert: true,
		});

	for (let attemptIndex = 0; attemptIndex < attempts.length; attemptIndex += 1) {
		const route = attempts[attemptIndex]!;
		if (requestSignal?.aborted) {
			console.warn(
				`[Gateway Proxy] client aborted, skipping remaining candidates candidate=${attemptIndex + 1}/${attempts.length}`
			);
			timing?.markFinalAttempt(lastTimingAttempt);
			discardErrorBody(lastResponse);
			return finishClientAborted(lastResponse ? lastRoute : route);
		}
		const isStickyAttempt =
			Boolean(stickyRoute) && route.targetId === stickyRoute!.targetId && attemptIndex === 0;

		const circuitRemainingMs = getProviderCircuitRemainingMs(
			route.providerId,
			Date.now(),
			route.providerModelName
		);
		if (circuitRemainingMs > 0) {
			console.warn(
				`[Gateway Proxy] provider cooling down mid-request, skipping candidate=${attemptIndex + 1}/${attempts.length} providerId=${route.providerId} provider=${providerLabel(route)} target=${route.targetId} remainingMs=${circuitRemainingMs}`
			);
			continue;
		}

		// 只有真正开始下次尝试时才丢弃上一个响应，避免后续候选全被熔断时丢失最终错误体。
		discardErrorBody(lastResponse);
		const timingAttempt = timing?.startAttempt(route);
		lastTimingAttempt = timingAttempt;
		const canFailover =
			findNextActiveRoute(attemptIndex) !== null &&
			canSwitchOnErrorCode(GatewayErrorCode.upstreamTimeout);
		console.log(
			`[Gateway Proxy] calling provider candidate=${attemptIndex + 1}/${attempts.length} providerId=${route.providerId} provider=${providerLabel(route)} target=${route.targetId} model=${route.providerModelName} priority=${route.routePriority}${isStickyAttempt ? ' sticky=1' : ''}`
		);

		let response: Response;
		let usagePromise: Promise<UsageFromStream>;
		let upstreamRequestId: string | null = null;
		let dispatchMeta: ProxyDispatchMeta | undefined;
		try {
			const dispatched = await dispatch(route, requestSignal, timing, timingAttempt, {
				canFailover,
			});
			response = dispatched.response;
			usagePromise = dispatched.usagePromise;
			upstreamRequestId = dispatched.upstreamRequestId;
			dispatchMeta = dispatched.meta;
		} catch (err) {
			const errMessage = err instanceof Error ? err.message : String(err);
			// 只认调用方显式抛出的取消错误。客户端断连不会中途掐掉上游（要 drain usage 记账），
			// 所以头超时 / 建连失败仍如实记为供应商故障；记录后按 499 收口。
			if (isUpstreamClientAbortError(err)) {
				timing?.markAttemptFailure(timingAttempt, {
					error: errMessage,
					failureKind: GatewayErrorCode.clientCancelled,
				});
				timing?.markFinalAttempt(timingAttempt);
				console.warn(
					`[Gateway Proxy] client aborted before upstream answered candidate=${attemptIndex + 1}/${attempts.length} providerId=${route.providerId} provider=${providerLabel(route)} target=${route.targetId}`
				);
				return finishClientAborted(route);
			}
			if (isUpstreamHeadersTimeoutError(err)) {
				// 等响应头超时与首事件超时（524）同属 `upstream.timeout`：合成 504 后走下面统一的非 2xx 路径，
				// 由 failover 规则 / 切换计数 / provider 熔断 / 告警一并按该码处理。
				response = upstreamHeadersTimeoutResponse(err.timeoutMs);
				usagePromise = Promise.resolve(EMPTY_USAGE);
				upstreamRequestId = null;
				dispatchMeta = undefined;
			} else {
				// DNS、TLS、连接被拒等建连失败归为 `gateway.upstream_request_failed`。
				const allowFetchFailover = canSwitchOnErrorCode(GatewayErrorCode.upstreamRequestFailed);
				const nextRoute = findNextActiveRoute(attemptIndex);
				const hasNextAttempt = nextRoute !== null;
				timing?.markAttemptFailure(timingAttempt, { error: errMessage, failureKind: 'fetch' });
				if (requestSignal?.aborted) {
					timing?.markFinalAttempt(timingAttempt);
					return finishClientAborted(route);
				}
				if (allowFetchFailover && hasNextAttempt) {
					recordFailoverSwitch(GatewayErrorCode.upstreamRequestFailed);
					timing?.markAttemptFailover(timingAttempt);
				}
				let stickyCleared = false;
				if (
					stickySession &&
					isStickyAttempt &&
					shouldInvalidateStickyBinding(classifyUpstreamFetchFailure())
				) {
					await clearStickyBindingSync(repos, stickySession);
					stickyAttemptCleared = true;
					stickyCleared = true;
				}
				logFailoverDecision({
					headline:
						allowFetchFailover && nextRoute
							? 'fetch failed, trying next candidate'
							: allowFetchFailover
								? 'fetch failed, no remaining candidate'
								: 'fetch failed, failover disabled by policy',
					candidateIndex: attemptIndex,
					candidateCount: attempts.length,
					route,
					next: allowFetchFailover ? nextRoute : null,
					status: 'fetch',
					kind: 'fetch',
					reason: errMessage || 'fetch failed',
					sticky: isStickyAttempt,
					stickyCleared,
					circuit: 'none',
				});
				// 与 route_resolution_failed 一致：把 fetch 层原文带给客户端（DNS/TLS 等，不含凭据）
				lastResponse = gatewayErrorResponse({
					status: 502,
					code: GatewayErrorCode.upstreamRequestFailed,
					message: errMessage.trim()
						? `Upstream request failed: ${errMessage.trim()}`
						: 'Upstream request failed',
				});
				lastRoute = route;
				lastUpstreamRequestId = null;
				if (!allowFetchFailover) {
					break;
				}
				continue;
			}
		}

		lastResponse = response;
		lastRoute = route;
		lastUpstreamRequestId = upstreamRequestId;

		if (isSuccessfulDispatchResponse(response)) {
			timing?.markFinalAttempt(timingAttempt);
			markProviderSuccess(route.providerId, Date.now(), route.providerModelName);
			if (stickySession) {
				if (isStickyAttempt && stickySession.bindingToken) {
					scheduleStickyTouchIfNeeded(repos, stickySession);
				} else if (stickySession.lookup !== 'invalid_circuit') {
					// invalid_circuit: keep the existing binding until the provider cools down;
					// tryBind would lose to CAS on a still-fresh row.
					scheduleStickyBind(repos, stickySession, route, {
						rebound:
							stickyAttemptCleared ||
							stickySession.lookup === 'hit' ||
							stickySession.lookup === 'invalid_target',
					});
				}
			}
			return finish({
				response,
				usagePromise,
				upstreamRequestId,
				chosenRoute: route,
				circuitEvents,
				suppressErrorAlert: false,
				meta: dispatchMeta,
			});
		}

		const imageAbort = shouldFailImmediatelyForImageAbort(dispatchMeta);
		const rawErrorPrefix = imageAbort ? '' : await readErrorBodyPrefixSafe(response, requestSignal);
		const contentType = response.headers.get('content-type');
		const normalized = imageAbort
			? null
			: normalizeUpstreamError({
					status: response.status,
					contentType,
					bodyText: rawErrorPrefix,
				});
		const configurableCode =
			!imageAbort && normalized !== null && isFailoverConfigurableErrorCode(normalized.internalCode)
				? normalized.internalCode
				: null;
		const shouldFailover = configurableCode
			? canSwitchOnErrorCode(configurableCode)
			: !imageAbort && normalized !== null && normalized.failoverAction === 'retry_key';
		const classification: UpstreamFailureClassification = normalized
			? {
					action: shouldFailover ? 'retry_key' : 'fail_immediately',
					alertOnKeySwitch: normalized.alertOnKeySwitch,
					failureKind: normalized.providerCircuitCode ?? undefined,
				}
			: { action: 'fail_immediately' };

		let circuit: FailoverCircuitNote = 'none';
		if (classification.failureKind) {
			const circuitResult = markProviderFailure(
				route.providerId,
				classification.failureKind,
				classification.failureKind === GatewayErrorCode.upstreamRateLimited
					? parseRetryAfterMs(response.headers.get('retry-after'))
					: null,
				Date.now(),
				{ providerModelName: route.providerModelName }
			);
			circuit = circuitResult.openedOrExtended ? `open:${circuitResult.cooldownMs}` : 'closed';
			if (circuitResult.openedOrExtended) {
				circuitEvents.push({
					kind: 'provider',
					providerId: route.providerId,
					providerName: route.providerName,
					keyFingerprint:
						route.providerKeyFingerprint ?? fingerprintProviderApiKey(route.providerApiKey),
					failureKind: circuitResult.failureKind,
					errorCode: circuitResult.errorCode,
					openUntil: circuitResult.openUntil,
					cooldownMs: circuitResult.cooldownMs,
					openedOrExtended: true,
				});
			}
		}

		const failureKind =
			normalized?.internalCode ?? (response.status === 524 ? 'timeout' : 'retry');
		const reason = rawErrorPrefix
			? formatHttpErrorTextForRequestLog(response.status, contentType, rawErrorPrefix)
			: `HTTP ${response.status}`;
		timing?.markAttemptFailure(timingAttempt, {
			status: response.status,
			error: reason,
			failureKind,
		});

		let stickyCleared = false;

		if (
			stickySession &&
			isStickyAttempt &&
			shouldInvalidateStickyBinding(
				{ action: normalized?.failoverAction ?? 'fail_immediately' },
				{
					imageAbort,
				}
			)
		) {
			await clearStickyBindingSync(repos, stickySession);
			stickyAttemptCleared = true;
			stickyCleared = true;
		}

		// 真实故障留在本次尝试和供应商熔断记录里，取消的请求不再切换候选。
		if (requestSignal?.aborted && !imageAbort) {
			discardErrorBody(response);
			timing?.markFinalAttempt(timingAttempt);
			return finishClientAborted(route);
		}
		if (classification.action === 'fail_immediately') {
			timing?.markFinalAttempt(timingAttempt);
			return finish({
				response,
				usagePromise: Promise.resolve(EMPTY_USAGE),
				upstreamRequestId,
				chosenRoute: route,
				circuitEvents,
				suppressErrorAlert: false,
				meta: dispatchMeta,
			});
		}

		const nextRoute = findNextActiveRoute(attemptIndex);
		const hasNextAttempt = nextRoute !== null;
		if (hasNextAttempt) {
			if (configurableCode) {
				recordFailoverSwitch(configurableCode);
			}
			timing?.markAttemptFailover(timingAttempt);
		}
		const authOrQuota = classification.alertOnKeySwitch === true;
		logFailoverDecision({
			headline: authOrQuota
				? nextRoute
					? 'provider auth or quota issue, trying next provider'
					: 'provider auth or quota issue, no remaining candidate'
				: nextRoute
					? 'provider non-OK, trying next candidate'
					: 'provider non-OK, no remaining candidate',
			candidateIndex: attemptIndex,
			candidateCount: attempts.length,
			route,
			next: nextRoute,
			status: response.status,
			kind: failureKind,
			reason,
			sticky: isStickyAttempt,
			stickyCleared,
			circuit,
		});
	}

	if (!lastResponse) {
		return finish({
			response: gatewayErrorResponse({
				status: 404,
				code: GatewayErrorCode.noRoute,
				message: NO_AVAILABLE_ROUTE_MESSAGE,
			}),
			usagePromise: Promise.resolve(EMPTY_USAGE),
			upstreamRequestId: null,
			chosenRoute: lastRoute,
			circuitEvents,
			suppressErrorAlert: false,
		});
	}

	timing?.markFinalAttempt(lastTimingAttempt);
	return finish({
		response: lastResponse,
		usagePromise: Promise.resolve(EMPTY_USAGE),
		upstreamRequestId: lastUpstreamRequestId,
		chosenRoute: lastRoute,
		circuitEvents,
		suppressErrorAlert: false,
	});
}
