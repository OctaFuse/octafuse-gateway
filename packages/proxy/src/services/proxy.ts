/**
 * 上游 HTTP 代理与故障转移：按协议分发到 openai/anthropic/gemini driver，并在流开始前按路由顺序重试。
 * 返回的 `usagePromise` 在流结束后解析 token 用量，供 `usage-tracker` 记账。
 */
import type { GatewayRepositories } from "@octafuse/core";
import type { RouteResult } from "./model-router";
import { dispatchOpenAiRoute } from "./egress/openai-driver";
import { dispatchOpenAiResponsesRoute } from "./egress/openai-responses-driver";
import type { FirstEventTimeoutOptions } from "./stream-first-event-timeout";
import type { StreamIdleClockOptions } from "./egress/stream-idle-timeout";
import type { UpstreamHeadersTimeoutOptions } from "./egress/upstream-fetch-timeout";
import { DEFAULT_STREAM_FIRST_CHUNK_TIMEOUT_MS } from "./stream-timeout-env";
import type { NormalizedImageEditRequest } from "./egress/openai-images-driver";
import type { NormalizedAudioTranscriptionRequest } from "./egress/openai-audio-driver";
import type { DashScopeAsrDispatchOptions } from "./egress/dashscope-audio-driver";
import {
	dispatchAudioSpeech,
	dispatchAudioTranscriptions,
	dispatchImageEdits,
	dispatchImageGenerations,
	dispatchDashScopeJsonPassthroughRoute,
	dispatchMiniMaxImageEditsPassthroughRoute,
	dispatchMiniMaxImageGenerationsPassthroughRoute,
	dispatchMiniMaxJsonPassthroughRoute,
	dispatchGeminiImagePassthroughRoute,
	dispatchVolcengineJsonPassthroughRoute,
	dispatchMiniMaxSpeechPassthrough,
	dispatchMultimodalPassthrough,
} from "./egress/dispatch-table";
import type {
	MiniMaxImageEditPassthroughInput,
	MiniMaxImagesDispatchOptions,
} from "./egress/minimax-images-driver";
import type {
	DashScopeJsonPassthroughOptions,
	DashScopePassthroughSurface,
} from "./egress/dashscope-json-passthrough";
import type { MiniMaxAsrPassthroughRequest } from "./egress/minimax-audio-driver";
import type {
	MiniMaxJsonPassthroughOperation,
	MiniMaxJsonPassthroughOptions,
} from "./egress/minimax-json-passthrough";
import {
	dispatchElevenLabsSttPassthrough,
	dispatchElevenLabsTtsPassthrough,
	type ElevenLabsPassthroughOptions,
	type ElevenLabsSttPassthroughRequest,
	type ElevenLabsTtsPassthroughRequest,
} from "./egress/elevenlabs-passthrough";
import type { VolcengineJsonPassthroughOptions } from "./egress/volcengine-json-passthrough";
import type {
	GeminiImageAction,
	GeminiImagePassthroughOptions,
} from "./egress/gemini-image-passthrough";
import type {
	AudioSpeechDispatchOptions,
	NormalizedAudioSpeechRequest,
} from "./egress/audio-speech-driver";
import {
	dispatchDashScopeRealtime,
	type DashScopeRealtimeDispatchOptions,
	type DashScopeRealtimeOperation,
} from "./egress/dashscope-realtime-driver";
import {
	dispatchElevenLabsRealtime,
	type ElevenLabsRealtimeDispatchOptions,
	type ElevenLabsRealtimeParams,
} from "./egress/elevenlabs-realtime-driver";
import type { RealtimeSocket } from "./egress/dashscope-realtime-socket";
import type { RealtimeUpstreamConnect } from "./egress/dashscope-realtime-session";
import { dispatchAnthropicRoute } from "./egress/anthropic-driver";
import { dispatchGeminiRoute } from "./egress/gemini-driver";
import { dispatchOpenAiEmbeddingsRoute } from "./egress/openai-embeddings-driver";
import {
	dispatchGeminiEmbedRoute,
	type GeminiEmbedAction,
} from "./egress/gemini-embed-driver";
import {
	failoverDispatch,
	type DispatchAttemptContext,
	type FailoverDispatchOptions,
	type ProxyDispatchMeta,
	type ProxyFailoverResult,
} from './failover-dispatch';
import type { GatewayCircuitAlertEvent } from './circuit-alert-types';
import type { StickyTraceSnapshot } from './provider-sticky-routing';
import type { RequestTimingAttempt, RequestTimingCollector } from './request-timing';

export type {
	FailoverDispatchOptions,
	ProxyDispatchMeta,
} from "./failover-dispatch";

/** 各协议 driver 从上游响应/stream 汇总出的用量（供 `usage-tracker` 计价）。 */
export interface UsageFromStream {
	/** 输入侧常规 token（含逻辑输入；具体口径见各 driver） */
	input_tokens: number;
	/** 按 `output_price` 计费的输出 token（Gemini：`candidatesTokenCount`+`thoughtsTokenCount`；OpenAI：completion 总量） */
	output_tokens: number;
	/** 缓存命中等按上游 usage 拆出的只读类 token */
	cache_read_tokens: number;
	cache_write_tokens: number;
	/** 推理/thinking 分列（Gemini：thoughts，为计入 `output_tokens` 的子集；OpenAI：completion 内 reasoning 子集） */
	reasoning_tokens: number;
	total_tokens: number;
	/** 上游 usage 对象 JSON 字符串快照，便于审计 */
	raw_usage: string | null;
	/** TTS 上游返回的真实计费字符数；缺失时不按输入长度补算。 */
	audio_characters?: number;
	/** 实时 ASR 上游返回的真实计费时长（秒）。 */
	audio_duration_seconds?: number;
	/** 客户端在流结束前断开（如用户取消）时置位 */
	cancelled?: boolean;
	/** 上游流在终止事件前失败；用于把已返回 2xx headers 的半截流记为失败。 */
	stream_error?: string;
	/**
	 * 上游响应 body 里的「生成结果」id（OpenAI `chatcmpl-*` / Anthropic `msg_*` / Gemini `responseId`）。
	 * 与 header 侧 `upstreamRequestId` 语义不同：这是应用层 message id，穿透聚合商/CDN，随 usage 一起解析。
	 */
	upstreamMessageId?: string | null;
	/** Gemini 等上游 body 内非标准的 request id 字段（`requestId` / `request_id`），与 message id 区分 */
	upstreamBodyRequestId?: string | null;
}

export interface ProxyResult {
	response: Response;
	usagePromise: Promise<UsageFromStream>;
	/** 上游响应头中的 provider 追踪 id（如 x-request-id） */
	upstreamRequestId: string | null;
	/** 实际选用或最后尝试的路由（用于日志）；若全部失败则为最后一次尝试 */
	chosenRoute: RouteResult;
	/** 本次请求触发的熔断事件（provider / user+model） */
	circuitEvents: GatewayCircuitAlertEvent[];
	/** 因已有熔断短路、无需重复 webhook 告警 */
	suppressErrorAlert: boolean;
	/** Images 等协议透传已解析字段，避免 route 侧重复 parse */
	meta?: ProxyDispatchMeta;
	/** Sticky routing observation for `route_trace` */
	stickyTrace?: (() => Promise<StickyTraceSnapshot>) | undefined;
	/** Background bind/touch mutations (schedule via waitUntil) */
	stickyMutationPromise?: Promise<unknown> | null;
	/** 三期 P3-4：两段式视觉路由的分阶段明细（写入 route_trace.two_stage）。流式下为延迟解析的 Promise，由后台消费。 */
	twoStageTrace?: TwoStageTrace | null | Promise<TwoStageTrace>;
}

/** 两段式视觉路由分阶段明细（route_trace.two_stage）。 */
export type TwoStageTrace = {
	/** 视觉阶段：provider id 与上游模型名 */
	vision: {
		provider_id: string;
		provider_model_name: string;
	};
	/** 视觉阶段 token（独立于合并后的总 usage） */
	vision_usage: Pick<UsageFromStream, 'input_tokens' | 'output_tokens' | 'total_tokens'>;
	/** 文本阶段：provider id 与上游模型名 */
	text: {
		provider_id: string;
		provider_model_name: string;
	};
	/** 文本阶段 token */
	text_usage: Pick<UsageFromStream, 'input_tokens' | 'output_tokens' | 'total_tokens'>;
};

/** 无用量或解析失败时的零值占位（避免 undefined 传播）。 */
export const EMPTY_USAGE: UsageFromStream = {
	input_tokens: 0,
	output_tokens: 0,
	cache_read_tokens: 0,
	cache_write_tokens: 0,
	reasoning_tokens: 0,
	total_tokens: 0,
	raw_usage: null,
};

export function textStreamDispatchOptions(
	options?: FailoverDispatchOptions,
	context?: DispatchAttemptContext
): FirstEventTimeoutOptions & StreamIdleClockOptions & UpstreamHeadersTimeoutOptions {
	const lastCandidate = context?.canFailover === false;
	const headersTimeoutMs = options?.headersTimeoutMs;
	const firstChunkTimeoutMs =
		options?.firstChunkTimeoutMs ?? DEFAULT_STREAM_FIRST_CHUNK_TIMEOUT_MS;
	return {
		// 还有备用候选时，用首包等待上限预读首个真 SSE 事件（超时 524 切换并重新计时）；cancel 即使无备用也要等首事件，才能在发送 200 前处理取消。
		firstEventTimeoutMs:
			lastCandidate && options?.clientAbortPolicy?.before_first_event !== 'cancel' ? 0 : firstChunkTimeoutMs,
		drainTimeoutMs: options?.clientAbortPolicy?.drain_timeout_ms,
		firstChunkTimeoutMs: options?.firstChunkTimeoutMs,
		idleTimeoutMs: options?.idleTimeoutMs,
		// 客户端在上游应答前主动断开：`cancel` 取消上游，默认 `drain` 让上游跑完以取 usage 记账。
		cancelOnClientAbort: options?.clientAbortPolicy?.before_first_event === 'cancel',
		// 部分上游出首个 token 才回响应头；最后一个候选至少等满首包预算，只防挂死连接。
		headersTimeoutMs:
			lastCandidate && headersTimeoutMs != null
				? Math.max(headersTimeoutMs, firstChunkTimeoutMs)
				: headersTimeoutMs,
	};
}

export type AudioTranscriptionProxyOptions = FailoverDispatchOptions & {
	dashScope?: DashScopeAsrDispatchOptions;
};

export type AudioSpeechProxyOptions = FailoverDispatchOptions &
	AudioSpeechDispatchOptions;
export type DashScopeRealtimeProxyOptions = FailoverDispatchOptions &
	DashScopeRealtimeDispatchOptions;
export type ElevenLabsRealtimeProxyOptions = FailoverDispatchOptions &
	ElevenLabsRealtimeDispatchOptions;

/**
 * 代理 OpenAI Chat Completions：外层 provider 优先级 + 层内 route strategy failover。
 */
export async function proxyChatCompletions(
	repos: GatewayRepositories,
	routes: RouteResult[],
	body: Record<string, unknown>,
	requestSignal?: AbortSignal,
	options?: FailoverDispatchOptions
): Promise<ProxyResult> {
	const result = await failoverDispatch(
		repos,
		routes,
		"openai",
		(
			route,
			signal,
			timing?: RequestTimingCollector | null,
			attempt?: RequestTimingAttempt,
			context?: DispatchAttemptContext
		) =>
			dispatchOpenAiRoute(route, body, signal, timing, attempt, textStreamDispatchOptions(options, context)),
		requestSignal,
		options
	);
	return result;
}

/**
 * 代理 OpenAI Responses API。
 */
export async function proxyResponses(
	repos: GatewayRepositories,
	routes: RouteResult[],
	body: Record<string, unknown>,
	requestSignal?: AbortSignal,
	options?: FailoverDispatchOptions
): Promise<ProxyResult> {
	return failoverDispatch(
		repos,
		routes,
		"openai",
		(
			route,
			signal,
			timing?: RequestTimingCollector | null,
			attempt?: RequestTimingAttempt,
			context?: DispatchAttemptContext
		) =>
			dispatchOpenAiResponsesRoute(route, body, signal, timing, attempt, textStreamDispatchOptions(options, context)),
		requestSignal,
		options
	);
}

/**
 * 代理 Anthropic Messages API。
 */
export async function proxyAnthropicMessages(
	repos: GatewayRepositories,
	routes: RouteResult[],
	body: Record<string, unknown>,
	requestSignal?: AbortSignal,
	options?: FailoverDispatchOptions
): Promise<ProxyResult> {
	return failoverDispatch(
		repos,
		routes,
		"anthropic",
		(
			route,
			signal,
			timing?: RequestTimingCollector | null,
			attempt?: RequestTimingAttempt,
			context?: DispatchAttemptContext
		) =>
			dispatchAnthropicRoute(route, body, signal, timing, attempt, textStreamDispatchOptions(options, context)),
		requestSignal,
		options
	);
}

/**
 * 代理 OpenAI Images Generations。
 */
export async function proxyImageGenerations(
	repos: GatewayRepositories,
	routes: RouteResult[],
	body: Record<string, unknown>,
	requestSignal?: AbortSignal,
	options?: FailoverDispatchOptions
): Promise<ProxyResult> {
	const dispatchOptions =
		options?.upstreamTimeoutMs != null ? { timeoutMs: options.upstreamTimeoutMs } : undefined;
	return failoverDispatch(
		repos,
		routes,
		["openai", "dashscope", "minimax", "volcengine", "gemini"],
		(
			route,
			signal,
			timing?: RequestTimingCollector | null,
			attempt?: RequestTimingAttempt
		) => dispatchImageGenerations(route, body, signal, timing, attempt, dispatchOptions),
		requestSignal,
		options
	);
}

/**
 * 代理 OpenAI Images Edits（multipart；每次 attempt 重建 FormData）。
 */
export async function proxyImageEdits(
	repos: GatewayRepositories,
	routes: RouteResult[],
	edit: NormalizedImageEditRequest,
	requestSignal?: AbortSignal,
	options?: FailoverDispatchOptions
): Promise<ProxyResult> {
	const dispatchOptions =
		options?.upstreamTimeoutMs != null ? { timeoutMs: options.upstreamTimeoutMs } : undefined;
	return failoverDispatch(
		repos,
		routes,
		["openai", "minimax"],
		(
			route,
			signal,
			timing?: RequestTimingCollector | null,
			attempt?: RequestTimingAttempt
		) => dispatchImageEdits(route, edit, signal, timing, attempt, dispatchOptions),
		requestSignal,
		options
	);
}

/**
 * 代理 OpenAI Audio Transcriptions（multipart；每次 attempt 重建 FormData）。
 */
export async function proxyAudioTranscriptions(
	repos: GatewayRepositories,
	routes: RouteResult[],
	req: NormalizedAudioTranscriptionRequest,
	requestSignal?: AbortSignal,
	options?: AudioTranscriptionProxyOptions
): Promise<ProxyResult> {
	const asrTimeoutMs = options?.dashScope?.timeoutMs ?? options?.upstreamTimeoutMs;
	const asrOptions =
		options?.dashScope || asrTimeoutMs != null
			? { ...options?.dashScope, ...(asrTimeoutMs != null ? { timeoutMs: asrTimeoutMs } : {}) }
			: undefined;
	return failoverDispatch(
		repos,
		routes,
		["openai", "dashscope", "minimax", "elevenlabs"],
		(
			route,
			signal,
			timing?: RequestTimingCollector | null,
			attempt?: RequestTimingAttempt
		) =>
			dispatchAudioTranscriptions(
				route,
				req,
				signal,
				timing,
				attempt,
				asrOptions
			),
		requestSignal,
		options
	);
}

/** 代理 OpenAI Audio Speech，并按显式 adapter 转到 DashScope 或 MiniMax 官方语音合成。 */
export async function proxyAudioSpeech(
	repos: GatewayRepositories,
	routes: RouteResult[],
	request: NormalizedAudioSpeechRequest,
	requestSignal?: AbortSignal,
	options?: AudioSpeechProxyOptions
): Promise<ProxyResult> {
	const timeoutMs = options?.timeoutMs ?? options?.upstreamTimeoutMs;
	const speechOptions =
		options || timeoutMs != null
			? { ...options, ...(timeoutMs != null ? { timeoutMs } : {}) }
			: undefined;
	return failoverDispatch(
		repos,
		routes,
		["openai", "dashscope", "minimax", "elevenlabs"],
		(
			route,
			signal,
			timing?: RequestTimingCollector | null,
			attempt?: RequestTimingAttempt
		) =>
			dispatchAudioSpeech(route, request, signal, timing, attempt, speechOptions),
		requestSignal,
		options
	);
}

/** 代理 DashScope 同步多模态 ASR HTTP 透传（原生 JSON，不转 OpenAI transcriptions）。 */
export async function proxyDashScopeMultimodalPassthrough(
	repos: GatewayRepositories,
	routes: RouteResult[],
	body: Record<string, unknown>,
	requestSignal?: AbortSignal,
	options?: AudioTranscriptionProxyOptions
): Promise<ProxyResult> {
	const timeoutMs = options?.dashScope?.timeoutMs ?? options?.upstreamTimeoutMs;
	const dashScopeOptions =
		options?.dashScope || timeoutMs != null
			? { ...options?.dashScope, ...(timeoutMs != null ? { timeoutMs } : {}) }
			: undefined;
	return failoverDispatch(
		repos,
		routes,
		"dashscope",
		(
			route,
			signal,
			timing?: RequestTimingCollector | null,
			attempt?: RequestTimingAttempt
		) =>
			dispatchMultimodalPassthrough(
				route,
				body,
				signal,
				timing,
				attempt,
				dashScopeOptions
			),
		requestSignal,
		options
	);
}

/** 代理 DashScope 原生 JSON / SSE 透传（语音合成、生图、异步转写）。 */
export async function proxyDashScopeJsonPassthrough(
	repos: GatewayRepositories,
	routes: RouteResult[],
	surface: DashScopePassthroughSurface,
	body: Record<string, unknown> | null,
	requestSignal?: AbortSignal,
	options?: AudioTranscriptionProxyOptions & { dashScopeJson?: DashScopeJsonPassthroughOptions }
): Promise<ProxyResult> {
	const timeoutMs = options?.dashScopeJson?.timeoutMs ?? options?.upstreamTimeoutMs;
	const dashScopeJsonOptions =
		options?.dashScopeJson || timeoutMs != null
			? { ...options?.dashScopeJson, ...(timeoutMs != null ? { timeoutMs } : {}) }
			: undefined;
	return failoverDispatch(
		repos,
		routes,
		"dashscope",
		(
			route,
			signal,
			timing?: RequestTimingCollector | null,
			attempt?: RequestTimingAttempt
		) =>
			dispatchDashScopeJsonPassthroughRoute(
				route,
				surface,
				body,
				signal,
				timing,
				attempt,
				dashScopeJsonOptions
			),
		requestSignal,
		options
	);
}

/** 代理 Gemini 原生图片模型（generateContent / streamGenerateContent）。 */
export async function proxyGeminiImagePassthrough(
	repos: GatewayRepositories,
	routes: RouteResult[],
	action: GeminiImageAction,
	body: Record<string, unknown>,
	search: string,
	requestSignal?: AbortSignal,
	options?: FailoverDispatchOptions & { geminiImage?: GeminiImagePassthroughOptions }
): Promise<ProxyResult> {
	const timeoutMs = options?.geminiImage?.timeoutMs ?? options?.upstreamTimeoutMs;
	const geminiImageOptions =
		options?.geminiImage || timeoutMs != null
			? { ...options?.geminiImage, ...(timeoutMs != null ? { timeoutMs } : {}) }
			: undefined;
	return failoverDispatch(
		repos,
		routes,
		"gemini",
		(
			route,
			signal,
			timing?: RequestTimingCollector | null,
			attempt?: RequestTimingAttempt
		) =>
			dispatchGeminiImagePassthroughRoute(
				route,
				action,
				body,
				search,
				signal,
				timing,
				attempt,
				geminiImageOptions
			),
		requestSignal,
		options
	);
}

/** 代理火山方舟 / BytePlus Seedream 生图透传（JSON 或 SSE）。 */
export async function proxyVolcengineJsonPassthrough(
	repos: GatewayRepositories,
	routes: RouteResult[],
	body: Record<string, unknown>,
	requestSignal?: AbortSignal,
	options?: AudioTranscriptionProxyOptions & { volcengineJson?: VolcengineJsonPassthroughOptions }
): Promise<ProxyResult> {
	const timeoutMs = options?.volcengineJson?.timeoutMs ?? options?.upstreamTimeoutMs;
	const volcengineOptions =
		options?.volcengineJson || timeoutMs != null
			? { ...options?.volcengineJson, ...(timeoutMs != null ? { timeoutMs } : {}) }
			: undefined;
	return failoverDispatch(
		repos,
		routes,
		"volcengine",
		(
			route,
			signal,
			timing?: RequestTimingCollector | null,
			attempt?: RequestTimingAttempt
		) =>
			dispatchVolcengineJsonPassthroughRoute(
				route,
				body,
				signal,
				timing,
				attempt,
				volcengineOptions
			),
		requestSignal,
		options
	);
}

/** 代理 MiniMax 原生 JSON / SSE 透传（语音合成、生图）。 */
export async function proxyMiniMaxJsonPassthrough(
	repos: GatewayRepositories,
	routes: RouteResult[],
	operation: MiniMaxJsonPassthroughOperation,
	body: Record<string, unknown>,
	requestSignal?: AbortSignal,
	options?: AudioTranscriptionProxyOptions & { miniMaxJson?: MiniMaxJsonPassthroughOptions }
): Promise<ProxyResult> {
	const timeoutMs = options?.miniMaxJson?.timeoutMs ?? options?.upstreamTimeoutMs;
	const miniMaxJsonOptions =
		options?.miniMaxJson || timeoutMs != null
			? { ...options?.miniMaxJson, ...(timeoutMs != null ? { timeoutMs } : {}) }
			: undefined;
	return failoverDispatch(
		repos,
		routes,
		"minimax",
		(
			route,
			signal,
			timing?: RequestTimingCollector | null,
			attempt?: RequestTimingAttempt
		) =>
			dispatchMiniMaxJsonPassthroughRoute(
				route,
				operation,
				body,
				signal,
				timing,
				attempt,
				miniMaxJsonOptions
			),
		requestSignal,
		options
	);
}

/** 代理 MiniMax 原生文生图透传（`/minimax/v1/images/generations`，JSON 或 SSE）。 */
export async function proxyMiniMaxImageGenerationsPassthrough(
	repos: GatewayRepositories,
	routes: RouteResult[],
	body: Record<string, unknown>,
	requestSignal?: AbortSignal,
	options?: AudioTranscriptionProxyOptions & { miniMaxImages?: MiniMaxImagesDispatchOptions }
): Promise<ProxyResult> {
	const timeoutMs = options?.miniMaxImages?.timeoutMs ?? options?.upstreamTimeoutMs;
	const miniMaxImagesOptions =
		options?.miniMaxImages || timeoutMs != null
			? { ...options?.miniMaxImages, ...(timeoutMs != null ? { timeoutMs } : {}) }
			: undefined;
	return failoverDispatch(
		repos,
		routes,
		"minimax",
		(
			route,
			signal,
			timing?: RequestTimingCollector | null,
			attempt?: RequestTimingAttempt
		) =>
			dispatchMiniMaxImageGenerationsPassthroughRoute(
				route,
				body,
				signal,
				timing,
				attempt,
				miniMaxImagesOptions
			),
		requestSignal,
		options
	);
}

/** 代理 MiniMax 原生图像编辑透传（`/minimax/v1/images/edits`，JSON / multipart 与 JSON / SSE）。 */
export async function proxyMiniMaxImageEditsPassthrough(
	repos: GatewayRepositories,
	routes: RouteResult[],
	input: MiniMaxImageEditPassthroughInput,
	requestSignal?: AbortSignal,
	options?: AudioTranscriptionProxyOptions & { miniMaxImages?: MiniMaxImagesDispatchOptions }
): Promise<ProxyResult> {
	const timeoutMs = options?.miniMaxImages?.timeoutMs ?? options?.upstreamTimeoutMs;
	const miniMaxImagesOptions =
		options?.miniMaxImages || timeoutMs != null
			? { ...options?.miniMaxImages, ...(timeoutMs != null ? { timeoutMs } : {}) }
			: undefined;
	return failoverDispatch(
		repos,
		routes,
		"minimax",
		(
			route,
			signal,
			timing?: RequestTimingCollector | null,
			attempt?: RequestTimingAttempt
		) =>
			dispatchMiniMaxImageEditsPassthroughRoute(
				route,
				input,
				signal,
				timing,
				attempt,
				miniMaxImagesOptions
			),
		requestSignal,
		options
	);
}

/** 代理 MiniMax 原生 ASR 透传（multipart，不转 OpenAI transcriptions）。 */
export async function proxyMiniMaxAsrPassthrough(
	repos: GatewayRepositories,
	routes: RouteResult[],
	request: MiniMaxAsrPassthroughRequest,
	requestSignal?: AbortSignal,
	options?: AudioTranscriptionProxyOptions
): Promise<ProxyResult> {
	const dispatchOptions =
		options?.upstreamTimeoutMs != null ? { timeoutMs: options.upstreamTimeoutMs } : undefined;
	return failoverDispatch(
		repos,
		routes,
		"minimax",
		(
			route,
			signal,
			timing?: RequestTimingCollector | null,
			attempt?: RequestTimingAttempt
		) =>
			dispatchMiniMaxSpeechPassthrough(route, request, signal, timing, attempt, dispatchOptions),
		requestSignal,
		options
	);
}

/** 代理 ElevenLabs 原生文本转语音透传（四种变体共用 `audio.speech`）。 */
export async function proxyElevenLabsTtsPassthrough(
	repos: GatewayRepositories,
	routes: RouteResult[],
	request: ElevenLabsTtsPassthroughRequest,
	requestSignal?: AbortSignal,
	options?: AudioTranscriptionProxyOptions & { elevenLabs?: ElevenLabsPassthroughOptions }
): Promise<ProxyResult> {
	const timeoutMs = options?.elevenLabs?.timeoutMs ?? options?.upstreamTimeoutMs;
	const elevenLabsOptions =
		options?.elevenLabs || timeoutMs != null
			? { ...options?.elevenLabs, ...(timeoutMs != null ? { timeoutMs } : {}) }
			: undefined;
	return failoverDispatch(
		repos,
		routes,
		"elevenlabs",
		(
			route,
			signal,
			timing?: RequestTimingCollector | null,
			attempt?: RequestTimingAttempt
		) =>
			dispatchElevenLabsTtsPassthrough(route, request, signal, timing, attempt, elevenLabsOptions),
		requestSignal,
		options
	);
}

/** 代理 ElevenLabs 原生语音转文字透传（multipart，不转 OpenAI transcriptions）。 */
export async function proxyElevenLabsSttPassthrough(
	repos: GatewayRepositories,
	routes: RouteResult[],
	request: ElevenLabsSttPassthroughRequest,
	requestSignal?: AbortSignal,
	options?: AudioTranscriptionProxyOptions & { elevenLabs?: ElevenLabsPassthroughOptions }
): Promise<ProxyResult> {
	const timeoutMs = options?.elevenLabs?.timeoutMs ?? options?.upstreamTimeoutMs;
	const elevenLabsOptions =
		options?.elevenLabs || timeoutMs != null
			? { ...options?.elevenLabs, ...(timeoutMs != null ? { timeoutMs } : {}) }
			: undefined;
	return failoverDispatch(
		repos,
		routes,
		"elevenlabs",
		(
			route,
			signal,
			timing?: RequestTimingCollector | null,
			attempt?: RequestTimingAttempt
		) =>
			dispatchElevenLabsSttPassthrough(route, request, signal, timing, attempt, elevenLabsOptions),
		requestSignal,
		options
	);
}

/** 代理 DashScope 原生实时音频 WebSocket，建连失败时按普通路由规则切换供应商。 */
export async function proxyDashScopeRealtime(
	repos: GatewayRepositories,
	routes: RouteResult[],
	operation: DashScopeRealtimeOperation,
	requestSignal?: AbortSignal,
	options?: DashScopeRealtimeProxyOptions
): Promise<ProxyResult> {
	return failoverDispatch(
		repos,
		routes,
		"dashscope",
		(
			route,
			signal,
			timing?: RequestTimingCollector | null,
			attempt?: RequestTimingAttempt
		) =>
			dispatchDashScopeRealtime(
				route,
				operation,
				signal,
				timing,
				attempt,
				options
			),
		requestSignal,
		options
	);
}

/** 代理 ElevenLabs 原生实时 WebSocket（TTS stream-input / 实时转写），建连失败时按普通路由规则切换供应商。 */
export async function proxyElevenLabsRealtime(
	repos: GatewayRepositories,
	routes: RouteResult[],
	params: ElevenLabsRealtimeParams,
	requestSignal?: AbortSignal,
	options?: ElevenLabsRealtimeProxyOptions
): Promise<ProxyResult> {
	return failoverDispatch(
		repos,
		routes,
		"elevenlabs",
		(
			route,
			signal,
			timing?: RequestTimingCollector | null,
			attempt?: RequestTimingAttempt
		) => dispatchElevenLabsRealtime(route, params, signal, timing, attempt, options),
		requestSignal,
		options
	);
}

/**
 * 延迟连接版本（DashScope inference 新入口）：下游已升级，这里只负责选路由并连上游（含 failover）。
 * 成功时返回已连上的上游 socket，由调用方交给会话桥接；桥接结束后用 `finishUsage` 回填用量。
 */
export async function proxyDashScopeRealtimeDeferred(
	repos: GatewayRepositories,
	routes: RouteResult[],
	operation: DashScopeRealtimeOperation,
	connectUpstream: RealtimeUpstreamConnect,
	requestSignal?: AbortSignal,
	options?: FailoverDispatchOptions
): Promise<{
	result: ProxyFailoverResult;
	upstream: RealtimeSocket | null;
	finishUsage: (usage: UsageFromStream) => void;
}> {
	const opened: { socket: RealtimeSocket | null } = { socket: null };
	let finishUsage: (usage: UsageFromStream) => void = () => undefined;
	const usagePromise = new Promise<UsageFromStream>((resolve) => {
		finishUsage = resolve;
	});
	const result = await failoverDispatch(
		repos,
		routes,
		"dashscope",
		async (
			route,
			signal,
			timing?: RequestTimingCollector | null,
			attempt?: RequestTimingAttempt
		) => {
			const connected = await connectUpstream(route, operation, signal, timing, attempt);
			if ("response" in connected) {
				return {
					response: connected.response,
					usagePromise: Promise.resolve(EMPTY_USAGE),
					upstreamRequestId: connected.requestId,
				};
			}
			opened.socket = connected.socket;
			// 下游已经升级，这里用 200 仅表示“上游已连上”，供 failover 判定成功。
			return {
				response: new Response(null, { status: 200 }),
				usagePromise,
				upstreamRequestId: connected.requestId,
			};
		},
		requestSignal,
		options
	);
	return { result, upstream: opened.socket, finishUsage };
}

/**
 * 代理 Gemini `generateContent` / `streamGenerateContent`。
 */
export async function proxyGeminiContent(
	repos: GatewayRepositories,
	routes: RouteResult[],
	action: "generateContent" | "streamGenerateContent",
	body: Record<string, unknown>,
	search: string,
	requestSignal?: AbortSignal,
	options?: FailoverDispatchOptions
): Promise<ProxyResult> {
	return failoverDispatch(
		repos,
		routes,
		"gemini",
		(
			route,
			signal,
			timing?: RequestTimingCollector | null,
			attempt?: RequestTimingAttempt,
			context?: DispatchAttemptContext
		) =>
			dispatchGeminiRoute(route, body, action, search, signal, timing, attempt, textStreamDispatchOptions(options, context)),
		requestSignal,
		options
	);
}

/** 代理 OpenAI Embeddings（`POST /v1/embeddings`），上游为 OpenAI 兼容 `/embeddings`。 */
export async function proxyEmbeddings(
	repos: GatewayRepositories,
	routes: RouteResult[],
	body: Record<string, unknown>,
	requestSignal?: AbortSignal,
	options?: FailoverDispatchOptions
): Promise<ProxyResult> {
	const dispatchOptions =
		options?.upstreamTimeoutMs != null ? { timeoutMs: options.upstreamTimeoutMs } : undefined;
	return failoverDispatch(
		repos,
		routes,
		"openai",
		(
			route,
			signal,
			timing?: RequestTimingCollector | null,
			attempt?: RequestTimingAttempt
		) => dispatchOpenAiEmbeddingsRoute(route, body, signal, timing, attempt, dispatchOptions),
		requestSignal,
		options
	);
}

/** 代理 Gemini 原生 `embedContent` / `batchEmbedContents`。 */
export async function proxyGeminiEmbeddings(
	repos: GatewayRepositories,
	routes: RouteResult[],
	action: GeminiEmbedAction,
	body: Record<string, unknown>,
	search: string,
	requestSignal?: AbortSignal,
	options?: FailoverDispatchOptions
): Promise<ProxyResult> {
	const dispatchOptions =
		options?.upstreamTimeoutMs != null ? { timeoutMs: options.upstreamTimeoutMs } : undefined;
	return failoverDispatch(
		repos,
		routes,
		"gemini",
		(
			route,
			signal,
			timing?: RequestTimingCollector | null,
			attempt?: RequestTimingAttempt
		) => dispatchGeminiEmbedRoute(route, body, action, search, signal, timing, attempt, dispatchOptions),
		requestSignal,
		options
	);
}
