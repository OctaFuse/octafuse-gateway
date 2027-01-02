/**
 * DashScope 原生 JSON / SSE 透传。
 * 只替换 model，原样返回上游 body。转换适配器不走这里。
 */
import {
	applyRouteExtraHeaders,
	parseOpenAiAudioTokenUsage,
	resolveProviderUpstreamSecret,
	resolveUpstreamEndpoint,
	type AudioTokenUsage,
} from '@octafuse/core';
import type { ProviderEndpointCapability } from '@octafuse/core/provider-endpoints';
import type { RouteResult } from '../model-router';
import { EMPTY_USAGE, type UsageFromStream } from '../proxy';
import type { ProxyDispatchResult } from '../failover-dispatch';
import type { RequestTimingAttempt, RequestTimingCollector } from '../request-timing';
import { resolveAudioBillingDuration } from './audio-duration';
import { resolveImageBillingSize } from './dashscope-images-driver';
import { extractUpstreamRequestId } from './upstream-request-id';
import { resolveAsrTimeoutMs, resolveImageTimeoutMs, resolveTtsTimeoutMs } from '../upstream-timeout-env';

type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export type DashScopeJsonPassthroughOptions = {
	fetchImpl?: FetchLike;
	timeoutMs?: number;
	/** 客户端带来的 `X-DashScope-SSE`。`audio.speech.stream` 在缺省时补 enable。 */
	sse?: string | null;
	/** 客户端带来的 `X-DashScope-Async`。异步提交在缺省时补 enable。 */
	asyncHeader?: string | null;
	taskId?: string | null;
};

export type DashScopePassthroughSurface =
	| 'audio.speech'
	| 'audio.speech.stream'
	| 'audio.speech.multimodal'
	| 'images.generations.multimodal'
	| 'audio.transcriptions.async';

function defaultTimeoutMsForSurface(surface: DashScopePassthroughSurface): number {
	if (surface === 'images.generations.multimodal') return resolveImageTimeoutMs();
	if (surface === 'audio.transcriptions.async') return resolveAsrTimeoutMs();
	return resolveTtsTimeoutMs();
}

function capabilityFor(surface: DashScopePassthroughSurface, taskId: string | null): ProviderEndpointCapability {
	if (surface === 'audio.transcriptions.async') {
		return taskId ? 'audio.transcriptions.tasks' : 'audio.transcriptions';
	}
	if (surface === 'audio.speech' || surface === 'audio.speech.stream') return 'audio.speech';
	return surface;
}

function asObject(value: unknown): Record<string, unknown> | null {
	return value != null && typeof value === 'object' && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

function asNonNegative(value: unknown): number | null {
	const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
	return Number.isFinite(n) && n >= 0 ? n : null;
}

function charactersFromPayload(payload: unknown): number | null {
	return asNonNegative(asObject(asObject(payload)?.usage)?.characters);
}

function durationSecondsFromPayload(payload: unknown): number | null {
	const usage = asObject(asObject(payload)?.usage);
	return asNonNegative(usage?.duration) ?? asNonNegative(usage?.seconds);
}

function countImageParts(messages: unknown[]): number {
	let count = 0;
	for (const message of messages) {
		const content = asObject(message)?.content;
		if (!Array.isArray(content)) continue;
		for (const part of content) {
			const image = asObject(part)?.image;
			if (typeof image === 'string' && image.trim()) count += 1;
		}
	}
	return count;
}

export function countDashScopeImages(payload: unknown): number {
	const choices = asObject(asObject(payload)?.output)?.choices;
	if (!Array.isArray(choices)) return 0;
	return countImageParts(choices.map((choice) => asObject(choice)?.message));
}

export function countDashScopeReferenceImages(body: Record<string, unknown> | null): number {
	const messages = asObject(body?.input)?.messages;
	return Array.isArray(messages) ? countImageParts(messages) : 0;
}

function taskStatus(payload: unknown): string {
	const output = asObject(asObject(payload)?.output);
	return typeof output?.task_status === 'string' ? output.task_status : '';
}

function transcriptionUrl(payload: unknown): string | null {
	const results = asObject(asObject(payload)?.output)?.results;
	const first = Array.isArray(results) ? asObject(results[0]) : null;
	return typeof first?.transcription_url === 'string' && first.transcription_url.trim()
		? first.transcription_url
		: null;
}

const USAGE_NUMBER_PATTERNS = {
	characters: /"characters"\s*:\s*(\d+(?:\.\d+)?)/g,
	input_tokens: /"input_tokens"\s*:\s*(\d+(?:\.\d+)?)/g,
	output_tokens: /"output_tokens"\s*:\s*(\d+(?:\.\d+)?)/g,
	total_tokens: /"total_tokens"\s*:\s*(\d+(?:\.\d+)?)/g,
} as const;

function lastJsonNumber(window: string, key: keyof typeof USAGE_NUMBER_PATTERNS): number | null {
	let last: string | undefined;
	for (const match of window.matchAll(USAGE_NUMBER_PATTERNS[key])) last = match[1];
	return last === undefined ? null : asNonNegative(last);
}

function scanSpeechUsage(
	text: string,
	carry: string,
): {
	characters: number | null;
	inputTokens: number | null;
	outputTokens: number | null;
	totalTokens: number | null;
	carry: string;
} {
	const window = carry + text;
	return {
		characters: lastJsonNumber(window, 'characters'),
		inputTokens: lastJsonNumber(window, 'input_tokens'),
		outputTokens: lastJsonNumber(window, 'output_tokens'),
		totalTokens: lastJsonNumber(window, 'total_tokens'),
		carry: window.slice(-80),
	};
}

function jsonResponse(status: number, payload: unknown, statusText = ''): Response {
	return new Response(JSON.stringify(payload), {
		status,
		statusText,
		headers: { 'Content-Type': 'application/json' },
	});
}

function usageWith(partial: Partial<UsageFromStream>): UsageFromStream {
	return { ...EMPTY_USAGE, ...partial };
}

export async function dispatchDashScopeJsonPassthrough(
	route: RouteResult,
	surface: DashScopePassthroughSurface,
	body: Record<string, unknown> | null,
	requestSignal?: AbortSignal,
	timing?: RequestTimingCollector | null,
	attempt?: RequestTimingAttempt,
	options: DashScopeJsonPassthroughOptions = {},
): Promise<ProxyDispatchResult> {
	if (route.adapter !== 'passthrough' || route.upstreamProtocol !== 'dashscope') {
		throw new Error(`Unsupported DashScope passthrough adapter: ${route.adapter}`);
	}
	const fetchImpl = options.fetchImpl ?? fetch;
	const taskId = options.taskId?.trim() || null;
	const { secret } = await resolveProviderUpstreamSecret(route.providerApiKey);
	const url = resolveUpstreamEndpoint('dashscope', capabilityFor(surface, taskId), route.providerEndpoints, {
		providerId: route.providerId,
		...(taskId ? { taskId } : {}),
	});
	const method = taskId ? 'GET' : 'POST';
	const headers: Record<string, string> = {
		Authorization: `Bearer ${secret}`,
	};
	if (method === 'POST') headers['Content-Type'] = 'application/json';
	if (surface === 'audio.speech.stream' || options.sse === 'enable') headers['X-DashScope-SSE'] = 'enable';
	if (surface === 'audio.transcriptions.async' && !taskId) {
		headers['X-DashScope-Async'] = options.asyncHeader?.trim() || 'enable';
	}
	const timeoutMs = options.timeoutMs ?? defaultTimeoutMsForSurface(surface);
	const timeoutController = new AbortController();
	const timer = setTimeout(() => timeoutController.abort(), timeoutMs);
	const onClientAbort = () => timeoutController.abort();
	requestSignal?.addEventListener('abort', onClientAbort, { once: true });
	try {
		const response = await fetchImpl(url, {
			method,
			headers: applyRouteExtraHeaders(headers, route.customParams),
			body: method === 'POST' ? JSON.stringify({ ...(body ?? {}), model: route.providerModelName }) : undefined,
			signal: timeoutController.signal,
		});
		timing?.markAttemptHeaders(attempt, response.status);
		const headerRequestId = extractUpstreamRequestId(response.headers);
		const contentType = response.headers.get('content-type') ?? '';
		const stream = surface === 'audio.speech.stream' || options.sse === 'enable';
		if (response.ok && stream && response.body && contentType.includes('text/event-stream')) {
			return streamResult(response, headerRequestId, timing);
		}
		if (!contentType.includes('json') && !contentType.includes('text')) {
			timing?.markStreamComplete();
			return {
				response,
				usagePromise: Promise.resolve(EMPTY_USAGE),
				upstreamRequestId: headerRequestId,
				meta: { audioCharacters: null, imageCount: null },
			};
		}
		const text = await response.text();
		timing?.markStreamComplete();
		let parsed: unknown = text;
		try {
			parsed = text ? JSON.parse(text) : null;
		} catch {
			parsed = text;
		}
		const requestId =
			headerRequestId ??
			(typeof asObject(parsed)?.request_id === 'string' ? (asObject(parsed)?.request_id as string) : null);
		const billed = await billParsed(surface, taskId, response.ok, body, parsed, fetchImpl, timeoutController.signal);
		return {
			response: jsonResponse(response.status, parsed, response.statusText),
			usagePromise: Promise.resolve(
				usageWith({
					audio_characters: billed.characters ?? undefined,
					audio_duration_seconds: billed.durationSeconds ?? undefined,
					raw_usage: billed.tokenUsage?.raw_usage ?? billed.rawUsage,
					...(billed.tokenUsage
						? {
								input_tokens: billed.tokenUsage.input_tokens,
								output_tokens: billed.tokenUsage.output_tokens,
								total_tokens: billed.tokenUsage.total_tokens,
							}
						: {}),
				}),
			),
			upstreamRequestId: requestId,
			meta: {
				parsedBody: parsed,
				audioCharacters: billed.characters,
				audioDurationSeconds: billed.durationSeconds,
				audioDurationSource: billed.durationSource,
				imageCount: billed.imageCount,
				imageBillingSize: billed.imageBillingSize,
				imageReferenceCount: billed.imageReferenceCount,
				audioTokenUsage: billed.tokenUsage,
			},
		};
	} catch (error) {
		timing?.markStreamComplete();
		const timedOut = timeoutController.signal.aborted && !requestSignal?.aborted;
		const message = timedOut
			? `DashScope passthrough timed out after ${timeoutMs}ms`
			: requestSignal?.aborted
				? 'DashScope passthrough was cancelled by the client'
				: `DashScope passthrough failed: ${error instanceof Error ? error.message : String(error)}`;
		const payload = { error: { message } };
		const imageAbortReason =
			surface === 'images.generations.multimodal'
				? timedOut
					? ('gateway_timeout' as const)
					: requestSignal?.aborted
						? ('client_abort' as const)
						: undefined
				: undefined;
		return {
			response: jsonResponse(timedOut ? 504 : requestSignal?.aborted ? 499 : 502, payload),
			usagePromise: Promise.resolve(EMPTY_USAGE),
			upstreamRequestId: null,
			meta: {
				parsedBody: payload,
				audioCharacters: null,
				imageCount: null,
				...(imageAbortReason ? { imageAbortReason } : {}),
			},
		};
	} finally {
		clearTimeout(timer);
		requestSignal?.removeEventListener('abort', onClientAbort);
	}
}

async function billParsed(
	surface: DashScopePassthroughSurface,
	taskId: string | null,
	ok: boolean,
	body: Record<string, unknown> | null,
	parsed: unknown,
	fetchImpl: FetchLike,
	signal: AbortSignal,
): Promise<{
	characters: number | null;
	durationSeconds: number | null;
	durationSource: 'upstream' | null;
	imageCount: number | null;
	imageBillingSize: string | null;
	imageReferenceCount: number | null;
	rawUsage: string | null;
	tokenUsage: AudioTokenUsage | null;
}> {
	const empty = {
		characters: null,
		durationSeconds: null,
		durationSource: null,
		imageCount: null,
		imageBillingSize: null as string | null,
		imageReferenceCount: null as number | null,
		rawUsage: null as string | null,
		tokenUsage: null as AudioTokenUsage | null,
	};
	const usage = asObject(asObject(parsed)?.usage);
	const rawUsage = usage ? JSON.stringify(usage) : null;
	const tokenUsage = parseOpenAiAudioTokenUsage(parsed);
	if (!ok) {
		return { ...empty, rawUsage };
	}
	if (surface === 'images.generations.multimodal') {
		const imageCount = countDashScopeImages(parsed);
		return {
			...empty,
			imageCount,
			// Wan 的 usage 没有 Qwen 的档位字段，这里会得到 null，仍按默认价。
			imageBillingSize: resolveImageBillingSize('qwen', usage),
			// 200 但没出图时不收参考图费用。
			imageReferenceCount:
				imageCount > 0
					? Math.floor(asNonNegative(usage?.input_image_count) ?? countDashScopeReferenceImages(body))
					: 0,
			rawUsage,
		};
	}
	if (surface === 'audio.speech' || surface === 'audio.speech.multimodal' || surface === 'audio.speech.stream') {
		return {
			...empty,
			characters: charactersFromPayload(parsed),
			rawUsage,
			tokenUsage,
		};
	}
	if (surface === 'audio.transcriptions.async' && taskId && taskStatus(parsed) === 'SUCCEEDED') {
		const url = transcriptionUrl(parsed);
		if (!url) {
			return { ...empty, rawUsage, tokenUsage };
		}
		const result = await fetchImpl(url, { signal });
		const resultText = await result.text();
		let resultBody: unknown = null;
		try {
			resultBody = resultText ? JSON.parse(resultText) : null;
		} catch {
			resultBody = null;
		}
		const seconds = result.ok ? durationSecondsFromPayload(resultBody) : null;
		const duration =
			seconds == null
				? null
				: resolveAudioBillingDuration({
						upstreamSeconds: seconds,
						fileBytes: 0,
						mimeType: 'application/octet-stream',
						clientSeconds: null,
					});
		return {
			...empty,
			durationSeconds: duration?.seconds ?? null,
			durationSource: duration?.source === 'upstream' ? 'upstream' : null,
			rawUsage: rawUsage ?? (asObject(resultBody)?.usage ? JSON.stringify(asObject(resultBody)?.usage) : null),
			tokenUsage: tokenUsage ?? (result.ok ? parseOpenAiAudioTokenUsage(resultBody) : null),
		};
	}
	return { ...empty, rawUsage };
}

function streamResult(
	response: Response,
	headerRequestId: string | null,
	timing?: RequestTimingCollector | null,
): ProxyDispatchResult {
	let resolveUsage: (usage: UsageFromStream) => void = () => undefined;
	const usagePromise = new Promise<UsageFromStream>((resolve) => {
		resolveUsage = resolve;
	});
	const source = response.body;
	if (!source) {
		resolveUsage(EMPTY_USAGE);
		return { response, usagePromise, upstreamRequestId: headerRequestId };
	}
	const reader = source.getReader();
	const decoder = new TextDecoder();
	let carry = '';
	let characters: number | null = null;
	let inputTokens: number | null = null;
	let outputTokens: number | null = null;
	let totalTokens: number | null = null;
	const stream = new ReadableStream<Uint8Array>({
		async pull(controller) {
			try {
				const chunk = await reader.read();
				if (chunk.done) {
					timing?.markStreamComplete();
					resolveUsage(
						usageWith({
							audio_characters: characters ?? undefined,
							...(inputTokens != null ? { input_tokens: inputTokens } : {}),
							...(outputTokens != null ? { output_tokens: outputTokens } : {}),
							...(totalTokens != null ? { total_tokens: totalTokens } : {}),
						}),
					);
					controller.close();
					return;
				}
				const scanned = scanSpeechUsage(decoder.decode(chunk.value, { stream: true }), carry);
				carry = scanned.carry;
				if (scanned.characters != null) characters = scanned.characters;
				if (scanned.inputTokens != null) inputTokens = scanned.inputTokens;
				if (scanned.outputTokens != null) outputTokens = scanned.outputTokens;
				if (scanned.totalTokens != null) totalTokens = scanned.totalTokens;
				controller.enqueue(chunk.value);
			} catch (error) {
				timing?.markStreamComplete();
				resolveUsage(
					usageWith({
						audio_characters: characters ?? undefined,
						...(inputTokens != null ? { input_tokens: inputTokens } : {}),
						...(outputTokens != null ? { output_tokens: outputTokens } : {}),
						...(totalTokens != null ? { total_tokens: totalTokens } : {}),
						stream_error: error instanceof Error ? error.message : String(error),
					}),
				);
				controller.error(error);
			}
		},
		cancel(reason) {
			timing?.markStreamComplete();
			resolveUsage(
				usageWith({
					audio_characters: characters ?? undefined,
					...(inputTokens != null ? { input_tokens: inputTokens } : {}),
					...(outputTokens != null ? { output_tokens: outputTokens } : {}),
					...(totalTokens != null ? { total_tokens: totalTokens } : {}),
					cancelled: true,
				}),
			);
			return reader.cancel(reason);
		},
	});
	const headers = new Headers(response.headers);
	return {
		response: new Response(stream, { status: response.status, statusText: response.statusText, headers }),
		usagePromise,
		upstreamRequestId: headerRequestId,
		meta: { audioCharacters: null },
	};
}
