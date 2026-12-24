/**
 * MiniMax 新版图片上游驱动：
 * - `minimax-image-generation`：OpenAI `POST /v1/images/generations` → MiniMax `POST {base}/images/generations`
 * - `minimax-image-edit`：OpenAI `POST /v1/images/edits` → MiniMax `POST {base}/images/edits`
 * - `passthrough`：`POST /minimax/v1/images/generations` & `POST /minimax/v1/images/edits`（支持同步 JSON 与 `stream: true` SSE）
 */
import {
	applyRouteExtraHeaders,
	parseOpenAiImageUsage,
	resolveProviderUpstreamSecret,
	resolveUpstreamEndpoint,
	type ImageTokenUsage,
} from '@octafuse/core';
import {
	MiniMaxH3OpenAiClientError,
	buildMiniMaxH3ImageEditFieldsFromOpenAi,
	buildMiniMaxH3ImageGenerationBodyFromOpenAi,
	stripMiniMaxH3ConflictingSize,
} from '@octafuse/core/minimax-h3-openai';
import { createMiniMaxImageSseScanner } from '@octafuse/core/minimax-native';
import {
	applyUpstreamExtraFields,
	detachUpstreamExtraFields,
	formExtraFieldText,
	protectedUpstreamPathsForRoute,
} from '@octafuse/core/upstream-extra-fields';
import type { RouteResult } from '../model-router';
import { EMPTY_USAGE, type UsageFromStream } from '../proxy';
import type { ProxyDispatchMeta, ProxyDispatchResult } from '../failover-dispatch';
import type { RequestTimingAttempt, RequestTimingCollector } from '../request-timing';
import { resolveImageTimeoutMs } from '../upstream-timeout-env';
import {
	appendOpenaiEditImages,
	countValidImageResults,
	isOpenaiEditImageFormKey,
	type ImageDispatchAbortReason,
	type ImageEditUpload,
	type NormalizedImageEditRequest,
} from './openai-images-driver';
import { extractUpstreamRequestId } from './upstream-request-id';

type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export type MiniMaxImagesDispatchOptions = {
	fetchImpl?: FetchLike;
	timeoutMs?: number;
};

export type MiniMaxImageEditPassthroughInput =
	| { mode: 'json'; body: Record<string, unknown> }
	| {
			mode: 'multipart';
			fields: Array<[string, string]>;
			files: Array<{ fieldName: string; file: ImageEditUpload }>;
			stream: boolean;
	  };

const STREAM_HEADER_BLOCKLIST = new Set([
	'content-length',
	'content-encoding',
	'transfer-encoding',
	'connection',
]);

type AbortReason = 'none' | 'gateway_timeout' | 'client_abort';

function streamResponseHeaders(source: Headers): Headers {
	const headers = new Headers();
	source.forEach((value, key) => {
		if (STREAM_HEADER_BLOCKLIST.has(key.toLowerCase())) return;
		headers.append(key, value);
	});
	return headers;
}

function withTimeoutSignal(
	requestSignal: AbortSignal | undefined,
	timeoutMs: number,
): { signal: AbortSignal; clear: () => void; getAbortReason: () => AbortReason } {
	const controller = new AbortController();
	let reason: AbortReason = 'none';
	const onClientAbort = () => {
		if (reason === 'none') reason = 'client_abort';
		controller.abort();
	};
	requestSignal?.addEventListener('abort', onClientAbort, { once: true });
	const timer = setTimeout(() => {
		if (reason === 'none') reason = 'gateway_timeout';
		controller.abort();
	}, timeoutMs);
	return {
		signal: controller.signal,
		clear: () => {
			clearTimeout(timer);
			requestSignal?.removeEventListener('abort', onClientAbort);
		},
		getAbortReason: () => reason,
	};
}

function resolveAbortReasonForMeta(
	abortReason: AbortReason,
	requestSignal?: AbortSignal,
): ImageDispatchAbortReason | undefined {
	const resolved: AbortReason =
		abortReason === 'none' && requestSignal?.aborted ? 'client_abort' : abortReason;
	return resolved === 'client_abort' || resolved === 'gateway_timeout' ? resolved : undefined;
}

function usageFromImageUsage(parsed: ImageTokenUsage | null): UsageFromStream {
	if (!parsed) return EMPTY_USAGE;
	return {
		input_tokens: parsed.text_tokens,
		output_tokens: parsed.image_output_tokens,
		cache_read_tokens: parsed.cached_text_tokens,
		cache_write_tokens: 0,
		reasoning_tokens: 0,
		total_tokens: parsed.total_tokens,
		raw_usage: parsed.raw_usage,
	};
}

function buildAbortErrorResponse(
	operation: 'generation' | 'edit',
	url: string,
	err: unknown,
	abortReason: AbortReason,
	requestSignal: AbortSignal | undefined,
	timeoutMs: number,
	restoredUpstreamPaths?: string[],
): ProxyDispatchResult {
	const aborted =
		abortReason !== 'none' ||
		requestSignal?.aborted ||
		(err instanceof Error && err.name === 'AbortError');
	const resolvedAbort = resolveAbortReasonForMeta(abortReason, requestSignal);
	const kind = operation === 'generation' ? 'Image generation' : 'Image edit';
	const error = aborted
		? {
				message:
					resolvedAbort === 'gateway_timeout'
						? `${kind} timed out waiting for upstream after ${timeoutMs}ms`
						: resolvedAbort === 'client_abort'
							? `${kind} was cancelled by the client`
							: `${kind} timed out or was cancelled`,
				upstream_url: url,
				abort_reason: resolvedAbort ?? 'aborted',
				timeout_ms: timeoutMs,
			}
		: {
				message: `${kind} upstream failed`,
				upstream_url: url,
				detail: err instanceof Error ? err.message : String(err),
			};
	const errorBody = { error };
	return {
		response: new Response(JSON.stringify(errorBody), {
			status: aborted ? 504 : 502,
			headers: { 'Content-Type': 'application/json' },
		}),
		usagePromise: Promise.resolve(EMPTY_USAGE),
		upstreamRequestId: null,
		meta: {
			imageUsage: null,
			parsedBody: errorBody,
			imageCount: 0,
			...(aborted && resolvedAbort ? { imageAbortReason: resolvedAbort } : {}),
			...(restoredUpstreamPaths ? { restoredUpstreamPaths } : {}),
		},
	};
}

function invalidRequestResult(message: string): ProxyDispatchResult {
	const errorBody = {
		error: { message, type: 'invalid_request_error' },
	};
	return {
		response: new Response(JSON.stringify(errorBody), {
			status: 400,
			headers: { 'Content-Type': 'application/json' },
		}),
		usagePromise: Promise.resolve(EMPTY_USAGE),
		upstreamRequestId: null,
		meta: {
			imageUsage: null,
			parsedBody: errorBody,
			imageCount: 0,
		},
	};
}

function extractBodyRequestId(body: unknown): string | null {
	if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
	const row = body as Record<string, unknown>;
	const raw = row.request_id ?? row.trace_id;
	return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
}

async function readJsonPayload(
	response: Response,
	timing?: RequestTimingCollector | null,
): Promise<{ response: Response; body: unknown }> {
	const text = await response.text();
	timing?.markStreamComplete();
	let body: unknown = null;
	try {
		body = text ? JSON.parse(text) : null;
	} catch {
		body = { error: { message: text.slice(0, 500) || 'Invalid upstream JSON' } };
	}
	return {
		response: new Response(JSON.stringify(body), {
			status: response.status,
			statusText: response.statusText,
			headers: { 'Content-Type': 'application/json' },
		}),
		body,
	};
}

function ssePassthroughResult(
	response: Response,
	headerRequestId: string | null,
	meta: ProxyDispatchMeta,
	timing?: RequestTimingCollector | null,
): ProxyDispatchResult {
	let resolveUsage: (usage: UsageFromStream) => void = () => undefined;
	const usagePromise = new Promise<UsageFromStream>((resolve) => {
		resolveUsage = resolve;
	});
	const source = response.body;
	if (!source) {
		meta.imageCount = 0;
		meta.imageUsage = null;
		resolveUsage(EMPTY_USAGE);
		return { response, usagePromise, upstreamRequestId: headerRequestId, meta };
	}
	const reader = source.getReader();
	const decoder = new TextDecoder();
	const scanner = createMiniMaxImageSseScanner();
	let firstByteMarked = false;
	const finish = (extra: Partial<UsageFromStream> = {}) => {
		const scanned = scanner.finish();
		meta.imageUsage = scanned.imageUsage;
		meta.imageCount = scanned.imageCount;
		const streamUsage = usageFromImageUsage(scanned.imageUsage);
		resolveUsage({
			...streamUsage,
			...(scanned.requestId ? { upstreamBodyRequestId: scanned.requestId } : {}),
			...(scanned.errorMessage && scanned.imageCount === 0 && !extra.cancelled && !extra.stream_error
				? { stream_error: scanned.errorMessage }
				: {}),
			...extra,
		});
	};
	const stream = new ReadableStream<Uint8Array>({
		async pull(controller) {
			try {
				const chunk = await reader.read();
				if (chunk.done) {
					scanner.push(decoder.decode());
					timing?.markStreamComplete();
					finish();
					controller.close();
					return;
				}
				if (!firstByteMarked && chunk.value.byteLength > 0) {
					firstByteMarked = true;
					timing?.markFirstByte();
				}
				scanner.push(decoder.decode(chunk.value, { stream: true }));
				controller.enqueue(chunk.value);
			} catch (error) {
				timing?.markStreamComplete();
				finish({ stream_error: error instanceof Error ? error.message : String(error) });
				controller.error(error);
			}
		},
		cancel(reason) {
			timing?.markStreamComplete();
			meta.imageAbortReason = 'client_abort';
			finish({ cancelled: true });
			return reader.cancel(reason);
		},
	});
	return {
		response: new Response(stream, {
			status: response.status,
			statusText: response.statusText,
			headers: streamResponseHeaders(response.headers),
		}),
		usagePromise,
		upstreamRequestId: headerRequestId,
		meta,
	};
}

async function sendMiniMaxImageRequest(params: {
	route: RouteResult;
	capability: 'images.generations' | 'images.edits';
	operation: 'generation' | 'edit';
	fetchBody: BodyInit;
	baseHeaders: Record<string, string>;
	requestSignal?: AbortSignal;
	timing?: RequestTimingCollector | null;
	attempt?: RequestTimingAttempt;
	options?: MiniMaxImagesDispatchOptions;
	restoredUpstreamPaths?: string[];
	allowSse?: boolean;
}): Promise<ProxyDispatchResult> {
	const {
		route,
		capability,
		operation,
		fetchBody,
		baseHeaders,
		requestSignal,
		timing,
		attempt,
		options,
		restoredUpstreamPaths,
		allowSse,
	} = params;
	const fetchImpl = options?.fetchImpl ?? fetch;
	const timeoutMs = options?.timeoutMs ?? resolveImageTimeoutMs();
	const url = resolveUpstreamEndpoint('minimax', capability, route.providerEndpoints, {
		providerId: route.providerId,
	});
	const { signal, clear, getAbortReason } = withTimeoutSignal(requestSignal, timeoutMs);
	let cleared = false;
	const clearOnce = () => {
		if (!cleared) {
			cleared = true;
			clear();
		}
	};
	try {
		const { secret } = await resolveProviderUpstreamSecret(route.providerApiKey);
		const response = await fetchImpl(url, {
			method: 'POST',
			headers: applyRouteExtraHeaders(
				{
					...baseHeaders,
					Authorization: `Bearer ${secret}`,
				},
				route.customParams,
			),
			body: fetchBody,
			signal,
		});
		timing?.markAttemptHeaders(attempt, response.status);
		const headerRequestId = extractUpstreamRequestId(response.headers);
		const contentType = response.headers.get('content-type') ?? '';
		if (
			allowSse &&
			response.ok &&
			response.body != null &&
			contentType.toLowerCase().includes('text/event-stream')
		) {
			clearOnce();
			const meta: ProxyDispatchMeta = {
				imageUsage: null,
				parsedBody: null,
				imageCount: null,
				...(restoredUpstreamPaths ? { restoredUpstreamPaths } : {}),
			};
			return ssePassthroughResult(response, headerRequestId, meta, timing);
		}
		const material = await readJsonPayload(response, timing);
		const imageUsage = response.ok ? parseOpenAiImageUsage(material.body) : null;
		const imageCount = response.ok ? countValidImageResults(material.body) : 0;
		return {
			response: material.response,
			usagePromise: Promise.resolve(usageFromImageUsage(imageUsage)),
			upstreamRequestId: headerRequestId ?? extractBodyRequestId(material.body),
			meta: {
				imageUsage,
				parsedBody: material.body,
				imageCount,
				...(restoredUpstreamPaths ? { restoredUpstreamPaths } : {}),
			},
		};
	} catch (err) {
		timing?.markStreamComplete();
		return buildAbortErrorResponse(
			operation,
			url,
			err,
			getAbortReason(),
			requestSignal,
			timeoutMs,
			restoredUpstreamPaths,
		);
	} finally {
		clearOnce();
	}
}

/**
 * OpenAI `POST /v1/images/generations` → MiniMax `POST {base}/images/generations`。
 */
export async function dispatchMiniMaxImageGenerationOpenAi(
	route: RouteResult,
	body: Record<string, unknown>,
	requestSignal?: AbortSignal,
	timing?: RequestTimingCollector | null,
	attempt?: RequestTimingAttempt,
	options?: MiniMaxImagesDispatchOptions,
): Promise<ProxyDispatchResult> {
	if (route.adapter !== 'minimax-image-generation' || route.upstreamProtocol !== 'minimax') {
		throw new Error(`Unsupported MiniMax image generation adapter: ${route.adapter}`);
	}
	const detached = detachUpstreamExtraFields(body);
	let applied: ReturnType<typeof applyUpstreamExtraFields>;
	try {
		const built = buildMiniMaxH3ImageGenerationBodyFromOpenAi(
			route.providerModelName,
			detached.body,
			detached.extras,
		);
		applied = applyUpstreamExtraFields({
			built,
			customParams: route.customParams,
			extras: detached.extras,
			protectedPaths: protectedUpstreamPathsForRoute(route),
		});
		stripMiniMaxH3ConflictingSize(applied.body);
		applied.body.model = route.providerModelName;
	} catch (err) {
		if (
			err instanceof MiniMaxH3OpenAiClientError ||
			(err instanceof Error && err.name === 'UpstreamExtraFieldsError')
		) {
			return invalidRequestResult(err.message);
		}
		throw err;
	}
	return sendMiniMaxImageRequest({
		route,
		capability: 'images.generations',
		operation: 'generation',
		fetchBody: JSON.stringify(applied.body),
		baseHeaders: { 'Content-Type': 'application/json' },
		requestSignal,
		timing,
		attempt,
		options,
		restoredUpstreamPaths: applied.restoredPaths,
	});
}

/**
 * OpenAI `POST /v1/images/edits` → MiniMax `POST {base}/images/edits`。
 */
export async function dispatchMiniMaxImageEditOpenAi(
	route: RouteResult,
	edit: NormalizedImageEditRequest,
	requestSignal?: AbortSignal,
	timing?: RequestTimingCollector | null,
	attempt?: RequestTimingAttempt,
	options?: MiniMaxImagesDispatchOptions,
): Promise<ProxyDispatchResult> {
	if (route.adapter !== 'minimax-image-edit' || route.upstreamProtocol !== 'minimax') {
		throw new Error(`Unsupported MiniMax image edit adapter: ${route.adapter}`);
	}
	const isJsonMode = edit.payloadMode === 'json' && edit.jsonBody != null;
	let applied: ReturnType<typeof applyUpstreamExtraFields>;
	let fetchBody: BodyInit;
	let baseHeaders: Record<string, string>;
	try {
		const built = isJsonMode
			? buildMiniMaxH3ImageEditFieldsFromOpenAi(
					route.providerModelName,
					{ jsonBody: edit.jsonBody },
					edit.extra,
				)
			: buildMiniMaxH3ImageEditFieldsFromOpenAi(
					route.providerModelName,
					{
						prompt: edit.prompt,
						n: edit.n,
						size: edit.size,
						output_format: edit.output_format,
						output_compression: edit.output_compression,
						response_format: edit.response_format,
						user: edit.user,
					},
					edit.extra,
				);
		applied = applyUpstreamExtraFields({
			built,
			customParams: route.customParams,
			extras: edit.extra,
			protectedPaths: protectedUpstreamPathsForRoute(route),
		});
		stripMiniMaxH3ConflictingSize(applied.body);
		applied.body.model = route.providerModelName;
		if (isJsonMode) {
			fetchBody = JSON.stringify(applied.body);
			baseHeaders = { 'Content-Type': 'application/json' };
		} else {
			const form = new FormData();
			form.append('model', route.providerModelName);
			for (const [k, v] of Object.entries(applied.body)) {
				if (v == null) continue;
				if (k === 'model' || k === 'mask' || isOpenaiEditImageFormKey(k)) continue;
				const text = formExtraFieldText(v);
				if (text != null) form.append(k, text);
			}
			appendOpenaiEditImages(form, edit.images);
			fetchBody = form;
			baseHeaders = {};
		}
	} catch (err) {
		if (
			err instanceof MiniMaxH3OpenAiClientError ||
			(err instanceof Error && err.name === 'UpstreamExtraFieldsError')
		) {
			return invalidRequestResult(err.message);
		}
		throw err;
	}
	return sendMiniMaxImageRequest({
		route,
		capability: 'images.edits',
		operation: 'edit',
		fetchBody,
		baseHeaders,
		requestSignal,
		timing,
		attempt,
		options,
		restoredUpstreamPaths: applied.restoredPaths,
	});
}

/**
 * MiniMax 原生文生图透传：`POST /minimax/v1/images/generations` → `POST {base}/images/generations`。
 */
export async function dispatchMiniMaxImageGenerationsPassthrough(
	route: RouteResult,
	body: Record<string, unknown>,
	requestSignal?: AbortSignal,
	timing?: RequestTimingCollector | null,
	attempt?: RequestTimingAttempt,
	options?: MiniMaxImagesDispatchOptions,
): Promise<ProxyDispatchResult> {
	if (
		route.adapter !== 'passthrough' ||
		route.upstreamProtocol !== 'minimax' ||
		route.upstreamOperation !== 'images.generations'
	) {
		throw new Error(`Unsupported MiniMax images.generations passthrough adapter: ${route.adapter}`);
	}
	return sendMiniMaxImageRequest({
		route,
		capability: 'images.generations',
		operation: 'generation',
		fetchBody: JSON.stringify({ ...body, model: route.providerModelName }),
		baseHeaders: { 'Content-Type': 'application/json' },
		requestSignal,
		timing,
		attempt,
		options,
		allowSse: body.stream === true,
	});
}

/**
 * MiniMax 原生图像编辑透传：`POST /minimax/v1/images/edits` → `POST {base}/images/edits`。
 */
export async function dispatchMiniMaxImageEditsPassthrough(
	route: RouteResult,
	input: MiniMaxImageEditPassthroughInput,
	requestSignal?: AbortSignal,
	timing?: RequestTimingCollector | null,
	attempt?: RequestTimingAttempt,
	options?: MiniMaxImagesDispatchOptions,
): Promise<ProxyDispatchResult> {
	if (
		route.adapter !== 'passthrough' ||
		route.upstreamProtocol !== 'minimax' ||
		route.upstreamOperation !== 'images.edits'
	) {
		throw new Error(`Unsupported MiniMax images.edits passthrough adapter: ${route.adapter}`);
	}
	let fetchBody: BodyInit;
	let baseHeaders: Record<string, string>;
	let allowSse: boolean;
	if (input.mode === 'json') {
		fetchBody = JSON.stringify({ ...input.body, model: route.providerModelName });
		baseHeaders = { 'Content-Type': 'application/json' };
		allowSse = input.body.stream === true;
	} else {
		const form = new FormData();
		form.append('model', route.providerModelName);
		for (const [k, v] of input.fields) {
			if (k === 'model') continue;
			form.append(k, v);
		}
		for (const item of input.files) {
			const blob = new Blob([item.file.bytes], { type: item.file.mimeType });
			form.append(item.fieldName, blob, item.file.filename || 'image.png');
		}
		fetchBody = form;
		baseHeaders = {};
		allowSse = input.stream;
	}
	return sendMiniMaxImageRequest({
		route,
		capability: 'images.edits',
		operation: 'edit',
		fetchBody,
		baseHeaders,
		requestSignal,
		timing,
		attempt,
		options,
		allowSse,
	});
}
