/**
 * OpenAI 兼容 Images API 上游驱动：`/images/generations`（JSON）与 `/images/edits`（multipart）。
 * 首期面向 GPT Image；Gateway 对外保持 OpenAI 形状，日志禁止写入 prompt 原文与 Base64。
 */
import { applyRouteExtraHeaders, parseOpenAiImageUsage, resolveProviderUpstreamSecret, resolveUpstreamEndpoint, type ImageTokenUsage } from '@octafuse/core';
import {
	MiniMaxH3OpenAiClientError,
	buildMiniMaxH3ImageEditFieldsFromOpenAi,
	buildMiniMaxH3ImageGenerationBodyFromOpenAi,
	stripMiniMaxH3ConflictingSize,
} from '@octafuse/core/minimax-h3-openai';
import {
	XaiImageOpenAiClientError,
	buildXaiImageEditBodyFromOpenAi,
	buildXaiImageGenerationBodyFromOpenAi,
} from '@octafuse/core/xai-image-openai';
import {
	applyUpstreamExtraFields,
	detachUpstreamExtraFields,
	formExtraFieldText,
	protectedUpstreamPathsForRoute,
} from '@octafuse/core/upstream-extra-fields';
import type { RouteResult } from '../model-router';
import type { UsageFromStream } from '../proxy';
import { EMPTY_USAGE } from '../proxy';
import { extractUpstreamRequestId } from './upstream-request-id';
import type { RequestTimingAttempt, RequestTimingCollector } from '../request-timing';

/** 与 `ProxyDispatchMeta.imageAbortReason` 对齐；勿从 failover-dispatch 反向 import（避免环依赖）。 */
export type ImageDispatchAbortReason = 'client_abort' | 'gateway_timeout';

function usageFromStreamFromImage(body: unknown): {
	usagePromise: Promise<UsageFromStream>;
	imageUsage: ImageTokenUsage | null;
} {
	const parsed = parseOpenAiImageUsage(body);
	if (!parsed) {
		return { usagePromise: Promise.resolve(EMPTY_USAGE), imageUsage: null };
	}
	const streamUsage: UsageFromStream = {
		input_tokens: parsed.text_tokens,
		output_tokens: parsed.image_output_tokens,
		cache_read_tokens: parsed.cached_text_tokens,
		cache_write_tokens: 0,
		reasoning_tokens: 0,
		total_tokens: parsed.total_tokens,
		raw_usage: parsed.raw_usage,
	};
	return { usagePromise: Promise.resolve(streamUsage), imageUsage: parsed };
}

function imageDispatchMeta(
	body: unknown,
	imageUsage: ImageTokenUsage | null,
	imageAbortReason?: ImageDispatchAbortReason
): {
	imageUsage: ImageTokenUsage | null;
	parsedBody: unknown;
	imageAbortReason?: ImageDispatchAbortReason;
} {
	return {
		imageUsage,
		parsedBody: body,
		...(imageAbortReason ? { imageAbortReason } : {}),
	};
}

function resolveImageAbortReasonForMeta(
	abortReason: ImageAbortReason,
	requestSignal?: AbortSignal
): ImageDispatchAbortReason | undefined {
	const resolved: ImageAbortReason =
		abortReason === 'none' && requestSignal?.aborted ? 'client_abort' : abortReason;
	return resolved === 'client_abort' || resolved === 'gateway_timeout' ? resolved : undefined;
}

/** Wait for upstream Images API; high-quality / large sizes (4K/8K) can take several minutes. */
export const IMAGE_GENERATION_TIMEOUT_MS = 600_000;
export const IMAGE_MAX_PROMPT_CHARS = 32_000;
export const IMAGE_MAX_REFERENCE_COUNT = 16;
export const IMAGE_MAX_BYTES_PER_FILE = 20 * 1024 * 1024;
/** 固定 100MB 总上传上限，避免多图并发时打爆 Worker 内存 */
export const IMAGE_MAX_TOTAL_UPLOAD_BYTES = 100 * 1024 * 1024;
export const OPENAI_IMAGE_PASSTHROUGH_MAX_N = 10;
export const IMAGE_ALLOWED_MIME = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp']);

export type ImageEditUpload = {
	filename: string;
	mimeType: string;
	bytes: Uint8Array;
};

export type NormalizedImageEditRequest = {
	payloadMode?: 'multipart' | 'json';
	jsonBody?: Record<string, unknown>;
	referenceCount?: number;
	prompt: string;
	n: number;
	size?: string;
	quality?: string;
	background?: string;
	output_format?: string;
	output_compression?: number;
	moderation?: string;
	response_format?: string;
	user?: string;
	/** OpenAI edits：单图 `image`，多图 `image[]`；JSON 模式下为空数组 */
	images: ImageEditUpload[];
	mask?: ImageEditUpload;
	/** 透传给上游的其余安全字段（不含 prompt / 文件） */
	extra?: Record<string, unknown>;
};

/** OpenAI `/images/edits` 禁止重复标量 `image`；多图必须用 `image[]`。 */
export type OpenaiEditImageFormField = 'image' | 'image[]';

export function openaiEditImageFormField(count: number): OpenaiEditImageFormField {
	return count > 1 ? 'image[]' : 'image';
}

export function isOpenaiEditImageFormKey(key: string): boolean {
	return key === 'image' || key === 'images' || key === 'image[]';
}

export function appendOpenaiEditImages(form: FormData, images: readonly ImageEditUpload[]): void {
	const field = openaiEditImageFormField(images.length);
	for (const img of images) {
		const blob = new Blob([img.bytes], { type: img.mimeType });
		form.append(field, blob, img.filename || 'image.png');
	}
}

type ImageAbortReason = 'none' | 'gateway_timeout' | 'client_abort';

function withTimeoutSignal(
	requestSignal: AbortSignal | undefined,
	timeoutMs: number
): { signal: AbortSignal; clear: () => void; getAbortReason: () => ImageAbortReason } {
	const controller = new AbortController();
	let reason: ImageAbortReason = 'none';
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

function imageAbortErrorPayload(
	operation: 'generation' | 'edit',
	url: string,
	abortReason: ImageAbortReason,
	timeoutMs: number
): { message: string; upstream_url: string; abort_reason: string; timeout_ms: number } {
	const kind = operation === 'generation' ? 'Image generation' : 'Image edit';
	const message =
		abortReason === 'gateway_timeout'
			? `${kind} timed out waiting for upstream after ${timeoutMs}ms`
			: abortReason === 'client_abort'
				? `${kind} was cancelled by the client`
				: `${kind} timed out or was cancelled`;
	return {
		message,
		upstream_url: url,
		abort_reason: abortReason === 'none' ? 'aborted' : abortReason,
		timeout_ms: timeoutMs,
	};
}

/** 校验并规范化 generation / edit 公共参数（`n` 接受 number 或数字字符串，如 multipart）。 */
export function normalizeImageCommonParams(
	input: {
		prompt: unknown;
		n?: unknown;
		size?: unknown;
		quality?: unknown;
		background?: unknown;
	},
	options?: { maxN?: number }
):
	| { ok: true; prompt: string; n: number; size?: string; quality?: string; background?: string }
	| { ok: false; error: string } {
	const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : '';
	if (!prompt) {
		return { ok: false, error: 'prompt is required' };
	}
	if (prompt.length > IMAGE_MAX_PROMPT_CHARS) {
		return { ok: false, error: `prompt must be at most ${IMAGE_MAX_PROMPT_CHARS} characters` };
	}

	const maxN = options?.maxN != null && Number.isInteger(options.maxN) && options.maxN >= 1
		? options.maxN
		: 1;
	let n = 1;
	if (input.n !== undefined && input.n !== null && input.n !== '') {
		const nRaw =
			typeof input.n === 'string' && input.n.trim() !== '' ? Number(input.n) : input.n;
		if (typeof nRaw !== 'number' || !Number.isInteger(nRaw) || nRaw < 1 || nRaw > maxN) {
			return {
				ok: false,
				error: maxN === 1 ? 'n must be 1' : `n must be an integer between 1 and ${maxN}`,
			};
		}
		n = nRaw;
	}

	const asOptString = (v: unknown, field: string): string | undefined | { error: string } => {
		if (v === undefined || v === null || v === '') {
			return undefined;
		}
		if (typeof v !== 'string') {
			return { error: `${field} must be a string` };
		}
		const t = v.trim();
		return t || undefined;
	};

	const size = asOptString(input.size, 'size');
	if (size && typeof size === 'object') {
		return { ok: false, error: size.error };
	}
	const quality = asOptString(input.quality, 'quality');
	if (quality && typeof quality === 'object') {
		return { ok: false, error: quality.error };
	}
	const background = asOptString(input.background, 'background');
	if (background && typeof background === 'object') {
		return { ok: false, error: background.error };
	}

	return {
		ok: true,
		prompt,
		n,
		size: size as string | undefined,
		quality: quality as string | undefined,
		background: background as string | undefined,
	};
}

export function validateImageUpload(file: ImageEditUpload): string | null {
	if (!file.bytes?.byteLength) {
		return 'image file is empty';
	}
	if (file.bytes.byteLength > IMAGE_MAX_BYTES_PER_FILE) {
		return `each image must be at most ${IMAGE_MAX_BYTES_PER_FILE} bytes`;
	}
	const mime = (file.mimeType || '').trim().toLowerCase();
	if (!IMAGE_ALLOWED_MIME.has(mime)) {
		return 'image mime type must be image/png, image/jpeg, or image/webp';
	}
	return null;
}

/** 统计 OpenAI Images 响应中有效图片数（b64_json 或 url）。 */
export function countValidImageResults(payload: unknown): number {
	if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
		return 0;
	}
	const data = (payload as { data?: unknown }).data;
	if (!Array.isArray(data)) {
		return 0;
	}
	let count = 0;
	for (const item of data) {
		if (!item || typeof item !== 'object') {
			continue;
		}
		const row = item as Record<string, unknown>;
		const b64 = typeof row.b64_json === 'string' ? row.b64_json.trim() : '';
		const url = typeof row.url === 'string' ? row.url.trim() : '';
		if (b64.length > 0 || url.length > 0) {
			count += 1;
		}
	}
	return count;
}

/** 日志用：去掉 prompt / 图片二进制字段，仅保留摘要。 */
export function redactImageRequestForLog(params: {
	model?: string;
	n?: number;
	size?: string;
	quality?: string;
	background?: string;
	prompt?: string;
	referenceCount?: number;
	operation: 'generations' | 'edits';
}): Record<string, unknown> {
	const prompt = params.prompt ?? '';
	return {
		operation: params.operation,
		model: params.model,
		n: params.n,
		size: params.size,
		quality: params.quality,
		background: params.background,
		prompt_chars: prompt.length,
		reference_count: params.referenceCount ?? 0,
		_redacted: ['prompt', 'image', 'images', 'b64_json'],
	};
}

async function readJsonResponse(
	response: Response,
	timing?: RequestTimingCollector | null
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
			headers: {
				'Content-Type': 'application/json',
			},
		}),
		body,
	};
}

/**
 * `POST …/images/generations`
 */
export async function dispatchOpenAiImageGenerations(
	route: RouteResult,
	body: Record<string, unknown>,
	requestSignal?: AbortSignal,
	timing?: RequestTimingCollector | null,
	attempt?: RequestTimingAttempt
): Promise<{
	response: Response;
	usagePromise: Promise<UsageFromStream>;
	upstreamRequestId: string | null;
	meta: { imageUsage: ImageTokenUsage | null; parsedBody: unknown; restoredUpstreamPaths?: string[] };
}> {
	const url = resolveUpstreamEndpoint('openai', 'images.generations', route.providerEndpoints, {
		providerId: route.providerId,
	});
	const detached = detachUpstreamExtraFields(body);
	let applied: ReturnType<typeof applyUpstreamExtraFields>;
	try {
		let built: Record<string, unknown>;
		if (route.adapter === 'xai-image') {
			built = buildXaiImageGenerationBodyFromOpenAi(route.providerModelName, detached.body);
		} else if (route.adapter === 'minimax-h3-image') {
			built = buildMiniMaxH3ImageGenerationBodyFromOpenAi(
				route.providerModelName,
				detached.body,
				detached.extras,
			);
		} else {
			built = {
				...detached.body,
				model: route.providerModelName,
			};
		}
		applied = applyUpstreamExtraFields({
			built,
			customParams: route.customParams,
			extras: detached.extras,
			protectedPaths: protectedUpstreamPathsForRoute(route),
		});
		if (route.adapter === 'minimax-h3-image') {
			stripMiniMaxH3ConflictingSize(applied.body);
		}
		applied.body.model = route.providerModelName;
	} catch (err) {
		if (
			err instanceof XaiImageOpenAiClientError ||
			err instanceof MiniMaxH3OpenAiClientError ||
			(err instanceof Error && err.name === 'UpstreamExtraFieldsError')
		) {
			const errorBody = {
				error: { message: err.message, type: 'invalid_request_error' },
			};
			return {
				response: new Response(JSON.stringify(errorBody), {
					status: 400,
					headers: { 'Content-Type': 'application/json' },
				}),
				usagePromise: Promise.resolve(EMPTY_USAGE),
				upstreamRequestId: null,
				meta: imageDispatchMeta(errorBody, null),
			};
		}
		throw err;
	}
	const requestBody = applied.body;
	console.log(
		`[Gateway Images] upstream generations POST ${url} providerModel=${route.providerModelName} providerId=${route.providerId}`
	);
	const startedAt = Date.now();
	const { signal, clear, getAbortReason } = withTimeoutSignal(
		requestSignal,
		IMAGE_GENERATION_TIMEOUT_MS
	);
	try {
		const { secret } = await resolveProviderUpstreamSecret(route.providerApiKey);
		const response = await fetch(url, {
			method: 'POST',
			headers: applyRouteExtraHeaders(
				{
					'Content-Type': 'application/json',
					Authorization: `Bearer ${secret}`,
				},
				route.customParams
			),
			body: JSON.stringify(requestBody),
			signal,
		});
		timing?.markAttemptHeaders(attempt, response.status);
		const upstreamRequestId = extractUpstreamRequestId(response.headers);
		const material = await readJsonResponse(response, timing);
		console.log(
			`[Gateway Images] upstream generations done status=${response.status} elapsedMs=${Date.now() - startedAt} url=${url}`
		);
		const { usagePromise, imageUsage } = usageFromStreamFromImage(material.body);
		return {
			response: material.response,
			usagePromise,
			upstreamRequestId,
			meta: {
				...imageDispatchMeta(material.body, imageUsage),
				restoredUpstreamPaths: applied.restoredPaths,
			},
		};
	} catch (err) {
		timing?.markStreamComplete();
		const abortReason = getAbortReason();
		const aborted =
			abortReason !== 'none' ||
			requestSignal?.aborted ||
			(err instanceof Error && err.name === 'AbortError');
		const resolvedAbort =
			abortReason === 'none' && requestSignal?.aborted ? 'client_abort' : abortReason;
		const error = aborted
			? imageAbortErrorPayload('generation', url, resolvedAbort, IMAGE_GENERATION_TIMEOUT_MS)
			: {
					message: 'Image generation upstream failed',
					upstream_url: url,
					detail: err instanceof Error ? err.message : String(err),
				};
		console.error(
			`[Gateway Images] upstream generations failed abortReason=${abortReason} elapsedMs=${Date.now() - startedAt} url=${url} err=${
				err instanceof Error ? err.message : String(err)
			}`
		);
		const errorBody = { error };
		return {
			response: new Response(JSON.stringify(errorBody), {
				status: aborted ? 504 : 502,
				headers: { 'Content-Type': 'application/json' },
			}),
			usagePromise: Promise.resolve(EMPTY_USAGE),
			upstreamRequestId: null,
			meta: {
				...imageDispatchMeta(
					errorBody,
					null,
					aborted ? resolveImageAbortReasonForMeta(resolvedAbort, requestSignal) : undefined
				),
				restoredUpstreamPaths: applied.restoredPaths,
			},
		};
	} finally {
		clear();
	}
}

/**
 * `POST …/images/edits`（支持 `multipart/form-data` 与远程参考图 `application/json`）
 */
export async function dispatchOpenAiImageEdits(
	route: RouteResult,
	edit: NormalizedImageEditRequest,
	requestSignal?: AbortSignal,
	timing?: RequestTimingCollector | null,
	attempt?: RequestTimingAttempt
): Promise<{
	response: Response;
	usagePromise: Promise<UsageFromStream>;
	upstreamRequestId: string | null;
	meta: { imageUsage: ImageTokenUsage | null; parsedBody: unknown; restoredUpstreamPaths?: string[] };
}> {
	const url = resolveUpstreamEndpoint('openai', 'images.edits', route.providerEndpoints, {
		providerId: route.providerId,
	});
	const isJsonMode = edit.payloadMode === 'json' && edit.jsonBody != null;
	console.log(
		`[Gateway Images] upstream edits POST ${url} mode=${isJsonMode ? 'json' : 'multipart'} adapter=${route.adapter} providerModel=${route.providerModelName} providerId=${route.providerId}`
	);
	let applied: ReturnType<typeof applyUpstreamExtraFields>;
	let fetchBody: BodyInit;
	let baseHeaders: Record<string, string>;
	try {
		if (route.adapter === 'xai-image-edit') {
			const built = isJsonMode
				? buildXaiImageEditBodyFromOpenAi(route.providerModelName, {
						jsonBody: edit.jsonBody,
					})
				: buildXaiImageEditBodyFromOpenAi(route.providerModelName, {
						prompt: edit.prompt,
						n: edit.n,
						size: edit.size,
						quality: edit.quality,
						response_format: edit.response_format,
						user: edit.user,
						images: edit.images,
					});
			applied = applyUpstreamExtraFields({
				built,
				customParams: route.customParams,
				extras: edit.extra,
				protectedPaths: protectedUpstreamPathsForRoute(route),
			});
			applied.body.model = route.providerModelName;
			fetchBody = JSON.stringify(applied.body);
			baseHeaders = {
				'Content-Type': 'application/json',
				Authorization: '',
			};
		} else if (route.adapter === 'minimax-h3-image-edit') {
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
				baseHeaders = {
					'Content-Type': 'application/json',
					Authorization: '',
				};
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
				baseHeaders = {
					Authorization: '',
				};
			}
		} else if (isJsonMode) {
			applied = applyUpstreamExtraFields({
				built: {
					...edit.jsonBody,
					model: route.providerModelName,
				},
				customParams: route.customParams,
				extras: edit.extra,
				protectedPaths: protectedUpstreamPathsForRoute(route),
			});
			fetchBody = JSON.stringify(applied.body);
			baseHeaders = {
				'Content-Type': 'application/json',
				Authorization: '',
			};
		} else {
			const form = new FormData();
			applied = applyUpstreamExtraFields({
				built: {
					model: route.providerModelName,
					prompt: edit.prompt,
					n: edit.n,
					...(edit.size ? { size: edit.size } : {}),
					...(edit.quality ? { quality: edit.quality } : {}),
					...(edit.background ? { background: edit.background } : {}),
					...(edit.output_format ? { output_format: edit.output_format } : {}),
					...(edit.output_compression !== undefined ? { output_compression: edit.output_compression } : {}),
					...(edit.moderation ? { moderation: edit.moderation } : {}),
					...(edit.response_format ? { response_format: edit.response_format } : {}),
					...(edit.user ? { user: edit.user } : {}),
				},
				customParams: route.customParams,
				extras: edit.extra,
				protectedPaths: protectedUpstreamPathsForRoute(route),
			});
			form.append('model', route.providerModelName);
			for (const [k, v] of Object.entries(applied.body)) {
				if (v == null) continue;
				if (k === 'model' || k === 'mask' || isOpenaiEditImageFormKey(k)) continue;
				const text = formExtraFieldText(v);
				if (text != null) form.append(k, text);
			}
			appendOpenaiEditImages(form, edit.images);
			if (edit.mask) {
				const maskBlob = new Blob([edit.mask.bytes], { type: edit.mask.mimeType });
				form.append('mask', maskBlob, edit.mask.filename || 'mask.png');
			}
			fetchBody = form;
			baseHeaders = {
				Authorization: '',
			};
		}
	} catch (err) {
		if (
			err instanceof XaiImageOpenAiClientError ||
			err instanceof MiniMaxH3OpenAiClientError ||
			(err instanceof Error && err.name === 'UpstreamExtraFieldsError')
		) {
			const errorBody = {
				error: { message: err.message, type: 'invalid_request_error' },
			};
			return {
				response: new Response(JSON.stringify(errorBody), {
					status: 400,
					headers: { 'Content-Type': 'application/json' },
				}),
				usagePromise: Promise.resolve(EMPTY_USAGE),
				upstreamRequestId: null,
				meta: imageDispatchMeta(errorBody, null),
			};
		}
		throw err;
	}

	const startedAt = Date.now();
	const { signal, clear, getAbortReason } = withTimeoutSignal(
		requestSignal,
		IMAGE_GENERATION_TIMEOUT_MS
	);
	try {
		const { secret } = await resolveProviderUpstreamSecret(route.providerApiKey);
		const response = await fetch(url, {
			method: 'POST',
			headers: applyRouteExtraHeaders(
				{
					...baseHeaders,
					Authorization: `Bearer ${secret}`,
				},
				route.customParams
			),
			body: fetchBody,
			signal,
		});
		timing?.markAttemptHeaders(attempt, response.status);
		const upstreamRequestId = extractUpstreamRequestId(response.headers);
		const material = await readJsonResponse(response, timing);
		console.log(
			`[Gateway Images] upstream edits done status=${response.status} elapsedMs=${Date.now() - startedAt} url=${url}`
		);
		const { usagePromise, imageUsage } = usageFromStreamFromImage(material.body);
		return {
			response: material.response,
			usagePromise,
			upstreamRequestId,
			meta: {
				...imageDispatchMeta(material.body, imageUsage),
				restoredUpstreamPaths: applied.restoredPaths,
			},
		};
	} catch (err) {
		timing?.markStreamComplete();
		const abortReason = getAbortReason();
		const aborted =
			abortReason !== 'none' ||
			requestSignal?.aborted ||
			(err instanceof Error && err.name === 'AbortError');
		const resolvedAbort =
			abortReason === 'none' && requestSignal?.aborted ? 'client_abort' : abortReason;
		const error = aborted
			? imageAbortErrorPayload('edit', url, resolvedAbort, IMAGE_GENERATION_TIMEOUT_MS)
			: {
					message: 'Image edit upstream failed',
					upstream_url: url,
					detail: err instanceof Error ? err.message : String(err),
				};
		console.error(
			`[Gateway Images] upstream edits failed abortReason=${abortReason} elapsedMs=${Date.now() - startedAt} url=${url} err=${
				err instanceof Error ? err.message : String(err)
			}`
		);
		const errorBody = { error };
		return {
			response: new Response(JSON.stringify(errorBody), {
				status: aborted ? 504 : 502,
				headers: { 'Content-Type': 'application/json' },
			}),
			usagePromise: Promise.resolve(EMPTY_USAGE),
			upstreamRequestId: null,
			meta: {
				...imageDispatchMeta(
					errorBody,
					null,
					aborted ? resolveImageAbortReasonForMeta(resolvedAbort, requestSignal) : undefined
				),
				restoredUpstreamPaths: applied.restoredPaths,
			},
		};
	} finally {
		clear();
	}
}
