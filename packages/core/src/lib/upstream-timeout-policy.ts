/**
 * 网关可配置上游超时策略：`system_config.UPSTREAM_TIMEOUT_POLICY`（JSON 文本）。
 *
 * - 统一管理 LLM 流式（响应头、首包、空闲）与多模态/非 LLM（生图、ASR、TTS、Embedding）超时，
 *   支持 Admin「路由与超时」热配置，Proxy 30s 内存缓存生效（含 singleflight 并发去重与 5s 异常退避）。
 * - 策略仅存明确覆盖项；未配置的字段回退到部署环境变量或代码默认值。
 */
import type { GatewayRepositories } from '../storage/repositories-types';

export const UPSTREAM_TIMEOUT_POLICY_KEY = 'UPSTREAM_TIMEOUT_POLICY';
export const UPSTREAM_TIMEOUT_POLICY_CACHE_TTL_MS = 30_000;
const UPSTREAM_TIMEOUT_POLICY_ERROR_BACKOFF_MS = 5_000;

export const MIN_UPSTREAM_TIMEOUT_MS = 1_000;
export const MAX_UPSTREAM_TIMEOUT_MS = 1_800_000;

export interface UpstreamTimeoutPolicy {
	/** 流式请求等待上游响应头上限（毫秒）。 */
	stream_headers_timeout_ms?: number;
	/** 收到 2xx 后等待首条带内容 SSE 事件的上限（毫秒；有备用候选时超时 524 切换并重新计时）。 */
	stream_first_chunk_timeout_ms?: number;
	/** 首次 SSE 进展后的空闲上限（毫秒），初始化事件可能早于可见文字。 */
	stream_idle_timeout_ms?: number;
	/** 生图 / 图像编辑单次请求上限（毫秒）。 */
	image_timeout_ms?: number;
	/** 语音识别（ASR）单次请求上限（毫秒）。 */
	asr_timeout_ms?: number;
	/** 语音合成（TTS）首包 / 非流式响应上限（毫秒）。 */
	tts_timeout_ms?: number;
	/** 向量模型（Embedding）单次请求上限（毫秒）。 */
	embedding_timeout_ms?: number;
}

export const DEFAULT_UPSTREAM_TIMEOUT_POLICY: Required<UpstreamTimeoutPolicy> = {
	stream_headers_timeout_ms: 60_000,
	stream_first_chunk_timeout_ms: 120_000,
	stream_idle_timeout_ms: 90_000,
	image_timeout_ms: 600_000,
	asr_timeout_ms: 120_000,
	tts_timeout_ms: 120_000,
	embedding_timeout_ms: 60_000,
};

const TIMEOUT_FIELDS = [
	'stream_headers_timeout_ms',
	'stream_first_chunk_timeout_ms',
	'stream_idle_timeout_ms',
	'image_timeout_ms',
	'asr_timeout_ms',
	'tts_timeout_ms',
	'embedding_timeout_ms',
] as const;

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseOptionalTimeoutInt(raw: unknown): number | undefined {
	if (typeof raw !== 'number' || !Number.isInteger(raw)) return undefined;
	if (raw < MIN_UPSTREAM_TIMEOUT_MS || raw > MAX_UPSTREAM_TIMEOUT_MS) return undefined;
	return raw;
}

function assertTimeoutInt(raw: unknown, path: string): number {
	if (typeof raw !== 'number' || !Number.isInteger(raw)) {
		throw new Error(`${path} must be an integer`);
	}
	if (raw < MIN_UPSTREAM_TIMEOUT_MS || raw > MAX_UPSTREAM_TIMEOUT_MS) {
		throw new Error(
			`${path} must be between ${MIN_UPSTREAM_TIMEOUT_MS} and ${MAX_UPSTREAM_TIMEOUT_MS}`
		);
	}
	return raw;
}

/**
 * 宽松解析（运行时读取）：空串 / 非法 JSON 返回 `{}`，由调用方按字段逐项回退到环境变量或代码默认。
 * 历史遗留字段（如已合并移除的 `stream_first_event_*`）会被自动忽略。
 */
export function parseUpstreamTimeoutPolicy(raw: string | null | undefined): UpstreamTimeoutPolicy {
	const text = (raw ?? '').trim();
	if (!text) return {};
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return {};
	}
	if (!isPlainObject(parsed)) return {};

	const out: UpstreamTimeoutPolicy = {};
	for (const field of TIMEOUT_FIELDS) {
		const n = parseOptionalTimeoutInt(parsed[field]);
		if (n !== undefined) {
			out[field] = n;
		}
	}
	return out;
}

/**
 * 严格校验（Admin 写入）：合法时返回规范化 JSON 字符串（空串 / `{}` 返回 `''`）；不合法抛 Error。
 */
export function validateUpstreamTimeoutPolicyInput(raw: string): string {
	const text = raw.trim();
	if (!text) return '';
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		throw new Error('UPSTREAM_TIMEOUT_POLICY must be valid JSON');
	}
	if (!isPlainObject(parsed)) {
		throw new Error('UPSTREAM_TIMEOUT_POLICY must be a JSON object');
	}

	const normalized: UpstreamTimeoutPolicy = {};
	for (const field of TIMEOUT_FIELDS) {
		if (parsed[field] !== undefined) {
			normalized[field] = assertTimeoutInt(parsed[field], field);
		}
	}

	return Object.keys(normalized).length > 0 ? JSON.stringify(normalized) : '';
}

export function resolveUpstreamTimeoutPolicyWithDefaults(
	override?: UpstreamTimeoutPolicy | null
): Required<UpstreamTimeoutPolicy> {
	return {
		...DEFAULT_UPSTREAM_TIMEOUT_POLICY,
		...(override ?? {}),
	};
}

let cache: { value: UpstreamTimeoutPolicy; expiresAt: number } | null = null;
let inFlight: Promise<UpstreamTimeoutPolicy> | null = null;

export function resetUpstreamTimeoutPolicyCacheForTests(): void {
	cache = null;
	inFlight = null;
}

export async function getUpstreamTimeoutPolicy(
	repos: Pick<GatewayRepositories, 'systemConfig'>,
	now = Date.now()
): Promise<UpstreamTimeoutPolicy> {
	if (cache && cache.expiresAt > now) {
		return cache.value;
	}
	if (inFlight) {
		return inFlight;
	}
	const pending = (async (): Promise<UpstreamTimeoutPolicy> => {
		try {
			const raw = await repos.systemConfig.getConfig(UPSTREAM_TIMEOUT_POLICY_KEY);
			const value = parseUpstreamTimeoutPolicy(raw);
			cache = { value, expiresAt: now + UPSTREAM_TIMEOUT_POLICY_CACHE_TTL_MS };
			return value;
		} catch {
			const fallbackValue = cache?.value ?? {};
			cache = { value: fallbackValue, expiresAt: now + UPSTREAM_TIMEOUT_POLICY_ERROR_BACKOFF_MS };
			return fallbackValue;
		}
	})();
	inFlight = pending;
	try {
		return await pending;
	} finally {
		if (inFlight === pending) {
			inFlight = null;
		}
	}
}
