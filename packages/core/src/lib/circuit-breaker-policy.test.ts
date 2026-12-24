import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import {
	FAILOVER_CONFIGURABLE_ERROR_CODES,
	GatewayErrorCode,
	PROVIDER_CIRCUIT_ERROR_CODES,
	USER_MODEL_CIRCUIT_ERROR_CODES,
} from './gateway-error-codes';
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

test('parseCircuitBreakerPolicy merges partial overrides cleanly and ignores legacy exemption fields', () => {
	const parsed = parseCircuitBreakerPolicy(
		JSON.stringify({
			reset_epoch: 12345,
			user_model: {
				enabled: false,
				exempt_user_ids: [' u1 ', 'u1', ''],
				exempt_api_key_ids: [' k1 '],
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
	assert.equal('exempt_user_ids' in parsed.user_model, false);
	assert.equal('exempt_api_key_ids' in parsed.user_model, false);
	assert.equal(parsed.user_model.rules[GatewayErrorCode.upstreamInvalidRequest].trigger_threshold, 5);
	// Unspecified rules fall back to defaults
	assert.equal(parsed.user_model.rules[GatewayErrorCode.upstreamContentFilter].enabled, true);
	assert.equal(parsed.provider.enabled, true);
	assert.deepEqual(parsed.failover, DEFAULT_CIRCUIT_BREAKER_POLICY.failover);

	const normalized = JSON.parse(
		validateCircuitBreakerPolicyInput(
			JSON.stringify({
				...DEFAULT_CIRCUIT_BREAKER_POLICY,
				user_model: {
					...DEFAULT_CIRCUIT_BREAKER_POLICY.user_model,
					exempt_user_ids: ['legacy-user'],
					exempt_api_key_ids: ['legacy-key'],
				},
			})
		)
	);
	assert.equal('exempt_user_ids' in normalized.user_model, false);
	assert.equal('exempt_api_key_ids' in normalized.user_model, false);
});

test('parseCircuitBreakerPolicy parses partial failover overrides cleanly', () => {
	const parsed = parseCircuitBreakerPolicy(
		JSON.stringify({
			failover: {
				enabled: false,
				rules: {
					[GatewayErrorCode.upstreamNotFound]: { enabled: true, max_switches: 2 },
					[GatewayErrorCode.upstreamTimeout]: false,
					[GatewayErrorCode.upstreamContentFilter]: true,
				},
			},
		})
	);
	assert.equal(parsed.failover.enabled, false);
	assert.deepEqual(parsed.failover.rules[GatewayErrorCode.upstreamNotFound], { enabled: true, max_switches: 2 });
	assert.deepEqual(parsed.failover.rules[GatewayErrorCode.upstreamTimeout], { enabled: false, max_switches: 0 });
	assert.deepEqual(parsed.failover.rules[GatewayErrorCode.upstreamContentFilter], { enabled: true, max_switches: 0 });
	assert.deepEqual(parsed.failover.rules[GatewayErrorCode.upstreamInvalidRequest], { enabled: false, max_switches: 0 });
	assert.deepEqual(parsed.failover.rules[GatewayErrorCode.upstreamContextLengthExceeded], { enabled: false, max_switches: 0 });
	assert.deepEqual(parsed.failover.rules[GatewayErrorCode.upstreamRateLimited], { enabled: true, max_switches: 0 });
});

test('presets match expected profiles', () => {
	const dev = createCircuitBreakerPreset('development');
	assert.equal(dev.user_model.enabled, true);
	for (const code of USER_MODEL_CIRCUIT_ERROR_CODES) {
		assert.equal(dev.user_model.rules[code].enabled, false);
	}
	assert.equal(dev.provider.enabled, true);
	assert.equal(dev.failover.enabled, true);

	const strict = createCircuitBreakerPreset('strict');
	assert.equal(strict.failover.rules[GatewayErrorCode.upstreamTimeout].enabled, false);
	assert.equal(strict.failover.rules[GatewayErrorCode.upstreamServerError].max_switches, 2);
	assert.equal(strict.failover.rules[GatewayErrorCode.upstreamRequestFailed].max_switches, 2);
	assert.equal(strict.user_model.rules[GatewayErrorCode.upstreamInvalidRequest].trigger_threshold, 1);
	assert.equal(strict.provider.rules[GatewayErrorCode.upstreamTimeout].enabled, true);

	const passthrough = createCircuitBreakerPreset('passthrough');
	assert.equal(passthrough.failover.enabled, true);
	for (const code of FAILOVER_CONFIGURABLE_ERROR_CODES) {
		assert.equal(passthrough.failover.rules[code].enabled, false);
	}
	assert.equal(passthrough.provider.enabled, true);
	for (const code of PROVIDER_CIRCUIT_ERROR_CODES) {
		assert.equal(passthrough.provider.rules[code].enabled, false);
	}
	assert.equal(passthrough.user_model.enabled, true);
	for (const code of USER_MODEL_CIRCUIT_ERROR_CODES) {
		assert.equal(passthrough.user_model.rules[code].enabled, false);
	}

	assert.equal(CIRCUIT_BREAKER_PRESETS.production.user_model.rules[GatewayErrorCode.upstreamContextLengthExceeded].enabled, false);
	assert.equal(CIRCUIT_BREAKER_PRESETS.production.failover.enabled, true);
	assert.deepEqual(CIRCUIT_BREAKER_PRESETS.production.failover.rules[GatewayErrorCode.upstreamRateLimited], {
		enabled: true,
		max_switches: 0,
	});
	assert.deepEqual(CIRCUIT_BREAKER_PRESETS.production.failover.rules[GatewayErrorCode.upstreamNotFound], {
		enabled: false,
		max_switches: 0,
	});
	assert.equal(CIRCUIT_BREAKER_PRESETS.production.failover.rules[GatewayErrorCode.upstreamContentFilter].enabled, false);
	assert.equal(CIRCUIT_BREAKER_PRESETS.production.failover.rules[GatewayErrorCode.upstreamInvalidRequest].enabled, false);
	assert.equal(CIRCUIT_BREAKER_PRESETS.production.failover.rules[GatewayErrorCode.upstreamContextLengthExceeded].enabled, false);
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

	// Backward compat: omitted failover populates default failover; legacy boolean rules normalize to { enabled, max_switches: 0 }
	const legacyWithoutFailover = validateCircuitBreakerPolicyInput(
		JSON.stringify({
			user_model: DEFAULT_CIRCUIT_BREAKER_POLICY.user_model,
			provider: DEFAULT_CIRCUIT_BREAKER_POLICY.provider,
		})
	);
	assert.deepEqual(JSON.parse(legacyWithoutFailover).failover, DEFAULT_CIRCUIT_BREAKER_POLICY.failover);

	const legacyBooleanRules = validateCircuitBreakerPolicyInput(
		JSON.stringify({
			...DEFAULT_CIRCUIT_BREAKER_POLICY,
			failover: {
				enabled: true,
				rules: {
					[GatewayErrorCode.upstreamRateLimited]: true,
					[GatewayErrorCode.upstreamQuotaExhausted]: true,
					[GatewayErrorCode.upstreamAuthFailed]: true,
					[GatewayErrorCode.upstreamOverloaded]: true,
					[GatewayErrorCode.upstreamServerError]: true,
					[GatewayErrorCode.upstreamTimeout]: false,
					[GatewayErrorCode.upstreamNotFound]: true,
					[GatewayErrorCode.upstreamRequestFailed]: true,
				},
			},
		})
	);
	const parsedLegacy = JSON.parse(legacyBooleanRules);
	assert.deepEqual(parsedLegacy.failover.rules[GatewayErrorCode.upstreamTimeout], { enabled: false, max_switches: 0 });
	assert.deepEqual(parsedLegacy.failover.rules[GatewayErrorCode.upstreamNotFound], { enabled: true, max_switches: 0 });
	assert.deepEqual(parsedLegacy.failover.rules[GatewayErrorCode.upstreamContentFilter], { enabled: false, max_switches: 0 });
	assert.deepEqual(parsedLegacy.failover.rules[GatewayErrorCode.upstreamInvalidRequest], { enabled: false, max_switches: 0 });
	assert.deepEqual(parsedLegacy.failover.rules[GatewayErrorCode.upstreamContextLengthExceeded], { enabled: false, max_switches: 0 });

	assert.throws(
		() =>
			validateCircuitBreakerPolicyInput(
				JSON.stringify({
					...DEFAULT_CIRCUIT_BREAKER_POLICY,
					failover: 'bad',
				})
			),
		/failover must be an object/
	);
	assert.throws(
		() =>
			validateCircuitBreakerPolicyInput(
				JSON.stringify({
					...DEFAULT_CIRCUIT_BREAKER_POLICY,
					failover: { ...DEFAULT_CIRCUIT_BREAKER_POLICY.failover, enabled: 'yes' },
				})
			),
		/failover\.enabled/
	);
	for (const badMax of [-1, 21, 1.5]) {
		assert.throws(
			() =>
				validateCircuitBreakerPolicyInput(
					JSON.stringify({
						...DEFAULT_CIRCUIT_BREAKER_POLICY,
						failover: {
							...DEFAULT_CIRCUIT_BREAKER_POLICY.failover,
							rules: {
								...DEFAULT_CIRCUIT_BREAKER_POLICY.failover.rules,
								[GatewayErrorCode.upstreamTimeout]: { enabled: true, max_switches: badMax },
							},
						},
					})
				),
			/failover\.rules\.upstream\.timeout\.max_switches/
		);
	}
	assert.throws(
		() =>
			validateCircuitBreakerPolicyInput(
				JSON.stringify({
					...DEFAULT_CIRCUIT_BREAKER_POLICY,
					failover: {
						...DEFAULT_CIRCUIT_BREAKER_POLICY.failover,
						rules: {
							...DEFAULT_CIRCUIT_BREAKER_POLICY.failover.rules,
							[GatewayErrorCode.upstreamTimeout]: 'no',
						},
					},
				})
			),
		/failover\.rules\.upstream\.timeout must be a boolean or an object/
	);
});

test('getCircuitBreakerPolicy caches 30s, deduplicates concurrent reads, and backs off on DB error', async () => {
	let calls = 0;
	const repos = {
		systemConfig: {
			getConfig: async () => {
				calls += 1;
				return JSON.stringify({ ...DEFAULT_CIRCUIT_BREAKER_POLICY, reset_epoch: 77 });
			},
		},
	} as unknown as Parameters<typeof getCircuitBreakerPolicy>[0];

	// Concurrent cache misses share one DB lookup
	const [p1, p2] = await Promise.all([getCircuitBreakerPolicy(repos, 1000), getCircuitBreakerPolicy(repos, 1000)]);
	assert.equal(p1.reset_epoch, 77);
	assert.equal(p2.reset_epoch, 77);
	assert.equal(calls, 1);

	// Still cached within 30s TTL
	const p3 = await getCircuitBreakerPolicy(repos, 20_000);
	assert.equal(p3.reset_epoch, 77);
	assert.equal(calls, 1);

	// After 30s expires, DB error fails open and backs off for 5s
	let failCalls = 0;
	const failingRepos = {
		systemConfig: {
			getConfig: async () => {
				failCalls += 1;
				throw new Error('db down');
			},
		},
	} as unknown as Parameters<typeof getCircuitBreakerPolicy>[0];
	const p4 = await getCircuitBreakerPolicy(failingRepos, 35_000);
	assert.equal(p4.reset_epoch, 77);
	assert.equal(failCalls, 1);

	const p5 = await getCircuitBreakerPolicy(failingRepos, 37_000);
	assert.equal(p5.reset_epoch, 77);
	assert.equal(failCalls, 1);

	// After 5s error backoff expires, retries DB
	const recoveryRepos = {
		systemConfig: {
			getConfig: async () => {
				calls += 1;
				return JSON.stringify({ ...DEFAULT_CIRCUIT_BREAKER_POLICY, reset_epoch: 88 });
			},
		},
	} as unknown as Parameters<typeof getCircuitBreakerPolicy>[0];
	const p6 = await getCircuitBreakerPolicy(recoveryRepos, 41_000);
	assert.equal(p6.reset_epoch, 88);
	assert.equal(calls, 2);
});
