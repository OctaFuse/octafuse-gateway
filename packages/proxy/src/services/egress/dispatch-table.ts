/**
 * Adapter ID → driver 实现表。
 * Registry 声明能力，本表声明运行时实现；一致性由 dispatch-table.test.ts 焊死。
 */
import { listConversionAdapters, type RouteAdapter } from '@octafuse/core/adapters/registry';
import type { RouteResult } from '../model-router';
import type { ProxyDispatchResult } from '../failover-dispatch';
import type { RequestTimingAttempt, RequestTimingCollector } from '../request-timing';
import {
	dispatchDashScopeAsyncAsr,
	dispatchDashScopeMultimodalPassthrough,
	dispatchDashScopeSyncAsr,
	type DashScopeAsrDispatchOptions,
} from './dashscope-audio-driver';
import {
	dispatchDashScopeJsonPassthrough,
	type DashScopeJsonPassthroughOptions,
	type DashScopePassthroughSurface,
} from './dashscope-json-passthrough';
import {
	dispatchMiniMaxAsrPassthrough,
	dispatchMiniMaxAudioTranscriptions,
	type MiniMaxAsrPassthroughRequest,
} from './minimax-audio-driver';
import {
	dispatchMiniMaxJsonPassthrough,
	type MiniMaxJsonPassthroughOperation,
	type MiniMaxJsonPassthroughOptions,
} from './minimax-json-passthrough';
import {
	dispatchMiniMaxImageEditOpenAi,
	dispatchMiniMaxImageEditsPassthrough,
	dispatchMiniMaxImageGenerationOpenAi,
	dispatchMiniMaxImageGenerationsPassthrough,
	type MiniMaxImageEditPassthroughInput,
	type MiniMaxImagesDispatchOptions,
} from './minimax-images-driver';
import {
	dispatchVolcengineJsonPassthrough,
	type VolcengineJsonPassthroughOptions,
} from './volcengine-json-passthrough';
import {
	dispatchGeminiImagePassthrough,
	type GeminiImageAction,
	type GeminiImagePassthroughOptions,
} from './gemini-image-passthrough';
import {
	dispatchOpenAiAudioTranscriptions,
	type NormalizedAudioTranscriptionRequest,
} from './openai-audio-driver';
import {
	dispatchDashScopeMiniMaxTts,
	dispatchDashScopeQwenTts,
	dispatchDashScopeQwenAudioSpeech,
	dispatchDashScopeSpeechSynthesizer,
	dispatchOpenAiAudioSpeech,
	type AudioSpeechDispatchOptions,
	type NormalizedAudioSpeechRequest,
} from './audio-speech-driver';
import { dispatchDashScopeImageGenerations } from './dashscope-images-driver';
import { dispatchGeminiOpenAiImage } from './gemini-openai-image-driver';
import { dispatchMiniMaxOpenAiImage, dispatchMiniMaxOpenAiSpeech } from './minimax-openai-driver';
import {
	dispatchElevenLabsAudioTranscriptions,
	dispatchElevenLabsOpenAiSpeech,
} from './elevenlabs-openai-driver';
import { dispatchOpenAiImageEdits, dispatchOpenAiImageGenerations, type NormalizedImageEditRequest } from './openai-images-driver';
import { dispatchVolcengineOpenAiImage } from './volcengine-openai-driver';

type Timing = {
	signal?: AbortSignal;
	timing?: RequestTimingCollector | null;
	attempt?: RequestTimingAttempt;
};

const AUDIO_TRANSCRIPTION_ADAPTERS = [
	'dashscope-asr-qwen-file',
	'dashscope-asr-qwen-audio-file',
	'dashscope-asr-fun-file',
	'dashscope-asr-qwen-file-async',
	'dashscope-asr-qwen-audio-file-async',
	'dashscope-asr-fun-async',
	'dashscope-asr-paraformer-async',
	'minimax-asr-file',
	'elevenlabs-asr-file',
] as const satisfies readonly RouteAdapter[];

const AUDIO_SPEECH_ADAPTERS = [
	'dashscope-tts-speech',
	'dashscope-tts-qwen-audio',
	'dashscope-tts-qwen',
	'dashscope-tts-minimax',
	'minimax-tts',
	'elevenlabs-tts',
] as const satisfies readonly RouteAdapter[];

const IMAGE_GENERATION_ADAPTERS = [
	'dashscope-image-qwen',
	'dashscope-image-wan',
	'minimax-image',
	'volcengine-image',
	'gemini-image',
	'xai-image',
	'minimax-image-generation',
] as const satisfies readonly RouteAdapter[];

const IMAGE_EDIT_ADAPTERS = [
	'xai-image-edit',
	'minimax-image-edit',
] as const satisfies readonly RouteAdapter[];

export const IMPLEMENTED_CONVERSION_ADAPTERS: readonly RouteAdapter[] = [
	...AUDIO_TRANSCRIPTION_ADAPTERS,
	...AUDIO_SPEECH_ADAPTERS,
	...IMAGE_GENERATION_ADAPTERS,
	...IMAGE_EDIT_ADAPTERS,
];

export function implementedConversionAdapterIds(): readonly string[] {
	return IMPLEMENTED_CONVERSION_ADAPTERS;
}

export function registryConversionAdapterIds(): readonly string[] {
	return listConversionAdapters().map((adapter) => adapter.id);
}

export function dispatchAudioTranscriptions(
	route: RouteResult,
	req: NormalizedAudioTranscriptionRequest,
	signal?: AbortSignal,
	timing?: RequestTimingCollector | null,
	attempt?: RequestTimingAttempt,
	options?: DashScopeAsrDispatchOptions
): Promise<ProxyDispatchResult> {
	const ctx: Timing = { signal, timing, attempt };
	const timeoutOptions = options?.timeoutMs != null ? { timeoutMs: options.timeoutMs } : undefined;
	if (route.adapter === 'passthrough' && route.upstreamProtocol === 'openai') {
		return dispatchOpenAiAudioTranscriptions(route, req, ctx.signal, ctx.timing, ctx.attempt, timeoutOptions);
	}
	if (
		route.adapter === 'dashscope-asr-qwen-file' ||
		route.adapter === 'dashscope-asr-qwen-audio-file' ||
		route.adapter === 'dashscope-asr-fun-file'
	) {
		return dispatchDashScopeSyncAsr(route, req, ctx.signal, ctx.timing, ctx.attempt, options);
	}
	if (
		route.adapter === 'dashscope-asr-qwen-file-async' ||
		route.adapter === 'dashscope-asr-qwen-audio-file-async' ||
		route.adapter === 'dashscope-asr-fun-async' ||
		route.adapter === 'dashscope-asr-paraformer-async'
	) {
		return dispatchDashScopeAsyncAsr(route, req, ctx.signal, ctx.timing, ctx.attempt, options);
	}
	if (route.adapter === 'minimax-asr-file') {
		return dispatchMiniMaxAudioTranscriptions(route, req, ctx.signal, ctx.timing, ctx.attempt, timeoutOptions);
	}
	if (route.adapter === 'elevenlabs-asr-file') {
		return dispatchElevenLabsAudioTranscriptions(route, req, ctx.signal, ctx.timing, ctx.attempt, timeoutOptions);
	}
	throw new Error(`Unsupported audio transcription adapter: ${route.adapter}`);
}

const SPEECH_DISPATCH = {
	'dashscope-tts-speech': dispatchDashScopeSpeechSynthesizer,
	'dashscope-tts-qwen-audio': dispatchDashScopeQwenAudioSpeech,
	'dashscope-tts-qwen': dispatchDashScopeQwenTts,
	'dashscope-tts-minimax': dispatchDashScopeMiniMaxTts,
	'minimax-tts': dispatchMiniMaxOpenAiSpeech,
	'elevenlabs-tts': dispatchElevenLabsOpenAiSpeech,
} as const;

export function dispatchAudioSpeech(
	route: RouteResult,
	request: NormalizedAudioSpeechRequest,
	signal?: AbortSignal,
	timing?: RequestTimingCollector | null,
	attempt?: RequestTimingAttempt,
	options?: AudioSpeechDispatchOptions
): Promise<ProxyDispatchResult> {
	if (route.adapter === 'passthrough' && route.upstreamProtocol === 'openai') {
		return dispatchOpenAiAudioSpeech(route, request, signal, timing, attempt, options);
	}
	const dispatch = SPEECH_DISPATCH[route.adapter as keyof typeof SPEECH_DISPATCH];
	if (!dispatch) {
		throw new Error(`Unsupported audio speech adapter: ${route.adapter}`);
	}
	return dispatch(route, request, signal, timing, attempt, options);
}

export function dispatchImageGenerations(
	route: RouteResult,
	body: Record<string, unknown>,
	signal?: AbortSignal,
	timing?: RequestTimingCollector | null,
	attempt?: RequestTimingAttempt,
	options?: { timeoutMs?: number }
): Promise<ProxyDispatchResult> {
	const timeoutOptions = options?.timeoutMs != null ? { timeoutMs: options.timeoutMs } : undefined;
	if (
		(route.adapter === 'passthrough' || route.adapter === 'xai-image') &&
		route.upstreamProtocol === 'openai'
	) {
		return dispatchOpenAiImageGenerations(route, body, signal, timing, attempt, timeoutOptions);
	}
	if (route.adapter === 'minimax-image-generation') {
		return dispatchMiniMaxImageGenerationOpenAi(route, body, signal, timing, attempt, timeoutOptions);
	}
	if (route.adapter === 'dashscope-image-qwen' || route.adapter === 'dashscope-image-wan') {
		return dispatchDashScopeImageGenerations(route, body, signal, timing, attempt, timeoutOptions);
	}
	if (route.adapter === 'minimax-image') {
		return dispatchMiniMaxOpenAiImage(route, body, signal, timing, attempt, timeoutOptions);
	}
	if (route.adapter === 'volcengine-image') {
		return dispatchVolcengineOpenAiImage(route, body, signal, timing, attempt, timeoutOptions);
	}
	if (route.adapter === 'gemini-image') {
		return dispatchGeminiOpenAiImage(route, body, signal, timing, attempt, timeoutOptions);
	}
	throw new Error(`Unsupported image generation adapter: ${route.adapter}`);
}

export function dispatchImageEdits(
	route: RouteResult,
	edit: NormalizedImageEditRequest,
	signal?: AbortSignal,
	timing?: RequestTimingCollector | null,
	attempt?: RequestTimingAttempt,
	options?: { timeoutMs?: number }
): Promise<ProxyDispatchResult> {
	const timeoutOptions = options?.timeoutMs != null ? { timeoutMs: options.timeoutMs } : undefined;
	if (
		(route.adapter === 'passthrough' || route.adapter === 'xai-image-edit') &&
		route.upstreamProtocol === 'openai'
	) {
		return dispatchOpenAiImageEdits(route, edit, signal, timing, attempt, timeoutOptions);
	}
	if (route.adapter === 'minimax-image-edit') {
		return dispatchMiniMaxImageEditOpenAi(route, edit, signal, timing, attempt, timeoutOptions);
	}
	throw new Error(`Unsupported image edit adapter: ${route.adapter}`);
}

export function dispatchDashScopeJsonPassthroughRoute(
	route: RouteResult,
	surface: DashScopePassthroughSurface,
	body: Record<string, unknown> | null,
	signal?: AbortSignal,
	timing?: RequestTimingCollector | null,
	attempt?: RequestTimingAttempt,
	options?: DashScopeJsonPassthroughOptions,
): Promise<ProxyDispatchResult> {
	if (
		route.adapter !== 'passthrough' ||
		route.upstreamProtocol !== 'dashscope' ||
		route.upstreamOperation !== surface
	) {
		throw new Error(`Unsupported DashScope passthrough adapter: ${route.adapter}`);
	}
	return dispatchDashScopeJsonPassthrough(route, surface, body, signal, timing, attempt, options);
}

export function dispatchMultimodalPassthrough(
	route: RouteResult,
	body: Record<string, unknown>,
	signal?: AbortSignal,
	timing?: RequestTimingCollector | null,
	attempt?: RequestTimingAttempt,
	options?: DashScopeAsrDispatchOptions
): Promise<ProxyDispatchResult> {
	if (route.adapter !== 'passthrough' || route.upstreamOperation !== 'audio.transcriptions.multimodal') {
		throw new Error(`Unsupported DashScope multimodal adapter: ${route.adapter}`);
	}
	return dispatchDashScopeMultimodalPassthrough(route, body, signal, timing, attempt, options);
}

export function dispatchGeminiImagePassthroughRoute(
	route: RouteResult,
	action: GeminiImageAction,
	body: Record<string, unknown>,
	search: string,
	signal?: AbortSignal,
	timing?: RequestTimingCollector | null,
	attempt?: RequestTimingAttempt,
	options?: GeminiImagePassthroughOptions,
): Promise<ProxyDispatchResult> {
	return dispatchGeminiImagePassthrough(route, action, body, search, signal, timing, attempt, options);
}

export function dispatchVolcengineJsonPassthroughRoute(
	route: RouteResult,
	body: Record<string, unknown>,
	signal?: AbortSignal,
	timing?: RequestTimingCollector | null,
	attempt?: RequestTimingAttempt,
	options?: VolcengineJsonPassthroughOptions,
): Promise<ProxyDispatchResult> {
	return dispatchVolcengineJsonPassthrough(route, body, signal, timing, attempt, options);
}

export function dispatchMiniMaxJsonPassthroughRoute(
	route: RouteResult,
	operation: MiniMaxJsonPassthroughOperation,
	body: Record<string, unknown>,
	signal?: AbortSignal,
	timing?: RequestTimingCollector | null,
	attempt?: RequestTimingAttempt,
	options?: MiniMaxJsonPassthroughOptions,
): Promise<ProxyDispatchResult> {
	return dispatchMiniMaxJsonPassthrough(route, operation, body, signal, timing, attempt, options);
}

export function dispatchMiniMaxImageGenerationsPassthroughRoute(
	route: RouteResult,
	body: Record<string, unknown>,
	signal?: AbortSignal,
	timing?: RequestTimingCollector | null,
	attempt?: RequestTimingAttempt,
	options?: MiniMaxImagesDispatchOptions,
): Promise<ProxyDispatchResult> {
	return dispatchMiniMaxImageGenerationsPassthrough(route, body, signal, timing, attempt, options);
}

export function dispatchMiniMaxImageEditsPassthroughRoute(
	route: RouteResult,
	input: MiniMaxImageEditPassthroughInput,
	signal?: AbortSignal,
	timing?: RequestTimingCollector | null,
	attempt?: RequestTimingAttempt,
	options?: MiniMaxImagesDispatchOptions,
): Promise<ProxyDispatchResult> {
	return dispatchMiniMaxImageEditsPassthrough(route, input, signal, timing, attempt, options);
}

export function dispatchMiniMaxSpeechPassthrough(
	route: RouteResult,
	request: MiniMaxAsrPassthroughRequest,
	signal?: AbortSignal,
	timing?: RequestTimingCollector | null,
	attempt?: RequestTimingAttempt,
	options?: { timeoutMs?: number }
): Promise<ProxyDispatchResult> {
	if (
		route.adapter !== 'passthrough' ||
		route.upstreamProtocol !== 'minimax' ||
		route.upstreamOperation !== 'audio.transcriptions'
	) {
		throw new Error(`Unsupported MiniMax ASR passthrough adapter: ${route.adapter}`);
	}
	return dispatchMiniMaxAsrPassthrough(
		route,
		request,
		signal,
		timing,
		attempt,
		options?.timeoutMs != null ? { timeoutMs: options.timeoutMs } : undefined
	);
}
