/**
 * 代理上游超时：按 5 类模型能力（LLM 流式 / 生图 / 语音识别 / 语音合成 / 向量）配置，
 * 优先级：`system_config.UPSTREAM_TIMEOUT_POLICY`（30s 内存缓存热加载）> 部署环境变量 / Worker bindings > 代码默认。
 *
 * - Node / Docker：兜底读 `process.env`
 * - Cloudflare Worker：兜底读 Worker bindings（wrangler `vars` 或 Dashboard Variables）
 * - `USAGE_SAFETY_TIMEOUT_MS` 为记账防泄漏内部安全阀，仅支持代码默认或环境变量，不进系统配置 UI。
 *
 * 空 / 缺省 / 非法值一律回退下一层，不对单个模型做单独超时配置。
 */
import type { GatewayRepositories } from '@octafuse/core';
import {
	getUpstreamTimeoutPolicy,
	resetUpstreamTimeoutPolicyCacheForTests,
	type UpstreamTimeoutPolicy,
} from '@octafuse/core/lib/upstream-timeout-policy';

export const STREAM_FIRST_CHUNK_TIMEOUT_MS_ENV = 'STREAM_FIRST_CHUNK_TIMEOUT_MS';
export const STREAM_IDLE_TIMEOUT_MS_ENV = 'STREAM_IDLE_TIMEOUT_MS';
export const USAGE_SAFETY_TIMEOUT_MS_ENV = 'USAGE_SAFETY_TIMEOUT_MS';
export const STREAM_HEADERS_TIMEOUT_MS_ENV = 'STREAM_HEADERS_TIMEOUT_MS';

export const IMAGE_TIMEOUT_MS_ENV = 'IMAGE_TIMEOUT_MS';
export const ASR_TIMEOUT_MS_ENV = 'ASR_TIMEOUT_MS';
export const TTS_TIMEOUT_MS_ENV = 'TTS_TIMEOUT_MS';
export const EMBEDDING_TIMEOUT_MS_ENV = 'EMBEDDING_TIMEOUT_MS';

/** 尚未收到带内容的 SSE 事件时的等待上限（默认 2 分钟，对齐 Worker）；纯心跳不算。 */
export const DEFAULT_STREAM_FIRST_CHUNK_TIMEOUT_MS = 120_000;

/** 已出过内容之后，两次带内容的 SSE 事件之间的空闲上限（默认 90 秒）；纯心跳不算。 */
export const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 90_000;

/** `usagePromise` 未 resolve 的绝对兜底（默认 10 分钟）。 */
export const DEFAULT_USAGE_SAFETY_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * 等待流式响应头超时后合成 504，按 upstream.timeout 策略决定能否换候选。
 * 最后一个候选至少等满首包预算，见 `textStreamDispatchOptions`。
 */
export const DEFAULT_STREAM_HEADERS_TIMEOUT_MS = 60_000;

/** 生图 / 图像编辑上游等待上限（默认 10 分钟，覆盖高分辨率 4K/8K 与多图生成）。 */
export const DEFAULT_IMAGE_TIMEOUT_MS = 600_000;

/** 语音识别（ASR）单次 HTTP 请求上限（默认 2 分钟）。 */
export const DEFAULT_ASR_TIMEOUT_MS = 120_000;

/** 语音合成（TTS）等待首包 / 非流式完整响应的上限（默认 2 分钟）。 */
export const DEFAULT_TTS_TIMEOUT_MS = 120_000;

/** 向量（Embedding）单次 JSON 请求上限（默认 60 秒）。 */
export const DEFAULT_EMBEDDING_TIMEOUT_MS = 60_000;

export type StreamTimeoutBindings = {
	STREAM_FIRST_CHUNK_TIMEOUT_MS?: string;
	STREAM_IDLE_TIMEOUT_MS?: string;
	USAGE_SAFETY_TIMEOUT_MS?: string;
	STREAM_HEADERS_TIMEOUT_MS?: string;
};

export type ModelKindTimeoutBindings = {
	IMAGE_TIMEOUT_MS?: string;
	ASR_TIMEOUT_MS?: string;
	TTS_TIMEOUT_MS?: string;
	EMBEDDING_TIMEOUT_MS?: string;
};

export type UpstreamTimeoutBindings = StreamTimeoutBindings & ModelKindTimeoutBindings;

export type ResolvedStreamTimeouts = {
	firstChunkTimeoutMs: number;
	idleTimeoutMs: number;
	usageSafetyTimeoutMs: number;
	headersTimeoutMs: number;
};

export type ResolvedModelKindTimeouts = {
	imageTimeoutMs: number;
	asrTimeoutMs: number;
	ttsTimeoutMs: number;
	embeddingTimeoutMs: number;
};

let currentTimeoutPolicy: UpstreamTimeoutPolicy = {};

export function getCurrentUpstreamTimeoutPolicy(): UpstreamTimeoutPolicy {
	return currentTimeoutPolicy;
}

export function setCurrentUpstreamTimeoutPolicy(policy: UpstreamTimeoutPolicy | null): void {
	currentTimeoutPolicy = policy ? { ...policy } : {};
}

export async function refreshUpstreamTimeoutPolicy(
	repos: Pick<GatewayRepositories, 'systemConfig'>,
	now = Date.now()
): Promise<void> {
	const policy = await getUpstreamTimeoutPolicy(repos, now);
	setCurrentUpstreamTimeoutPolicy(policy);
}

export function resetUpstreamTimeoutPolicyForTests(): void {
	currentTimeoutPolicy = {};
	resetUpstreamTimeoutPolicyCacheForTests();
}

export function parsePositiveTimeoutMs(raw: unknown, fallback: number): number {
	if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
		return Math.trunc(raw);
	}
	if (typeof raw !== 'string') return fallback;
	const s = raw.trim();
	if (!s) return fallback;
	const n = Number.parseInt(s, 10);
	if (!Number.isFinite(n) || n <= 0) return fallback;
	return n;
}

function readEnvValue(
	bindings: UpstreamTimeoutBindings | null | undefined,
	key: keyof UpstreamTimeoutBindings
): unknown {
	const fromBinding = bindings?.[key];
	if (fromBinding != null && String(fromBinding).trim() !== '') return fromBinding;
	if (typeof process !== 'undefined' && process.env) {
		return process.env[key];
	}
	return undefined;
}

export function resolveStreamTimeouts(
	bindings?: StreamTimeoutBindings | null
): ResolvedStreamTimeouts {
	return {
		firstChunkTimeoutMs:
			currentTimeoutPolicy.stream_first_chunk_timeout_ms ??
			parsePositiveTimeoutMs(
				readEnvValue(bindings, STREAM_FIRST_CHUNK_TIMEOUT_MS_ENV),
				DEFAULT_STREAM_FIRST_CHUNK_TIMEOUT_MS
			),
		idleTimeoutMs:
			currentTimeoutPolicy.stream_idle_timeout_ms ??
			parsePositiveTimeoutMs(
				readEnvValue(bindings, STREAM_IDLE_TIMEOUT_MS_ENV),
				DEFAULT_STREAM_IDLE_TIMEOUT_MS
			),
		usageSafetyTimeoutMs: parsePositiveTimeoutMs(
			readEnvValue(bindings, USAGE_SAFETY_TIMEOUT_MS_ENV),
			DEFAULT_USAGE_SAFETY_TIMEOUT_MS
		),
		headersTimeoutMs:
			currentTimeoutPolicy.stream_headers_timeout_ms ??
			parsePositiveTimeoutMs(
				readEnvValue(bindings, STREAM_HEADERS_TIMEOUT_MS_ENV),
				DEFAULT_STREAM_HEADERS_TIMEOUT_MS
			),
	};
}

export function resolveImageTimeoutMs(
	bindings?: UpstreamTimeoutBindings | null
): number {
	return (
		currentTimeoutPolicy.image_timeout_ms ??
		parsePositiveTimeoutMs(
			readEnvValue(bindings, IMAGE_TIMEOUT_MS_ENV),
			DEFAULT_IMAGE_TIMEOUT_MS
		)
	);
}

export function resolveAsrTimeoutMs(
	bindings?: UpstreamTimeoutBindings | null
): number {
	return (
		currentTimeoutPolicy.asr_timeout_ms ??
		parsePositiveTimeoutMs(
			readEnvValue(bindings, ASR_TIMEOUT_MS_ENV),
			DEFAULT_ASR_TIMEOUT_MS
		)
	);
}

export function resolveTtsTimeoutMs(
	bindings?: UpstreamTimeoutBindings | null
): number {
	return (
		currentTimeoutPolicy.tts_timeout_ms ??
		parsePositiveTimeoutMs(
			readEnvValue(bindings, TTS_TIMEOUT_MS_ENV),
			DEFAULT_TTS_TIMEOUT_MS
		)
	);
}

export function resolveEmbeddingTimeoutMs(
	bindings?: UpstreamTimeoutBindings | null
): number {
	return (
		currentTimeoutPolicy.embedding_timeout_ms ??
		parsePositiveTimeoutMs(
			readEnvValue(bindings, EMBEDDING_TIMEOUT_MS_ENV),
			DEFAULT_EMBEDDING_TIMEOUT_MS
		)
	);
}

export function resolveModelKindTimeouts(
	bindings?: UpstreamTimeoutBindings | null
): ResolvedModelKindTimeouts {
	return {
		imageTimeoutMs: resolveImageTimeoutMs(bindings),
		asrTimeoutMs: resolveAsrTimeoutMs(bindings),
		ttsTimeoutMs: resolveTtsTimeoutMs(bindings),
		embeddingTimeoutMs: resolveEmbeddingTimeoutMs(bindings),
	};
}
