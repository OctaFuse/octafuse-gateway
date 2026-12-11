import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import { GatewayErrorCode } from './gateway-error-codes';
import {
	CIRCUIT_BREAKER_PRESETS,
	DEFAULT_CIRCUIT_BREAKER_POLICY,
	createCircuitBreakerPreset,
	getCircuitBreakerPolicy,
	parseCircuitBreakerPolicy,
	resetCircuitBreakerPolicyCacheForTests,
	validateCircuitBreakerPolicyInput,
} from './circuit-breaker-policy';

beforeEach(() => {
	resetCircuitBreakerPolicyCacheForTests();
});

test('parseCircuitBreakerPolicy falls back to defaults on empty or malformed input', () => {
	assert.deepEqual(parseCircuitBreakerPolicy(null), DEFAULT_CIRCUIT_BREAKER_POLICY);
	assert.deepEqual(parseCircuitBreakerPolicy(''), DEFAULT_CIRCUIT_BREAKER_POLICY);
	assert.deepEqual(parseCircuitBreakerPolicy('{not-json'), DEFAULT_CIRCUIT_BREAKER_POLICY);
	assert.deepEqual(parseCircuitBreakerPolicy('[]'), DEFAULT_CIRCUIT_BREAKER_POLICY);
});

test('parseCircuitBreakerPolicy merges partial overrides cleanly', () => {
	const parsed = parseCircuitBreakerPolicy(
		JSON.stringify({
			reset_epoch: 12345,
			user_model: {
				enabled: false,
				exempt_user_ids: [' u1 ', 'u1', ''],
				rules: {
					[GatewayErrorCode.upstreamInvalidRequest]: {
						enabled: true,
						trigger_threshold: 5,
						window_seconds: 120,
						backoff_seconds: [10, 30],
						http_status: 400,
					},
				},
			},
		})
	);
	assert.equal(parsed.reset_epoch, 12345);
	assert.equal(parsed.user_model.enabled, false);
	assert.deepEqual(parsed.user_model.exempt_user_ids, ['u1']);
	assert.equal(parsed.user_model.rules[GatewayErrorCode.upstreamInvalidRequest].trigger_threshold, 5);
	// Unspecified rules fall back to defaults
	assert.equal(parsed.user_model.rules[GatewayErrorCode.upstreamContentFilter].enabled, true);
	assert.equal(parsed.provider.enabled, true);
});

test('presets match expected profiles', () => {
	const dev = createCircuitBreakerPreset('development');
	assert.equal(dev.user_model.enabled, false);
	assert.equal(dev.provider.enabled, true);

	const strict = createCircuitBreakerPreset('strict');
	assert.equal(strict.user_model.rules[GatewayErrorCode.upstreamInvalidRequest].trigger_threshold, 1);
	assert.equal(strict.provider.rules[GatewayErrorCode.upstreamTimeout].enabled, true);

	assert.equal(CIRCUIT_BREAKER_PRESETS.production.user_model.rules[GatewayErrorCode.upstreamContextLengthExceeded].enabled, false);
});

test('validateCircuitBreakerPolicyInput validates strictly and normalizes JSON', () => {
	assert.equal(validateCircuitBreakerPolicyInput('   '), '');
	const valid = validateCircuitBreakerPolicyInput(JSON.stringify(DEFAULT_CIRCUIT_BREAKER_POLICY));
	assert.deepEqual(JSON.parse(valid), DEFAULT_CIRCUIT_BREAKER_POLICY);

	assert.throws(() => validateCircuitBreakerPolicyInput('{bad'), /valid JSON/);
	assert.throws(() => validateCircuitBreakerPolicyInput('[]'), /JSON object/);
	assert.throws(
		() => validateCircuitBreakerPolicyInput(JSON.stringify({ ...DEFAULT_CIRCUIT_BREAKER_POLICY, reset_epoch: -1 })),
		/reset_epoch/
	);
	assert.throws(
		() =>
			validateCircuitBreakerPolicyInput(
				JSON.stringify({
					...DEFAULT_CIRCUIT_BREAKER_POLICY,
					user_model: { ...DEFAULT_CIRCUIT_BREAKER_POLICY.user_model, enabled: 'yes' },
				})
			),
		/user_model\.enabled/
	);
	assert.throws(
		() =>
			validateCircuitBreakerPolicyInput(
				JSON.stringify({
					...DEFAULT_CIRCUIT_BREAKER_POLICY,
					provider: {
						enabled: true,
						rules: {
							[GatewayErrorCode.upstreamRateLimited]: {
								...DEFAULT_CIRCUIT_BREAKER_POLICY.provider.rules[GatewayErrorCode.upstreamRateLimited],
								scope: 'global',
							},
						},
					},
				})
			),
		/scope/
	);
});

test('getCircuitBreakerPolicy caches within TTL and fails open on DB error', async () => {
	let calls = 0;
	const repos = {
		systemConfig: {
			getConfig: async () => {
				calls += 1;
				return JSON.stringify({ ...DEFAULT_CIRCUIT_BREAKER_POLICY, reset_epoch: 77 });
			},
		},
	} as unknown as Parameters<typeof getCircuitBreakerPolicy>[0];

	const p1 = await getCircuitBreakerPolicy(repos, 1000);
	const p2 = await getCircuitBreakerPolicy(repos, 2000);
	assert.equal(p1.reset_epoch, 77);
	assert.equal(p2.reset_epoch, 77);
	assert.equal(calls, 1);

	const failingRepos = {
		systemConfig: {
			getConfig: async () => {
				throw new Error('db down');
			},
		},
	} as unknown as Parameters<typeof getCircuitBreakerPolicy>[0];
	const p3 = await getCircuitBreakerPolicy(failingRepos, 10_000);
	assert.equal(p3.reset_epoch, 77);
});
