/**
 * OpenAI Images → MiniMax H3 Image (`/v1/images/generations` & `/v1/images/edits`) 请求映射。
 * 裁剪上游不支持的参数并避免 `size` 与 `area`/`aspect_ratio` 并存触发 400 冲突。
 */

export class MiniMaxH3OpenAiClientError extends Error {
	readonly status = 400;
	constructor(message: string) {
		super(message);
		this.name = 'MiniMaxH3OpenAiClientError';
	}
}

export const MINIMAX_H3_MAX_N = 10;

export const MINIMAX_H3_UNSUPPORTED_FIELDS = [
	'quality',
	'background',
	'style',
	'moderation',
	'mask',
	'watermark',
	'sequential_image_generation',
	'sequential_image_generation_options',
	'optimize_prompt_options',
	'extra_body',
] as const;

function presentValue(value: unknown): boolean {
	return value != null && value !== '';
}

function optionalNonEmptyString(value: unknown, field: string): string | undefined {
	if (value == null || value === '') return undefined;
	if (typeof value !== 'string') {
		throw new MiniMaxH3OpenAiClientError(`${field} must be a string`);
	}
	const trimmed = value.trim();
	return trimmed || undefined;
}

function imageCount(value: unknown): number | undefined {
	if (value == null || value === '') return undefined;
	const raw = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
	if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1 || raw > MINIMAX_H3_MAX_N) {
		throw new MiniMaxH3OpenAiClientError(`n must be an integer between 1 and ${MINIMAX_H3_MAX_N}`);
	}
	return raw;
}

function outputCompression(value: unknown): number | undefined {
	if (value == null || value === '') return undefined;
	const raw = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
	if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0 || raw > 100) {
		throw new MiniMaxH3OpenAiClientError('output_compression must be an integer between 0 and 100');
	}
	return raw;
}

function resolveMiniMaxH3SizeOrArea(
	size: unknown,
	extras?: Record<string, unknown>,
): { size?: string; area?: string } {
	if (extras && (presentValue(extras.area) || presentValue(extras.aspect_ratio))) {
		return {};
	}
	const trimmed = optionalNonEmptyString(size, 'size');
	if (!trimmed || trimmed.toLowerCase() === 'auto') {
		return {};
	}
	if (/^(1|2|4)k$/i.test(trimmed)) {
		return { area: trimmed.toUpperCase() };
	}
	return { size: trimmed };
}

function buildCommonMiniMaxH3Fields(
	model: string,
	source: Record<string, unknown>,
	extras?: Record<string, unknown>,
): Record<string, unknown> {
	const prompt = typeof source.prompt === 'string' ? source.prompt.trim() : '';
	if (!prompt) throw new MiniMaxH3OpenAiClientError('prompt is required');

	const upstream: Record<string, unknown> = {
		model,
		prompt,
	};
	const n = imageCount(source.n);
	if (n !== undefined) upstream.n = n;
	const outputFormat = optionalNonEmptyString(source.output_format, 'output_format');
	if (outputFormat) upstream.output_format = outputFormat;
	const compression = outputCompression(source.output_compression);
	if (compression !== undefined) upstream.output_compression = compression;
	const responseFormat = optionalNonEmptyString(source.response_format, 'response_format');
	if (responseFormat) upstream.response_format = responseFormat;
	const user = optionalNonEmptyString(source.user, 'user');
	if (user) upstream.user = user;

	const sized = resolveMiniMaxH3SizeOrArea(source.size, extras);
	if (sized.area) upstream.area = sized.area;
	if (sized.size) upstream.size = sized.size;
	return upstream;
}

/**
 * 路由 `custom_params` / `extra_body` 合并完成后再次兜底：
 * 只要最终请求含有 `area` 或 `aspect_ratio`，就移除 `size` 避免 MiniMax H3 返回 400。
 */
export function stripMiniMaxH3ConflictingSize(body: Record<string, unknown>): Record<string, unknown> {
	if (presentValue(body.area) || presentValue(body.aspect_ratio)) {
		delete body.size;
	}
	return body;
}

/**
 * OpenAI `/v1/images/generations` → MiniMax H3 `/v1/images/generations`。
 * 将 `1K`/`2K`/`4K` 映射为 `area`，裁剪 `quality`/`background`/`mask`/`image` 等不支持字段。
 */
export function buildMiniMaxH3ImageGenerationBodyFromOpenAi(
	model: string,
	body: Record<string, unknown>,
	extras?: Record<string, unknown>,
): Record<string, unknown> {
	return buildCommonMiniMaxH3Fields(model, body, extras);
}

/**
 * OpenAI `/v1/images/edits` → MiniMax H3 `/v1/images/edits`。
 * JSON 模式保留参考图 `images` / `image` 字段；multipart 模式产出清洗后的标量字段。
 */
export function buildMiniMaxH3ImageEditFieldsFromOpenAi(
	model: string,
	input: {
		prompt?: unknown;
		n?: unknown;
		size?: unknown;
		output_format?: unknown;
		output_compression?: unknown;
		response_format?: unknown;
		user?: unknown;
		jsonBody?: Record<string, unknown>;
	},
	extras?: Record<string, unknown>,
): Record<string, unknown> {
	const source: Record<string, unknown> = input.jsonBody
		? { ...input.jsonBody }
		: {
				prompt: input.prompt,
				n: input.n,
				size: input.size,
				output_format: input.output_format,
				output_compression: input.output_compression,
				response_format: input.response_format,
				user: input.user,
			};
	const upstream = buildCommonMiniMaxH3Fields(model, source, extras);
	if (input.jsonBody) {
		if (input.jsonBody.images !== undefined) upstream.images = input.jsonBody.images;
		if (input.jsonBody.image !== undefined) upstream.image = input.jsonBody.image;
	}
	return upstream;
}
