/**
 * User+model 熔断（按 `userId\x1fmodelId\x1ferrorCode` 分错误类型独立隔离）。
 *
 * 策略来源：`system_config.CIRCUIT_BREAKER_POLICY`（30s TTL 内存缓存），默认 `production`：
 * - `upstream.content_filter`：默认单次触发，20s → 1min → 3min → 5min → 10min，返回 429 `circuit.sensitive_content`
 * - `upstream.invalid_request`：默认 60s 窗口内连续 3 次触发，20s → 1min → 3min → 5min → 10min，返回 400 `circuit.client_error`（Images/Audio 默认排除）
 * - `upstream.context_length_exceeded`：默认关闭（不阻断 Agent 压缩重试）
 * - 支持按错误类型与总开关（`user_model.enabled`）控制。
 */
import type { CircuitBreakerPolicy } from '@octafuse/core/lib/circuit-breaker-policy';
import { getCurrentCircuitBreakerPolicy } from './circuit-policy-store';
import {
	GATEWAY_ERROR_CODE_HEADER,
	GatewayErrorCode,
	USER_MODEL_CIRCUIT_ERROR_CODES,
	type UserModelCircuitErrorCode,
} from './gateway-error-codes';

const MAX_CIRCUIT_ENTRIES = 10_000;
/** 超容量时，未处于熔断且超过该时长没有新失败的条目可被淘汰（同时丢弃其退避档位）。 */
const IDLE_EVICT_MS = 60 * 60 * 1000;

export type UserModelCircuitReason = 'sensitive_content' | 'client_error';

export type UserModelCircuitOpenInfo = {
	blockedUntil: number;
	retryAfterSeconds: number;
	reason: UserModelCircuitReason;
	errorCode: UserModelCircuitErrorCode;
	lastErrorMessage?: string;
};

export type UserModelCircuitOptions = {
	surfaceCategory?: string | null;
	policy?: CircuitBreakerPolicy;
	/** 历史兼容：images / audio 传 false 时排除 `upstream.invalid_request`（等同 exclude_surfaces）。 */
	clientErrorCircuitEnabled?: boolean;
};

type CircuitEntry = {
	errorCode: UserModelCircuitErrorCode;
	reason: UserModelCircuitReason;
	blockedUntil: number;
	backoffLevel: number;
	failureTimestamps: number[];
	lastErrorMessage?: string;
	/** 最近一次写入（失败记录）时间，用于容量淘汰。 */
	lastTouchedAt: number;
};

const circuitUntilByKey = new Map<string, CircuitEntry>();

function circuitSlotKey(userId: string, modelId: string, errorCode: UserModelCircuitErrorCode): string {
	return `${userId}\x1f${modelId}\x1f${errorCode}`;
}

function reasonForErrorCode(code: UserModelCircuitErrorCode): UserModelCircuitReason {
	return code === GatewayErrorCode.upstreamContentFilter ? 'sensitive_content' : 'client_error';
}

function isSurfaceExcluded(
	rule: { exclude_surfaces?: string[] },
	options?: UserModelCircuitOptions
): boolean {
	const surface = options?.surfaceCategory?.trim().toLowerCase();
	if (surface && rule.exclude_surfaces?.includes(surface)) {
		return true;
	}
	return false;
}

function maybePurgeIfOverCapacity(now: number): void {
	if (circuitUntilByKey.size <= MAX_CIRCUIT_ENTRIES) {
		return;
	}
	// 熔断状态只有「成功」才会清零，退避档位与失败时间戳不会自行归零，
	// 所以按「当前未熔断 + 已闲置一段时间」淘汰，而不是等条目恢复成初始值。
	for (const [key, entry] of circuitUntilByKey) {
		if (entry.blockedUntil <= now && now - entry.lastTouchedAt >= IDLE_EVICT_MS) {
			circuitUntilByKey.delete(key);
		}
	}
	if (circuitUntilByKey.size <= MAX_CIRCUIT_ENTRIES) {
		return;
	}
	// 仍超限（短时间内大量不同 key 失败）：放弃未熔断条目的计数，保留仍在熔断窗口内的条目。
	for (const [key, entry] of circuitUntilByKey) {
		if (entry.blockedUntil <= now) {
			circuitUntilByKey.delete(key);
		}
	}
}

function toOpenInfo(entry: CircuitEntry, now: number): UserModelCircuitOpenInfo {
	const retryAfterSeconds = Math.max(1, Math.ceil((entry.blockedUntil - now) / 1000));
	return {
		blockedUntil: entry.blockedUntil,
		retryAfterSeconds,
		reason: entry.reason,
		errorCode: entry.errorCode,
		lastErrorMessage: entry.lastErrorMessage,
	};
}

export function getUserModelCircuitOpen(
	userId: string,
	modelId: string,
	now = Date.now(),
	options?: UserModelCircuitOptions
): UserModelCircuitOpenInfo | null {
	const policy = options?.policy ?? getCurrentCircuitBreakerPolicy();
	if (!policy.user_model.enabled) {
		return null;
	}

	for (const code of USER_MODEL_CIRCUIT_ERROR_CODES) {
		const rule = policy.user_model.rules[code];
		if (!rule || !rule.enabled) continue;
		if (
			options?.clientErrorCircuitEnabled === false &&
			code !== GatewayErrorCode.upstreamContentFilter
		) {
			continue;
		}
		if (isSurfaceExcluded(rule, options)) continue;

		const entry = circuitUntilByKey.get(circuitSlotKey(userId, modelId, code));
		if (entry && entry.blockedUntil > now) {
			return toOpenInfo(entry, now);
		}
	}
	return null;
}

/**
 * 记录一次 user+model 失败。
 * 当窗口内连续失败达到策略 `trigger_threshold` 时打开熔断并返回 `UserModelCircuitOpenInfo`；
 * 若策略关闭或尚未达到阈值，返回 `null`。
 */
export function recordUserModelCircuitTrigger(
	userId: string,
	modelId: string,
	errorCode: UserModelCircuitErrorCode,
	lastErrorMessage?: string,
	now = Date.now(),
	options?: UserModelCircuitOptions
): UserModelCircuitOpenInfo | null {
	const policy = options?.policy ?? getCurrentCircuitBreakerPolicy();
	if (!policy.user_model.enabled) {
		return null;
	}

	const rule = policy.user_model.rules[errorCode];
	if (!rule || !rule.enabled) {
		return null;
	}
	if (
		options?.clientErrorCircuitEnabled === false &&
		errorCode !== GatewayErrorCode.upstreamContentFilter
	) {
		return null;
	}
	if (isSurfaceExcluded(rule, options)) {
		return null;
	}

	const key = circuitSlotKey(userId, modelId, errorCode);
	const reason = reasonForErrorCode(errorCode);
	const entry = circuitUntilByKey.get(key) ?? {
		errorCode,
		reason,
		blockedUntil: 0,
		backoffLevel: 0,
		failureTimestamps: [],
		lastErrorMessage,
		lastTouchedAt: now,
	};
	entry.lastTouchedAt = now;

	if (lastErrorMessage) {
		entry.lastErrorMessage = lastErrorMessage;
	}

	// 已处于熔断窗口内：不递增计数，直接返回当前窗口
	if (entry.blockedUntil > now) {
		circuitUntilByKey.set(key, entry);
		return toOpenInfo(entry, now);
	}

	const windowStart = now - rule.window_seconds * 1000;
	entry.failureTimestamps = entry.failureTimestamps.filter((ts) => ts >= windowStart);
	entry.failureTimestamps.push(now);

	if (entry.failureTimestamps.length < rule.trigger_threshold) {
		circuitUntilByKey.set(key, entry);
		maybePurgeIfOverCapacity(now);
		return null;
	}

	// 达到阈值：清零当前滑动窗口并进入下一退避档位
	entry.failureTimestamps = [];
	entry.backoffLevel += 1;
	const idx = Math.min(entry.backoffLevel - 1, rule.backoff_seconds.length - 1);
	const cooldownMs = (rule.backoff_seconds[idx] ?? 20) * 1000;
	entry.blockedUntil = now + cooldownMs;
	circuitUntilByKey.set(key, entry);
	maybePurgeIfOverCapacity(now);
	return toOpenInfo(entry, now);
}

/** 成功清零整个 user+model 熔断状态（含全部错误码槽位）。 */
export function markUserModelSuccess(userId: string, modelId: string, _now = Date.now()): void {
	for (const code of USER_MODEL_CIRCUIT_ERROR_CODES) {
		circuitUntilByKey.delete(circuitSlotKey(userId, modelId, code));
	}
}

export function formatUserModelCircuitOpenErrorMessage(info: UserModelCircuitOpenInfo): string {
	const blockedUntilIso = new Date(info.blockedUntil).toISOString();
	if (info.reason === 'sensitive_content') {
		return `Sensitive content circuit open; retry after ${info.retryAfterSeconds}s (blocked until ${blockedUntilIso})`;
	}
	return `Upstream client error circuit open; retry after ${info.retryAfterSeconds}s (blocked until ${blockedUntilIso})`;
}

export function buildSensitiveContentCircuitOpenResponse(info: UserModelCircuitOpenInfo): Response {
	const blockedUntilIso = new Date(info.blockedUntil).toISOString();
	const code = GatewayErrorCode.circuitSensitiveContent;
	const body = {
		error: {
			message: `Sensitive content was blocked upstream. Please retry this user/model after ${info.retryAfterSeconds} seconds.`,
			type: 'sensitive_content_circuit_open',
			code,
			retry_after_seconds: info.retryAfterSeconds,
			blocked_until: blockedUntilIso,
		},
	};
	return new Response(JSON.stringify(body), {
		status: 429,
		headers: {
			'Content-Type': 'application/json',
			'Retry-After': String(info.retryAfterSeconds),
			[GATEWAY_ERROR_CODE_HEADER]: code,
		},
	});
}

export function buildClientErrorCircuitOpenResponse(info: UserModelCircuitOpenInfo): Response {
	const blockedUntilIso = new Date(info.blockedUntil).toISOString();
	const code = GatewayErrorCode.circuitClientError;
	const replay =
		info.lastErrorMessage?.trim() ||
		`Upstream rejected this request (client error). Circuit open until ${blockedUntilIso}.`;
	const body = {
		error: {
			message: replay,
			type: 'upstream_client_error_circuit_open',
			code,
			retry_after_seconds: info.retryAfterSeconds,
			blocked_until: blockedUntilIso,
		},
	};
	return new Response(JSON.stringify(body), {
		status: 400,
		headers: {
			'Content-Type': 'application/json',
			[GATEWAY_ERROR_CODE_HEADER]: code,
		},
	});
}

export function buildUserModelCircuitOpenResponse(info: UserModelCircuitOpenInfo): Response {
	if (info.reason === 'sensitive_content') {
		return buildSensitiveContentCircuitOpenResponse(info);
	}
	return buildClientErrorCircuitOpenResponse(info);
}

/** 测试用：清空熔断状态。 */
export function resetUserModelCircuitStateForTests(): void {
	circuitUntilByKey.clear();
}
