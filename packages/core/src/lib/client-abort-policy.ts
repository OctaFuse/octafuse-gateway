import type { GatewayRepositories } from '../storage/repositories-types';

export const CLIENT_ABORT_POLICY_KEY = 'CLIENT_ABORT_POLICY';
export const CLIENT_ABORT_POLICIES = ['drain', 'cancel'] as const;
export type BeforeFirstEvent = (typeof CLIENT_ABORT_POLICIES)[number];
export type ClientAbortPolicy = {
	before_first_event: BeforeFirstEvent;
	drain_timeout_ms: number;
};

// 界面以秒配置，持久化字段 drain_timeout_ms 只接受整秒对应的毫秒值。
export const MAX_DRAIN_SECONDS = 600;
export const DEFAULT_CLIENT_ABORT_POLICY: Readonly<ClientAbortPolicy> = {
	before_first_event: 'drain',
	drain_timeout_ms: 90_000,
};

function decode(raw: string): ClientAbortPolicy {
	const value = JSON.parse(raw);
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		throw new Error('CLIENT_ABORT_POLICY must be a JSON object');
	}
	for (const field of Object.keys(value)) {
		if (field !== 'before_first_event' && field !== 'drain_timeout_ms') {
			throw new Error('Unknown CLIENT_ABORT_POLICY field: ' + field);
		}
	}
	const policy = { ...DEFAULT_CLIENT_ABORT_POLICY, ...value };
	if (!CLIENT_ABORT_POLICIES.includes(policy.before_first_event)) {
		throw new Error('before_first_event must be drain or cancel');
	}
	const ms = policy.drain_timeout_ms;
	if (!Number.isInteger(ms) || ms < 1000 || ms > MAX_DRAIN_SECONDS * 1000 || ms % 1000 !== 0) {
		throw new Error('drain_timeout_ms must be a whole number of seconds from 1 to ' + MAX_DRAIN_SECONDS);
	}
	return policy;
}

export function validateClientAbortPolicyInput(raw: string): string {
	return raw.trim() ? JSON.stringify(decode(raw)) : '';
}

export function parseClientAbortPolicy(raw?: string | null): ClientAbortPolicy {
	try {
		if (raw?.trim()) return decode(raw);
	} catch {
		// 非法配置回退到继续记账。
	}
	return { ...DEFAULT_CLIENT_ABORT_POLICY };
}

let cache: { value: ClientAbortPolicy; expiresAt: number } | undefined;
let pending: Promise<ClientAbortPolicy> | undefined;

export async function getClientAbortPolicy(
	repos: Pick<GatewayRepositories, 'systemConfig'>,
	now = Date.now()
): Promise<ClientAbortPolicy> {
	if (cache && now < cache.expiresAt) return cache.value;
	if (pending) return pending;
	pending = (async () => {
		try {
			const value = parseClientAbortPolicy(await repos.systemConfig.getConfig(CLIENT_ABORT_POLICY_KEY));
			cache = { value, expiresAt: now + 30_000 };
		} catch {
			cache = { value: cache?.value ?? DEFAULT_CLIENT_ABORT_POLICY, expiresAt: now + 5_000 };
		}
		return cache.value;
	})();
	try {
		return await pending;
	} finally {
		pending = undefined;
	}
}
