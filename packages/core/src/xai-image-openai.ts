/**
 * OpenAI Images → xAI Grok Imagine (`POST /v1/images/generations` & `/v1/images/edits`) 请求映射。
 * Proxy 驱动和 Admin 调试台共用，保持 Cloudflare Workers 兼容。
 */

export class XaiImageOpenAiClientError extends Error {
	readonly status = 400;
	constructor(message: string) {
		super(message);
		this.name = 'XaiImageOpenAiClientError';
	}
}

export const XAI_IMAGE_ASPECT_RATIOS = [
	'1:1',
	'16:9',
	'9:16',
	'4:3',
	'3:4',
	'3:2',
	'2:3',
	'2:1',
	'1:2',
	'19.5:9',
	'9:19.5',
	'20:9',
	'9:20',
	'21:9',
	'5:2',
] as const;

export const XAI_IMAGE_MAX_N = 10;

export type XaiImageUploadInput = {
	mimeType: string;
	bytes: Uint8Array;
};

function ratioValue(ratio: string): number {
	const [w, h] = ratio.split(':').map(Number);
	return (w ?? 1) / (h ?? 1);
}

function nearestAspectRatio(width: number, height: number): string {
	const target = Math.log(width / height);
	let best: string = XAI_IMAGE_ASPECT_RATIOS[0];
	let bestDistance = Number.POSITIVE_INFINITY;
	for (const ratio of XAI_IMAGE_ASPECT_RATIOS) {
		const distance = Math.abs(Math.log(ratioValue(ratio)) - target);
		if (distance < bestDistance) {
			best = ratio;
			bestDistance = distance;
		}
	}
	return best;
}

export function mapOpenAiSizeToXai(size: unknown): { aspect_ratio?: string; resolution?: '1k' | '2k' } {
	if (size == null || size === '') return {};
	if (typeof size !== 'string') {
		throw new XaiImageOpenAiClientError('size must be a string');
	}
	const raw = size.trim();
	if (raw === '' || raw.toLowerCase() === 'auto') return {};
	const lower = raw.toLowerCase();
	if (lower === '1k' || lower === '2k') {
		return { resolution: lower };
	}
	const matchedRatio = XAI_IMAGE_ASPECT_RATIOS.find((ratio) => ratio === raw);
	if (matchedRatio) {
		return { aspect_ratio: matchedRatio };
	}
	const match = /^(\d{2,5})\s*[x*×]\s*(\d{2,5})$/i.exec(raw);
	if (match) {
		const width = Number(match[1]);
		const height = Number(match[2]);
		if (width > 0 && height > 0) {
			return {
				aspect_ratio: nearestAspectRatio(width, height),
				resolution: Math.max(width, height) >= 1800 ? '2k' : '1k',
			};
		}
	}
	throw new XaiImageOpenAiClientError('size must be WIDTHxHEIGHT, auto, 1k, 2k, or a supported aspect ratio');
}

function imageCount(value: unknown): number | undefined {
	if (value == null || value === '') return undefined;
	const raw = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
	if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1 || raw > XAI_IMAGE_MAX_N) {
		throw new XaiImageOpenAiClientError(`n must be an integer between 1 and ${XAI_IMAGE_MAX_N}`);
	}
	return raw;
}

function optionalNonEmptyString(value: unknown, field: string): string | undefined {
	if (value == null || value === '') return undefined;
	if (typeof value !== 'string') {
		throw new XaiImageOpenAiClientError(`${field} must be a string`);
	}
	const trimmed = value.trim();
	return trimmed || undefined;
}

function responseFormatForXai(value: unknown): 'url' | 'b64_json' | undefined {
	const raw = optionalNonEmptyString(value, 'response_format');
	if (!raw) return undefined;
	const lower = raw.toLowerCase();
	if (lower === 'url' || lower === 'b64_json') return lower;
	throw new XaiImageOpenAiClientError('response_format must be url or b64_json');
}

function bytesToBase64(bytes: Uint8Array): string {
	let binary = '';
	for (let offset = 0; offset < bytes.byteLength; offset += 0x8000) {
		binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + 0x8000, bytes.byteLength)));
	}
	return btoa(binary);
}

function normalizeXaiReferenceEntry(entry: unknown): Record<string, unknown> | null {
	if (typeof entry === 'string') {
		const url = entry.trim();
		return url ? { url, type: 'image_url' } : null;
	}
	if (entry != null && typeof entry === 'object' && !Array.isArray(entry)) {
		const obj = entry as Record<string, unknown>;
		const url = typeof obj.url === 'string' ? obj.url.trim() : '';
		if (!url) return null;
		return {
			type: typeof obj.type === 'string' && obj.type.trim() ? obj.type.trim() : 'image_url',
			...obj,
			url,
		};
	}
	return null;
}

function extractJsonEditReferences(jsonBody: Record<string, unknown>): Array<Record<string, unknown>> {
	const refs: Array<Record<string, unknown>> = [];
	const pushEntry = (entry: unknown) => {
		if (Array.isArray(entry)) {
			for (const item of entry) {
				const normalized = normalizeXaiReferenceEntry(item);
				if (normalized) refs.push(normalized);
			}
			return;
		}
		const normalized = normalizeXaiReferenceEntry(entry);
		if (normalized) refs.push(normalized);
	};
	if (jsonBody.images !== undefined) pushEntry(jsonBody.images);
	if (refs.length === 0 && jsonBody.image !== undefined) pushEntry(jsonBody.image);
	return refs;
}

function buildCommonXaiFields(model: string, source: Record<string, unknown>): Record<string, unknown> {
	const prompt = typeof source.prompt === 'string' ? source.prompt.trim() : '';
	if (!prompt) throw new XaiImageOpenAiClientError('prompt is required');

	const upstream: Record<string, unknown> = {
		model,
		prompt,
	};
	const n = imageCount(source.n);
	if (n !== undefined) upstream.n = n;
	const quality = optionalNonEmptyString(source.quality, 'quality');
	if (quality) upstream.quality = quality;
	const responseFormat = responseFormatForXai(source.response_format);
	if (responseFormat) upstream.response_format = responseFormat;
	const user = optionalNonEmptyString(source.user, 'user');
	if (user) upstream.user = user;
	const mapped = mapOpenAiSizeToXai(source.size);
	if (mapped.aspect_ratio) upstream.aspect_ratio = mapped.aspect_ratio;
	if (mapped.resolution) upstream.resolution = mapped.resolution;
	return upstream;
}

/**
 * OpenAI `/v1/images/generations` → xAI Grok Imagine `/v1/images/generations`。
 * 将 `size` 转为 `aspect_ratio` + `resolution`，裁剪上游不支持的 `size`/`background`/`mask`/`output_format`/`moderation` 等字段。
 */
export function buildXaiImageGenerationBodyFromOpenAi(
	model: string,
	body: Record<string, unknown>,
): Record<string, unknown> {
	return buildCommonXaiFields(model, body);
}

/**
 * OpenAI `/v1/images/edits` → xAI Grok Imagine JSON `/v1/images/edits`。
 * 支持 multipart 上传文件（自动转 base64 data URL 的 `image` / `images`）以及 JSON 参考图模式。
 */
export function buildXaiImageEditBodyFromOpenAi(
	model: string,
	input: {
		prompt?: unknown;
		n?: unknown;
		size?: unknown;
		quality?: unknown;
		response_format?: unknown;
		user?: unknown;
		images?: readonly XaiImageUploadInput[];
		jsonBody?: Record<string, unknown>;
	},
): Record<string, unknown> {
	const source: Record<string, unknown> = input.jsonBody
		? { ...input.jsonBody }
		: {
				prompt: input.prompt,
				n: input.n,
				size: input.size,
				quality: input.quality,
				response_format: input.response_format,
				user: input.user,
			};
	const upstream = buildCommonXaiFields(model, source);

	if (input.images && input.images.length > 0) {
		const refs = input.images.map((img) => ({
			url: `data:${img.mimeType || 'image/png'};base64,${bytesToBase64(img.bytes)}`,
			type: 'image_url',
		}));
		if (refs.length === 1) {
			upstream.image = refs[0];
		} else {
			upstream.images = refs;
		}
		return upstream;
	}

	if (input.jsonBody) {
		const refs = extractJsonEditReferences(input.jsonBody);
		if (refs.length === 0) {
			throw new XaiImageOpenAiClientError('image is required');
		}
		if (refs.length === 1) {
			upstream.image = refs[0];
		} else {
			upstream.images = refs;
		}
		return upstream;
	}

	throw new XaiImageOpenAiClientError('image file is required');
}
