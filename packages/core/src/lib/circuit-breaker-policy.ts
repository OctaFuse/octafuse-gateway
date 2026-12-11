/**
 * 网关可配置熔断策略：`system_config.CIRCUIT_BREAKER_POLICY`（JSON 文本）。
 *
 * - 支持 User+Model（防止单用户持续报错拖垮上游）与 Provider（跳过故障供应商）两层独立开关与按错误类型配置。
 * - 支持按 `user_id` / `api_key_id` 配置测试白名单豁免。
 * - 支持 `reset_epoch`：Proxy 在 5s 缓存刷新发现 `reset_epoch` 变化时自动清空本地内存熔断状态。
 * - 键缺失、空串或 JSON 非法时宽松回退默认 `production` 策略，保证读取失败不误伤线上流量。
 */
import type { GatewayRepositories } from '../storage/repositories-types';
import {
	GatewayErrorCode,
	PROVIDER_CIRCUIT_ERROR_CODES,
	USER_MODEL_CIRCUIT_ERROR_CODES,
	type ProviderCircuitErrorCode,
	type UserModelCircuitErrorCode,
} from './gateway-error-codes';

export const CIRCUIT_BREAKER_POLICY_KEY = 'CIRCUIT_BREAKER_POLICY';
export const CIRCUIT_BREAKER_POLICY_CACHE_TTL_MS = 5_000;

export const MAX_CIRCUIT_THRESHOLD = 100;
export const MAX_CIRCUIT_WINDOW_SECONDS = 86_400;
export const MAX_CIRCUIT_BACKOFF_SECONDS = 86_400;
export const MAX_EXEMPT_IDS = 500;

export type ProviderCircuitScope = 'provider' | 'provider_model';

export interface UserModelCircuitRule {
	enabled: boolean;
	trigger_threshold: number;
	window_seconds: number;
	backoff_seconds: number[];
	http_status: 400 | 429;
	exclude_surfaces?: string[];
}

export interface ProviderCircuitRule {
	enabled: boolean;
	scope: ProviderCircuitScope;
	trigger_threshold: number;
	backoff_seconds: number[];
	respect_retry_after?: boolean;
	retry_after_cap_seconds?: number;
}

export interface CircuitBreakerPolicy {
	reset_epoch?: number;
	user_model: {
		enabled: boolean;
		exempt_user_ids: string[];
		exempt_api_key_ids: string[];
		rules: Record<UserModelCircuitErrorCode, UserModelCircuitRule>;
	};
	provider: {
		enabled: boolean;
		rules: Record<ProviderCircuitErrorCode, ProviderCircuitRule>;
	};
}

export type CircuitBreakerPresetName = 'production' | 'strict' | 'development';

function cloneUserModelRule(rule: UserModelCircuitRule): UserModelCircuitRule {
	return {
		enabled: rule.enabled,
		trigger_threshold: rule.trigger_threshold,
		window_seconds: rule.window_seconds,
		backoff_seconds: [...rule.backoff_seconds],
		http_status: rule.http_status,
		...(rule.exclude_surfaces ? { exclude_surfaces: [...rule.exclude_surfaces] } : {}),
	};
}

function cloneProviderRule(rule: ProviderCircuitRule): ProviderCircuitRule {
	return {
		enabled: rule.enabled,
		scope: rule.scope,
		trigger_threshold: rule.trigger_threshold,
		backoff_seconds: [...rule.backoff_seconds],
		...(rule.respect_retry_after !== undefined ? { respect_retry_after: rule.respect_retry_after } : {}),
		...(rule.retry_after_cap_seconds !== undefined
			? { retry_after_cap_seconds: rule.retry_after_cap_seconds }
			: {}),
	};
}

export function cloneCircuitBreakerPolicy(policy: CircuitBreakerPolicy): CircuitBreakerPolicy {
	const userModelRules = {} as Record<UserModelCircuitErrorCode, UserModelCircuitRule>;
	for (const code of USER_MODEL_CIRCUIT_ERROR_CODES) {
		userModelRules[code] = cloneUserModelRule(policy.user_model.rules[code]);
	}
	const providerRules = {} as Record<ProviderCircuitErrorCode, ProviderCircuitRule>;
	for (const code of PROVIDER_CIRCUIT_ERROR_CODES) {
		providerRules[code] = cloneProviderRule(policy.provider.rules[code]);
	}
	return {
		...(policy.reset_epoch !== undefined ? { reset_epoch: policy.reset_epoch } : {}),
		user_model: {
			enabled: policy.user_model.enabled,
			exempt_user_ids: [...policy.user_model.exempt_user_ids],
			exempt_api_key_ids: [...policy.user_model.exempt_api_key_ids],
			rules: userModelRules,
		},
		provider: {
			enabled: policy.provider.enabled,
			rules: providerRules,
		},
	};
}

export const DEFAULT_CIRCUIT_BREAKER_POLICY: CircuitBreakerPolicy = {
	user_model: {
		enabled: true,
		exempt_user_ids: [],
		exempt_api_key_ids: [],
		rules: {
			[GatewayErrorCode.upstreamContentFilter]: {
				enabled: true,
				trigger_threshold: 1,
				window_seconds: 60,
				backoff_seconds: [20, 60, 180, 300, 600],
				http_status: 429,
			},
			[GatewayErrorCode.upstreamInvalidRequest]: {
				enabled: true,
				trigger_threshold: 3,
				window_seconds: 60,
				backoff_seconds: [20, 60, 180, 300, 600],
				http_status: 400,
				exclude_surfaces: ['images', 'audio'],
			},
			[GatewayErrorCode.upstreamContextLengthExceeded]: {
				enabled: false,
				trigger_threshold: 5,
				window_seconds: 60,
				backoff_seconds: [15, 30, 60],
				http_status: 400,
			},
		},
	},
	provider: {
		enabled: true,
		rules: {
			[GatewayErrorCode.upstreamRateLimited]: {
				enabled: true,
				scope: 'provider_model',
				trigger_threshold: 1,
				backoff_seconds: [5, 15, 30, 60],
				respect_retry_after: true,
				retry_after_cap_seconds: 900,
			},
			[GatewayErrorCode.upstreamQuotaExhausted]: {
				enabled: true,
				scope: 'provider',
				trigger_threshold: 1,
				backoff_seconds: [300],
			},
			[GatewayErrorCode.upstreamAuthFailed]: {
				enabled: true,
				scope: 'provider',
				trigger_threshold: 1,
				backoff_seconds: [300],
			},
			[GatewayErrorCode.upstreamOverloaded]: {
				enabled: true,
				scope: 'provider_model',
				trigger_threshold: 2,
				backoff_seconds: [15, 30, 60],
			},
			[GatewayErrorCode.upstreamServerError]: {
				enabled: true,
				scope: 'provider_model',
				trigger_threshold: 3,
				backoff_seconds: [10, 30],
			},
			[GatewayErrorCode.upstreamTimeout]: {
				enabled: false,
				scope: 'provider_model',
				trigger_threshold: 5,
				backoff_seconds: [30],
			},
		},
	},
};

export function createCircuitBreakerPreset(preset: CircuitBreakerPresetName): CircuitBreakerPolicy {
	const base = cloneCircuitBreakerPolicy(DEFAULT_CIRCUIT_BREAKER_POLICY);
	if (preset === 'development') {
		base.user_model.enabled = false;
		return base;
	}
	if (preset === 'strict') {
		base.user_model.rules[GatewayErrorCode.upstreamInvalidRequest].trigger_threshold = 1;
		base.provider.rules[GatewayErrorCode.upstreamTimeout].enabled = true;
		return base;
	}
	return base;
}

export const CIRCUIT_BREAKER_PRESETS: Record<CircuitBreakerPresetName, CircuitBreakerPolicy> = {
	production: createCircuitBreakerPreset('production'),
	strict: createCircuitBreakerPreset('strict'),
	development: createCircuitBreakerPreset('development'),
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sanitizeStringList(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	const seen = new Set<string>();
	const out: string[] = [];
	for (const item of value) {
		if (typeof item !== 'string') continue;
		const trimmed = item.trim();
		if (!trimmed || seen.has(trimmed)) continue;
		seen.add(trimmed);
		out.push(trimmed);
		if (out.length >= MAX_EXEMPT_IDS) break;
	}
	return out;
}

function sanitizePositiveInt(value: unknown, fallback: number, max: number): number {
	if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
	const n = Math.floor(value);
	if (n < 1 || n > max) return fallback;
	return n;
}

function sanitizeBackoffList(value: unknown, fallback: number[]): number[] {
	if (!Array.isArray(value) || value.length === 0) return [...fallback];
	const parsed: number[] = [];
	for (const item of value) {
		if (typeof item !== 'number' || !Number.isFinite(item)) continue;
		const n = Math.floor(item);
		if (n >= 1 && n <= MAX_CIRCUIT_BACKOFF_SECONDS) {
			parsed.push(n);
		}
		if (parsed.length >= 10) break;
	}
	return parsed.length > 0 ? parsed : [...fallback];
}

function parseUserModelRule(raw: unknown, fallback: UserModelCircuitRule): UserModelCircuitRule {
	if (!isPlainObject(raw)) return cloneUserModelRule(fallback);
	const excludeSurfaces = Array.isArray(raw.exclude_surfaces)
		? sanitizeStringList(raw.exclude_surfaces).map((s) => s.toLowerCase())
		: fallback.exclude_surfaces
			? [...fallback.exclude_surfaces]
			: undefined;
	return {
		enabled: typeof raw.enabled === 'boolean' ? raw.enabled : fallback.enabled,
		trigger_threshold: sanitizePositiveInt(raw.trigger_threshold, fallback.trigger_threshold, MAX_CIRCUIT_THRESHOLD),
		window_seconds: sanitizePositiveInt(raw.window_seconds, fallback.window_seconds, MAX_CIRCUIT_WINDOW_SECONDS),
		backoff_seconds: sanitizeBackoffList(raw.backoff_seconds, fallback.backoff_seconds),
		http_status: raw.http_status === 400 || raw.http_status === 429 ? raw.http_status : fallback.http_status,
		...(excludeSurfaces && excludeSurfaces.length > 0 ? { exclude_surfaces: excludeSurfaces } : {}),
	};
}

function parseProviderRule(raw: unknown, fallback: ProviderCircuitRule): ProviderCircuitRule {
	if (!isPlainObject(raw)) return cloneProviderRule(fallback);
	const scope: ProviderCircuitScope =
		raw.scope === 'provider' || raw.scope === 'provider_model' ? raw.scope : fallback.scope;
	const respectRetryAfter =
		typeof raw.respect_retry_after === 'boolean' ? raw.respect_retry_after : fallback.respect_retry_after;
	const retryAfterCapSeconds =
		raw.retry_after_cap_seconds !== undefined
			? sanitizePositiveInt(raw.retry_after_cap_seconds, fallback.retry_after_cap_seconds ?? 900, MAX_CIRCUIT_BACKOFF_SECONDS)
			: fallback.retry_after_cap_seconds;
	return {
		enabled: typeof raw.enabled === 'boolean' ? raw.enabled : fallback.enabled,
		scope,
		trigger_threshold: sanitizePositiveInt(raw.trigger_threshold, fallback.trigger_threshold, MAX_CIRCUIT_THRESHOLD),
		backoff_seconds: sanitizeBackoffList(raw.backoff_seconds, fallback.backoff_seconds),
		...(respectRetryAfter !== undefined ? { respect_retry_after: respectRetryAfter } : {}),
		...(retryAfterCapSeconds !== undefined ? { retry_after_cap_seconds: retryAfterCapSeconds } : {}),
	};
}

/**
 * 宽松解析（运行时读取）：任何缺失字段或格式错误均回退到默认值。
 */
export function parseCircuitBreakerPolicy(raw: string | null | undefined): CircuitBreakerPolicy {
	const fallback = cloneCircuitBreakerPolicy(DEFAULT_CIRCUIT_BREAKER_POLICY);
	const text = (raw ?? '').trim();
	if (!text) return fallback;
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return fallback;
	}
	if (!isPlainObject(parsed)) return fallback;

	const resetEpoch =
		typeof parsed.reset_epoch === 'number' && Number.isFinite(parsed.reset_epoch) && parsed.reset_epoch >= 0
			? Math.floor(parsed.reset_epoch)
			: undefined;

	const umRaw = isPlainObject(parsed.user_model) ? parsed.user_model : {};
	const umRulesRaw = isPlainObject(umRaw.rules) ? umRaw.rules : {};
	const userModelRules = {} as Record<UserModelCircuitErrorCode, UserModelCircuitRule>;
	for (const code of USER_MODEL_CIRCUIT_ERROR_CODES) {
		userModelRules[code] = parseUserModelRule(umRulesRaw[code], fallback.user_model.rules[code]);
	}

	const pRaw = isPlainObject(parsed.provider) ? parsed.provider : {};
	const pRulesRaw = isPlainObject(pRaw.rules) ? pRaw.rules : {};
	const providerRules = {} as Record<ProviderCircuitErrorCode, ProviderCircuitRule>;
	for (const code of PROVIDER_CIRCUIT_ERROR_CODES) {
		providerRules[code] = parseProviderRule(pRulesRaw[code], fallback.provider.rules[code]);
	}

	return {
		...(resetEpoch !== undefined ? { reset_epoch: resetEpoch } : {}),
		user_model: {
			enabled: typeof umRaw.enabled === 'boolean' ? umRaw.enabled : fallback.user_model.enabled,
			exempt_user_ids: Array.isArray(umRaw.exempt_user_ids)
				? sanitizeStringList(umRaw.exempt_user_ids)
				: fallback.user_model.exempt_user_ids,
			exempt_api_key_ids: Array.isArray(umRaw.exempt_api_key_ids)
				? sanitizeStringList(umRaw.exempt_api_key_ids)
				: fallback.user_model.exempt_api_key_ids,
			rules: userModelRules,
		},
		provider: {
			enabled: typeof pRaw.enabled === 'boolean' ? pRaw.enabled : fallback.provider.enabled,
			rules: providerRules,
		},
	};
}

function assertBoolean(val: unknown, path: string): boolean {
	if (typeof val !== 'boolean') {
		throw new Error(`${path} must be a boolean`);
	}
	return val;
}

function assertPositiveInt(val: unknown, path: string, max: number): number {
	if (typeof val !== 'number' || !Number.isInteger(val) || val < 1 || val > max) {
		throw new Error(`${path} must be an integer between 1 and ${max}`);
	}
	return val;
}

function assertBackoffArray(val: unknown, path: string): number[] {
	if (!Array.isArray(val) || val.length === 0 || val.length > 10) {
		throw new Error(`${path} must be an array of 1..10 integers`);
	}
	return val.map((item, i) => assertPositiveInt(item, `${path}[${i}]`, MAX_CIRCUIT_BACKOFF_SECONDS));
}

function assertStringList(val: unknown, path: string): string[] {
	if (!Array.isArray(val)) {
		throw new Error(`${path} must be an array of strings`);
	}
	if (val.length > MAX_EXEMPT_IDS) {
		throw new Error(`${path} can contain at most ${MAX_EXEMPT_IDS} items`);
	}
	const seen = new Set<string>();
	const out: string[] = [];
	for (let i = 0; i < val.length; i += 1) {
		const item = val[i];
		if (typeof item !== 'string') {
			throw new Error(`${path}[${i}] must be a string`);
		}
		const trimmed = item.trim();
		if (trimmed && !seen.has(trimmed)) {
			seen.add(trimmed);
			out.push(trimmed);
		}
	}
	return out;
}

/**
 * 严格校验（Admin 写入）：合法时返回规范化 JSON 字符串；不合法抛 Error。
 */
export function validateCircuitBreakerPolicyInput(raw: string): string {
	const text = raw.trim();
	if (!text) return '';
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		throw new Error('CIRCUIT_BREAKER_POLICY must be valid JSON');
	}
	if (!isPlainObject(parsed)) {
		throw new Error('CIRCUIT_BREAKER_POLICY must be a JSON object');
	}

	let resetEpoch: number | undefined;
	if (parsed.reset_epoch !== undefined) {
		if (typeof parsed.reset_epoch !== 'number' || !Number.isInteger(parsed.reset_epoch) || parsed.reset_epoch < 0) {
			throw new Error('reset_epoch must be a non-negative integer');
		}
		resetEpoch = parsed.reset_epoch;
	}

	if (!isPlainObject(parsed.user_model)) {
		throw new Error('user_model must be an object');
	}
	const um = parsed.user_model;
	const umEnabled = assertBoolean(um.enabled, 'user_model.enabled');
	const exemptUserIds = um.exempt_user_ids !== undefined ? assertStringList(um.exempt_user_ids, 'user_model.exempt_user_ids') : [];
	const exemptApiKeyIds =
		um.exempt_api_key_ids !== undefined ? assertStringList(um.exempt_api_key_ids, 'user_model.exempt_api_key_ids') : [];
	if (!isPlainObject(um.rules)) {
		throw new Error('user_model.rules must be an object');
	}

	const umRules = {} as Record<UserModelCircuitErrorCode, UserModelCircuitRule>;
	for (const code of USER_MODEL_CIRCUIT_ERROR_CODES) {
		const rawRule = um.rules[code];
		const fallbackRule = DEFAULT_CIRCUIT_BREAKER_POLICY.user_model.rules[code];
		if (rawRule === undefined) {
			umRules[code] = cloneUserModelRule(fallbackRule);
			continue;
		}
		if (!isPlainObject(rawRule)) {
			throw new Error(`user_model.rules.${code} must be an object`);
		}
		const httpStatus = rawRule.http_status === undefined ? fallbackRule.http_status : rawRule.http_status;
		if (httpStatus !== 400 && httpStatus !== 429) {
			throw new Error(`user_model.rules.${code}.http_status must be 400 or 429`);
		}
		const excludeSurfaces =
			rawRule.exclude_surfaces !== undefined
				? assertStringList(rawRule.exclude_surfaces, `user_model.rules.${code}.exclude_surfaces`).map((s) =>
						s.toLowerCase()
					)
				: fallbackRule.exclude_surfaces
					? [...fallbackRule.exclude_surfaces]
					: undefined;
		umRules[code] = {
			enabled: assertBoolean(rawRule.enabled, `user_model.rules.${code}.enabled`),
			trigger_threshold: assertPositiveInt(
				rawRule.trigger_threshold,
				`user_model.rules.${code}.trigger_threshold`,
				MAX_CIRCUIT_THRESHOLD
			),
			window_seconds: assertPositiveInt(
				rawRule.window_seconds,
				`user_model.rules.${code}.window_seconds`,
				MAX_CIRCUIT_WINDOW_SECONDS
			),
			backoff_seconds: assertBackoffArray(rawRule.backoff_seconds, `user_model.rules.${code}.backoff_seconds`),
			http_status: httpStatus,
			...(excludeSurfaces && excludeSurfaces.length > 0 ? { exclude_surfaces: excludeSurfaces } : {}),
		};
	}

	if (!isPlainObject(parsed.provider)) {
		throw new Error('provider must be an object');
	}
	const prov = parsed.provider;
	const provEnabled = assertBoolean(prov.enabled, 'provider.enabled');
	if (!isPlainObject(prov.rules)) {
		throw new Error('provider.rules must be an object');
	}

	const provRules = {} as Record<ProviderCircuitErrorCode, ProviderCircuitRule>;
	for (const code of PROVIDER_CIRCUIT_ERROR_CODES) {
		const rawRule = prov.rules[code];
		const fallbackRule = DEFAULT_CIRCUIT_BREAKER_POLICY.provider.rules[code];
		if (rawRule === undefined) {
			provRules[code] = cloneProviderRule(fallbackRule);
			continue;
		}
		if (!isPlainObject(rawRule)) {
			throw new Error(`provider.rules.${code} must be an object`);
		}
		if (rawRule.scope !== 'provider' && rawRule.scope !== 'provider_model') {
			throw new Error(`provider.rules.${code}.scope must be "provider" or "provider_model"`);
		}
		const respectRetryAfter =
			rawRule.respect_retry_after !== undefined
				? assertBoolean(rawRule.respect_retry_after, `provider.rules.${code}.respect_retry_after`)
				: fallbackRule.respect_retry_after;
		const retryAfterCapSeconds =
			rawRule.retry_after_cap_seconds !== undefined
				? assertPositiveInt(
						rawRule.retry_after_cap_seconds,
						`provider.rules.${code}.retry_after_cap_seconds`,
						MAX_CIRCUIT_BACKOFF_SECONDS
					)
				: fallbackRule.retry_after_cap_seconds;
		provRules[code] = {
			enabled: assertBoolean(rawRule.enabled, `provider.rules.${code}.enabled`),
			scope: rawRule.scope,
			trigger_threshold: assertPositiveInt(
				rawRule.trigger_threshold,
				`provider.rules.${code}.trigger_threshold`,
				MAX_CIRCUIT_THRESHOLD
			),
			backoff_seconds: assertBackoffArray(rawRule.backoff_seconds, `provider.rules.${code}.backoff_seconds`),
			...(respectRetryAfter !== undefined ? { respect_retry_after: respectRetryAfter } : {}),
			...(retryAfterCapSeconds !== undefined ? { retry_after_cap_seconds: retryAfterCapSeconds } : {}),
		};
	}

	const normalized: CircuitBreakerPolicy = {
		...(resetEpoch !== undefined ? { reset_epoch: resetEpoch } : {}),
		user_model: {
			enabled: umEnabled,
			exempt_user_ids: exemptUserIds,
			exempt_api_key_ids: exemptApiKeyIds,
			rules: umRules,
		},
		provider: {
			enabled: provEnabled,
			rules: provRules,
		},
	};
	return JSON.stringify(normalized);
}

let cache: { value: CircuitBreakerPolicy; expiresAt: number } | null = null;

export function resetCircuitBreakerPolicyCacheForTests(): void {
	cache = null;
}

export async function getCircuitBreakerPolicy(
	repos: Pick<GatewayRepositories, 'systemConfig'>,
	now = Date.now()
): Promise<CircuitBreakerPolicy> {
	if (cache && cache.expiresAt > now) {
		return cache.value;
	}
	try {
		const raw = await repos.systemConfig.getConfig(CIRCUIT_BREAKER_POLICY_KEY);
		const value = parseCircuitBreakerPolicy(raw);
		cache = { value, expiresAt: now + CIRCUIT_BREAKER_POLICY_CACHE_TTL_MS };
		return value;
	} catch {
		return cache?.value ?? DEFAULT_CIRCUIT_BREAKER_POLICY;
	}
}
