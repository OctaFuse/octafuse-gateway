/**
 * OpenAI 入口 → MiniMax 原生 `t2a_v2` / `image_generation` 的请求与响应映射。
 * Proxy 驱动和 Admin 调试台共用，避免两处各写一份字段转换。
 */
import { resolveUpstreamEndpoint, type ProviderEndpointsMap } from './provider-endpoints';

function normalizeLegacyMiniMaxImageUrl(rawUrl: string): string {
	const url = new URL(rawUrl);
	if (url.hostname.toLowerCase() === 'api.minimax.cn') {
		url.hostname = 'api.minimaxi.com';
	}
	if (/\/images\/generations\/?$/i.test(url.pathname)) {
		url.pathname = url.pathname.replace(/\/images\/generations\/?$/i, '/image_generation');
	} else if (/\/(t2a_v2|speech_to_text|audio\/transcriptions|audio\/speech)\/?$/i.test(url.pathname)) {
		url.pathname = url.pathname.replace(
			/\/(t2a_v2|speech_to_text|audio\/transcriptions|audio\/speech)\/?$/i,
			'/image_generation',
		);
	} else if (/\/images\/edits\/?$/i.test(url.pathname)) {
		url.pathname = url.pathname.replace(/\/images\/edits\/?$/i, '/image_generation');
	}
	return url.toString();
}

/**
 * 历史模型（`image-01` / `image-01-live`）仍使用 MiniMax 原生 `/v1/image_generation`
 * （国内历史域名为 `api.minimaxi.com`，国际为 `api.minimax.io`）。
 * 即使供应商配置遵循官方主线（如 `api.minimax.cn` 或仅配置了 `openai.endpoints["images.generations"]`），
 * 也由历史适配器在内部统一改写为 `/v1/image_generation`。
 */
export function resolveMiniMaxLegacyImageEndpoint(
	endpoints: ProviderEndpointsMap | null | undefined,
	providerId?: string,
): string {
	let primaryError: unknown;
	try {
		const url = resolveUpstreamEndpoint('minimax', 'images.generations', endpoints ?? {}, { providerId });
		return normalizeLegacyMiniMaxImageUrl(url);
	} catch (error) {
		primaryError = error;
	}

	const minimax = endpoints?.minimax;
	const openai = endpoints?.openai;
	const candidates = [
		minimax?.base ? `${minimax.base.replace(/\/+$/, '')}/image_generation` : undefined,
		minimax?.endpoints?.['audio.speech'],
		minimax?.endpoints?.['audio.transcriptions'],
		openai?.endpoints?.['images.generations'],
		openai?.base ? `${openai.base.replace(/\/+$/, '')}/image_generation` : undefined,
	];
	for (const candidate of candidates) {
		const trimmed = typeof candidate === 'string' ? candidate.trim() : '';
		if (trimmed) {
			return normalizeLegacyMiniMaxImageUrl(trimmed);
		}
	}
	throw primaryError;
}

export class MiniMaxOpenAiClientError extends Error {
	readonly status = 400;
	constructor(message: string) {
		super(message);
		this.name = 'MiniMaxOpenAiClientError';
	}
}

export const MINIMAX_OPENAI_SPEECH_FORMATS = ['mp3', 'pcm', 'flac', 'wav'] as const;
export type MiniMaxOpenAiSpeechFormat = (typeof MINIMAX_OPENAI_SPEECH_FORMATS)[number];

function asObject(value: unknown): Record<string, unknown> | null {
	return value != null && typeof value === 'object' && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

function isSpeechFormat(value: string): value is MiniMaxOpenAiSpeechFormat {
	return (MINIMAX_OPENAI_SPEECH_FORMATS as readonly string[]).includes(value);
}

export function buildMiniMaxT2aBodyFromOpenAi(input: {
	model: string;
	text: string;
	voiceId: string;
	responseFormat: string;
	speed: number;
	stream: boolean;
	instructions?: string;
}): Record<string, unknown> {
	const text = input.text;
	if (!text.trim()) throw new MiniMaxOpenAiClientError('input is required');
	const voiceId = input.voiceId.trim();
	if (!voiceId) throw new MiniMaxOpenAiClientError('voice is required');
	if (input.instructions?.trim()) {
		throw new MiniMaxOpenAiClientError('MiniMax speech does not support instructions');
	}
	const responseFormat = input.responseFormat.trim().toLowerCase();
	if (!isSpeechFormat(responseFormat)) {
		throw new MiniMaxOpenAiClientError(
			`MiniMax speech does not support response_format=${responseFormat || '(empty)'}`,
		);
	}
	if (!Number.isFinite(input.speed) || input.speed < 0.5 || input.speed > 2) {
		throw new MiniMaxOpenAiClientError('MiniMax speech speed must be between 0.5 and 2.0');
	}
	return {
		model: input.model,
		text,
		stream: input.stream,
		output_format: 'hex',
		voice_setting: {
			voice_id: voiceId,
			speed: input.speed,
		},
		audio_setting: {
			format: responseFormat,
			channel: 1,
		},
		...(input.stream ? { stream_options: { exclude_aggregated_audio: true } } : {}),
	};
}

/**
 * `vol` / `pitch` / `sample_rate` / `bitrate` 只在合并路由参数和客户端额外字段之后仍缺省时填入。
 * 这样路由 `custom_params` 和 `extra_body` 可以覆盖它们。
 */
export function fillMiniMaxSpeechDefaults(body: Record<string, unknown>): Record<string, unknown> {
	const voice = asObject(body.voice_setting) ?? {};
	if (voice.vol == null) voice.vol = 1;
	if (voice.pitch == null) voice.pitch = 0;
	body.voice_setting = voice;
	const audio = asObject(body.audio_setting) ?? {};
	if (audio.sample_rate == null) audio.sample_rate = 32000;
	if (audio.channel == null) audio.channel = 1;
	if (audio.format === 'mp3' && audio.bitrate == null) audio.bitrate = 128000;
	body.audio_setting = audio;
	return body;
}

function positiveInt(value: unknown, fallback: number): number {
	if (value == null || value === '') return fallback;
	const raw = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
	if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1 || raw > 9) {
		throw new MiniMaxOpenAiClientError('n must be an integer between 1 and 9');
	}
	return raw;
}

function responseFormatForImage(value: unknown): 'url' | 'base64' {
	if (value == null || value === '') return 'url';
	if (typeof value !== 'string') {
		throw new MiniMaxOpenAiClientError('response_format must be url or b64_json');
	}
	const format = value.trim().toLowerCase();
	if (format === 'url') return 'url';
	if (format === 'b64_json' || format === 'base64') return 'base64';
	throw new MiniMaxOpenAiClientError('response_format must be url or b64_json');
}

function presentValue(value: unknown): boolean {
	return value != null && value !== '';
}

/** OpenAI Images generations → MiniMax `image_generation`。`size`、`quality`、`background` 不转发。 */
export function buildMiniMaxImageBodyFromOpenAi(
	model: string,
	body: Record<string, unknown>,
): Record<string, unknown> {
	const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
	if (!prompt) throw new MiniMaxOpenAiClientError('prompt is required');
	const upstream: Record<string, unknown> = {
		model,
		prompt,
		response_format: responseFormatForImage(body.response_format),
		n: positiveInt(body.n, 1),
	};
	if (presentValue(body.aspect_ratio)) upstream.aspect_ratio = body.aspect_ratio;
	if (presentValue(body.width)) upstream.width = body.width;
	if (presentValue(body.height)) upstream.height = body.height;
	if (body.seed != null) upstream.seed = body.seed;
	if (body.prompt_optimizer != null) upstream.prompt_optimizer = body.prompt_optimizer;
	if (body.aigc_watermark != null) upstream.aigc_watermark = body.aigc_watermark;
	if (Array.isArray(body.subject_reference)) upstream.subject_reference = body.subject_reference;
	if (typeof body.style === 'string') {
		const style = body.style.trim();
		if (style && style !== 'vivid' && style !== 'natural') upstream.style = style;
	}
	return upstream;
}

function stripDataUrl(value: string): string {
	const marker = ';base64,';
	const index = value.indexOf(marker);
	return index >= 0 ? value.slice(index + marker.length) : value;
}

/** MiniMax 生图 JSON → OpenAI `{ data: [{ url | b64_json }] }`。 */
export function miniMaxImageResponseToOpenAi(
	payload: unknown,
	responseFormat: 'url' | 'b64_json',
): { created: number; data: Array<{ url: string } | { b64_json: string }> } {
	const data = asObject(asObject(payload)?.data);
	const urls = Array.isArray(data?.image_urls) ? data.image_urls : [];
	const encoded = Array.isArray(data?.image_base64) ? data.image_base64 : [];
	const images =
		responseFormat === 'b64_json'
			? encoded
					.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
					.map((item) => ({ b64_json: stripDataUrl(item.trim()) }))
			: urls
					.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
					.map((item) => ({ url: item.trim() }));
	return {
		created: Math.floor(Date.now() / 1000),
		data: images,
	};
}
