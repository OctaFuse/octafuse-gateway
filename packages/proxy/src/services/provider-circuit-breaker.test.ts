import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
	CIRCUIT_BREAKER_POLICY_KEY,
	createCircuitBreakerPreset,
} from '@octafuse/core/lib/circuit-breaker-policy';
import { GatewayErrorCode } from './gateway-error-codes';
import {
	getProviderCircuitRemainingMs,
	isProviderCircuitOpen,
	markProviderFailure,
	markProviderSuccess,
	parseRetryAfterMs,
	resetProviderCircuitStateForTests,
} from './provider-circuit-breaker';
import { refreshCircuitBreakerPolicy, resetCircuitPolicyRuntimeForTests } from './circuit-policy-runtime';

beforeEach(() => {
	resetProviderCircuitStateForTests();
	resetCircuitPolicyRuntimeForTests();
});

afterEach(() => {
	resetProviderCircuitStateForTests();
	resetCircuitPolicyRuntimeForTests();
});

describe('parseRetryAfterMs', () => {
	it('parses seconds form', () => {
		assert.equal(parseRetryAfterMs('30'), 30_000);
		assert.equal(parseRetryAfterMs('0'), 0);
	});

	it('parses HTTP date form relative to now', () => {
		const now = Date.parse('2026-01-01T00:00:00Z');
		assert.equal(parseRetryAfterMs(new Date(now + 45_000).toUTCString(), now), 45_000);
		assert.equal(parseRetryAfterMs(new Date(now - 45_000).toUTCString(), now), 0);
	});

	it('returns null for missing or invalid values', () => {
		assert.equal(parseRetryAfterMs(null), null);
		assert.equal(parseRetryAfterMs(''), null);
		assert.equal(parseRetryAfterMs('soon'), null);
	});
});

describe('rate_limit failures', () => {
	it('honors upstream Retry-After when present', () => {
		const t0 = 1_000_000;
		const result = markProviderFailure('p', GatewayErrorCode.upstreamRateLimited, 5_000, t0);
		assert.equal(result.openedOrExtended, true);
		assert.equal(result.failureKind, GatewayErrorCode.upstreamRateLimited);
		assert.equal(result.cooldownMs, 5_000);
		assert.equal(getProviderCircuitRemainingMs('p', t0), 5_000);
		assert.equal(isProviderCircuitOpen('p', t0 + 5_001), false);
	});

	it('caps oversized Retry-After at 15min', () => {
		const t0 = 1_000_000;
		markProviderFailure('p', GatewayErrorCode.upstreamRateLimited, 3_600_000, t0);
		assert.equal(getProviderCircuitRemainingMs('p', t0), 900_000);
	});

	it('escalates backoff on consecutive 429s without Retry-After after each cooldown', () => {
		const t0 = 1_000_000;
		markProviderFailure('p', GatewayErrorCode.upstreamRateLimited, null, t0);
		assert.equal(getProviderCircuitRemainingMs('p', t0), 5_000);
		markProviderFailure('p', GatewayErrorCode.upstreamRateLimited, null, t0 + 5_001);
		assert.equal(getProviderCircuitRemainingMs('p', t0 + 5_001), 15_000);
		markProviderFailure('p', GatewayErrorCode.upstreamRateLimited, null, t0 + 20_002);
		assert.equal(getProviderCircuitRemainingMs('p', t0 + 20_002), 30_000);
		markProviderFailure('p', GatewayErrorCode.upstreamRateLimited, null, t0 + 50_003);
		assert.equal(getProviderCircuitRemainingMs('p', t0 + 50_003), 60_000);
		markProviderFailure('p', GatewayErrorCode.upstreamRateLimited, null, t0 + 110_004);
		assert.equal(getProviderCircuitRemainingMs('p', t0 + 110_004), 60_000);
	});

	it('does not escalate when multiple 429s arrive in the same open circuit window', () => {
		const t0 = 1_000_000;
		markProviderFailure('p', GatewayErrorCode.upstreamRateLimited, null, t0);
		assert.equal(getProviderCircuitRemainingMs('p', t0), 5_000);
		markProviderFailure('p', GatewayErrorCode.upstreamRateLimited, null, t0);
		markProviderFailure('p', GatewayErrorCode.upstreamRateLimited, null, t0);
		assert.equal(getProviderCircuitRemainingMs('p', t0), 5_000);
	});

	it('resets the escalation counter after a success', () => {
		const t0 = 1_000_000;
		markProviderFailure('p', GatewayErrorCode.upstreamRateLimited, null, t0);
		markProviderFailure('p', GatewayErrorCode.upstreamRateLimited, null, t0 + 5_001);
		markProviderSuccess('p', t0 + 20_002);
		markProviderFailure('p', GatewayErrorCode.upstreamRateLimited, null, t0 + 20_003);
		assert.equal(getProviderCircuitRemainingMs('p', t0 + 20_003), 5_000);
	});
});

describe('auth / server failures', () => {
	it('opens 5min for auth failures', () => {
		const t0 = 1_000_000;
		markProviderFailure('p', GatewayErrorCode.upstreamAuthFailed, null, t0);
		assert.equal(getProviderCircuitRemainingMs('p', t0), 300_000);
	});

	it('does not open circuit on first two server failures', () => {
		const t0 = 1_000_000;
		assert.equal(markProviderFailure('p', GatewayErrorCode.upstreamServerError, null, t0).openedOrExtended, false);
		assert.equal(getProviderCircuitRemainingMs('p', t0), 0);
		assert.equal(markProviderFailure('p', GatewayErrorCode.upstreamServerError, null, t0 + 1).openedOrExtended, false);
		assert.equal(getProviderCircuitRemainingMs('p', t0 + 1), 0);
	});

	it('opens 10s after three consecutive server failures', () => {
		const t0 = 1_000_000;
		markProviderFailure('p', GatewayErrorCode.upstreamServerError, null, t0);
		markProviderFailure('p', GatewayErrorCode.upstreamServerError, null, t0 + 1);
		const result = markProviderFailure('p', GatewayErrorCode.upstreamServerError, null, t0 + 2);
		assert.equal(result.openedOrExtended, true);
		assert.equal(result.cooldownMs, 10_000);
		assert.equal(getProviderCircuitRemainingMs('p', t0 + 2), 10_000);
		assert.equal(isProviderCircuitOpen('p', t0 + 12_001), false);
	});

	it('resets server failure count after a success', () => {
		const t0 = 1_000_000;
		markProviderFailure('p', GatewayErrorCode.upstreamServerError, null, t0);
		markProviderFailure('p', GatewayErrorCode.upstreamServerError, null, t0 + 1);
		markProviderSuccess('p', t0 + 2);
		markProviderFailure('p', GatewayErrorCode.upstreamServerError, null, t0 + 3);
		assert.equal(getProviderCircuitRemainingMs('p', t0 + 3), 0);
	});

	it('never shortens an already-open auth circuit when server failures arrive', () => {
		const t0 = 1_000_000;
		markProviderFailure('p', GatewayErrorCode.upstreamAuthFailed, null, t0);
		markProviderFailure('p', GatewayErrorCode.upstreamServerError, null, t0 + 1_000);
		markProviderFailure('p', GatewayErrorCode.upstreamServerError, null, t0 + 2_000);
		markProviderFailure('p', GatewayErrorCode.upstreamServerError, null, t0 + 3_000);
		assert.equal(getProviderCircuitRemainingMs('p', t0 + 3_000), 297_000);
	});
});

describe('markProviderSuccess', () => {
	it('is a no-op for unknown providers and clears expired entries', () => {
		markProviderSuccess('unknown');
		const t0 = 1_000_000;
		markProviderFailure('p', GatewayErrorCode.upstreamServerError, null, t0);
		markProviderFailure('p', GatewayErrorCode.upstreamServerError, null, t0 + 1);
		markProviderFailure('p', GatewayErrorCode.upstreamServerError, null, t0 + 2);
		markProviderSuccess('p', t0 + 12_001);
		assert.equal(isProviderCircuitOpen('p', t0 + 12_001), false);
	});
});

describe('configurable policy scopes, toggles, and reset_epoch', () => {
	it('isolates provider_model scope by model while provider scope affects entire provider', () => {
		const t0 = 1_000_000;
		markProviderFailure('p', GatewayErrorCode.upstreamRateLimited, null, t0, { providerModelName: 'gpt-4o' });
		assert.equal(isProviderCircuitOpen('p', t0, 'gpt-4o'), true);
		assert.equal(isProviderCircuitOpen('p', t0, 'gpt-4o-mini'), false);
		assert.equal(isProviderCircuitOpen('p', t0), false);

		markProviderFailure('p', GatewayErrorCode.upstreamAuthFailed, null, t0 + 100, { providerModelName: 'gpt-4o' });
		assert.equal(isProviderCircuitOpen('p', t0 + 100, 'gpt-4o-mini'), true);
		assert.equal(isProviderCircuitOpen('p', t0 + 100), true);
	});

	it('respects provider.enabled = false and individual rule enabled = false', () => {
		const t0 = 1_000_000;
		const allOff = createCircuitBreakerPreset('production');
		allOff.provider.enabled = false;
		const resOff = markProviderFailure('p', GatewayErrorCode.upstreamAuthFailed, null, t0, { policy: allOff });
		assert.equal(resOff.openedOrExtended, false);
		assert.equal(isProviderCircuitOpen('p', t0, undefined, allOff), false);

		const authRuleOff = createCircuitBreakerPreset('production');
		authRuleOff.provider.rules['upstream.auth_failed'].enabled = false;
		const resRuleOff = markProviderFailure('p', GatewayErrorCode.upstreamAuthFailed, null, t0, { policy: authRuleOff });
		assert.equal(resRuleOff.openedOrExtended, false);
		assert.equal(isProviderCircuitOpen('p', t0, undefined, authRuleOff), false);
	});

	it('respects custom trigger_threshold on overloaded / timeout rules', () => {
		const t0 = 1_000_000;
		assert.equal(markProviderFailure('p', 'upstream.overloaded', null, t0, { providerModelName: 'm1' }).openedOrExtended, false);
		const second = markProviderFailure('p', 'upstream.overloaded', null, t0 + 1, { providerModelName: 'm1' });
		assert.equal(second.openedOrExtended, true);
		assert.equal(second.cooldownMs, 15_000);
		assert.equal(isProviderCircuitOpen('p', t0 + 1, 'm1'), true);
	});

	it('clears in-memory provider circuits when system_config reset_epoch increments', async () => {
		const t0 = 1_000_000;
		markProviderFailure('p', GatewayErrorCode.upstreamAuthFailed, null, t0);
		assert.equal(isProviderCircuitOpen('p', t0), true);

		const policyV1 = createCircuitBreakerPreset('production');
		policyV1.reset_epoch = 1;
		await refreshCircuitBreakerPolicy(
			{
				systemConfig: {
					getConfig: async (key: string) =>
						key === CIRCUIT_BREAKER_POLICY_KEY ? JSON.stringify(policyV1) : null,
				} as unknown as Parameters<typeof refreshCircuitBreakerPolicy>[0]['systemConfig'],
			},
			t0 + 1_000
		);
		assert.equal(isProviderCircuitOpen('p', t0 + 1_000), false);
	});
});

describe('hot-disabled rules and capacity eviction', () => {
	it('does not let a hot-disabled rule cooldown suppress another rule failure counting', () => {
		const t0 = 1_000_000;
		const policyA = createCircuitBreakerPreset('production');
		const resA = markProviderFailure('p', GatewayErrorCode.upstreamQuotaExhausted, null, t0, { policy: policyA });
		assert.equal(resA.openedOrExtended, true);

		const policyB = createCircuitBreakerPreset('production');
		policyB.provider.rules['upstream.quota_exhausted'].enabled = false;
		// quota_exhausted 已被热关闭：旧冷却窗口不再算数，同作用域的 auth_failed 应正常计数并触发。
		assert.equal(isProviderCircuitOpen('p', t0 + 1_000, undefined, policyB), false);
		const resB = markProviderFailure('p', GatewayErrorCode.upstreamAuthFailed, null, t0 + 1_000, {
			policy: policyB,
		});
		assert.equal(resB.openedOrExtended, true);
		assert.equal(isProviderCircuitOpen('p', t0 + 1_001, undefined, policyB), true);
	});

	it('evicts idle entries that have no active cooldown once over capacity', () => {
		const t0 = 1_000_000;
		const policy = createCircuitBreakerPreset('production');
		// 触发过一次熔断（连续失败计数 >= 阈值，且之后不会再成功）的条目，以前永远不会被淘汰。
		markProviderFailure('first', GatewayErrorCode.upstreamQuotaExhausted, null, t0, { policy });
		for (let i = 0; i < 10_000; i += 1) {
			markProviderFailure(`p${i}`, GatewayErrorCode.upstreamQuotaExhausted, null, t0, { policy });
		}
		const later = t0 + 2 * 60 * 60 * 1000;
		markProviderFailure('trigger', GatewayErrorCode.upstreamQuotaExhausted, null, later, { policy });
		// 'first' 已被淘汰，退避档位重置：再次触发仍是第 1 档（300s 阶梯只有一档，用状态变化判断即可）。
		const res = markProviderFailure('first', GatewayErrorCode.upstreamQuotaExhausted, null, later + 1, { policy });
		assert.equal(res.openedOrExtended, true);
		assert.equal(isProviderCircuitOpen('trigger', later + 1, undefined, policy), true);
	});
});
