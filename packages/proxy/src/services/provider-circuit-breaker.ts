/**
 * Provider 熔断（可配置策略：支持整站 `provider` 与单模型 `provider_model` 两种作用域）。
 *
 * 策略来源：`system_config.CIRCUIT_BREAKER_POLICY`（30s TTL 内存缓存），未配置时使用默认 `production` 策略：
 * - `upstream.rate_limited`（429）：默认 `provider_model`，优先上游 `Retry-After`（封顶 900s），否则 5s→15s→30s→60s。
 * - `upstream.quota_exhausted`（402 / 欠费码）：默认 `provider` 整站 5min。
 * - `upstream.auth_failed`（401 / 非风控 403）：默认 `provider` 整站 5min。
 * - `upstream.overloaded`（529 / 503 overloaded）：默认 `provider_model`，连续 2 次 → 15s→30s→60s。
 * - `upstream.server_error`（普通 5xx）：默认 `provider_model`，连续 3 次 → 10s→30s。
 * - `upstream.timeout`（408/504/524）：默认关闭；可在后台开启为高阈值短熔断。
 *
 * 状态为单实例进程内存。
 */
import type { CircuitBreakerPolicy, ProviderCircuitRule } from '@octafuse/core/lib/circuit-breaker-policy';
import { GatewayErrorCode, PROVIDER_CIRCUIT_ERROR_CODES, type ProviderCircuitErrorCode } from './gateway-error-codes';
import { getCurrentCircuitBreakerPolicy } from './circuit-policy-store';

export type ProviderFailureKind = ProviderCircuitErrorCode;

export type ProviderCircuitFailureResult = {
	failureKind: ProviderFailureKind;
	errorCode: ProviderCircuitErrorCode;
	openUntil: number;
	cooldownMs: number;
	/** 本次失败是否打开或延长了熔断窗口 */
	openedOrExtended: boolean;
};

export type ProviderCircuitOptions = {
	providerModelName?: string | null;
	policy?: CircuitBreakerPolicy;
};

const MAX_ENTRIES = 10_000;
/** 超容量时，没有未过期冷却窗口且超过该时长没有新失败的条目可被淘汰。 */
const IDLE_EVICT_MS = 60 * 60 * 1000;

type CircuitEntry = {
	openUntilByCode: Map<ProviderCircuitErrorCode, number>;
	consecutiveFailuresByCode: Map<ProviderCircuitErrorCode, number>;
	backoffLevelByCode: Map<ProviderCircuitErrorCode, number>;
	/** 最近一次写入（失败记录）时间，用于容量淘汰。 */
	lastTouchedAt: number;
};

const circuitByScopeKey = new Map<string, CircuitEntry>();

function modelScopeKey(providerId: string, providerModelName: string): string {
	return `${providerId}\x1f${providerModelName}`;
}

function resolveScopeKey(
	providerId: string,
	rule: ProviderCircuitRule,
	providerModelName?: string | null
): string {
	const model = providerModelName?.trim();
	if (rule.scope === 'provider_model' && model) {
		return modelScopeKey(providerId, model);
	}
	return providerId;
}

function maxOpenUntilOf(entry: CircuitEntry, policy?: CircuitBreakerPolicy): number {
	let max = 0;
	for (const [code, until] of entry.openUntilByCode) {
		if (policy && !policy.provider.rules[code]?.enabled) continue;
		if (until > max) max = until;
	}
	return max;
}

function purgeIfOverCapacity(now: number): void {
	if (circuitByScopeKey.size <= MAX_ENTRIES) return;
	// consecutiveFailuresByCode 触发熔断后不会随时间衰减，只有成功才清零，
	// 因此淘汰只看「是否仍在冷却窗口内」，不再要求失败计数为 0。
	for (const [key, entry] of circuitByScopeKey) {
		if (maxOpenUntilOf(entry) <= now && now - entry.lastTouchedAt >= IDLE_EVICT_MS) {
			circuitByScopeKey.delete(key);
		}
	}
	if (circuitByScopeKey.size <= MAX_ENTRIES) return;
	for (const [key, entry] of circuitByScopeKey) {
		if (maxOpenUntilOf(entry) <= now) {
			circuitByScopeKey.delete(key);
		}
	}
}

/**
 * 解析上游 `Retry-After` 头（秒数或 HTTP date）为毫秒；非法时 null。
 */
export function parseRetryAfterMs(retryAfterHeader: string | null | undefined, now = Date.now()): number | null {
	if (!retryAfterHeader) return null;
	const trimmed = retryAfterHeader.trim();
	if (/^\d+$/.test(trimmed)) {
		const seconds = Number(trimmed);
		return seconds >= 0 ? seconds * 1000 : null;
	}
	const dateMs = Date.parse(trimmed);
	if (!Number.isNaN(dateMs)) {
		return Math.max(0, dateMs - now);
	}
	return null;
}

/**
 * 记录一次供应商失败，按策略决定是否打开或延长熔断。
 * @param retryAfterMs 上游建议的恢复时间（仅 `respect_retry_after` 为 true 时生效；来自 `parseRetryAfterMs`）
 */
export function markProviderFailure(
	providerId: string,
	kind: ProviderFailureKind,
	retryAfterMs?: number | null,
	now = Date.now(),
	options?: ProviderCircuitOptions
): ProviderCircuitFailureResult {
	const policy = options?.policy ?? getCurrentCircuitBreakerPolicy();
	const code = kind;
	const rule = policy.provider.rules[code];
	if (!policy.provider.enabled || !rule || !rule.enabled) {
		return {
			failureKind: kind,
			errorCode: code,
			openUntil: 0,
			cooldownMs: 0,
			openedOrExtended: false,
		};
	}

	const key = resolveScopeKey(providerId, rule, options?.providerModelName);
	const entry = circuitByScopeKey.get(key) ?? {
		openUntilByCode: new Map(),
		consecutiveFailuresByCode: new Map(),
		backoffLevelByCode: new Map(),
		lastTouchedAt: now,
	};
	entry.lastTouchedAt = now;
	// 只计入当前策略下仍启用的规则：热关闭规则 A 后，其旧冷却窗口不应继续压制规则 B 的失败计数。
	const previousMaxOpenUntil = maxOpenUntilOf(entry, policy);
	const wasScopeOpen = previousMaxOpenUntil > now;
	let appliedCooldownMs = 0;

	const resolveCooldownMs = (level: number): number => {
		if (rule.respect_retry_after && retryAfterMs != null && retryAfterMs > 0) {
			const capMs = (rule.retry_after_cap_seconds ?? 900) * 1000;
			return Math.min(retryAfterMs, capMs);
		}
		const idx = Math.min(Math.max(level, 1) - 1, rule.backoff_seconds.length - 1);
		return (rule.backoff_seconds[idx] ?? 5) * 1000;
	};

	if (!wasScopeOpen) {
		let prevFailures = entry.consecutiveFailuresByCode.get(code) ?? 0;
		if (prevFailures >= rule.trigger_threshold) {
			prevFailures = 0;
		}
		const nextFailures = prevFailures + 1;
		entry.consecutiveFailuresByCode.set(code, nextFailures);

		if (nextFailures >= rule.trigger_threshold) {
			const nextLevel = (entry.backoffLevelByCode.get(code) ?? 0) + 1;
			entry.backoffLevelByCode.set(code, nextLevel);
			appliedCooldownMs = resolveCooldownMs(nextLevel);
			const prevCodeOpen = entry.openUntilByCode.get(code) ?? 0;
			entry.openUntilByCode.set(code, Math.max(prevCodeOpen, now + appliedCooldownMs));
		}
	} else if (rule.respect_retry_after && retryAfterMs != null && retryAfterMs > 0) {
		// 已在冷却期内收到更长的上游 Retry-After 时允许延长，但不递增本地退避级数
		appliedCooldownMs = resolveCooldownMs(entry.backoffLevelByCode.get(code) ?? 1);
		const prevCodeOpen = entry.openUntilByCode.get(code) ?? 0;
		entry.openUntilByCode.set(code, Math.max(prevCodeOpen, now + appliedCooldownMs));
	}

	circuitByScopeKey.set(key, entry);
	purgeIfOverCapacity(now);

	const newMaxOpenUntil = maxOpenUntilOf(entry, policy);
	const openedOrExtended = newMaxOpenUntil > Math.max(previousMaxOpenUntil, now);
	const cooldownMs = newMaxOpenUntil > now ? Math.max(0, newMaxOpenUntil - now) : appliedCooldownMs;

	return {
		failureKind: kind,
		errorCode: code,
		openUntil: newMaxOpenUntil,
		cooldownMs,
		openedOrExtended,
	};
}

function clearSuccessOnKey(key: string, now: number): void {
	const entry = circuitByScopeKey.get(key);
	if (!entry) return;
	if (maxOpenUntilOf(entry) <= now) {
		circuitByScopeKey.delete(key);
	} else {
		entry.consecutiveFailuresByCode.clear();
		entry.backoffLevelByCode.clear();
	}
}

/** 请求成功：清零连续失败计数（已过期的 openUntil 一并清理）。 */
export function markProviderSuccess(
	providerId: string,
	now = Date.now(),
	providerModelName?: string | null
): void {
	clearSuccessOnKey(providerId, now);
	const model = providerModelName?.trim();
	if (model) {
		clearSuccessOnKey(modelScopeKey(providerId, model), now);
	}
}

function remainingOnKey(key: string, now: number, policy: CircuitBreakerPolicy): number {
	const entry = circuitByScopeKey.get(key);
	if (!entry) return 0;
	let maxRemaining = 0;
	for (const code of PROVIDER_CIRCUIT_ERROR_CODES) {
		if (!policy.provider.rules[code]?.enabled) continue;
		const until = entry.openUntilByCode.get(code) ?? 0;
		if (until > now) {
			const remaining = until - now;
			if (remaining > maxRemaining) maxRemaining = remaining;
		}
	}
	return maxRemaining;
}

/** 熔断剩余毫秒数；未熔断或策略关闭返回 0。同时检查整站与模型级熔断。 */
export function getProviderCircuitRemainingMs(
	providerId: string,
	now = Date.now(),
	providerModelName?: string | null,
	policy?: CircuitBreakerPolicy
): number {
	const effectivePolicy = policy ?? getCurrentCircuitBreakerPolicy();
	if (!effectivePolicy.provider.enabled) return 0;

	let maxRemaining = remainingOnKey(providerId, now, effectivePolicy);
	const model = providerModelName?.trim();
	if (model) {
		const modelRemaining = remainingOnKey(modelScopeKey(providerId, model), now, effectivePolicy);
		if (modelRemaining > maxRemaining) {
			maxRemaining = modelRemaining;
		}
	}
	return maxRemaining;
}

export function isProviderCircuitOpen(
	providerId: string,
	now = Date.now(),
	providerModelName?: string | null,
	policy?: CircuitBreakerPolicy
): boolean {
	return getProviderCircuitRemainingMs(providerId, now, providerModelName, policy) > 0;
}

/** 测试用：清空熔断状态。 */
export function resetProviderCircuitStateForTests(): void {
	circuitByScopeKey.clear();
}
