import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createCircuitBreakerPreset } from '@octafuse/core/lib/circuit-breaker-policy';
import {
	buildClientErrorCircuitOpenResponse,
	buildSensitiveContentCircuitOpenResponse,
	getUserModelCircuitOpen,
	markUserModelSuccess,
	recordUserModelCircuitTrigger,
	resetUserModelCircuitStateForTests,
} from './user-model-circuit-breaker';
import { maybeTriggerUserModelCircuitFromUpstream } from './user-model-circuit-route';
import { GATEWAY_ERROR_CODE_HEADER, GatewayErrorCode } from './gateway-error-codes';

const BACKOFF_MS = [20_000, 60_000, 180_000, 300_000, 600_000] as const;

afterEach(() => {
	resetUserModelCircuitStateForTests();
});

describe('user-model-circuit-breaker — per-code policy & backoff', () => {
	it('triggers sensitive_content immediately on 1 hit and invalid_request after 3 hits in 60s', () => {
		const t0 = 1_000_000;
		const sensitive = recordUserModelCircuitTrigger(
			'u',
			'm',
			GatewayErrorCode.upstreamContentFilter,
			'sensitive',
			t0
		);
		assert.ok(sensitive);
		assert.equal(sensitive.retryAfterSeconds, 20);
		assert.equal(sensitive.reason, 'sensitive_content');
		assert.equal(getUserModelCircuitOpen('u', 'm', t0)!.reason, 'sensitive_content');

		resetUserModelCircuitStateForTests();
		assert.equal(recordUserModelCircuitTrigger('u', 'm', GatewayErrorCode.upstreamInvalidRequest, 'bad1', t0), null);
		assert.equal(getUserModelCircuitOpen('u', 'm', t0), null);
		assert.equal(
			recordUserModelCircuitTrigger('u', 'm', GatewayErrorCode.upstreamInvalidRequest, 'bad2', t0 + 1_000),
			null
		);
		assert.equal(getUserModelCircuitOpen('u', 'm', t0 + 1_000), null);
		const opened = recordUserModelCircuitTrigger(
			'u',
			'm',
			GatewayErrorCode.upstreamInvalidRequest,
			'bad3',
			t0 + 2_000
		);
		assert.ok(opened);
		assert.equal(opened.retryAfterSeconds, 20);
		assert.equal(opened.reason, 'client_error');
		assert.equal(getUserModelCircuitOpen('u', 'm', t0 + 2_000)!.reason, 'client_error');
	});

	it('escalates 20s → 1min → 3min → 5min → 10min per errorCode slot independently', () => {
		const t0 = 1_000_000;

		const s1 = recordUserModelCircuitTrigger('u', 'm', GatewayErrorCode.upstreamContentFilter, 's1', t0);
		assert.equal(s1?.retryAfterSeconds, 20);

		let t = t0 + BACKOFF_MS[0];
		const s2 = recordUserModelCircuitTrigger('u', 'm', GatewayErrorCode.upstreamContentFilter, 's2', t);
		assert.equal(s2?.retryAfterSeconds, 60);

		t += BACKOFF_MS[1];
		const s3 = recordUserModelCircuitTrigger('u', 'm', GatewayErrorCode.upstreamContentFilter, 's3', t);
		assert.equal(s3?.retryAfterSeconds, 180);

		t += BACKOFF_MS[2];
		const s4 = recordUserModelCircuitTrigger('u', 'm', GatewayErrorCode.upstreamContentFilter, 's4', t);
		assert.equal(s4?.retryAfterSeconds, 300);

		t += BACKOFF_MS[3];
		const s5 = recordUserModelCircuitTrigger('u', 'm', GatewayErrorCode.upstreamContentFilter, 's5', t);
		assert.equal(s5?.retryAfterSeconds, 600);

		t += BACKOFF_MS[4];
		const s6 = recordUserModelCircuitTrigger('u', 'm', GatewayErrorCode.upstreamContentFilter, 's6', t);
		assert.equal(s6?.retryAfterSeconds, 600);

		// invalid_request slot remains at threshold=0 and does not cross-escalate from sensitive_content
		assert.equal(recordUserModelCircuitTrigger('u', 'm', GatewayErrorCode.upstreamInvalidRequest, 'c1', t), null);
		assert.equal(recordUserModelCircuitTrigger('u', 'm', GatewayErrorCode.upstreamInvalidRequest, 'c2', t + 100), null);
		const cOpen = recordUserModelCircuitTrigger('u', 'm', GatewayErrorCode.upstreamInvalidRequest, 'c3', t + 200);
		assert.equal(cOpen?.retryAfterSeconds, 20);
		assert.equal(cOpen?.errorCode, GatewayErrorCode.upstreamInvalidRequest);
	});

	it('clears all errorCode slots on success', () => {
		const t0 = 1_000_000;
		recordUserModelCircuitTrigger('u', 'm', GatewayErrorCode.upstreamContentFilter, 'sensitive', t0);
		markUserModelSuccess('u', 'm', t0);
		assert.equal(getUserModelCircuitOpen('u', 'm', t0), null);

		recordUserModelCircuitTrigger('u', 'm', GatewayErrorCode.upstreamInvalidRequest, 'bad1', t0);
		recordUserModelCircuitTrigger('u', 'm', GatewayErrorCode.upstreamInvalidRequest, 'bad2', t0 + 100);
		recordUserModelCircuitTrigger('u', 'm', GatewayErrorCode.upstreamInvalidRequest, 'bad3', t0 + 200);
		assert.ok(getUserModelCircuitOpen('u', 'm', t0 + 200));
		markUserModelSuccess('u', 'm', t0 + 300);
		assert.equal(getUserModelCircuitOpen('u', 'm', t0 + 300), null);
	});

	it('scopes circuit by model id', () => {
		recordUserModelCircuitTrigger('user-1', 'glm-5.2', GatewayErrorCode.upstreamContentFilter, 'sensitive');
		assert.ok(getUserModelCircuitOpen('user-1', 'glm-5.2'));
		assert.equal(getUserModelCircuitOpen('user-1', 'gpt-4.1'), null);
	});

	it('bypasses blocking and recording when user_model.enabled is false', () => {
		const t0 = 1_000_000;
		const disabledPolicy = createCircuitBreakerPreset('production');
		disabledPolicy.user_model.enabled = false;
		assert.equal(
			recordUserModelCircuitTrigger('u', 'm', GatewayErrorCode.upstreamContentFilter, 's', t0, { policy: disabledPolicy }),
			null
		);
		assert.equal(getUserModelCircuitOpen('u', 'm', t0, { policy: disabledPolicy }), null);
	});
});

describe('user-model-circuit-breaker — short-circuit response codes', () => {
	it('sensitive short-circuit is 429 + circuit.sensitive_content', async () => {
		const info = recordUserModelCircuitTrigger('user-1', 'glm-5.2', GatewayErrorCode.upstreamContentFilter);
		assert.ok(info);
		const res = buildSensitiveContentCircuitOpenResponse(info);
		assert.equal(res.status, 429);
		assert.equal(res.headers.get('Retry-After'), String(info.retryAfterSeconds));
		assert.equal(res.headers.get(GATEWAY_ERROR_CODE_HEADER), GatewayErrorCode.circuitSensitiveContent);
		const body = (await res.json()) as { error: { code: string } };
		assert.equal(body.error.code, GatewayErrorCode.circuitSensitiveContent);
	});

	it('client_error short-circuit is 400 + circuit.client_error', async () => {
		recordUserModelCircuitTrigger('u', 'm', GatewayErrorCode.upstreamInvalidRequest, 'HTTP 400: invalid temperature');
		recordUserModelCircuitTrigger('u', 'm', GatewayErrorCode.upstreamInvalidRequest, 'HTTP 400: invalid temperature');
		const info = recordUserModelCircuitTrigger(
			'u',
			'm',
			GatewayErrorCode.upstreamInvalidRequest,
			'HTTP 400: invalid temperature'
		);
		assert.ok(info);
		const res = buildClientErrorCircuitOpenResponse(info);
		assert.equal(res.status, 400);
		assert.equal(res.headers.get('Retry-After'), null);
		assert.equal(res.headers.get(GATEWAY_ERROR_CODE_HEADER), GatewayErrorCode.circuitClientError);
		const body = (await res.json()) as { error: { code: string; message: string; type: string } };
		assert.equal(body.error.code, GatewayErrorCode.circuitClientError);
		assert.equal(body.error.type, 'upstream_client_error_circuit_open');
		assert.match(body.error.message, /invalid temperature/);
	});
});

describe('user-model-circuit-breaker — trigger helper', () => {
	it('returns user_model circuit event for sensitive immediately and invalid_request after threshold', () => {
		const sensitive = maybeTriggerUserModelCircuitFromUpstream(
			'user-1',
			'glm-5.2',
			400,
			'application/json',
			JSON.stringify({ error: { message: 'sensitive content blocked' } })
		);
		assert.equal(sensitive?.kind, 'user_model');
		assert.equal(sensitive?.reason, 'sensitive_content');
		assert.equal(sensitive?.cooldownMs, 20_000);

		resetUserModelCircuitStateForTests();
		const body = JSON.stringify({ error: { message: 'invalid_request_error' } });
		assert.equal(
			maybeTriggerUserModelCircuitFromUpstream('user-1', 'glm-5.2', 400, 'application/json', body, 'HTTP 400: invalid_request_error'),
			null
		);
		assert.equal(
			maybeTriggerUserModelCircuitFromUpstream('user-1', 'glm-5.2', 400, 'application/json', body, 'HTTP 400: invalid_request_error'),
			null
		);
		const clientErr = maybeTriggerUserModelCircuitFromUpstream(
			'user-1',
			'glm-5.2',
			400,
			'application/json',
			body,
			'HTTP 400: invalid_request_error'
		);
		assert.equal(clientErr?.kind, 'user_model');
		assert.equal(clientErr?.reason, 'client_error');
		assert.equal(clientErr?.cooldownMs, 20_000);
	});

	it('skips ordinary 400 when clientErrorCircuitEnabled is false (images/audio)', () => {
		for (let i = 0; i < 4; i++) {
			const skipped = maybeTriggerUserModelCircuitFromUpstream(
				'user-1',
				'gpt-image-1',
				400,
				'application/json',
				JSON.stringify({ error: { message: 'Invalid size' } }),
				'HTTP 400: Invalid size',
				{ clientErrorCircuitEnabled: false }
			);
			assert.equal(skipped, null);
		}
		assert.equal(getUserModelCircuitOpen('user-1', 'gpt-image-1'), null);
	});

	it('still records sensitive_content when clientErrorCircuitEnabled is false', () => {
		const sensitive = maybeTriggerUserModelCircuitFromUpstream(
			'user-1',
			'gpt-image-1',
			400,
			'application/json',
			JSON.stringify({ error: { message: 'sensitive content blocked' } }),
			'HTTP 400: sensitive content blocked',
			{ clientErrorCircuitEnabled: false }
		);
		assert.equal(sensitive?.kind, 'user_model');
		assert.equal(sensitive?.reason, 'sensitive_content');
		assert.equal(sensitive?.cooldownMs, 20_000);
		assert.equal(getUserModelCircuitOpen('user-1', 'gpt-image-1')!.reason, 'sensitive_content');
	});

	it('skips upstream.context_length_exceeded by default so Agent compression retries are never blocked', () => {
		const body = JSON.stringify({
			error: { code: 'context_length_exceeded', message: 'This model maximum context length is 128000 tokens.' },
		});
		for (let i = 0; i < 5; i++) {
			assert.equal(
				maybeTriggerUserModelCircuitFromUpstream('user-1', 'gpt-4o', 400, 'application/json', body),
				null
			);
		}
		assert.equal(getUserModelCircuitOpen('user-1', 'gpt-4o'), null);
	});

	it('skips recording when isGatewaySelfError is true', () => {
		const res = maybeTriggerUserModelCircuitFromUpstream(
			'user-1',
			'glm-5.2',
			400,
			'application/json',
			JSON.stringify({ error: { message: 'sensitive content blocked' } }),
			'Gateway error',
			{ isGatewaySelfError: true }
		);
		assert.equal(res, null);
		assert.equal(getUserModelCircuitOpen('user-1', 'glm-5.2'), null);
	});

	it('counts consecutive ordinary 400s per user and model under the default policy', () => {
		const body = JSON.stringify({ error: { message: 'invalid temperature' } });
		const record = (user: string, model: string) => maybeTriggerUserModelCircuitFromUpstream(
			user, model, 400, 'application/json', body, 'HTTP 400: invalid temperature'
		);
		assert.equal(record('user-1', 'glm-5.2'), null);
		assert.equal(record('user-1', 'glm-5.2'), null);
		assert.equal(record('user-2', 'glm-5.2'), null);
		assert.equal(record('user-1', 'other-model'), null);
		const clientErr = record('user-1', 'glm-5.2');
		assert.equal(clientErr?.kind, 'user_model');
		assert.equal(clientErr.reason, 'client_error');
		assert.ok(getUserModelCircuitOpen('user-1', 'glm-5.2'));
		assert.equal(getUserModelCircuitOpen('user-2', 'glm-5.2'), null);
		assert.equal(getUserModelCircuitOpen('user-1', 'other-model'), null);
	});
});

describe('user-model-circuit-breaker — capacity eviction', () => {
	it('evicts idle, non-blocked entries once over capacity (backoff level resets)', () => {
		const t0 = 1_000_000;
		recordUserModelCircuitTrigger('u0', 'm', GatewayErrorCode.upstreamContentFilter, 'x', t0);
		for (let i = 1; i <= 10_000; i += 1) {
			recordUserModelCircuitTrigger(`u${i}`, 'm', GatewayErrorCode.upstreamContentFilter, 'x', t0);
		}
		const later = t0 + 2 * 60 * 60 * 1000;
		// 新增一条触发容量淘汰：此前这些 backoffLevel>=1 的条目永远删不掉。
		recordUserModelCircuitTrigger('fresh', 'm', GatewayErrorCode.upstreamContentFilter, 'x', later);
		// u0 已被淘汰，退避档位回到第 1 档（20s），而不是第 2 档（60s）。
		const again = recordUserModelCircuitTrigger('u0', 'm', GatewayErrorCode.upstreamContentFilter, 'x', later + 1);
		assert.ok(again);
		assert.equal(again.retryAfterSeconds, 20);
	});

	it('keeps entries that are still inside their cooldown window', () => {
		const t0 = 1_000_000;
		recordUserModelCircuitTrigger('u0', 'm', GatewayErrorCode.upstreamContentFilter, 'x', t0);
		for (let i = 1; i <= 10_000; i += 1) {
			recordUserModelCircuitTrigger(`u${i}`, 'm', GatewayErrorCode.upstreamContentFilter, 'x', t0);
		}
		// 仍在 20s 冷却内，超容量也不能被丢掉。
		assert.ok(getUserModelCircuitOpen('u0', 'm', t0 + 1_000));
	});
});
