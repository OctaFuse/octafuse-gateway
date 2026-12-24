/**
 * 网关可配置错误告警策略：`system_config.ALERT_WEBHOOK_POLICY`（JSON 文本）。
 *
 * - 控制是否启用 Webhook 告警、同类错误去重窗口（秒），以及按统一错误码的告警开关与级别（P1/P2/P3）。
 * - 未配置或格式非法时回退默认规则表，保持与既有告警行为兼容。
 */
import type { GatewayRepositories } from '../storage/repositories-types';
import {
	ALERTABLE_ERROR_CODES,
	GatewayErrorCode,
	type AlertableErrorCode,
} from './gateway-error-codes';

export const ALERT_WEBHOOK_POLICY_KEY = 'ALERT_WEBHOOK_POLICY';
export const ALERT_WEBHOOK_POLICY_CACHE_TTL_MS = 30_000;
const ALERT_WEBHOOK_POLICY_ERROR_BACKOFF_MS = 5_000;
export const MAX_ALERT_DEDUP_WINDOW_SECONDS = 86_400;

export type AlertPriority = 'P1' | 'P2' | 'P3';

export interface AlertWebhookRule {
	enabled: boolean;
	priority: AlertPriority;
}

export interface AlertWebhookPolicy {
	enabled: boolean;
	dedup_window_seconds: number;
	rules: Record<AlertableErrorCode, AlertWebhookRule>;
}

export const DEFAULT_ALERT_WEBHOOK_POLICY: AlertWebhookPolicy = {
	enabled: true,
	dedup_window_seconds: 60,
	rules: {
		[GatewayErrorCode.routeResolutionFailed]: { enabled: true, priority: 'P1' },
		[GatewayErrorCode.noRoute]: { enabled: true, priority: 'P1' },
		[GatewayErrorCode.internalError]: { enabled: true, priority: 'P1' },
		[GatewayErrorCode.upstreamRequestFailed]: { enabled: true, priority: 'P2' },
		[GatewayErrorCode.upstreamAuthFailed]: { enabled: true, priority: 'P1' },
		[GatewayErrorCode.upstreamQuotaExhausted]: { enabled: true, priority: 'P1' },
		[GatewayErrorCode.upstreamTimeout]: { enabled: true, priority: 'P1' },
		[GatewayErrorCode.upstreamRateLimited]: { enabled: true, priority: 'P2' },
		[GatewayErrorCode.upstreamOverloaded]: { enabled: true, priority: 'P2' },
		[GatewayErrorCode.upstreamServerError]: { enabled: true, priority: 'P2' },
		[GatewayErrorCode.upstreamNotFound]: { enabled: true, priority: 'P2' },
		[GatewayErrorCode.upstreamContentFilter]: { enabled: false, priority: 'P3' },
		[GatewayErrorCode.upstreamInvalidRequest]: { enabled: false, priority: 'P3' },
		[GatewayErrorCode.upstreamContextLengthExceeded]: { enabled: false, priority: 'P3' },
		[GatewayErrorCode.circuitUpstreamCapacityExhausted]: { enabled: true, priority: 'P1' },
		[GatewayErrorCode.circuitSensitiveContent]: { enabled: false, priority: 'P3' },
		[GatewayErrorCode.circuitClientError]: { enabled: false, priority: 'P3' },
	},
};

export function cloneAlertWebhookPolicy(policy: AlertWebhookPolicy): AlertWebhookPolicy {
	const rules = {} as Record<AlertableErrorCode, AlertWebhookRule>;
	for (const code of ALERTABLE_ERROR_CODES) {
		const rule = policy.rules[code];
		rules[code] = { enabled: rule.enabled, priority: rule.priority };
	}
	return {
		enabled: policy.enabled,
		dedup_window_seconds: policy.dedup_window_seconds,
		rules,
	};
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isAlertPriority(value: unknown): value is AlertPriority {
	return value === 'P1' || value === 'P2' || value === 'P3';
}

/**
 * 宽松解析（运行时读取）：任何缺失或格式异常字段回退默认值。
 */
export function parseAlertWebhookPolicy(raw: string | null | undefined): AlertWebhookPolicy {
	const fallback = cloneAlertWebhookPolicy(DEFAULT_ALERT_WEBHOOK_POLICY);
	const text = (raw ?? '').trim();
	if (!text) return fallback;
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return fallback;
	}
	if (!isPlainObject(parsed)) return fallback;

	const dedupRaw = parsed.dedup_window_seconds;
	const dedupWindowSeconds =
		typeof dedupRaw === 'number' && Number.isFinite(dedupRaw) && dedupRaw >= 0 && dedupRaw <= MAX_ALERT_DEDUP_WINDOW_SECONDS
			? Math.floor(dedupRaw)
			: fallback.dedup_window_seconds;

	const rulesRaw = isPlainObject(parsed.rules) ? parsed.rules : {};
	const rules = {} as Record<AlertableErrorCode, AlertWebhookRule>;
	for (const code of ALERTABLE_ERROR_CODES) {
		const rawRule = rulesRaw[code];
		const fbRule = fallback.rules[code];
		if (!isPlainObject(rawRule)) {
			rules[code] = { ...fbRule };
			continue;
		}
		rules[code] = {
			enabled: typeof rawRule.enabled === 'boolean' ? rawRule.enabled : fbRule.enabled,
			priority: isAlertPriority(rawRule.priority) ? rawRule.priority : fbRule.priority,
		};
	}

	return {
		enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : fallback.enabled,
		dedup_window_seconds: dedupWindowSeconds,
		rules,
	};
}

/**
 * 严格校验（Admin 写入）：合法时返回规范化 JSON；不合法抛 Error。
 */
export function validateAlertWebhookPolicyInput(raw: string): string {
	const text = raw.trim();
	if (!text) return '';
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		throw new Error('ALERT_WEBHOOK_POLICY must be valid JSON');
	}
	if (!isPlainObject(parsed)) {
		throw new Error('ALERT_WEBHOOK_POLICY must be a JSON object');
	}
	if (typeof parsed.enabled !== 'boolean') {
		throw new Error('enabled must be a boolean');
	}
	if (
		typeof parsed.dedup_window_seconds !== 'number' ||
		!Number.isInteger(parsed.dedup_window_seconds) ||
		parsed.dedup_window_seconds < 0 ||
		parsed.dedup_window_seconds > MAX_ALERT_DEDUP_WINDOW_SECONDS
	) {
		throw new Error(`dedup_window_seconds must be an integer between 0 and ${MAX_ALERT_DEDUP_WINDOW_SECONDS}`);
	}
	if (!isPlainObject(parsed.rules)) {
		throw new Error('rules must be an object');
	}

	const rules = {} as Record<AlertableErrorCode, AlertWebhookRule>;
	for (const code of ALERTABLE_ERROR_CODES) {
		const rawRule = parsed.rules[code];
		const fbRule = DEFAULT_ALERT_WEBHOOK_POLICY.rules[code];
		if (rawRule === undefined) {
			rules[code] = { ...fbRule };
			continue;
		}
		if (!isPlainObject(rawRule)) {
			throw new Error(`rules.${code} must be an object`);
		}
		if (typeof rawRule.enabled !== 'boolean') {
			throw new Error(`rules.${code}.enabled must be a boolean`);
		}
		if (!isAlertPriority(rawRule.priority)) {
			throw new Error(`rules.${code}.priority must be P1, P2, or P3`);
		}
		rules[code] = {
			enabled: rawRule.enabled,
			priority: rawRule.priority,
		};
	}

	return JSON.stringify({
		enabled: parsed.enabled,
		dedup_window_seconds: parsed.dedup_window_seconds,
		rules,
	} satisfies AlertWebhookPolicy);
}

let cache: { value: AlertWebhookPolicy; expiresAt: number } | null = null;
let inFlight: Promise<AlertWebhookPolicy> | null = null;

export function resetAlertWebhookPolicyCacheForTests(): void {
	cache = null;
	inFlight = null;
}

export async function getAlertWebhookPolicy(
	repos: Pick<GatewayRepositories, 'systemConfig'>,
	now = Date.now()
): Promise<AlertWebhookPolicy> {
	if (cache && cache.expiresAt > now) {
		return cache.value;
	}
	if (inFlight) {
		return inFlight;
	}
	const pending = (async (): Promise<AlertWebhookPolicy> => {
		try {
			const raw = await repos.systemConfig.getConfig(ALERT_WEBHOOK_POLICY_KEY);
			const value = parseAlertWebhookPolicy(raw);
			cache = { value, expiresAt: now + ALERT_WEBHOOK_POLICY_CACHE_TTL_MS };
			return value;
		} catch {
			const fallbackValue = cache?.value ?? DEFAULT_ALERT_WEBHOOK_POLICY;
			cache = { value: fallbackValue, expiresAt: now + ALERT_WEBHOOK_POLICY_ERROR_BACKOFF_MS };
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
