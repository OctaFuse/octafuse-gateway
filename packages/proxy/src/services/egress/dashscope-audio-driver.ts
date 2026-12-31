/**
 * DashScope 原生文件 ASR adapter：
 * - 同步 Qwen3-ASR：多模态接口，`content.audio` + `asr_options`；
 * - 同步 Qwen-Audio-3.0：同一端点，官方 `input_audio` + `format` / `language_hints`；
 * - 同步 Fun-ASR-Realtime：同一多模态端点，但请求参数与响应结构独立；
 * - 异步 Qwen-Audio-3.0-ASR-Flash-Filetrans/Fun-ASR：提交公网 file_urls，轮询 task，再读取结果 JSON。
 */
import {
	applyRouteExtraHeaders,
	parseOpenAiAudioTokenUsage,
	resolveProviderUpstreamSecret,
	resolveUpstreamEndpoint,
	routeCustomParamsBody,
	type AudioTokenUsage,
} from '@octafuse/core';
import {
	applyUpstreamExtraFields,
	protectedUpstreamPathsForRoute,
} from '@octafuse/core/upstream-extra-fields';
import type { RouteResult } from '../model-router';
import { EMPTY_USAGE, type UsageFromStream } from '../proxy';
import type { RequestTimingAttempt, RequestTimingCollector } from '../request-timing';
import { resolveAsrTimeoutMs } from '../upstream-timeout-env';
import {
	buildAudioTranscriptionClientResponse,
	extensionFromAudioMime,
	reshapeTranscriptionForClient,
	type AudioUpload,
	type NormalizedAudioTranscriptionRequest,
} from './openai-audio-driver';
import { resolveAudioBillingDuration, type AudioDurationSource } from './audio-duration';
import { extractUpstreamRequestId, normalizeUpstreamId } from './upstream-request-id';

/** 官方同步接口的 Base64 Data URL 请求上限为 10MB。 */
export const DASHSCOPE_SYNC_ASR_MAX_DATA_URL_BYTES = 10 * 1024 * 1024;
export const DASHSCOPE_ASYNC_POLL_INTERVAL_MS = 1_000;

type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export type DashScopeAsrDispatchOptions = {
	fetchImpl?: FetchLike;
	pollIntervalMs?: number;
	timeoutMs?: number;
};

type DashScopeAudioDispatchResult = {
	response: Response;
	usagePromise: Promise<UsageFromStream>;
	upstreamRequestId: string | null;
	meta: {
		parsedBody: unknown;
		audioDurationSeconds: number | null;
		audioDurationSource: AudioDurationSource | null;
		audioFileBytes: number;
		audioTokenUsage: AudioTokenUsage | null;
		restoredUpstreamPaths?: string[];
	};
};

const restoredUpstreamPathsKey = Symbol.for('octafuse.restoredUpstreamPaths');

function mergeAsrExtras(
	route: RouteResult,
	req: NormalizedAudioTranscriptionRequest,
	built: Record<string, unknown>,
): Record<string, unknown> {
	const applied = applyUpstreamExtraFields({
		built,
		customParams: null,
		extras: req.extra,
		protectedPaths: protectedUpstreamPathsForRoute(route),
	});
	Object.defineProperty(req, restoredUpstreamPathsKey, {
		value: applied.restoredPaths,
		enumerable: false,
		configurable: true,
	});
	return applied.body;
}

function readRestoredUpstreamPaths(req: NormalizedAudioTranscriptionRequest): string[] | undefined {
	const value = (req as object as Record<symbol, unknown>)[restoredUpstreamPathsKey];
	return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : undefined;
}

function asObject(value: unknown): Record<string, unknown> | null {
	return value != null && typeof value === 'object' && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

function asFiniteNonNegativeNumber(value: unknown): number | null {
	const number = typeof value === 'number' ? value : Number(value);
	return Number.isFinite(number) && number >= 0 ? number : null;
}

/** Worker 与 Node 共用的无 Buffer Base64 编码。 */
export function audioUploadToDataUrl(file: AudioUpload): string {
	let binary = '';
	const chunkSize = 0x8000;
	for (let offset = 0; offset < file.bytes.byteLength; offset += chunkSize) {
		const chunk = file.bytes.subarray(offset, Math.min(offset + chunkSize, file.bytes.byteLength));
		binary += String.fromCharCode(...chunk);
	}
	const dataUrl = `data:${file.mimeType || 'application/octet-stream'};base64,${btoa(binary)}`;
	if (dataUrl.length > DASHSCOPE_SYNC_ASR_MAX_DATA_URL_BYTES) {
		throw new Error(
			`DashScope synchronous ASR Data URL must be at most ${DASHSCOPE_SYNC_ASR_MAX_DATA_URL_BYTES} bytes`,
		);
	}
	return dataUrl;
}

function normalizedAsrOptions(route: RouteResult, req: NormalizedAudioTranscriptionRequest): Record<string, unknown> {
	const configured = routeCustomParamsBody(route.customParams).asr_options;
	if (configured != null && asObject(configured) == null) {
		throw new Error('DashScope route custom_params.asr_options must be an object');
	}
	return {
		...(asObject(configured) ?? {}),
		...(req.language ? { language: req.language } : {}),
	};
}

/** 构造 Qwen-ASR DashScope 同步多模态请求。 */
export function buildDashScopeSyncAsrBody(
	route: RouteResult,
	req: NormalizedAudioTranscriptionRequest,
): Record<string, unknown> {
	if (!req.file) throw new Error('DashScope synchronous ASR requires a multipart file');
	const messages: Array<Record<string, unknown>> = [];
	if (req.prompt) {
		messages.push({ role: 'system', content: [{ text: req.prompt }] });
	}
	messages.push({
		role: 'user',
		content: [{ audio: audioUploadToDataUrl(req.file) }],
	});
	return mergeAsrExtras(route, req, {
		model: route.providerModelName,
		input: { messages },
		parameters: {
			...routeCustomParamsBody(route.customParams),
			asr_options: normalizedAsrOptions(route, req),
		},
	});
}

const QWEN_AUDIO_ASR_FILE_FORMATS = new Set([
	'aac',
	'amr',
	'avi',
	'flac',
	'flv',
	'm4a',
	'mkv',
	'mov',
	'mp3',
	'mp4',
	'mpeg',
	'ogg',
	'opus',
	'wav',
	'webm',
	'wma',
	'wmv',
]);

/** Qwen-Audio-3.0 / Fun-ASR 同步 HTTP 都要求与音频内容一致的 format。 */
export function resolveDashScopeAudioFileFormat(
	file: AudioUpload,
	label: string,
	allowed: ReadonlySet<string> = QWEN_AUDIO_ASR_FILE_FORMATS,
): string {
	const mimeFormat = extensionFromAudioMime(file.mimeType);
	if (allowed.has(mimeFormat)) return mimeFormat;
	const filenameFormat = file.filename.match(/\.([A-Za-z0-9]+)$/)?.[1]?.toLowerCase() ?? '';
	if (allowed.has(filenameFormat)) return filenameFormat;
	throw new Error(
		`DashScope ${label} file format cannot be derived from MIME ${JSON.stringify(
			file.mimeType,
		)} and filename ${JSON.stringify(file.filename)}`,
	);
}

function normalizedLanguageHints(language: string | undefined): string[] | undefined {
	const hint = language?.trim();
	if (!hint) return undefined;
	return [hint].slice(0, 4);
}

/** 构造 Qwen-Audio-3.0 同步非实时 ASR 请求（官方 `input_audio` + 必填 `format`）。 */
export function buildDashScopeQwenAudioAsrBody(
	route: RouteResult,
	req: NormalizedAudioTranscriptionRequest,
): Record<string, unknown> {
	if (!req.file) throw new Error('DashScope synchronous ASR requires a multipart file');
	const content: Array<Record<string, unknown>> = [];
	if (req.prompt) {
		content.push({ type: 'input_text', text: req.prompt });
	}
	content.push({
		type: 'input_audio',
		input_audio: { data: audioUploadToDataUrl(req.file) },
	});
	const parameters: Record<string, unknown> = {
		...routeCustomParamsBody(route.customParams),
		format: resolveDashScopeAudioFileFormat(req.file, 'Qwen-Audio ASR'),
	};
	const languageHints = normalizedLanguageHints(req.language);
	if (languageHints) parameters.language_hints = languageHints;
	return mergeAsrExtras(route, req, {
		model: route.providerModelName,
		input: {
			messages: [{ role: 'user', content }],
		},
		parameters,
	});
}

const FUN_ASR_FILE_FORMATS = new Set([
	'aac',
	'amr',
	'avi',
	'flac',
	'flv',
	'm4a',
	'mkv',
	'mov',
	'mp3',
	'mp4',
	'mpeg',
	'ogg',
	'opus',
	'wav',
	'webm',
	'wma',
	'wmv',
]);

/** Fun-ASR-Realtime 的 HTTP 文件接口强制要求与音频内容一致的 format。 */
export function resolveDashScopeFunAsrFormat(file: AudioUpload): string {
	return resolveDashScopeAudioFileFormat(file, 'Fun-ASR', FUN_ASR_FILE_FORMATS);
}

/** 构造 Fun-ASR-Realtime 非实时 Base64 请求；禁止悄悄丢弃 OpenAI 可选字段。 */
export function buildDashScopeFunAsrBody(
	route: RouteResult,
	req: NormalizedAudioTranscriptionRequest,
): Record<string, unknown> {
	if (!req.file) throw new Error('DashScope synchronous ASR requires a multipart file');
	if (req.language) {
		throw new Error('DashScope Fun-ASR file API does not support the OpenAI language field');
	}
	if (req.prompt) {
		throw new Error('DashScope Fun-ASR file API does not support the OpenAI prompt field');
	}
	return mergeAsrExtras(route, req, {
		model: route.providerModelName,
		input: {
			messages: [
				{
					role: 'user',
					content: [{ audio: audioUploadToDataUrl(req.file) }],
				},
			],
		},
		parameters: {
			...routeCustomParamsBody(route.customParams),
			format: resolveDashScopeFunAsrFormat(req.file),
		},
		resources: [],
	});
}

/**
 * 构造 DashScope 异步文件识别提交请求。
 * 官方 filetrans 契约：`input.file_urls` + `parameters.language_hints`（可选 context / 其它自定义参数）。
 */
export function buildDashScopeAsyncAsrBody(
	route: RouteResult,
	fileUrl: string,
	req: NormalizedAudioTranscriptionRequest,
): Record<string, unknown> {
	const parameters = { ...routeCustomParamsBody(route.customParams) };
	delete parameters.asr_options;
	return mergeAsrExtras(route, req, {
		model: route.providerModelName,
		input: {
			file_urls: [fileUrl],
			...(req.prompt
				? {
						context: [
							{
								role: 'user',
								content: [{ type: 'input_text', text: req.prompt }],
							},
						],
				  }
				: {}),
		},
		parameters: {
			...parameters,
			...(req.language ? { language_hints: [req.language] } : {}),
		},
	});
}

function firstArrayObject(value: unknown): Record<string, unknown> | null {
	return Array.isArray(value) ? asObject(value[0]) : null;
}

/** DashScope 同步结果 → OpenAI transcription 中间形状。 */
export function normalizeDashScopeSyncAsrResult(body: unknown): Record<string, unknown> {
	const root = asObject(body);
	const output = asObject(root?.output);
	const choice = firstArrayObject(output?.choices);
	const message = asObject(choice?.message);
	const content = firstArrayObject(message?.content);
	const text = typeof content?.text === 'string' ? content.text : '';
	const annotations = Array.isArray(message?.annotations) ? message.annotations : [];
	const annotation = asObject(annotations[0]);
	const seconds = asFiniteNonNegativeNumber(asObject(root?.usage)?.seconds);
	return {
		text,
		...(seconds != null ? { duration: seconds } : {}),
		...(typeof annotation?.language === 'string' ? { language: annotation.language } : {}),
		...(typeof annotation?.emotion === 'string' ? { emotion: annotation.emotion } : {}),
		usage: seconds == null ? root?.usage ?? null : { type: 'duration', seconds },
		dashscope: body,
	};
}

/**
 * Qwen-Audio 3.x / Fun-ASR 把识别结果放在 `output`，Qwen-Audio 4 放在响应顶层。
 * 时长都在 `usage.duration`。开启说话人分离时另有完整的 `sentences`。
 */
function normalizeDashScopeDurationAsrResult(body: unknown): Record<string, unknown> {
	const root = asObject(body);
	const result = asObject(root?.output) ?? root;
	const sentence = asObject(result?.sentence);
	const text = typeof result?.text === 'string' ? result.text : typeof sentence?.text === 'string' ? sentence.text : '';
	const seconds = asFiniteNonNegativeNumber(asObject(root?.usage)?.duration);
	const sentences = Array.isArray(result?.sentences) && result.sentences.length > 0 ? result.sentences : [sentence];
	const segments = sentences.flatMap((raw, index) => {
		const item = asObject(raw);
		if (!item) return [];
		const beginMs = asFiniteNonNegativeNumber(item.begin_time);
		const endMs = asFiniteNonNegativeNumber(item.end_time);
		return [
			{
				id: item.sentence_id ?? index,
				start: (beginMs ?? 0) / 1_000,
				end: (endMs ?? beginMs ?? 0) / 1_000,
				text: typeof item.text === 'string' ? item.text : text,
				channel: item.channel_id ?? 0,
				...(typeof item.speaker_id === 'number' ? { speaker: item.speaker_id } : {}),
				...(Array.isArray(item.words) ? { words: item.words } : {}),
			},
		];
	});
	return {
		text,
		...(seconds != null ? { duration: seconds } : {}),
		segments,
		usage: seconds == null ? root?.usage ?? null : { type: 'duration', seconds },
		dashscope: body,
	};
}

/** Qwen-Audio 同步结果 → OpenAI transcription 中间形状。 */
export function normalizeDashScopeQwenAudioAsrResult(body: unknown): Record<string, unknown> {
	return normalizeDashScopeDurationAsrResult(body);
}

/** Fun-ASR-Realtime 非实时结果 → OpenAI transcription 中间形状。 */
export function normalizeDashScopeFunAsrResult(body: unknown): Record<string, unknown> {
	return normalizeDashScopeDurationAsrResult(body);
}

/** DashScope 异步结果文件 → OpenAI verbose transcription 中间形状。 */
export function normalizeDashScopeAsyncAsrResult(resultFile: unknown, taskBody: unknown): Record<string, unknown> {
	const result = asObject(resultFile);
	const transcripts = Array.isArray(result?.transcripts) ? result.transcripts : [];
	const texts: string[] = [];
	const segments: Array<Record<string, unknown>> = [];
	let language: string | null = null;
	for (const transcriptRaw of transcripts) {
		const transcript = asObject(transcriptRaw);
		if (!transcript) continue;
		if (typeof transcript.text === 'string' && transcript.text.trim()) {
			texts.push(transcript.text.trim());
		}
		const sentences = Array.isArray(transcript.sentences) ? transcript.sentences : [];
		for (const sentenceRaw of sentences) {
			const sentence = asObject(sentenceRaw);
			if (!sentence) continue;
			if (!language && typeof sentence.language === 'string') language = sentence.language;
			segments.push({
				id: sentence.sentence_id ?? segments.length,
				start: (asFiniteNonNegativeNumber(sentence.begin_time) ?? 0) / 1_000,
				end: (asFiniteNonNegativeNumber(sentence.end_time) ?? 0) / 1_000,
				text: typeof sentence.text === 'string' ? sentence.text : '',
				channel: transcript.channel_id ?? 0,
				...(typeof sentence.emotion === 'string' ? { emotion: sentence.emotion } : {}),
			});
		}
	}
	const task = asObject(taskBody);
	const usage = asObject(task?.usage);
	const seconds =
		asFiniteNonNegativeNumber(usage?.seconds) ?? asFiniteNonNegativeNumber(usage?.duration);
	return {
		text: texts.join('\n'),
		...(seconds != null ? { duration: seconds } : {}),
		...(language ? { language } : {}),
		segments,
		usage: seconds == null ? null : { type: 'duration', seconds },
		dashscope: { task: taskBody, result: resultFile },
	};
}

async function parseJsonResponse(response: Response): Promise<unknown> {
	const text = await response.text();
	if (!text) return null;
	try {
		return JSON.parse(text) as unknown;
	} catch {
		return {
			error: { message: text.slice(0, 500) || 'Invalid upstream JSON' },
		};
	}
}

function bodyRequestId(body: unknown): string | null {
	return normalizeUpstreamId(asObject(body)?.request_id);
}

function clientResult(
	req: NormalizedAudioTranscriptionRequest,
	upstreamResponse: Response,
	parsedBody: unknown,
	fileBytes: number,
	duration: { seconds: number; source: AudioDurationSource } | null,
	requestId: string | null,
	tokenUsage: AudioTokenUsage | null = null,
): DashScopeAudioDispatchResult {
	const clientBody = upstreamResponse.ok
		? reshapeTranscriptionForClient(parsedBody, req.clientResponseFormat)
		: parsedBody;
	return {
		response: buildAudioTranscriptionClientResponse(
			req.clientResponseFormat,
			clientBody,
			upstreamResponse.status,
			upstreamResponse.statusText,
		),
		usagePromise: Promise.resolve(EMPTY_USAGE),
		upstreamRequestId: requestId,
		meta: {
			parsedBody,
			audioDurationSeconds: duration?.seconds ?? null,
			audioDurationSource: duration?.source ?? null,
			audioFileBytes: fileBytes,
			audioTokenUsage: tokenUsage,
			restoredUpstreamPaths: readRestoredUpstreamPaths(req),
		},
	};
}

function resolveDashScopeDuration(
	req: NormalizedAudioTranscriptionRequest,
	upstreamSeconds: number | null,
): { seconds: number; source: AudioDurationSource } {
	return resolveAudioBillingDuration({
		upstreamSeconds,
		fileBytes: req.file?.bytes.byteLength ?? 0,
		mimeType: req.file?.mimeType ?? 'application/octet-stream',
		fileBytesForParse: req.file?.bytes,
		clientSeconds: req.clientDurationSeconds,
	});
}

function withTimeout(
	requestSignal: AbortSignal | undefined,
	timeoutMs: number,
): { signal: AbortSignal; clear: () => void; timedOut: () => boolean } {
	const controller = new AbortController();
	let timeoutReached = false;
	const onAbort = () => controller.abort();
	requestSignal?.addEventListener('abort', onAbort, { once: true });
	const timer = setTimeout(() => {
		timeoutReached = true;
		controller.abort();
	}, timeoutMs);
	return {
		signal: controller.signal,
		clear: () => {
			clearTimeout(timer);
			requestSignal?.removeEventListener('abort', onAbort);
		},
		timedOut: () => timeoutReached,
	};
}

function errorDispatchResult(
	req: NormalizedAudioTranscriptionRequest,
	status: number,
	message: string,
): DashScopeAudioDispatchResult {
	const body = { error: { message } };
	return clientResult(req, new Response(null, { status }), body, req.file?.bytes.byteLength ?? 0, null, null);
}

type DashScopeSyncAsrFamily = 'qwen3' | 'qwen-audio' | 'fun';

function syncAsrFamily(adapter: string): DashScopeSyncAsrFamily | null {
	if (adapter === 'dashscope-asr-qwen-file') return 'qwen3';
	if (adapter === 'dashscope-asr-qwen-audio-file') return 'qwen-audio';
	if (adapter === 'dashscope-asr-fun-file') return 'fun';
	return null;
}

function buildSyncAsrBody(
	family: DashScopeSyncAsrFamily,
	route: RouteResult,
	req: NormalizedAudioTranscriptionRequest,
): Record<string, unknown> {
	if (family === 'qwen-audio') return buildDashScopeQwenAudioAsrBody(route, req);
	if (family === 'fun') return buildDashScopeFunAsrBody(route, req);
	return buildDashScopeSyncAsrBody(route, req);
}

function normalizeSyncAsrResult(family: DashScopeSyncAsrFamily, body: unknown): Record<string, unknown> {
	if (family === 'qwen-audio') return normalizeDashScopeQwenAudioAsrResult(body);
	if (family === 'fun') return normalizeDashScopeFunAsrResult(body);
	return normalizeDashScopeSyncAsrResult(body);
}

/** 按显式 adapter 分发 Qwen3 / Qwen-Audio-3.0 / Fun-ASR 的同步文件调用。 */
export async function dispatchDashScopeSyncAsr(
	route: RouteResult,
	req: NormalizedAudioTranscriptionRequest,
	requestSignal?: AbortSignal,
	timing?: RequestTimingCollector | null,
	attempt?: RequestTimingAttempt,
	options: DashScopeAsrDispatchOptions = {},
): Promise<DashScopeAudioDispatchResult> {
	if (!req.file) throw new Error('DashScope synchronous ASR requires a multipart file');
	const family = syncAsrFamily(route.adapter);
	if (!family) {
		throw new Error(`Unsupported DashScope synchronous ASR adapter: ${route.adapter}`);
	}
	const fetchImpl = options.fetchImpl ?? fetch;
	const { secret } = await resolveProviderUpstreamSecret(route.providerApiKey);
	const url = resolveUpstreamEndpoint('dashscope', 'audio.transcriptions.multimodal', route.providerEndpoints, {
		providerId: route.providerId,
	});
	const timeout = withTimeout(requestSignal, options.timeoutMs ?? resolveAsrTimeoutMs());
	try {
		const response = await fetchImpl(url, {
			method: 'POST',
			headers: applyRouteExtraHeaders(
				{
					Authorization: `Bearer ${secret}`,
					'Content-Type': 'application/json',
					...(family !== 'qwen3' ? { 'X-DashScope-SSE': 'disable' } : {}),
				},
				route.customParams,
			),
			body: JSON.stringify(buildSyncAsrBody(family, route, req)),
			signal: timeout.signal,
		});
		timing?.markAttemptHeaders(attempt, response.status);
		const headerRequestId = extractUpstreamRequestId(response.headers);
		const upstreamBody = await parseJsonResponse(response);
		timing?.markStreamComplete();
		if (!response.ok) {
			return clientResult(
				req,
				response,
				upstreamBody,
				req.file.bytes.byteLength,
				null,
				headerRequestId ?? bodyRequestId(upstreamBody),
			);
		}
		const normalized = normalizeSyncAsrResult(family, upstreamBody);
		const seconds = asFiniteNonNegativeNumber(asObject(normalized.usage)?.seconds);
		return clientResult(
			req,
			response,
			normalized,
			req.file.bytes.byteLength,
			resolveDashScopeDuration(req, seconds),
			headerRequestId ?? bodyRequestId(upstreamBody),
			parseOpenAiAudioTokenUsage(upstreamBody),
		);
	} catch (error) {
		timing?.markStreamComplete();
		const aborted = timeout.signal.aborted;
		return errorDispatchResult(
			req,
			aborted ? (timeout.timedOut() ? 504 : 499) : 502,
			aborted
				? timeout.timedOut()
					? 'DashScope synchronous ASR timed out'
					: 'DashScope synchronous ASR was cancelled by the client'
				: `DashScope synchronous ASR failed: ${error instanceof Error ? error.message : String(error)}`,
		);
	} finally {
		timeout.clear();
	}
}

function taskOutput(body: unknown): Record<string, unknown> | null {
	return asObject(asObject(body)?.output);
}

async function waitForPoll(signal: AbortSignal, ms: number): Promise<void> {
	if (ms <= 0) return;
	await new Promise<void>((resolve, reject) => {
		const timer = setTimeout(() => {
			signal.removeEventListener('abort', onAbort);
			resolve();
		}, ms);
		const onAbort = () => {
			clearTimeout(timer);
			signal.removeEventListener('abort', onAbort);
			reject(new DOMException('Aborted', 'AbortError'));
		};
		signal.addEventListener('abort', onAbort, { once: true });
	});
}

/** DashScope 异步文件任务：提交、轮询、下载结果后一次性返回 OpenAI transcription。 */
export async function dispatchDashScopeAsyncAsr(
	route: RouteResult,
	req: NormalizedAudioTranscriptionRequest,
	requestSignal?: AbortSignal,
	timing?: RequestTimingCollector | null,
	attempt?: RequestTimingAttempt,
	options: DashScopeAsrDispatchOptions = {},
): Promise<DashScopeAudioDispatchResult> {
	const fetchImpl = options.fetchImpl ?? fetch;
	const { secret } = await resolveProviderUpstreamSecret(route.providerApiKey);
	const timeout = withTimeout(requestSignal, options.timeoutMs ?? resolveAsrTimeoutMs());
	try {
		const fileUrl = req.fileSourceUrl;
		if (!fileUrl) {
			throw new Error('DashScope asynchronous ASR requires a client-provided file_url');
		}
		const submitUrl = resolveUpstreamEndpoint('dashscope', 'audio.transcriptions', route.providerEndpoints, {
			providerId: route.providerId,
		});
		const submitResponse = await fetchImpl(submitUrl, {
			method: 'POST',
			headers: applyRouteExtraHeaders(
				{
					Authorization: `Bearer ${secret}`,
					'Content-Type': 'application/json',
					'X-DashScope-Async': 'enable',
				},
				route.customParams,
			),
			body: JSON.stringify(buildDashScopeAsyncAsrBody(route, fileUrl, req)),
			signal: timeout.signal,
		});
		timing?.markAttemptHeaders(attempt, submitResponse.status);
		const submitBody = await parseJsonResponse(submitResponse);
		const submitRequestId = extractUpstreamRequestId(submitResponse.headers) ?? bodyRequestId(submitBody);
		if (!submitResponse.ok) {
			timing?.markStreamComplete();
			return clientResult(req, submitResponse, submitBody, req.file?.bytes.byteLength ?? 0, null, submitRequestId);
		}
		const taskId = taskOutput(submitBody)?.task_id;
		if (typeof taskId !== 'string' || !taskId.trim()) {
			throw new Error('DashScope asynchronous ASR response has no task_id');
		}
		const queryUrl = resolveUpstreamEndpoint('dashscope', 'audio.transcriptions.tasks', route.providerEndpoints, {
			providerId: route.providerId,
			taskId,
		});
		for (;;) {
			await waitForPoll(timeout.signal, options.pollIntervalMs ?? DASHSCOPE_ASYNC_POLL_INTERVAL_MS);
			const queryResponse = await fetchImpl(queryUrl, {
				method: 'GET',
				headers: applyRouteExtraHeaders({ Authorization: `Bearer ${secret}` }, route.customParams),
				signal: timeout.signal,
			});
			const queryBody = await parseJsonResponse(queryResponse);
			const requestId = extractUpstreamRequestId(queryResponse.headers) ?? bodyRequestId(queryBody) ?? submitRequestId;
			if (!queryResponse.ok) {
				timing?.markStreamComplete();
				return clientResult(req, queryResponse, queryBody, req.file?.bytes.byteLength ?? 0, null, requestId);
			}
			const output = taskOutput(queryBody);
			if (!output) {
				throw new Error('DashScope asynchronous ASR task response has no output');
			}
			const status = typeof output.task_status === 'string' ? output.task_status : '';
			if (status === 'PENDING' || status === 'RUNNING') continue;
			if (status !== 'SUCCEEDED') {
				timing?.markStreamComplete();
				return clientResult(
					req,
					new Response(null, { status: 502 }),
					{
						error: {
							message:
								typeof output.message === 'string'
									? output.message
									: `DashScope asynchronous ASR task ended with status ${status || 'UNKNOWN'}`,
							code: output.code ?? null,
						},
						dashscope: queryBody,
					},
					req.file?.bytes.byteLength ?? 0,
					null,
					requestId,
				);
			}
			const results = output.results;
			const result = Array.isArray(results) ? asObject(results[0]) : null;
			if (!result) {
				throw new Error('DashScope asynchronous ASR task response has no results');
			}
			const subtaskStatus = typeof result.subtask_status === 'string' ? result.subtask_status : '';
			if (subtaskStatus && subtaskStatus !== 'SUCCEEDED') {
				timing?.markStreamComplete();
				return clientResult(
					req,
					new Response(null, { status: 502 }),
					{
						error: {
							message:
								typeof result.message === 'string'
									? result.message
									: `DashScope asynchronous ASR subtask ended with status ${subtaskStatus}`,
							code: result.code ?? null,
						},
						dashscope: queryBody,
					},
					req.file?.bytes.byteLength ?? 0,
					null,
					requestId,
				);
			}
			const transcriptionUrl = result.transcription_url;
			if (typeof transcriptionUrl !== 'string' || !transcriptionUrl) {
				throw new Error('DashScope asynchronous ASR result has no transcription_url');
			}
			const resultResponse = await fetchImpl(transcriptionUrl, {
				signal: timeout.signal,
			});
			const resultBody = await parseJsonResponse(resultResponse);
			if (!resultResponse.ok) {
				timing?.markStreamComplete();
				return clientResult(req, resultResponse, resultBody, req.file?.bytes.byteLength ?? 0, null, requestId);
			}
			const normalized = normalizeDashScopeAsyncAsrResult(resultBody, queryBody);
			const seconds = asFiniteNonNegativeNumber(asObject(normalized.usage)?.seconds);
			timing?.markStreamComplete();
			return clientResult(
				req,
				queryResponse,
				normalized,
				req.file?.bytes.byteLength ?? 0,
				resolveDashScopeDuration(req, seconds),
				requestId,
				parseOpenAiAudioTokenUsage(queryBody) ?? parseOpenAiAudioTokenUsage(resultBody),
			);
		}
	} catch (error) {
		timing?.markStreamComplete();
		const aborted = timeout.signal.aborted;
		return errorDispatchResult(
			req,
			aborted ? (timeout.timedOut() ? 504 : 499) : 502,
			aborted
				? timeout.timedOut()
					? 'DashScope asynchronous ASR timed out'
					: 'DashScope asynchronous ASR was cancelled by the client'
				: `DashScope asynchronous ASR failed: ${error instanceof Error ? error.message : String(error)}`,
		);
	} finally {
		timeout.clear();
	}
}

export function extractDashScopeMultimodalDurationSeconds(body: unknown): number | null {
	const usage = asObject(asObject(body)?.usage);
	return asFiniteNonNegativeNumber(usage?.duration) ?? asFiniteNonNegativeNumber(usage?.seconds);
}

/** 透传 DashScope 同步多模态 JSON：替换 model，返回原生响应，提取时长与 Token 用量供模型计费。 */
export async function dispatchDashScopeMultimodalPassthrough(
	route: RouteResult,
	body: Record<string, unknown>,
	requestSignal?: AbortSignal,
	timing?: RequestTimingCollector | null,
	attempt?: RequestTimingAttempt,
	options: DashScopeAsrDispatchOptions = {},
): Promise<DashScopeAudioDispatchResult> {
	const fetchImpl = options.fetchImpl ?? fetch;
	const { secret } = await resolveProviderUpstreamSecret(route.providerApiKey);
	const url = resolveUpstreamEndpoint('dashscope', 'audio.transcriptions.multimodal', route.providerEndpoints, {
		providerId: route.providerId,
	});
	const timeout = withTimeout(requestSignal, options.timeoutMs ?? resolveAsrTimeoutMs());
	const upstreamBody = {
		...body,
		model: route.providerModelName,
	};
	try {
		const response = await fetchImpl(url, {
			method: 'POST',
			headers: applyRouteExtraHeaders(
				{
					Authorization: `Bearer ${secret}`,
					'Content-Type': 'application/json',
					'X-DashScope-SSE': 'disable',
				},
				route.customParams,
			),
			body: JSON.stringify(upstreamBody),
			signal: timeout.signal,
		});
		timing?.markAttemptHeaders(attempt, response.status);
		const headerRequestId = extractUpstreamRequestId(response.headers);
		const parsedBody = await parseJsonResponse(response);
		timing?.markStreamComplete();
		const requestId = headerRequestId ?? bodyRequestId(parsedBody);
		const seconds = response.ok ? extractDashScopeMultimodalDurationSeconds(parsedBody) : null;
		const tokenUsage = response.ok ? parseOpenAiAudioTokenUsage(parsedBody) : null;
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
			response: new Response(JSON.stringify(parsedBody), {
				status: response.status,
				statusText: response.statusText,
				headers: { 'Content-Type': 'application/json' },
			}),
			usagePromise: Promise.resolve(EMPTY_USAGE),
			upstreamRequestId: requestId,
			meta: {
				parsedBody,
				audioDurationSeconds: duration?.seconds ?? null,
				audioDurationSource: duration?.source ?? null,
				audioFileBytes: 0,
				audioTokenUsage: tokenUsage,
			},
		};
	} catch (error) {
		timing?.markStreamComplete();
		const aborted = timeout.signal.aborted;
		const message = aborted
			? timeout.timedOut()
				? 'DashScope multimodal ASR timed out'
				: 'DashScope multimodal ASR was cancelled by the client'
			: `DashScope multimodal ASR failed: ${error instanceof Error ? error.message : String(error)}`;
		const parsedBody = { error: { message } };
		return {
			response: new Response(JSON.stringify(parsedBody), {
				status: aborted ? (timeout.timedOut() ? 504 : 499) : 502,
				headers: { 'Content-Type': 'application/json' },
			}),
			usagePromise: Promise.resolve(EMPTY_USAGE),
			upstreamRequestId: null,
			meta: {
				parsedBody,
				audioDurationSeconds: null,
				audioDurationSource: null,
				audioFileBytes: 0,
				audioTokenUsage: null,
			},
		};
	} finally {
		timeout.clear();
	}
}
