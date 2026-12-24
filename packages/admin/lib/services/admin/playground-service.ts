/**
 * Playground：按单条 `model_routes` 直连上游，不经过 Proxy、不鉴 API Key、不写 `api_key_request_logs`、不计费、无 failover。
 */
import type { GatewayRepositories, ProviderEndpointsMap } from '@octafuse/core';
import {
	applyRouteExtraHeaders,
	applyVertexOpenAiModelPrefix,
	isGcpServiceAccountJson,
	resolveProviderUpstreamSecret,
	routeCustomParamsBody,
} from '@octafuse/core';
import { isDashScopeAsyncFileAdapter } from '@octafuse/core/adapters/registry';
import { mergeRouteRequestBody, overlayClientHeadersOnRouteCustomParams } from '@octafuse/core/route-custom-params';
import { hasSessionIdTemplate, resolveSessionId } from '@octafuse/core/session-id';
import { resolveCustomParamsLayers } from '@octafuse/core/provider-custom-params';
import {
	AUDIO_SPEECH_KNOWN_KEYS,
	AUDIO_TRANSCRIPTION_KNOWN_KEYS,
	IMAGE_EDIT_KNOWN_KEYS,
	IMAGE_GENERATION_KNOWN_KEYS,
	UpstreamExtraFieldsError,
	applyUpstreamExtraFields,
	formExtraFieldText,
	pickExtraFields,
	protectedUpstreamPathsForRoute,
} from '@octafuse/core/upstream-extra-fields';
import { resolveModelKind, type ModelKind } from '@octafuse/core/db/model-kind';
import {
	type GeminiContentAction,
	prepareGeminiUpstreamFetch,
	resolveGeminiAuthForUpstreamSecret,
} from '@octafuse/core/gemini-upstream-url';
import { parseProviderEndpoints, resolveUpstreamEndpoint } from '@octafuse/core/provider-endpoints';
import {
	buildMiniMaxAsrHeaders,
	MINIMAX_ASR_DROPPED_FORM_KEYS,
	resolveMiniMaxAsrUpstreamFormat,
} from '@octafuse/core/minimax-asr';
import {
	decodeMiniMaxHexAudio,
	extractMiniMaxSpeechAudio,
	miniMaxAudioContentType,
	miniMaxBaseRespHttpStatus,
	readMiniMaxBaseResp,
} from '@octafuse/core/minimax-native';
import {
	MiniMaxOpenAiClientError,
	buildMiniMaxImageBodyFromOpenAi,
	buildMiniMaxT2aBodyFromOpenAi,
	fillMiniMaxSpeechDefaults,
	resolveMiniMaxLegacyImageEndpoint,
} from '@octafuse/core/minimax-openai';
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
	ELEVENLABS_ASR_DROPPED_FORM_KEYS,
	ElevenLabsOpenAiClientError,
	assertElevenLabsAsrNotWebhook,
	buildElevenLabsTtsRequestFromOpenAi,
	resolveElevenLabsAsrMapping,
	splitElevenLabsTtsQuery,
} from '@octafuse/core/elevenlabs-openai';
import {
	ELEVENLABS_TTS_VARIANTS,
	elevenLabsTtsVariantSuffix,
	isValidElevenLabsVoiceId,
	type ElevenLabsTtsVariant,
} from '@octafuse/core/elevenlabs-native';
import {
	VolcengineOpenAiClientError,
	buildVolcengineImageBodyFromOpenAi,
} from '@octafuse/core/volcengine-openai';
import {
	GeminiOpenAiImageClientError,
	buildGeminiImageBodyFromOpenAi,
} from '@octafuse/core/gemini-image-openai';
import type { UpstreamProtocol } from '@octafuse/core/upstream-protocol';
import { normalizeUpstreamProtocol } from '@octafuse/core/upstream-protocol';
import { AUDIO_MAX_BYTES_PER_FILE } from '@/lib/audio-transcriptions';
import {
	IMAGE_MAX_BYTES_PER_FILE,
	IMAGE_MAX_REFERENCE_COUNT,
	IMAGE_MAX_TOTAL_UPLOAD_BYTES,
	openaiEditImageFormField,
	type ImageOperation,
} from '@/lib/image-generations';
import { isAudioKind, resolveOpenaiUpstreamCapability, type GeminiEmbedAction } from '@/lib/invoke-kind';
import { AdminServiceError, badRequest, notFound } from './errors';
import { buildPlaygroundDashScopeImageRequest } from './playground-dashscope-image';
import { isPendingProviderImportApiKey } from '@octafuse/core/db/provider-key-utils';
import type { PlaygroundRouteDraft } from '@/lib/playground/route-draft';
import { parsePlaygroundRouteDraft } from './playground-route-draft';
import { providerSupportsUpstreamProtocol } from './shared';
import { redactPlaygroundOutboundHeaders } from '@/lib/playground/outbound-headers';
import { playgroundRequestSourceCodes, type PlaygroundRequestInspection } from '@/lib/playground/request-sources';

/** 与 Proxy `RouteResult` 对齐的最小子集，供合并默认参数与拼 URL。 */
export type PlaygroundResolvedRoute = {
	upstreamProtocol: UpstreamProtocol;
	upstreamOperation: string;
	adapter: string;
	providerEndpoints: ProviderEndpointsMap;
	providerId: string;
	providerApiKey: string;
	providerModelName: string;
	customParams: Record<string, unknown> | null;
	customParamsLayers?: ReturnType<typeof resolveCustomParamsLayers>;
	/** 目录模型类型（`resolveModelKind`；无目录模型时为 llm）。 */
	modelKind: ModelKind;
};

type JsonObject = Record<string, unknown>;

function isPlainObject(value: unknown): value is JsonObject {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 路由 `custom_params` 与用户体深度合并（与 Proxy `buildRouteRequestBody` 一致；`headers` 不进入 body）。
 */
export function mergePlaygroundRequestBody(route: PlaygroundResolvedRoute, userBody: JsonObject): JsonObject {
	return mergeRouteRequestBody(route.customParams, userBody);
}

function playgroundExtraFields(body: JsonObject, knownKeys: readonly string[]): JsonObject {
	try {
		return pickExtraFields(body, knownKeys);
	} catch (error) {
		if (error instanceof UpstreamExtraFieldsError) throw badRequest(error.message);
		throw error;
	}
}

/** 转换适配器：在上游体上合并路由参数和客户端额外字段，再恢复受保护路径。 */
export function applyPlaygroundUpstreamBody(input: {
	route: PlaygroundResolvedRoute;
	built: JsonObject;
	extras?: JsonObject;
	/** 传 null 表示路由参数已经写进 built，避免再合并一次。 */
	customParams?: Record<string, unknown> | null;
}): JsonObject {
	return applyUpstreamExtraFields({
		built: input.built,
		customParams: input.customParams === undefined ? input.route.customParams : input.customParams,
		extras: input.extras,
		protectedPaths: protectedUpstreamPathsForRoute(input.route),
	}).body;
}

function parseJsonObject(raw: string | null | undefined): Record<string, unknown> | null {
	if (!raw) return null;
	try {
		const parsed = JSON.parse(raw) as unknown;
		if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
			return parsed as Record<string, unknown>;
		}
	} catch {
		// ignore
	}
	return null;
}

/**
 * 解析路由与供应商，得到实际上游根 URL 与密钥（Playground 专用，不落库）。
 * 始终使用该供应商的单键 `providers.api_key`。
 */
export async function resolvePlaygroundRoute(
	repos: GatewayRepositories,
	routeId: string,
	request?: Pick<PlaygroundInvokeInput, 'body' | 'sessionScope'>,
): Promise<PlaygroundResolvedRoute> {
	const id = String(routeId ?? '').trim();
	if (!id) {
		throw badRequest('routeId is required');
	}

	const row = await repos.routes.getModelRouteRowById(id);
	if (!row) {
		throw notFound('Route not found');
	}

	return resolvePlaygroundRouteFields(repos, row, false, request);
}

async function resolvePlaygroundRouteFields(
	repos: GatewayRepositories,
	row: Pick<
		PlaygroundRouteDraft,
		'model_id' | 'provider_id' | 'provider_model_name' | 'upstream_protocol' | 'custom_params'
	> & { upstream_operation?: string; adapter?: string },
	isDraft = false,
	request?: Pick<PlaygroundInvokeInput, 'body' | 'sessionScope'>,
): Promise<PlaygroundResolvedRoute> {
	const provider = await repos.providers.getProviderById(row.provider_id);
	if (!provider) {
		throw badRequest('Provider not found for this route');
	}
	// 调试台 / 快速测试允许直连处于停用状态的供应商（方便上线前验证与故障排查，不影响线上代理隔离停用供应商）。

	const keyRow = await repos.providers.getProviderApiKeyPlaintext(provider.id);
	const apiKey = keyRow?.api_key?.trim() ?? '';
	if (!apiKey || isPendingProviderImportApiKey(apiKey)) {
		throw badRequest('Provider has no usable API key configured');
	}

	let protocol: UpstreamProtocol;
	try {
		protocol = normalizeUpstreamProtocol(String(row.upstream_protocol ?? 'openai'));
	} catch (e) {
		throw badRequest(e instanceof Error ? e.message : 'Invalid upstream_protocol');
	}

	if (isDraft && !providerSupportsUpstreamProtocol(protocol, provider)) {
		throw badRequest(`Provider has no base URL for upstream protocol "${protocol}".`);
	}
	const providerEndpoints = parseProviderEndpoints(provider);

	/**
	 * 先按原有语义校验 Route 的 `custom_params` 是否为合法 JSON——Playground 面向正在编辑配置的用户，
	 * 草稿里的坏 JSON 应该直接报错，而不是像线上请求那样静默降级（那样用户永远不知道自己写错了）。
	 * 校验通过后，再用与 `model-router.ts` 相同的合并逻辑计算有效参数
	 * （Provider 默认值 + Route 值），保证调试台预览与线上真实请求永远用同一套合并结果。
	 */
	const routeCustomParamsForValidation = parseJsonObject(row.custom_params);
	if (row.custom_params && !routeCustomParamsForValidation) {
		throw badRequest('Invalid custom_params JSON on route');
	}
	const customParamsLayers = resolveCustomParamsLayers(provider.custom_params, row.custom_params, protocol, {
		providerId: provider.id,
	});
	let customParams = customParamsLayers.effective;
	if (hasSessionIdTemplate(customParams)) {
		// The outer HTTP headers belong to the Admin session, not the simulated client.
		const session = await resolveSessionId({ body: request?.body, scope: request?.sessionScope });
		customParams = overlayClientHeadersOnRouteCustomParams(customParams, { sessionId: session.id });
	}

	const model = await repos.models.getModelDetailWithRouteCounts(row.model_id);
	if (isDraft && !model) throw badRequest('Model not found');
	const modelKind: ModelKind = model
		? resolveModelKind({
				output_modalities: model.output_modalities as string | null | undefined,
				input_modalities: model.input_modalities as string | null | undefined,
				pricing_profile: model.pricing_profile as string | null | undefined,
		  })
		: 'llm';

	return {
		upstreamProtocol: protocol,
		upstreamOperation: String(row.upstream_operation ?? '*'),
		adapter: String(row.adapter ?? 'passthrough'),
		providerEndpoints,
		providerId: provider.id,
		providerApiKey: apiKey,
		providerModelName: row.provider_model_name,
		customParams,
		customParamsLayers,
		modelKind,
	};
}

/** 服务账号 JSON 换成 access token，并强制 Gemini 走 Bearer。 */
export async function applyPlaygroundUpstreamCredential(
	route: PlaygroundResolvedRoute,
): Promise<PlaygroundResolvedRoute> {
	try {
		const resolved = await resolveProviderUpstreamSecret(route.providerApiKey);
		if (!resolved.isServiceAccount) return route;
		const gemini = route.providerEndpoints.gemini;
		return {
			...route,
			providerApiKey: resolved.secret,
			providerEndpoints: {
				...route.providerEndpoints,
				...(gemini ? { gemini: { ...gemini, auth: 'bearer' as const } } : {}),
			},
		};
	} catch (e) {
		throw badRequest(e instanceof Error ? e.message : 'Failed to resolve provider credential');
	}
}

function stripApiKeyFromUrlForHeader(urlString: string): string {
	try {
		const u = new URL(urlString);
		if (u.searchParams.has('key')) {
			u.searchParams.set('key', '(redacted)');
		}
		return u.toString();
	} catch {
		return urlString.replace(/([?&])key=[^&]*/gi, '$1key=(redacted)');
	}
}

/** Playground Gemini 分支：按 endpoints 解析 URL 与 headers（与 Proxy 一致）。 */
export function buildPlaygroundGeminiUpstreamRequest(
	route: PlaygroundResolvedRoute,
	action: GeminiContentAction | GeminiEmbedAction,
): { url: string; headers: Record<string, string> } {
	const capability = action === 'embedContent' || action === 'batchEmbedContents' ? 'models.embed' : 'models.generate';
	const resolvedUrl = resolveUpstreamEndpoint('gemini', capability, route.providerEndpoints, {
		model: route.providerModelName,
		action,
		providerId: route.providerId,
	});
	const { url, headers } = prepareGeminiUpstreamFetch({
		resolvedUrl,
		modelName: route.providerModelName,
		action,
		apiKey: route.providerApiKey,
		auth: resolveGeminiAuthForUpstreamSecret(
			route.providerEndpoints.gemini?.auth,
			isGcpServiceAccountJson(route.providerApiKey)
		),
	});
	return { url: url.toString(), headers };
}

export type PlaygroundInvokeInput = (
	| { routeId: string; routeDraft?: never }
	| { routeId?: never; routeDraft: unknown }
) & {
	body: Record<string, unknown>;
	sessionScope?: string;
	/** 仅 `upstream_protocol === gemini` 时使用；缺省为 `generateContent`。 */
	geminiAction?: GeminiContentAction;
	/** Gemini 向量：缺省按 body 是否含 `requests` 推断 */
	geminiEmbedAction?: GeminiEmbedAction;
	/**
	 * Image models: `generations` (JSON) or `edits` (multipart).
	 * Default: generations when `modelKind === 'image'`, otherwise ignored.
	 * For edits, `body.image` / `body.images` should be data URL string(s).
	 */
	imageOperation?: ImageOperation;
	includeRequestSources?: boolean;
};

type DecodedEditImage = {
	filename: string;
	mimeType: string;
	bytes: Uint8Array;
};

function decodeDataUrlImage(raw: string, fallbackName: string): DecodedEditImage | { error: string } {
	const trimmed = raw.trim();
	const m = /^data:([^;]+);base64,(.+)$/i.exec(trimmed);
	if (!m) {
		return { error: `image must be a data URL (got ${fallbackName})` };
	}
	const mimeType = m[1].trim() || 'application/octet-stream';
	const b64 = m[2].replace(/\s/g, '');
	let binary: string;
	try {
		binary = atob(b64);
	} catch {
		return { error: `invalid base64 in ${fallbackName}` };
	}
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) {
		bytes[i] = binary.charCodeAt(i);
	}
	if (bytes.byteLength > IMAGE_MAX_BYTES_PER_FILE) {
		return {
			error: `each image must be at most ${IMAGE_MAX_BYTES_PER_FILE} bytes`,
		};
	}
	const ext =
		mimeType.includes('jpeg') || mimeType.includes('jpg') ? 'jpg' : mimeType.includes('webp') ? 'webp' : 'png';
	return {
		filename: fallbackName.includes('.') ? fallbackName : `${fallbackName}.${ext}`,
		mimeType,
		bytes,
	};
}

function collectEditImagesFromBody(
	body: Record<string, unknown>,
): { ok: true; images: DecodedEditImage[] } | { ok: false; error: string } {
	const images: DecodedEditImage[] = [];
	let total = 0;

	const push = (value: unknown, name: string): string | null => {
		if (typeof value !== 'string' || value.trim() === '') {
			return `image field ${name} must be a non-empty data URL string`;
		}
		const decoded = decodeDataUrlImage(value, name);
		if ('error' in decoded) return decoded.error;
		if (total + decoded.bytes.byteLength > IMAGE_MAX_TOTAL_UPLOAD_BYTES) {
			return `total image upload must be at most ${IMAGE_MAX_TOTAL_UPLOAD_BYTES} bytes`;
		}
		total += decoded.bytes.byteLength;
		images.push(decoded);
		return null;
	};

	const field = body.image ?? body.images;
	if (Array.isArray(field)) {
		let i = 0;
		for (const item of field) {
			const err = push(item, `image-${i++}`);
			if (err) return { ok: false, error: err };
		}
	} else if (field != null) {
		const err = push(field, 'image');
		if (err) return { ok: false, error: err };
	}

	if (images.length === 0) {
		return {
			ok: false,
			error: 'At least one reference image (data URL) is required for edits',
		};
	}
	if (images.length > IMAGE_MAX_REFERENCE_COUNT) {
		return {
			ok: false,
			error: `At most ${IMAGE_MAX_REFERENCE_COUNT} reference images are allowed`,
		};
	}
	return { ok: true, images };
}

function appendOptionalFormString(fd: FormData, key: string, value: unknown): void {
	if (value == null) return;
	if (typeof value === 'string') {
		const t = value.trim();
		if (t !== '') fd.append(key, t);
		return;
	}
	if (typeof value === 'number' && Number.isFinite(value)) {
		fd.append(key, String(value));
	}
}

type DecodedAudioFile = {
	filename: string;
	mimeType: string;
	bytes: Uint8Array;
};

/** MIME → 扩展名；勿默认 `.webm`（mp3 被标成 webm 时上游常报 invalid_audio）。 */
function extensionFromAudioMime(mimeType: string): string {
	const m = mimeType.trim().toLowerCase();
	if (m.includes('mpeg') || m === 'audio/mp3') return 'mp3';
	if (m.includes('mp4') || m.includes('m4a')) return 'm4a';
	if (m.includes('wav') || m.includes('wave') || m.includes('x-wav')) return 'wav';
	if (m.includes('ogg')) return 'ogg';
	if (m.includes('flac')) return 'flac';
	if (m.includes('webm')) return 'webm';
	return 'bin';
}

/**
 * 上游 multipart Content-Disposition 对非 ASCII 文件名不友好时易拒识。
 * 有安全 ASCII 名则保留；否则退回 `audio.<ext>`（扩展名与 MIME 对齐）。
 */
function resolveAudioUploadFilename(preferredName: string, mimeType: string): string {
	const ext = extensionFromAudioMime(mimeType);
	const raw = preferredName.trim();
	if (raw && /^[\x20-\x7E]+$/.test(raw) && /\.[A-Za-z0-9]+$/.test(raw)) {
		return raw;
	}
	if (raw && /^[\x20-\x7E]+$/.test(raw) && !raw.includes('.')) {
		return `${raw}.${ext}`;
	}
	return `audio.${ext}`;
}

function decodeDataUrlAudio(raw: string, fallbackName: string): DecodedAudioFile | { error: string } {
	const trimmed = raw.trim();
	const m = /^data:([^;]+);base64,(.+)$/i.exec(trimmed);
	if (!m) {
		return { error: `file must be a data URL (got ${fallbackName})` };
	}
	const mimeType = m[1].trim() || 'application/octet-stream';
	const b64 = m[2].replace(/\s/g, '');
	let binary: string;
	try {
		binary = atob(b64);
	} catch {
		return { error: `invalid base64 in ${fallbackName}` };
	}
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) {
		bytes[i] = binary.charCodeAt(i);
	}
	if (bytes.byteLength > AUDIO_MAX_BYTES_PER_FILE) {
		return {
			error: `audio file must be at most ${AUDIO_MAX_BYTES_PER_FILE} bytes`,
		};
	}
	return {
		filename: resolveAudioUploadFilename(fallbackName, mimeType),
		mimeType,
		bytes,
	};
}

function collectAudioFileFromBody(
	body: Record<string, unknown>,
): { ok: true; file: DecodedAudioFile } | { ok: false; error: string } {
	const field = body.file ?? body.audio;
	if (typeof field !== 'string' || field.trim() === '') {
		return {
			ok: false,
			error: 'Audio transcriptions require body.file as a data URL string',
		};
	}
	const preferredName =
		typeof body.file_name === 'string' && body.file_name.trim()
			? body.file_name.trim()
			: typeof body.filename === 'string' && body.filename.trim()
			? body.filename.trim()
			: 'audio';
	const decoded = decodeDataUrlAudio(field, preferredName);
	if ('error' in decoded) return { ok: false, error: decoded.error };
	return { ok: true, file: decoded };
}

const DASHSCOPE_SYNC_ASR_MAX_DATA_URL_BYTES = 10 * 1024 * 1024;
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

/** Fun-ASR 文件 API 要求显式 format，优先按 MIME，无法识别时才读取文件扩展名。 */
function resolvePlaygroundFunAsrFormat(file: DecodedAudioFile): string {
	const mimeFormat = extensionFromAudioMime(file.mimeType);
	if (FUN_ASR_FILE_FORMATS.has(mimeFormat)) return mimeFormat;
	const filenameFormat = file.filename.match(/\.([A-Za-z0-9]+)$/)?.[1]?.toLowerCase() ?? '';
	if (FUN_ASR_FILE_FORMATS.has(filenameFormat)) return filenameFormat;
	throw badRequest(
		`DashScope Fun-ASR file format cannot be derived from MIME ${JSON.stringify(
			file.mimeType,
		)} and filename ${JSON.stringify(file.filename)}`,
	);
}

export type PlaygroundDashScopeSyncAsrRequest = {
	url: string;
	headers: Record<string, string>;
	bodyText: string;
	/** 仅供调试台展示；音频二进制必须摘要化，不能塞进响应头。 */
	wireBodyJson: string;
};

export type PlaygroundDashScopeSpeechRequest = {
	url: string;
	headers: Record<string, string>;
	bodyText: string;
	wireBodyJson: string;
};

export type PlaygroundOpenAiSpeechRequest = {
	url: string;
	headers: Record<string, string>;
	bodyText: string;
	wireBodyJson: string;
};

/** 调试台按 OpenAI `/audio/speech` 契约构造 JSON TTS 请求，避免误走 ASR multipart 分支。 */
export function buildPlaygroundOpenAiSpeechRequest(
	route: PlaygroundResolvedRoute,
	body: Record<string, unknown>,
): PlaygroundOpenAiSpeechRequest {
	if (route.upstreamOperation !== 'audio.speech') {
		throw badRequest(`Playground does not support OpenAI TTS operation ${JSON.stringify(route.upstreamOperation)}`);
	}
	const upstreamBody = applyPlaygroundUpstreamBody({
		route,
		built: {
			model: route.providerModelName,
			input: body.input,
			voice: body.voice,
			response_format: body.response_format,
			speed: body.speed,
			stream_format: body.stream_format,
			...(typeof body.instructions === 'string' ? { instructions: body.instructions } : {}),
		},
		extras: playgroundExtraFields(body, AUDIO_SPEECH_KNOWN_KEYS),
	});
	const url = resolveUpstreamEndpoint('openai', 'audio.speech', route.providerEndpoints, {
		providerId: route.providerId,
	});
	return {
		url,
		headers: {
			'Content-Type': 'application/json',
			Authorization: `Bearer ${route.providerApiKey}`,
		},
		bodyText: JSON.stringify(upstreamBody),
		wireBodyJson: JSON.stringify(upstreamBody, null, 2),
	};
}

/** 透传调试台：原样转发编辑器 JSON，只替换 model。 */
export function buildPlaygroundDashScopeNativePassthrough(
	route: PlaygroundResolvedRoute,
	body: Record<string, unknown>,
): PlaygroundDashScopeSpeechRequest {
	const operation = route.upstreamOperation;
	const capability =
		operation === 'audio.speech' || operation === 'audio.speech.stream'
			? 'audio.speech'
			: operation === 'audio.transcriptions.async'
				? 'audio.transcriptions'
				: operation === 'images.generations.multimodal'
					? 'images.generations.multimodal'
					: operation === 'audio.speech.multimodal'
						? 'audio.speech.multimodal'
						: operation === 'audio.transcriptions.multimodal'
							? 'audio.transcriptions.multimodal'
							: null;
	if (!capability) {
		throw badRequest(`Playground does not support DashScope passthrough operation ${JSON.stringify(operation)}`);
	}
	const url = resolveUpstreamEndpoint('dashscope', capability, route.providerEndpoints, {
		providerId: route.providerId,
	});
	const upstreamBody = { ...body, model: route.providerModelName };
	const headers: Record<string, string> = {
		'Content-Type': 'application/json',
		Authorization: `Bearer ${route.providerApiKey}`,
	};
	if (operation === 'audio.speech.stream') headers['X-DashScope-SSE'] = 'enable';
	if (operation === 'audio.transcriptions.async') headers['X-DashScope-Async'] = 'enable';
	if (operation === 'audio.transcriptions.multimodal') headers['X-DashScope-SSE'] = 'disable';
	return {
		url,
		headers,
		bodyText: JSON.stringify(upstreamBody),
		wireBodyJson: JSON.stringify(redactPlaygroundAudioDataUrls(upstreamBody), null, 2),
	};
}

/** 调试台按 DashScope SpeechSynthesizer 的非流式 HTTP 契约构造 TTS 请求。 */
export function buildPlaygroundDashScopeSpeechRequest(
	route: PlaygroundResolvedRoute,
	body: Record<string, unknown>,
): PlaygroundDashScopeSpeechRequest {
	if (route.upstreamOperation !== 'audio.speech') {
		throw badRequest(`Playground does not support DashScope TTS operation ${JSON.stringify(route.upstreamOperation)}`);
	}
	const text = typeof body.input === 'string' ? body.input : '';
	if (!text.trim()) throw badRequest('DashScope TTS input must be a non-empty string');
	const voice =
		typeof body.voice === 'string'
			? body.voice.trim()
			: body.voice != null && typeof body.voice === 'object' && !Array.isArray(body.voice)
			? String((body.voice as Record<string, unknown>).id ?? '').trim()
			: '';
	if (!voice) throw badRequest('DashScope TTS voice is required');
	const responseFormat = typeof body.response_format === 'string' ? body.response_format : 'mp3';
	if (!['mp3', 'opus', 'wav', 'pcm'].includes(responseFormat)) {
		throw badRequest(`DashScope SpeechSynthesizer does not support response_format=${responseFormat}`);
	}
	const rate = body.speed == null ? 1 : Number(body.speed);
	if (!Number.isFinite(rate) || rate < 0.5 || rate > 2) {
		throw badRequest('DashScope SpeechSynthesizer speed must be between 0.5 and 2.0');
	}
	const input: Record<string, unknown> = {
		text,
		voice,
		format: responseFormat,
		rate,
	};
	if (typeof body.instructions === 'string' && body.instructions.trim()) {
		input.instruction = body.instructions;
	}
	const upstreamBody = applyPlaygroundUpstreamBody({
		route,
		built: {
			model: route.providerModelName,
			input,
		},
		extras: playgroundExtraFields(body, AUDIO_SPEECH_KNOWN_KEYS),
	});
	const appliedInput = upstreamBody.input;
	const appliedRate =
		appliedInput != null && typeof appliedInput === 'object' && !Array.isArray(appliedInput)
			? Number((appliedInput as Record<string, unknown>).rate)
			: Number.NaN;
	if (!Number.isFinite(appliedRate) || appliedRate < 0.5 || appliedRate > 2) {
		throw badRequest('DashScope SpeechSynthesizer speed must be between 0.5 and 2.0');
	}
	const url = resolveUpstreamEndpoint('dashscope', 'audio.speech', route.providerEndpoints, {
		providerId: route.providerId,
	});
	return {
		url,
		headers: {
			'Content-Type': 'application/json',
			Authorization: `Bearer ${route.providerApiKey}`,
		},
		bodyText: JSON.stringify(upstreamBody),
		wireBodyJson: JSON.stringify(upstreamBody, null, 2),
	};
}

function redactPlaygroundAudioDataUrls(value: unknown): unknown {
	if (typeof value === 'string' && value.startsWith('data:') && value.includes(';base64,')) {
		return `[redacted data-url ${value.length} chars]`;
	}
	if (Array.isArray(value)) return value.map(redactPlaygroundAudioDataUrls);
	if (value != null && typeof value === 'object') {
		const out: Record<string, unknown> = {};
		for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
			out[key] = redactPlaygroundAudioDataUrls(nested);
		}
		return out;
	}
	return value;
}

/**
 * 调试台直连上游，不经过 Proxy；这里必须按路由 Adapter 生成与 Proxy 相同的同步 ASR wire body。
 */
export function buildPlaygroundDashScopeSyncAsrRequest(
	route: PlaygroundResolvedRoute,
	body: Record<string, unknown>,
): PlaygroundDashScopeSyncAsrRequest {
	if (route.upstreamOperation !== 'audio.transcriptions.multimodal') {
		throw badRequest(`Playground does not support DashScope ASR operation ${JSON.stringify(route.upstreamOperation)}`);
	}
	if (route.adapter === 'passthrough') {
		const url = resolveUpstreamEndpoint('dashscope', 'audio.transcriptions.multimodal', route.providerEndpoints, {
			providerId: route.providerId,
		});
		const upstreamBody = {
			...body,
			model: route.providerModelName,
		};
		return {
			url,
			headers: {
				'Content-Type': 'application/json',
				Authorization: `Bearer ${route.providerApiKey}`,
				'X-DashScope-SSE': 'disable',
			},
			bodyText: JSON.stringify(upstreamBody),
			wireBodyJson: JSON.stringify(redactPlaygroundAudioDataUrls(upstreamBody), null, 2),
		};
	}
	if (
		route.adapter !== 'dashscope-asr-qwen-file' &&
		route.adapter !== 'dashscope-asr-qwen-audio-file' &&
		route.adapter !== 'dashscope-asr-fun-file'
	) {
		throw badRequest(`Playground does not support DashScope audio adapter ${JSON.stringify(route.adapter)}`);
	}

	const collected = collectAudioFileFromBody(body);
	if (!collected.ok) throw badRequest(collected.error);
	const rawAudio = body.file ?? body.audio;
	const dataUrl = typeof rawAudio === 'string' ? rawAudio.trim() : '';
	if (dataUrl.length > DASHSCOPE_SYNC_ASR_MAX_DATA_URL_BYTES) {
		throw badRequest(
			`DashScope synchronous ASR Data URL must be at most ${DASHSCOPE_SYNC_ASR_MAX_DATA_URL_BYTES} bytes`,
		);
	}

	const url = resolveUpstreamEndpoint('dashscope', 'audio.transcriptions.multimodal', route.providerEndpoints, {
		providerId: route.providerId,
	});
	const headers: Record<string, string> = {
		'Content-Type': 'application/json',
		Authorization: `Bearer ${route.providerApiKey}`,
	};
	let upstreamBody: Record<string, unknown>;
	let wireBody: Record<string, unknown>;
	const audioSummary = `${collected.file.filename} (${collected.file.bytes.byteLength} bytes, ${collected.file.mimeType})`;

	if (route.adapter === 'dashscope-asr-qwen-audio-file') {
		const language = typeof body.language === 'string' ? body.language.trim() : '';
		const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
		const content: Array<Record<string, unknown>> = [];
		if (prompt) content.push({ type: 'input_text', text: prompt });
		content.push({ type: 'input_audio', input_audio: { data: dataUrl } });
		upstreamBody = {
			model: route.providerModelName,
			input: { messages: [{ role: 'user', content }] },
			parameters: {
				...routeCustomParamsBody(route.customParams),
				format: resolvePlaygroundFunAsrFormat(collected.file),
				...(language ? { language_hints: [language] } : {}),
			},
		};
		const wireContent = content.map((part) =>
			part.type === 'input_audio' ? { type: 'input_audio', input_audio: { data: audioSummary } } : part,
		);
		wireBody = {
			...upstreamBody,
			input: { messages: [{ role: 'user', content: wireContent }] },
		};
		headers['X-DashScope-SSE'] = 'disable';
	} else if (route.adapter === 'dashscope-asr-fun-file') {
		const language = typeof body.language === 'string' ? body.language.trim() : '';
		const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
		if (language) {
			throw badRequest('DashScope Fun-ASR file API does not support the OpenAI language field');
		}
		if (prompt) {
			throw badRequest('DashScope Fun-ASR file API does not support the OpenAI prompt field');
		}
		upstreamBody = {
			model: route.providerModelName,
			input: {
				messages: [{ role: 'user', content: [{ audio: dataUrl }] }],
			},
			parameters: {
				...routeCustomParamsBody(route.customParams),
				format: resolvePlaygroundFunAsrFormat(collected.file),
			},
			resources: [],
		};
		wireBody = {
			...upstreamBody,
			input: {
				messages: [{ role: 'user', content: [{ audio: audioSummary }] }],
			},
		};
		// Fun-ASR 非流式调用只返回最终识别结果，便于调试台直接展示 JSON。
		headers['X-DashScope-SSE'] = 'disable';
	} else {
		const configuredAsrOptions = routeCustomParamsBody(route.customParams).asr_options;
		if (configuredAsrOptions != null && !isPlainObject(configuredAsrOptions)) {
			throw badRequest('DashScope route custom_params.asr_options must be an object');
		}
		const messages: Array<Record<string, unknown>> = [];
		const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
		if (prompt) messages.push({ role: 'system', content: [{ text: prompt }] });
		messages.push({ role: 'user', content: [{ audio: dataUrl }] });
		const language = typeof body.language === 'string' ? body.language.trim() : '';
		upstreamBody = {
			model: route.providerModelName,
			input: { messages },
			parameters: {
				...routeCustomParamsBody(route.customParams),
				asr_options: {
					...(configuredAsrOptions ?? {}),
					...(language ? { language } : {}),
				},
			},
		};
		wireBody = {
			...upstreamBody,
			input: {
				messages: messages.map((message, index) =>
					index === messages.length - 1 ? { role: 'user', content: [{ audio: audioSummary }] } : message,
				),
			},
		};
	}

	const { file_name: _playgroundFileName, audio: _playgroundAudio, ...transcriptionFields } = body;
	const extras = playgroundExtraFields(transcriptionFields, AUDIO_TRANSCRIPTION_KNOWN_KEYS);
	upstreamBody = applyPlaygroundUpstreamBody({
		route,
		built: upstreamBody,
		extras,
		customParams: null,
	});
	wireBody = applyPlaygroundUpstreamBody({
		route,
		built: wireBody,
		extras,
		customParams: null,
	});

	return {
		url,
		headers,
		bodyText: JSON.stringify(upstreamBody),
		wireBodyJson: JSON.stringify(wireBody, null, 2),
	};
}

/** 调试台异步 filetrans：只接受公网 file_url，提交官方 `file_urls` + `language_hints`。 */
export function buildPlaygroundDashScopeAsyncAsrRequest(
	route: PlaygroundResolvedRoute,
	body: Record<string, unknown>,
): PlaygroundDashScopeSyncAsrRequest {
	if (route.upstreamOperation !== 'audio.transcriptions.async' || !isDashScopeAsyncFileAdapter(route.adapter)) {
		throw badRequest(`Playground does not support DashScope async adapter ${JSON.stringify(route.adapter)}`);
	}
	const fileUrl = typeof body.file_url === 'string' ? body.file_url.trim() : '';
	if (!fileUrl) {
		throw badRequest('DashScope asynchronous ASR requires a public file_url');
	}
	try {
		const parsed = new URL(fileUrl);
		if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:' && parsed.protocol !== 'oss:') {
			throw new Error('unsupported scheme');
		}
	} catch {
		throw badRequest('file_url must be a valid http(s) or oss URL');
	}
	const language = typeof body.language === 'string' ? body.language.trim() : '';
	const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
	const parameters = { ...routeCustomParamsBody(route.customParams) };
	delete parameters.asr_options;
	const upstreamBody = applyPlaygroundUpstreamBody({
		route,
		built: {
		model: route.providerModelName,
		input: {
			file_urls: [fileUrl],
			...(prompt
				? {
						context: [
							{
								role: 'user',
								content: [{ type: 'input_text', text: prompt }],
							},
						],
				  }
				: {}),
		},
		parameters: {
			...parameters,
			...(language ? { language_hints: [language] } : {}),
		},
		},
		extras: playgroundExtraFields(
			(({ file_name: _playgroundFileName, audio: _playgroundAudio, ...fields }) => fields)(body),
			AUDIO_TRANSCRIPTION_KNOWN_KEYS,
		),
		customParams: null,
	});
	const url = resolveUpstreamEndpoint('dashscope', 'audio.transcriptions', route.providerEndpoints, {
		providerId: route.providerId,
	});
	return {
		url,
		headers: {
			'Content-Type': 'application/json',
			Authorization: `Bearer ${route.providerApiKey}`,
			'X-DashScope-Async': 'enable',
		},
		bodyText: JSON.stringify(upstreamBody),
		wireBodyJson: JSON.stringify(upstreamBody, null, 2),
	};
}

async function pollPlaygroundDashScopeAsyncAsr(
	route: PlaygroundResolvedRoute,
	submitResponse: Response,
	requestSignal?: AbortSignal,
): Promise<Response> {
	const submitBody = (await submitResponse.json()) as unknown;
	const output = isPlainObject(submitBody) && isPlainObject(submitBody.output) ? submitBody.output : null;
	const taskId = output && typeof output.task_id === 'string' ? output.task_id.trim() : '';
	if (!taskId) {
		throw new AdminServiceError(502, 'DashScope asynchronous ASR response has no task_id');
	}
	const queryUrl = resolveUpstreamEndpoint('dashscope', 'audio.transcriptions.tasks', route.providerEndpoints, {
		providerId: route.providerId,
		taskId,
	});
	for (let attempt = 0; attempt < 60; attempt++) {
		await new Promise<void>((resolve, reject) => {
			const timer = setTimeout(resolve, 1000);
			const onAbort = () => {
				clearTimeout(timer);
				reject(new DOMException('Aborted', 'AbortError'));
			};
			if (requestSignal?.aborted) {
				onAbort();
				return;
			}
			requestSignal?.addEventListener('abort', onAbort, { once: true });
		});
		const queryResponse = await fetch(queryUrl, {
			method: 'GET',
			headers: applyRouteExtraHeaders({ Authorization: `Bearer ${route.providerApiKey}` }, route.customParams),
			signal: requestSignal,
		});
		const queryBody = (await queryResponse.json()) as unknown;
		if (!queryResponse.ok) {
			return new Response(JSON.stringify(queryBody), {
				status: queryResponse.status,
				headers: { 'Content-Type': 'application/json' },
			});
		}
		const taskOutput = isPlainObject(queryBody) && isPlainObject(queryBody.output) ? queryBody.output : null;
		const status = taskOutput && typeof taskOutput.task_status === 'string' ? taskOutput.task_status : '';
		if (status === 'PENDING' || status === 'RUNNING') continue;
		if (status !== 'SUCCEEDED') {
			return new Response(JSON.stringify(queryBody), {
				status: 502,
				headers: { 'Content-Type': 'application/json' },
			});
		}
		const results = taskOutput && Array.isArray(taskOutput.results) ? taskOutput.results : [];
		const first = results[0] != null && isPlainObject(results[0]) ? results[0] : null;
		const transcriptionUrl = first && typeof first.transcription_url === 'string' ? first.transcription_url : '';
		if (!transcriptionUrl) {
			throw new AdminServiceError(502, 'DashScope asynchronous ASR result has no transcription_url');
		}
		const resultResponse = await fetch(transcriptionUrl, { signal: requestSignal });
		const resultBody = (await resultResponse.json()) as unknown;
		return new Response(
			JSON.stringify({
				output: {
					text:
						isPlainObject(resultBody) && Array.isArray(resultBody.transcripts)
							? resultBody.transcripts
									.map((item) => (isPlainObject(item) && typeof item.text === 'string' ? item.text : ''))
									.filter(Boolean)
									.join('\n')
							: '',
				},
				usage: isPlainObject(queryBody) ? queryBody.usage ?? null : null,
				dashscope: { task: queryBody, result: resultBody },
			}),
			{ status: 200, headers: { 'Content-Type': 'application/json' } },
		);
	}
	throw new AdminServiceError(504, 'DashScope asynchronous ASR timed out');
}

export type PlaygroundInvokeResult = {
	response: Response;
	/** 供响应头展示（已脱敏 query 中的 key） */
	upstreamUrlForHeader: string;
	latencyMs: number;
	/** 与上游 `fetch` body 一致的 JSON 文本（合并 custom_params、写入 model 等之后） */
	upstreamWireBodyJson: string;
	/** 实际上游 fetch 请求头（密钥已脱敏） */
	upstreamWireHeaders: Record<string, string>;
	requestSourceCodes?: string;
};

function preparePlaygroundUpstreamRequest(route: PlaygroundResolvedRoute, input: PlaygroundInvokeInput) {
	const userBody = input.body;
	if (!isPlainObject(userBody)) {
		throw badRequest('body must be a JSON object');
	}

	const merged = mergePlaygroundRequestBody(route, userBody);
	let url: string;
	let headers: Record<string, string>;
	let fetchBody: BodyInit;
	let upstreamWireBodyJson: string;

	if (
		route.modelKind === 'image' &&
		route.upstreamProtocol !== 'openai' &&
		route.upstreamProtocol !== 'dashscope' &&
		route.upstreamProtocol !== 'minimax' &&
		route.upstreamProtocol !== 'volcengine' &&
		route.upstreamProtocol !== 'gemini'
	) {
		throw badRequest(
			'Image-generation models require upstream_protocol=openai, dashscope, minimax, volcengine, or gemini (Playground Images calls /images/generations, /images/edits, DashScope multimodal-generation, MiniMax image_generation, Volcengine images/generations, or Gemini generateContent).',
		);
	}
	if (
		isAudioKind(route.modelKind) &&
		route.upstreamProtocol !== 'openai' &&
		route.upstreamProtocol !== 'dashscope' &&
		route.upstreamProtocol !== 'minimax' &&
		route.upstreamProtocol !== 'elevenlabs'
	) {
		throw badRequest('Audio models require upstream_protocol=openai, dashscope, minimax, or elevenlabs.');
	}

	const imageOperation: ImageOperation | null =
		route.modelKind === 'image' ? (input.imageOperation === 'edits' ? 'edits' : 'generations') : null;

	if (
		route.modelKind === 'embedding' &&
		route.upstreamProtocol !== 'openai' &&
		route.upstreamProtocol !== 'gemini'
	) {
		throw badRequest('Embedding models require upstream_protocol=openai or gemini.');
	}

	const invokeKind = route.modelKind;

	switch (route.upstreamProtocol) {
		case 'openai': {
			if (isAudioKind(route.modelKind)) {
				if (route.upstreamOperation === 'audio.speech') {
					const request = buildPlaygroundOpenAiSpeechRequest(route, userBody);
					url = request.url;
					headers = request.headers;
					fetchBody = request.bodyText;
					upstreamWireBodyJson = request.wireBodyJson;
					break;
				}
				if (route.upstreamOperation !== 'audio.transcriptions') {
					throw badRequest(
						`Playground does not support OpenAI audio operation ${JSON.stringify(route.upstreamOperation)}`,
					);
				}
				const collected = collectAudioFileFromBody(merged);
				if (!collected.ok) throw badRequest(collected.error);
				try {
					url = resolveUpstreamEndpoint(
						'openai',
						resolveOpenaiUpstreamCapability({ kind: 'asr' }),
						route.providerEndpoints,
						{
							providerId: route.providerId,
						},
					);
				} catch (e) {
					throw badRequest(e instanceof Error ? e.message : 'Failed to resolve OpenAI audio transcriptions URL');
				}
				const fd = new FormData();
				fd.append('model', route.providerModelName);
				appendOptionalFormString(fd, 'language', merged.language);
				appendOptionalFormString(fd, 'response_format', merged.response_format);
				appendOptionalFormString(fd, 'prompt', merged.prompt);
				appendOptionalFormString(fd, 'temperature', merged.temperature);
				const copy = collected.file.bytes.buffer.slice(
					collected.file.bytes.byteOffset,
					collected.file.bytes.byteOffset + collected.file.bytes.byteLength,
				) as ArrayBuffer;
				const file = new File([copy], collected.file.filename, {
					type: collected.file.mimeType,
				});
				fd.append('file', file, collected.file.filename);
				headers = {
					Authorization: `Bearer ${route.providerApiKey}`,
				};
				fetchBody = fd;
				upstreamWireBodyJson = JSON.stringify(
					{
						__playground_multipart: true,
						operation: 'audio.transcriptions',
						model: route.providerModelName,
						language: typeof merged.language === 'string' ? merged.language : undefined,
						response_format: typeof merged.response_format === 'string' ? merged.response_format : undefined,
						file: `${collected.file.filename} (${collected.file.bytes.byteLength} bytes, ${collected.file.mimeType})`,
					},
					null,
					2,
				);
				break;
			}

			if (imageOperation === 'edits') {
				const collected = collectEditImagesFromBody(merged);
				if (!collected.ok) throw badRequest(collected.error);
				try {
					url = resolveUpstreamEndpoint(
						'openai',
						resolveOpenaiUpstreamCapability({
							kind: 'image',
							imageOperation: 'edits',
						}),
						route.providerEndpoints,
						{
							providerId: route.providerId,
						},
					);
				} catch (e) {
					throw badRequest(e instanceof Error ? e.message : 'Failed to resolve OpenAI edits URL');
				}
				const editExtras = playgroundExtraFields(userBody, IMAGE_EDIT_KNOWN_KEYS);
				if (route.adapter === 'xai-image-edit') {
					const modelName = applyVertexOpenAiModelPrefix(url, route.providerModelName);
					let xaiEditBody: Record<string, unknown>;
					try {
						const built = buildXaiImageEditBodyFromOpenAi(modelName, {
							prompt: userBody.prompt,
							n: userBody.n,
							size: userBody.size,
							quality: userBody.quality,
							response_format: userBody.response_format,
							user: userBody.user,
							images: collected.images,
						});
						xaiEditBody = applyPlaygroundUpstreamBody({
							route,
							built,
							extras: editExtras,
						});
						xaiEditBody.model = modelName;
					} catch (error) {
						if (error instanceof XaiImageOpenAiClientError) throw badRequest(error.message);
						throw error;
					}
					headers = {
						'Content-Type': 'application/json',
						Authorization: `Bearer ${route.providerApiKey}`,
					};
					fetchBody = JSON.stringify(xaiEditBody);
					const fileSummaries = collected.images.map(
						(img) => `${img.filename} (${img.bytes.byteLength} bytes, ${img.mimeType})`,
					);
					const previewBody: Record<string, unknown> = { ...xaiEditBody };
					if ('image' in previewBody) previewBody.image = fileSummaries[0];
					if ('images' in previewBody) previewBody.images = fileSummaries;
					upstreamWireBodyJson = JSON.stringify(previewBody, null, 2);
					break;
				}
				const fd = new FormData();
				fd.append('model', route.providerModelName);
				appendOptionalFormString(fd, 'prompt', merged.prompt);
				appendOptionalFormString(fd, 'n', merged.n);
				appendOptionalFormString(fd, 'size', merged.size);
				appendOptionalFormString(fd, 'quality', merged.quality);
				appendOptionalFormString(fd, 'background', merged.background);
				const fileSummaries: string[] = [];
				for (const img of collected.images) {
					const copy = img.bytes.buffer.slice(
						img.bytes.byteOffset,
						img.bytes.byteOffset + img.bytes.byteLength,
					) as ArrayBuffer;
					const file = new File([copy], img.filename, { type: img.mimeType });
					fd.append(openaiEditImageFormField(collected.images.length), file, img.filename);
					fileSummaries.push(`${img.filename} (${img.bytes.byteLength} bytes, ${img.mimeType})`);
				}
				headers = {
					Authorization: `Bearer ${route.providerApiKey}`,
				};
				fetchBody = fd;
				upstreamWireBodyJson = JSON.stringify(
					{
						__playground_multipart: true,
						operation: 'images.edits',
						model: route.providerModelName,
						prompt: typeof merged.prompt === 'string' ? merged.prompt : undefined,
						n: merged.n,
						size: merged.size,
						quality: merged.quality,
						background: merged.background,
						images: fileSummaries,
					},
					null,
					2,
				);
				break;
			}

			const capability = resolveOpenaiUpstreamCapability({
				kind: invokeKind === 'embedding' ? 'embedding' : invokeKind === 'image' ? 'image' : 'llm',
				imageOperation: imageOperation === 'generations' ? 'generations' : undefined,
				llmOperation: route.upstreamOperation === 'responses' ? 'responses' : 'chat',
			});
			try {
				url = resolveUpstreamEndpoint('openai', capability, route.providerEndpoints, {
					providerId: route.providerId,
				});
			} catch (e) {
				throw badRequest(e instanceof Error ? e.message : 'Failed to resolve OpenAI upstream URL');
			}
			headers = {
				'Content-Type': 'application/json',
				Authorization: `Bearer ${route.providerApiKey}`,
			};
			const modelName = applyVertexOpenAiModelPrefix(url, route.providerModelName);
			const { extra_body: _extraBody, ...imageBuiltBase } = userBody;
			let requestBody: Record<string, unknown>;
			if (invokeKind === 'image') {
				const imageExtras = playgroundExtraFields(userBody, IMAGE_GENERATION_KNOWN_KEYS);
				let built: Record<string, unknown>;
				try {
					if (route.adapter === 'xai-image') {
						built = buildXaiImageGenerationBodyFromOpenAi(modelName, imageBuiltBase);
					} else {
						built = { ...imageBuiltBase, model: modelName };
					}
				} catch (error) {
					if (error instanceof XaiImageOpenAiClientError) {
						throw badRequest(error.message);
					}
					throw error;
				}
				requestBody = applyPlaygroundUpstreamBody({
					route,
					built,
					extras: imageExtras,
				});
			} else {
				requestBody = {
					...merged,
					model: modelName,
				};
			}
			requestBody.model = modelName;
			// Strip accidental data-URL image fields from generations JSON
			delete requestBody.image;
			delete requestBody.images;
			fetchBody = JSON.stringify(requestBody);
			upstreamWireBodyJson = fetchBody;
			break;
		}
		case 'anthropic': {
			try {
				url = resolveUpstreamEndpoint('anthropic', 'messages', route.providerEndpoints, {
					providerId: route.providerId,
				});
			} catch (e) {
				throw badRequest(e instanceof Error ? e.message : 'Failed to resolve Anthropic upstream URL');
			}
			headers = {
				'Content-Type': 'application/json',
				'x-api-key': route.providerApiKey,
				'anthropic-version': '2023-06-01',
			};
			const requestBody = { ...merged, model: route.providerModelName };
			fetchBody = JSON.stringify(requestBody);
			upstreamWireBodyJson = fetchBody;
			break;
		}
		case 'gemini': {
			if (route.modelKind === 'embedding') {
				const embedAction: GeminiEmbedAction =
					input.geminiEmbedAction ?? (Array.isArray(merged.requests) ? 'batchEmbedContents' : 'embedContent');
				let embedRequest: { url: string; headers: Record<string, string> };
				try {
					embedRequest = buildPlaygroundGeminiUpstreamRequest(route, embedAction);
				} catch (e) {
					throw badRequest(e instanceof Error ? e.message : 'Failed to resolve Gemini embed URL');
				}
				url = embedRequest.url;
				headers = embedRequest.headers;
				const embedModel = `models/${route.providerModelName}`;
				const embedBody: Record<string, unknown> = { ...merged };
				if (embedAction === 'batchEmbedContents' && Array.isArray(embedBody.requests)) {
					embedBody.requests = embedBody.requests.map((item) =>
						isPlainObject(item) ? { ...item, model: embedModel } : item,
					);
				} else if ('model' in embedBody) {
					embedBody.model = embedModel;
				}
				fetchBody = JSON.stringify(embedBody);
				upstreamWireBodyJson = fetchBody;
				break;
			}
			const action: GeminiContentAction = route.modelKind === 'image'
				? 'generateContent'
				: input.geminiAction === 'streamGenerateContent'
					? 'streamGenerateContent'
					: 'generateContent';
			let geminiRequest: { url: string; headers: Record<string, string> };
			try {
				geminiRequest = buildPlaygroundGeminiUpstreamRequest(route, action);
			} catch (e) {
				throw badRequest(e instanceof Error ? e.message : 'Failed to resolve Gemini upstream URL');
			}
			url = geminiRequest.url;
			headers = geminiRequest.headers;
			if (route.adapter === 'gemini-image') {
				try {
					fetchBody = JSON.stringify(
						applyPlaygroundUpstreamBody({
							route,
							built: buildGeminiImageBodyFromOpenAi(userBody),
							extras: playgroundExtraFields(userBody, IMAGE_GENERATION_KNOWN_KEYS),
						}),
					);
				} catch (error) {
					if (error instanceof GeminiOpenAiImageClientError) throw badRequest(error.message);
					throw error;
				}
			} else {
				fetchBody = JSON.stringify(merged);
			}
			upstreamWireBodyJson = fetchBody;
			break;
		}
		case 'dashscope': {
			if (route.adapter === 'passthrough') {
				const request = buildPlaygroundDashScopeNativePassthrough(route, merged);
				url = request.url;
				headers = request.headers;
				fetchBody = request.bodyText;
				upstreamWireBodyJson = request.wireBodyJson;
				break;
			}
			if (route.modelKind === 'image') {
				if (imageOperation === 'edits') {
					throw badRequest(
						'DashScope image routes only support generations (use JSON image for image-to-image).',
					);
				}
				const request = buildPlaygroundDashScopeImageRequest(route, userBody);
				url = request.url;
				headers = request.headers;
				fetchBody = request.bodyText;
				upstreamWireBodyJson = request.wireBodyJson;
				break;
			}
			if (!isAudioKind(route.modelKind)) {
				throw badRequest('DashScope Playground routes must use an image or audio catalog model');
			}
			if (route.upstreamOperation === 'audio.speech') {
				const request = buildPlaygroundDashScopeSpeechRequest(route, userBody);
				url = request.url;
				headers = request.headers;
				fetchBody = request.bodyText;
				upstreamWireBodyJson = request.wireBodyJson;
				break;
			}
			if (route.upstreamOperation === 'audio.transcriptions.async') {
				const request = buildPlaygroundDashScopeAsyncAsrRequest(route, userBody);
				url = request.url;
				headers = request.headers;
				fetchBody = request.bodyText;
				upstreamWireBodyJson = request.wireBodyJson;
				break;
			}
			const request = buildPlaygroundDashScopeSyncAsrRequest(route, userBody);
			url = request.url;
			headers = request.headers;
			fetchBody = request.bodyText;
			upstreamWireBodyJson = request.wireBodyJson;
			break;
		}
		case 'volcengine': {
			if (route.adapter === 'volcengine-image') {
				let upstreamBody: Record<string, unknown>;
				try {
					upstreamBody = applyPlaygroundUpstreamBody({
						route,
						built: buildVolcengineImageBodyFromOpenAi(route.providerModelName, userBody),
						extras: playgroundExtraFields(userBody, IMAGE_GENERATION_KNOWN_KEYS),
					});
					upstreamBody.model = route.providerModelName;
				} catch (error) {
					if (error instanceof VolcengineOpenAiClientError) throw badRequest(error.message);
					throw error;
				}
				try {
					url = resolveUpstreamEndpoint('volcengine', 'images.generations', route.providerEndpoints, {
						providerId: route.providerId,
					});
				} catch (e) {
					throw badRequest(e instanceof Error ? e.message : 'Failed to resolve Volcengine upstream URL');
				}
				headers = {
					'Content-Type': 'application/json',
					Authorization: `Bearer ${route.providerApiKey}`,
				};
				fetchBody = JSON.stringify(upstreamBody);
				upstreamWireBodyJson = fetchBody;
				break;
			}
			if (route.modelKind !== 'image' || route.upstreamOperation !== 'images.generations' || route.adapter !== 'passthrough') {
				throw badRequest('Volcengine Playground routes only support passthrough images.generations');
			}
			try {
				url = resolveUpstreamEndpoint('volcengine', 'images.generations', route.providerEndpoints, {
					providerId: route.providerId,
				});
			} catch (e) {
				throw badRequest(e instanceof Error ? e.message : 'Failed to resolve Volcengine upstream URL');
			}
			headers = {
				'Content-Type': 'application/json',
				Authorization: `Bearer ${route.providerApiKey}`,
			};
			const requestBody = { ...merged, model: route.providerModelName };
			fetchBody = JSON.stringify(requestBody);
			upstreamWireBodyJson = fetchBody;
			break;
		}
		case 'minimax': {
			const passthrough = route.adapter === 'passthrough';
			if (route.adapter === 'minimax-tts' || route.adapter === 'minimax-image') {
				let upstreamBody: Record<string, unknown>;
				try {
					const built =
						route.adapter === 'minimax-tts'
							? buildMiniMaxT2aBodyFromOpenAi({
									model: route.providerModelName,
									text: typeof userBody.input === 'string' ? userBody.input : '',
									voiceId:
										typeof userBody.voice === 'string'
											? userBody.voice.trim()
											: userBody.voice != null && typeof userBody.voice === 'object' && !Array.isArray(userBody.voice)
												? String((userBody.voice as Record<string, unknown>).id ?? '').trim()
												: '',
									responseFormat: typeof userBody.response_format === 'string' ? userBody.response_format : 'mp3',
									speed: userBody.speed == null ? 1 : Number(userBody.speed),
									stream: userBody.stream_format === 'sse' || userBody.stream === true,
									instructions: typeof userBody.instructions === 'string' ? userBody.instructions : undefined,
								})
							: buildMiniMaxImageBodyFromOpenAi(route.providerModelName, userBody);
					upstreamBody = applyPlaygroundUpstreamBody({
						route,
						built,
						extras: playgroundExtraFields(
							userBody,
							route.adapter === 'minimax-tts' ? AUDIO_SPEECH_KNOWN_KEYS : IMAGE_GENERATION_KNOWN_KEYS,
						),
					});
					if (route.adapter === 'minimax-tts') {
						upstreamBody = fillMiniMaxSpeechDefaults(upstreamBody);
					}
					upstreamBody.model = route.providerModelName;
				} catch (error) {
					if (error instanceof MiniMaxOpenAiClientError) throw badRequest(error.message);
					throw error;
				}
				const capability = route.adapter === 'minimax-tts' ? 'audio.speech' : 'images.generations.legacy';
				try {
					url =
						capability === 'images.generations.legacy'
							? resolveMiniMaxLegacyImageEndpoint(route.providerEndpoints, route.providerId)
							: resolveUpstreamEndpoint('minimax', capability, route.providerEndpoints, {
									providerId: route.providerId,
								});
				} catch (e) {
					throw badRequest(e instanceof Error ? e.message : 'Failed to resolve MiniMax upstream URL');
				}
				headers = {
					'Content-Type': 'application/json',
					Authorization: `Bearer ${route.providerApiKey}`,
				};
				fetchBody = JSON.stringify(upstreamBody);
				upstreamWireBodyJson = fetchBody;
				break;
			}
			if (route.adapter === 'minimax-image-generation') {
				const { extra_body: _extraBody, ...imageBuiltBase } = userBody;
				const imageExtras = playgroundExtraFields(userBody, IMAGE_GENERATION_KNOWN_KEYS);
				let requestBody: Record<string, unknown>;
				try {
					const built = buildMiniMaxH3ImageGenerationBodyFromOpenAi(
						route.providerModelName,
						imageBuiltBase,
						imageExtras,
					);
					requestBody = stripMiniMaxH3ConflictingSize(
						applyPlaygroundUpstreamBody({
							route,
							built,
							extras: imageExtras,
						}),
					);
					requestBody.model = route.providerModelName;
				} catch (error) {
					if (error instanceof MiniMaxH3OpenAiClientError) throw badRequest(error.message);
					throw error;
				}
				try {
					url = resolveUpstreamEndpoint('minimax', 'images.generations', route.providerEndpoints, {
						providerId: route.providerId,
					});
				} catch (e) {
					throw badRequest(e instanceof Error ? e.message : 'Failed to resolve MiniMax upstream URL');
				}
				headers = {
					'Content-Type': 'application/json',
					Authorization: `Bearer ${route.providerApiKey}`,
				};
				fetchBody = JSON.stringify(requestBody);
				upstreamWireBodyJson = fetchBody;
				break;
			}
			if (route.adapter === 'minimax-image-edit') {
				try {
					url = resolveUpstreamEndpoint('minimax', 'images.edits', route.providerEndpoints, {
						providerId: route.providerId,
					});
				} catch (e) {
					throw badRequest(e instanceof Error ? e.message : 'Failed to resolve MiniMax edits URL');
				}
				const editExtras = playgroundExtraFields(userBody, IMAGE_EDIT_KNOWN_KEYS);
				const jsonRefs = Array.isArray(userBody.images);
				if (jsonRefs) {
					let editBody: Record<string, unknown>;
					try {
						const built = buildMiniMaxH3ImageEditFieldsFromOpenAi(
							route.providerModelName,
							{ jsonBody: userBody },
							editExtras,
						);
						editBody = stripMiniMaxH3ConflictingSize(
							applyPlaygroundUpstreamBody({
								route,
								built,
								extras: editExtras,
							}),
						);
						editBody.model = route.providerModelName;
					} catch (error) {
						if (error instanceof MiniMaxH3OpenAiClientError) throw badRequest(error.message);
						throw error;
					}
					headers = {
						'Content-Type': 'application/json',
						Authorization: `Bearer ${route.providerApiKey}`,
					};
					fetchBody = JSON.stringify(editBody);
					upstreamWireBodyJson = fetchBody;
					break;
				}
				const collected = collectEditImagesFromBody(merged);
				if (!collected.ok) throw badRequest(collected.error);
				let editFields: Record<string, unknown>;
				try {
					const built = buildMiniMaxH3ImageEditFieldsFromOpenAi(
						route.providerModelName,
						{
							prompt: userBody.prompt,
							n: userBody.n,
							size: userBody.size,
							output_format: userBody.output_format,
							output_compression: userBody.output_compression,
							response_format: userBody.response_format,
							user: userBody.user,
						},
						editExtras,
					);
					editFields = stripMiniMaxH3ConflictingSize(
						applyPlaygroundUpstreamBody({
							route,
							built,
							extras: editExtras,
						}),
					);
					editFields.model = route.providerModelName;
				} catch (error) {
					if (error instanceof MiniMaxH3OpenAiClientError) throw badRequest(error.message);
					throw error;
				}
				const fd = new FormData();
				fd.append('model', route.providerModelName);
				for (const [k, v] of Object.entries(editFields)) {
					if (v == null) continue;
					if (k === 'model' || k === 'mask' || k === 'image' || k === 'images' || k === 'image[]') continue;
					const text = formExtraFieldText(v);
					if (text != null) fd.append(k, text);
				}
				const fileSummaries: string[] = [];
				for (const img of collected.images) {
					const copy = img.bytes.buffer.slice(
						img.bytes.byteOffset,
						img.bytes.byteOffset + img.bytes.byteLength,
					) as ArrayBuffer;
					const file = new File([copy], img.filename, { type: img.mimeType });
					fd.append(openaiEditImageFormField(collected.images.length), file, img.filename);
					fileSummaries.push(`${img.filename} (${img.bytes.byteLength} bytes, ${img.mimeType})`);
				}
				headers = {
					Authorization: `Bearer ${route.providerApiKey}`,
				};
				fetchBody = fd;
				upstreamWireBodyJson = JSON.stringify(
					{
						__playground_multipart: true,
						operation: 'images.edits',
						...editFields,
						images: fileSummaries,
					},
					null,
					2,
				);
				break;
			}
			if (
				passthrough &&
				((isAudioKind(route.modelKind) && route.upstreamOperation === 'audio.speech') ||
					(route.modelKind === 'image' &&
						(route.upstreamOperation === 'images.generations' ||
							route.upstreamOperation === 'images.generations.legacy')))
			) {
				const capability =
					route.upstreamOperation === 'audio.speech'
						? 'audio.speech'
						: route.upstreamOperation === 'images.generations.legacy'
							? 'images.generations.legacy'
							: 'images.generations';
				try {
					url =
						capability === 'images.generations.legacy'
							? resolveMiniMaxLegacyImageEndpoint(route.providerEndpoints, route.providerId)
							: resolveUpstreamEndpoint('minimax', capability, route.providerEndpoints, {
									providerId: route.providerId,
								});
				} catch (e) {
					throw badRequest(e instanceof Error ? e.message : 'Failed to resolve MiniMax upstream URL');
				}
				headers = {
					'Content-Type': 'application/json',
					Authorization: `Bearer ${route.providerApiKey}`,
				};
				const requestBody = { ...merged, model: route.providerModelName };
				fetchBody = JSON.stringify(requestBody);
				upstreamWireBodyJson = fetchBody;
				break;
			}
			if (passthrough && route.modelKind === 'image' && route.upstreamOperation === 'images.edits') {
				try {
					url = resolveUpstreamEndpoint('minimax', 'images.edits', route.providerEndpoints, {
						providerId: route.providerId,
					});
				} catch (e) {
					throw badRequest(e instanceof Error ? e.message : 'Failed to resolve MiniMax edits URL');
				}
				if (Array.isArray(merged.images)) {
					headers = {
						'Content-Type': 'application/json',
						Authorization: `Bearer ${route.providerApiKey}`,
					};
					const requestBody = { ...merged, model: route.providerModelName };
					fetchBody = JSON.stringify(requestBody);
					upstreamWireBodyJson = fetchBody;
					break;
				}
				const collected = collectEditImagesFromBody(merged);
				if (!collected.ok) throw badRequest(collected.error);
				const fd = new FormData();
				fd.append('model', route.providerModelName);
				const previewFields: Record<string, unknown> = {
					__playground_multipart: true,
					operation: 'images.edits',
					model: route.providerModelName,
				};
				for (const [k, v] of Object.entries(merged)) {
					if (v == null) continue;
					if (k === 'model' || k === 'image' || k === 'images' || k === 'image[]') continue;
					const text = formExtraFieldText(v);
					if (text != null) {
						fd.append(k, text);
						previewFields[k] = v;
					}
				}
				const fileSummaries: string[] = [];
				for (const img of collected.images) {
					const copy = img.bytes.buffer.slice(
						img.bytes.byteOffset,
						img.bytes.byteOffset + img.bytes.byteLength,
					) as ArrayBuffer;
					const file = new File([copy], img.filename, { type: img.mimeType });
					fd.append(openaiEditImageFormField(collected.images.length), file, img.filename);
					fileSummaries.push(`${img.filename} (${img.bytes.byteLength} bytes, ${img.mimeType})`);
				}
				headers = {
					Authorization: `Bearer ${route.providerApiKey}`,
				};
				fetchBody = fd;
				upstreamWireBodyJson = JSON.stringify(
					{ ...previewFields, images: fileSummaries },
					null,
					2,
				);
				break;
			}
			if (!isAudioKind(route.modelKind) || route.upstreamOperation !== 'audio.transcriptions') {
				throw badRequest(
					'MiniMax Playground routes support audio.transcriptions, audio.speech, images.generations, images.edits, or images.generations.legacy',
				);
			}
			if (!passthrough && route.adapter !== 'minimax-asr-file') {
				throw badRequest(`Playground does not support MiniMax audio adapter ${JSON.stringify(route.adapter)}`);
			}
			const collected = collectAudioFileFromBody(merged);
			if (!collected.ok) throw badRequest(collected.error);
			try {
				url = resolveUpstreamEndpoint('minimax', 'audio.transcriptions', route.providerEndpoints, {
					providerId: route.providerId,
				});
			} catch (e) {
				throw badRequest(e instanceof Error ? e.message : 'Failed to resolve MiniMax transcription URL');
			}
			const mapped = passthrough
				? null
				: resolveMiniMaxAsrUpstreamFormat(
						typeof merged.response_format === 'string' ? merged.response_format : undefined,
					);
			const responseFormat = passthrough
				? typeof merged.response_format === 'string'
					? merged.response_format.trim()
					: ''
				: mapped!.upstreamFormat;
			const fd = new FormData();
			fd.append('model', route.providerModelName);
			if (responseFormat) fd.append('response_format', responseFormat);
			const skipped = new Set<string>([
				'model',
				'file',
				'audio',
				'file_name',
				'filename',
				'response_format',
				'language',
				...(passthrough ? [] : MINIMAX_ASR_DROPPED_FORM_KEYS),
			]);
			for (const [key, value] of Object.entries(merged)) {
				if (skipped.has(key)) continue;
				if (typeof value === 'string' && value.startsWith('data:')) continue;
				appendOptionalFormString(fd, key, value);
			}
			const copy = collected.file.bytes.buffer.slice(
				collected.file.bytes.byteOffset,
				collected.file.bytes.byteOffset + collected.file.bytes.byteLength,
			) as ArrayBuffer;
			const file = new File([copy], collected.file.filename, { type: collected.file.mimeType });
			fd.append('file', file, collected.file.filename);
			const language = typeof merged.language === 'string' ? merged.language : undefined;
			headers = {
				Authorization: `Bearer ${route.providerApiKey}`,
				...buildMiniMaxAsrHeaders({ language }),
			};
			fetchBody = fd;
			upstreamWireBodyJson = JSON.stringify(
				{
					__playground_multipart: true,
					operation: 'audio.transcriptions',
					model: route.providerModelName,
					adapter: route.adapter,
					response_format: responseFormat || undefined,
					language,
					file: `${collected.file.filename} (${collected.file.bytes.byteLength} bytes, ${collected.file.mimeType})`,
				},
				null,
				2,
			);
			break;
		}
		case 'elevenlabs': {
			if (!isAudioKind(route.modelKind)) {
				throw badRequest('ElevenLabs Playground routes must use an audio catalog model');
			}
			const passthrough = route.adapter === 'passthrough';
			if (route.upstreamOperation === 'audio.speech') {
				if (!passthrough && route.adapter !== 'elevenlabs-tts') {
					throw badRequest(`Playground does not support ElevenLabs audio adapter ${JSON.stringify(route.adapter)}`);
				}
				let voiceId: string;
				let pathSuffix: string;
				let query: Record<string, string>;
				let upstreamBody: Record<string, unknown>;
				try {
					if (passthrough) {
						// 原生透传：voice_id、variant、output_format 等路径 / query 参数从 body 里取出，其余原样作为 JSON body。
						const { voice_id, variant, output_format, ...rest } = merged;
						voiceId = typeof voice_id === 'string' ? voice_id.trim() : '';
						if (!isValidElevenLabsVoiceId(voiceId)) {
							throw badRequest('ElevenLabs speech requires body.voice_id (the ElevenLabs voice ID)');
						}
						const variantName = typeof variant === 'string' && variant.trim() ? variant.trim() : 'speech';
						if (!(ELEVENLABS_TTS_VARIANTS as readonly string[]).includes(variantName)) {
							throw badRequest(`body.variant must be one of ${ELEVENLABS_TTS_VARIANTS.join(', ')}`);
						}
						pathSuffix = elevenLabsTtsVariantSuffix(variantName as ElevenLabsTtsVariant);
						const split = splitElevenLabsTtsQuery(rest);
						query = {
							...split.query,
							...(typeof output_format === 'string' && output_format.trim()
								? { output_format: output_format.trim() }
								: {}),
						};
						upstreamBody = { ...split.body, model_id: route.providerModelName };
					} else {
						const built = buildElevenLabsTtsRequestFromOpenAi({
							model: route.providerModelName,
							text: typeof userBody.input === 'string' ? userBody.input : '',
							voiceId:
								typeof userBody.voice === 'string'
									? userBody.voice.trim()
									: userBody.voice != null && typeof userBody.voice === 'object' && !Array.isArray(userBody.voice)
										? String((userBody.voice as Record<string, unknown>).id ?? '').trim()
										: '',
							responseFormat: typeof userBody.response_format === 'string' ? userBody.response_format : 'mp3',
							speed: userBody.speed == null ? 1 : Number(userBody.speed),
							stream: userBody.stream_format === 'sse',
							instructions: typeof userBody.instructions === 'string' ? userBody.instructions : undefined,
						});
						const split = splitElevenLabsTtsQuery(
							applyPlaygroundUpstreamBody({
								route,
								built: built.body,
								extras: playgroundExtraFields(userBody, AUDIO_SPEECH_KNOWN_KEYS),
							}),
						);
						voiceId = built.voiceId;
						pathSuffix = built.pathSuffix;
						query = { ...split.query, ...built.query };
						upstreamBody = { ...split.body, model_id: route.providerModelName };
					}
				} catch (error) {
					if (error instanceof ElevenLabsOpenAiClientError) throw badRequest(error.message);
					throw error;
				}
				try {
					const resolved = new URL(
						resolveUpstreamEndpoint('elevenlabs', 'audio.speech', route.providerEndpoints, {
							providerId: route.providerId,
							voiceId,
						}),
					);
					resolved.pathname = resolved.pathname.replace(/\/+$/, '') + pathSuffix;
					for (const [key, value] of Object.entries(query)) resolved.searchParams.set(key, value);
					url = resolved.toString();
				} catch (e) {
					throw badRequest(e instanceof Error ? e.message : 'Failed to resolve ElevenLabs upstream URL');
				}
				headers = {
					'Content-Type': 'application/json',
					'xi-api-key': route.providerApiKey,
				};
				fetchBody = JSON.stringify(upstreamBody);
				upstreamWireBodyJson = fetchBody;
				break;
			}
			if (route.upstreamOperation !== 'audio.transcriptions') {
				throw badRequest('ElevenLabs Playground routes support audio.transcriptions or audio.speech');
			}
			if (!passthrough && route.adapter !== 'elevenlabs-asr-file') {
				throw badRequest(`Playground does not support ElevenLabs audio adapter ${JSON.stringify(route.adapter)}`);
			}
			const collected = collectAudioFileFromBody(merged);
			if (!collected.ok) throw badRequest(collected.error);
			try {
				assertElevenLabsAsrNotWebhook(merged.webhook);
			} catch (error) {
				if (error instanceof ElevenLabsOpenAiClientError) throw badRequest(error.message);
				throw error;
			}
			try {
				url = resolveUpstreamEndpoint('elevenlabs', 'audio.transcriptions', route.providerEndpoints, {
					providerId: route.providerId,
				});
			} catch (e) {
				throw badRequest(e instanceof Error ? e.message : 'Failed to resolve ElevenLabs transcription URL');
			}
			const mapped = passthrough
				? null
				: resolveElevenLabsAsrMapping(
						typeof merged.response_format === 'string' ? merged.response_format : undefined,
					);
			const language =
				typeof merged.language_code === 'string'
					? merged.language_code.trim()
					: typeof merged.language === 'string'
						? merged.language.trim()
						: '';
			const fd = new FormData();
			fd.append('model_id', route.providerModelName);
			const skipped = new Set<string>([
				'model',
				'model_id',
				'file',
				'audio',
				'file_name',
				'filename',
				'webhook',
				...(passthrough
					? ['language']
					: ['timestamps_granularity', 'language_code', ...ELEVENLABS_ASR_DROPPED_FORM_KEYS]),
			]);
			for (const [key, value] of Object.entries(merged)) {
				if (skipped.has(key)) continue;
				if (typeof value === 'string' && value.startsWith('data:')) continue;
				appendOptionalFormString(fd, key, value);
				if (typeof value === 'boolean') fd.append(key, String(value));
			}
			if (!passthrough) {
				if (language) fd.append('language_code', language);
				fd.append('timestamps_granularity', mapped!.timestampsGranularity);
				if (mapped!.diarize) fd.set('diarize', 'true');
			}
			const copy = collected.file.bytes.buffer.slice(
				collected.file.bytes.byteOffset,
				collected.file.bytes.byteOffset + collected.file.bytes.byteLength,
			) as ArrayBuffer;
			const file = new File([copy], collected.file.filename, { type: collected.file.mimeType });
			fd.append('file', file, collected.file.filename);
			headers = { 'xi-api-key': route.providerApiKey };
			fetchBody = fd;
			upstreamWireBodyJson = JSON.stringify(
				{
					__playground_multipart: true,
					operation: 'audio.transcriptions',
					model_id: route.providerModelName,
					adapter: route.adapter,
					language_code: language || undefined,
					file: `${collected.file.filename} (${collected.file.bytes.byteLength} bytes, ${collected.file.mimeType})`,
				},
				null,
				2,
			);
			break;
		}
		default: {
			const _exhaustive: never = route.upstreamProtocol;
			throw badRequest(`Unsupported protocol: ${String(_exhaustive)}`);
		}
	}

	return {
		url,
		headers: applyRouteExtraHeaders(headers, route.customParams),
		fetchBody,
		upstreamWireBodyJson,
	};
}

function inspectPlaygroundRequestSources(
	route: PlaygroundResolvedRoute,
	userBody: JsonObject,
	wireBody: string | null,
	headers: Record<string, string>,
): string {
	if (route.modelKind !== 'llm' || !route.customParamsLayers) return '';
	return playgroundRequestSourceCodes({
		layers: route.customParamsLayers,
		userBody,
		wireBody: route.adapter === 'gemini-image' ? null : wireBody,
		headers,
		writesModel: route.upstreamProtocol !== 'gemini',
	});
}

/** Assemble the request using a placeholder credential without calling the upstream. */
export async function previewPlaygroundUpstream(
	repos: GatewayRepositories,
	input: PlaygroundInvokeInput,
): Promise<PlaygroundRequestInspection> {
	const route = await resolvePlaygroundRoute(repos, input.routeId ?? '', input);
	if (route.modelKind !== 'llm') throw badRequest('Request inspection is available for language models');
	const gemini = route.providerEndpoints.gemini;
	const useBearer = gemini && isGcpServiceAccountJson(route.providerApiKey);
	const request = preparePlaygroundUpstreamRequest(
		{
			...route,
			providerApiKey: '••••••••',
			providerEndpoints: useBearer
				? { ...route.providerEndpoints, gemini: { ...gemini, auth: 'bearer' } }
				: route.providerEndpoints,
		},
		input,
	);
	return {
		body: request.upstreamWireBodyJson,
		headers: redactPlaygroundOutboundHeaders(request.headers),
		sources: inspectPlaygroundRequestSources(route, input.body, request.upstreamWireBodyJson, request.headers),
	};
}

/**
 * 发起一次上游请求并透传 `Response`（含 body stream）。不计费、不写日志。
 */
export async function invokePlaygroundUpstream(
	repos: GatewayRepositories,
	input: PlaygroundInvokeInput,
	requestSignal?: AbortSignal,
): Promise<PlaygroundInvokeResult> {
	const resolved =
		input.routeDraft !== undefined
			? await resolvePlaygroundRouteFields(repos, parsePlaygroundRouteDraft(input.routeDraft), true, input)
			: await resolvePlaygroundRoute(repos, input.routeId ?? '', input);
	const route = await applyPlaygroundUpstreamCredential(resolved);
	const start = Date.now();
	const { url, headers, fetchBody, upstreamWireBodyJson } = preparePlaygroundUpstreamRequest(route, input);

	let response: Response;
	try {
		response = await fetch(url, {
			method: 'POST',
			headers,
			body: fetchBody,
			signal: requestSignal,
		});
	} catch (e) {
		const msg = e instanceof Error ? e.message : 'Upstream fetch failed';
		throw new AdminServiceError(502, msg);
	}
	if (
		route.upstreamProtocol === 'dashscope' &&
		route.upstreamOperation === 'audio.speech' &&
		response.ok &&
		(response.headers.get('content-type') ?? '').includes('application/json')
	) {
		const body = (await response.json()) as unknown;
		const output = isPlainObject(body) && isPlainObject(body.output) ? body.output : null;
		const audio = output && isPlainObject(output.audio) ? output.audio : null;
		const audioUrl = audio && typeof audio.url === 'string' ? audio.url : '';
		if (!audioUrl) {
			throw new AdminServiceError(502, 'DashScope TTS response has no output.audio.url');
		}
		try {
			const audioResponse = await fetch(audioUrl, { signal: requestSignal });
			if (!audioResponse.ok) {
				throw new AdminServiceError(502, `DashScope TTS audio download failed: HTTP ${audioResponse.status}`);
			}
			// 非流式接口返回签名 URL；调试台需要拿到真实音频响应才能播放和下载。
			response = new Response(audioResponse.body, {
				status: audioResponse.status,
				statusText: audioResponse.statusText,
				headers: audioResponse.headers,
			});
		} catch (error) {
			if (error instanceof AdminServiceError) throw error;
			throw new AdminServiceError(
				502,
				`DashScope TTS audio download failed: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
	}
	if (
		route.upstreamProtocol === 'minimax' &&
		route.upstreamOperation === 'audio.speech' &&
		response.ok &&
		!(response.headers.get('content-type') ?? '').toLowerCase().includes('text/event-stream')
	) {
		const text = await response.text();
		let parsed: unknown = null;
		try {
			parsed = JSON.parse(text) as unknown;
		} catch {
			parsed = null;
		}
		const base = readMiniMaxBaseResp(parsed);
		if (base && base.statusCode !== 0) {
			response = new Response(text, {
				status: miniMaxBaseRespHttpStatus(base.statusCode),
				headers: { 'Content-Type': 'application/json' },
			});
		} else {
			const extracted = extractMiniMaxSpeechAudio(text);
			if (extracted) {
				try {
					const bytes = decodeMiniMaxHexAudio(extracted.hex);
					const copy = new Uint8Array(bytes.byteLength);
					copy.set(bytes);
					response = new Response(copy, {
						status: 200,
						headers: { 'Content-Type': miniMaxAudioContentType(extracted.format) },
					});
				} catch (error) {
					throw new AdminServiceError(
						502,
						error instanceof Error ? error.message : 'MiniMax returned invalid hex audio data',
					);
				}
			} else {
				response = new Response(text, {
					status: response.status,
					headers: { 'Content-Type': response.headers.get('content-type') ?? 'application/json' },
				});
			}
		}
	}
	if (
		route.upstreamProtocol === 'dashscope' &&
		route.upstreamOperation === 'audio.transcriptions.async' &&
		response.ok
	) {
		response = await pollPlaygroundDashScopeAsyncAsr(route, response, requestSignal);
	}

	const latencyMs = Date.now() - start;
	const upstreamUrlForHeader = route.upstreamProtocol === 'gemini' ? stripApiKeyFromUrlForHeader(url) : url;

	/** 响应自定义头不宜过大；超长时截断并标注（避免中间截断破坏 JSON）。 */
	const WIRE_BODY_HEADER_MAX = 6144;
	const truncated = upstreamWireBodyJson.length > WIRE_BODY_HEADER_MAX;
	const wireBody = truncated
		? JSON.stringify(
				{
					__playground_truncated: true,
					__original_length: upstreamWireBodyJson.length,
					__preview: upstreamWireBodyJson.slice(0, Math.min(4000, WIRE_BODY_HEADER_MAX - 200)),
				},
				null,
				2,
			)
		: upstreamWireBodyJson;

	return {
		response,
		upstreamUrlForHeader,
		latencyMs,
		upstreamWireBodyJson: wireBody,
		upstreamWireHeaders: redactPlaygroundOutboundHeaders(headers),
		requestSourceCodes: input.includeRequestSources
			? inspectPlaygroundRequestSources(route, input.body, truncated ? null : wireBody, headers)
			: undefined,
	};
}
