/**
 * 模型类型（Kind）判定的唯一真源。规则说明见 `docs/developers/reference/model-kinds.md`。
 *
 * Kind 由已有字段派生，不单独落库：
 * 1. `output_modalities` 含 `embedding` → embedding
 * 2. `output_modalities` 含 `image` → image（output 缺失时回退旧版 `pricing_profile.image`）
 * 3. 有效 `audio_billing_mode`：`per_character` → tts；`per_second` → asr；
 *    `token` 在「仅文本进、仅音频出」时为 tts，其余为 asr
 * 4. 无计费模式时按模态签名兜底：output 仅 audio 且 input 仅 text → tts；
 *    output 仅 text 且 input 含 audio 且只有 audio/text → asr
 * 5. output 仅 text 且 input 含 image → vlm（视觉语言模型，看图说话）
 * 6. 其余 → llm（音频多模态 LLM 接收音频但输出文本，仍归 llm）
 *
 * 本文件不依赖 `model-modalities.ts`，避免循环引用；`model-modalities.ts` 会再导出这里的类型与 `isXxxModel`。
 */

import { parsePricingProfile, resolveAudioBillingMode } from './pricing-profile';

export const MODEL_KINDS = ['llm', 'vlm', 'image', 'asr', 'tts', 'embedding'] as const;
export type ModelKind = (typeof MODEL_KINDS)[number];

/** `GET /v1/models?kind=` 取值：`audio` 为 ASR + TTS 的兼容别名，`all` 不过滤。 */
export const MODEL_KIND_QUERY_FILTERS = ['llm', 'vlm', 'image', 'asr', 'tts', 'audio', 'embedding', 'all'] as const;
export type ModelKindQueryFilter = (typeof MODEL_KIND_QUERY_FILTERS)[number];

/** Kind 判定命中的依据，供排查与文档说明使用。 */
export type ModelKindSource =
	| 'output_modalities'
	| 'billing'
	| 'modality_signature'
	| 'legacy_pricing'
	| 'default';

/** Fields needed to classify catalog models. */
export type ModelKindFields = {
	/** Stored JSON text, or already-parsed modality list */
	output_modalities?: string | string[] | null;
	input_modalities?: string | string[] | null;
	pricing_profile?: string | null;
};

function toModalityList(raw: string | string[] | null | undefined): string[] | null {
	if (raw == null) return null;
	let items: unknown;
	if (Array.isArray(raw)) {
		items = raw;
	} else {
		if (raw.trim() === '') return null;
		try {
			items = JSON.parse(raw) as unknown;
		} catch {
			return null;
		}
	}
	if (!Array.isArray(items)) return null;
	const out: string[] = [];
	for (const item of items) {
		const v = String(item).trim().toLowerCase();
		if (v && !out.includes(v)) out.push(v);
	}
	return out.length > 0 ? out : null;
}

type AudioBillingKind = 'asr' | 'tts' | null;

/** Token 计费的语音合成：只进文本、只出音频。其余 token 音频模型仍是 ASR。 */
function isSpeechTokenSignature(input: string[] | null, output: string[] | null): boolean {
	if (!output || output.length !== 1 || output[0] !== 'audio') return false;
	return input == null || input.every((modality) => modality === 'text');
}

/** 仅当计费模式与其负载同时合法时才算“有效”，否则交给模态签名兜底。 */
function audioKindFromBilling(profile: ReturnType<typeof parsePricingProfile>): AudioBillingKind {
	switch (profile?.audio_billing_mode) {
		case 'per_second':
			return profile.audio != null ? 'asr' : null;
		case 'token':
			return profile.tiers.length > 0 ? 'asr' : null;
		case 'per_character':
			return profile.audio?.price_per_character != null ? 'tts' : null;
		default:
			return null;
	}
}

function audioKindFromSignature(input: string[] | null, output: string[] | null): AudioBillingKind {
	if (output == null) return null;
	const onlyOutput = (modality: string) => output.length === 1 && output[0] === modality;
	if (onlyOutput('audio') && (input == null || input.every((m) => m === 'text'))) {
		return 'tts';
	}
	if (
		onlyOutput('text') &&
		input != null &&
		input.includes('audio') &&
		input.every((m) => m === 'audio' || m === 'text')
	) {
		return 'asr';
	}
	return null;
}

export function explainModelKind(m: ModelKindFields): { kind: ModelKind; source: ModelKindSource } {
	const output = toModalityList(m.output_modalities);
	const input = toModalityList(m.input_modalities);
	if (output?.includes('embedding')) {
		return { kind: 'embedding', source: 'output_modalities' };
	}
	if (output?.includes('image')) {
		return { kind: 'image', source: 'output_modalities' };
	}
	const profile = parsePricingProfile(m.pricing_profile ?? undefined);
	if (output == null && profile?.image != null) {
		return { kind: 'image', source: 'legacy_pricing' };
	}
	const billing = audioKindFromBilling(profile);
	if (billing === 'asr' && profile?.audio_billing_mode === 'token' && isSpeechTokenSignature(input, output)) {
		return { kind: 'tts', source: 'billing' };
	}
	if (billing) {
		return { kind: billing, source: 'billing' };
	}
	const signature = audioKindFromSignature(input, output);
	if (signature) {
		return { kind: signature, source: 'modality_signature' };
	}
	// VLM（视觉语言模型）：仅文本输出 + 图像输入 = 看图说话。
	// 图像生成模型已在上方「output 含 image」分支拦截，不会落到这里。
	if (output != null && output.length === 1 && output[0] === 'text' && input?.includes('image')) {
		return { kind: 'vlm', source: 'modality_signature' };
	}
	return { kind: 'llm', source: 'default' };
}

/**
 * 模型是否接受图片输入（视觉路由判定用）。
 * - `input_modalities` 显式含 `image` → 是；
 * - 显式声明了输入模态但无 `image` → 否（权威判定）；
 * - 未声明（null/空）→ 未知，由调用方用模型名推断兜底。
 */
export function modelAcceptsImages(m: ModelKindFields): boolean | null {
	const input = toModalityList(m.input_modalities);
	if (input == null) return null;
	return input.includes('image');
}

export function resolveModelKind(m: ModelKindFields): ModelKind {
	return explainModelKind(m).kind;
}

/**
 * 适配器 / operation 注册表按 Kind 查询时的归一化：`vlm` 走文本对话端点，
 * 注册表里没有独立的 vlm 适配器，统一归到 `llm`。仅用于注册表查询，
 * 不改变 Kind 判定本身（目录筛选、标签展示仍用原始 Kind）。
 */
export function adapterKindForModelKind(kind: ModelKind): Extract<ModelKind, 'llm' | 'image' | 'asr' | 'tts' | 'embedding'> {
	return kind === 'vlm' ? 'llm' : kind;
}

/** 是否属于 `GET /v1/models?kind=` 过滤条件（`audio` = asr + tts，`all` 不过滤）。 */
export function modelKindMatchesFilter(kind: ModelKind, filter: ModelKindQueryFilter): boolean {
	if (filter === 'all') return true;
	if (filter === 'audio') return kind === 'asr' || kind === 'tts';
	return kind === filter;
}

/**
 * 检查计费模式与模态是否互相矛盾；一致返回 `null`，否则返回英文原因（Admin 保存时原样展示）。
 * 缺失的模态不视为冲突（兼容尚未补全模态的历史数据）。
 */
export function validateModelKindConsistency(m: ModelKindFields): string | null {
	const output = toModalityList(m.output_modalities);
	const input = toModalityList(m.input_modalities);

	if (output?.includes('embedding') && (output.includes('image') || output.includes('audio'))) {
		return 'output_modalities cannot combine embedding with image or audio';
	}

	const profile = parsePricingProfile(m.pricing_profile ?? undefined);
	const mode = profile?.audio_billing_mode;
	if (!mode) return null;

	if (output?.includes('embedding') || output?.includes('image')) {
		return `audio_billing_mode "${mode}" conflicts with output_modalities containing embedding or image`;
	}
	if (mode === 'per_character') {
		if (output != null && !output.includes('audio')) {
			return 'audio_billing_mode "per_character" (TTS) requires output_modalities to include audio';
		}
		return null;
	}
	if (mode === 'token' && isSpeechTokenSignature(input, output)) return null;
	// per_second | token → ASR
	if (output?.includes('audio')) {
		return `audio_billing_mode "${mode}" (ASR) conflicts with output_modalities containing audio`;
	}
	if (input != null && !input.includes('audio')) {
		return `audio_billing_mode "${mode}" (ASR) requires input_modalities to include audio`;
	}
	return null;
}

export type AudioModelGuardResult = 'ok' | 'wrong_kind' | 'billing_missing';

/**
 * 音频端点入口守卫：分类（Kind）只说明“它是什么模型”，是否可放行还要求计费配置就绪，
 * 否则请求会在没有定价的情况下被受理。ASR 要求 `per_second` / `token`，TTS 要求 `per_character` / `token`。
 */
export function checkAudioModelGuard(m: ModelKindFields, expected: 'asr' | 'tts'): AudioModelGuardResult {
	if (resolveModelKind(m) !== expected) return 'wrong_kind';
	const mode = resolveAudioBillingMode(parsePricingProfile(m.pricing_profile ?? undefined));
	if (expected === 'tts') return mode === 'per_character' || mode === 'token' ? 'ok' : 'billing_missing';
	return mode === 'per_second' || mode === 'token' ? 'ok' : 'billing_missing';
}

/** Whether this catalog model produces embedding vectors. */
export function isEmbeddingModel(m: ModelKindFields): boolean {
	return resolveModelKind(m) === 'embedding';
}

/** Whether this catalog model is an image-generation model (e.g. gpt-image-2). */
export function isImageGenerationModel(m: ModelKindFields): boolean {
	return resolveModelKind(m) === 'image';
}

/** Whether this catalog model is an audio transcription (ASR) model. */
export function isAudioTranscriptionModel(m: ModelKindFields): boolean {
	return resolveModelKind(m) === 'asr';
}

/** Whether this catalog model synthesizes speech (TTS). */
export function isAudioSpeechModel(m: ModelKindFields): boolean {
	return resolveModelKind(m) === 'tts';
}

/** 该目录模型是否属于音频端点模型（ASR 或 TTS）。 */
export function isAudioModel(m: ModelKindFields): boolean {
	const kind = resolveModelKind(m);
	return kind === 'asr' || kind === 'tts';
}

/** False for image-generation / ASR / TTS / embedding models; true for chat / multimodal LLMs and unknown. */
export function isTextLlmModel(m: ModelKindFields): boolean {
	return resolveModelKind(m) === 'llm';
}
