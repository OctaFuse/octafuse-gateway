import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import { GatewayErrorCode } from './gateway-error-codes';
import {
	DEFAULT_ALERT_WEBHOOK_POLICY,
	getAlertWebhookPolicy,
	parseAlertWebhookPolicy,
	resetAlertWebhookPolicyCacheForTests,
	validateAlertWebhookPolicyInput,
} from './alert-webhook-policy';

beforeEach(() => {
	resetAlertWebhookPolicyCacheForTests();
});

test('parseAlertWebhookPolicy falls back to defaults on empty or malformed input', () => {
	assert.deepEqual(parseAlertWebhookPolicy(null), DEFAULT_ALERT_WEBHOOK_POLICY);
	assert.deepEqual(parseAlertWebhookPolicy(''), DEFAULT_ALERT_WEBHOOK_POLICY);
	assert.deepEqual(parseAlertWebhookPolicy('bad-json'), DEFAULT_ALERT_WEBHOOK_POLICY);
	assert.deepEqual(parseAlertWebhookPolicy('123'), DEFAULT_ALERT_WEBHOOK_POLICY);
});

test('parseAlertWebhookPolicy applies partial overrides and keeps defaults for others', () => {
	const parsed = parseAlertWebhookPolicy(
		JSON.stringify({
			enabled: true,
			dedup_window_seconds: 120,
			rules: {
				[GatewayErrorCode.upstreamContentFilter]: { enabled: true, priority: 'P2' },
			},
		})
	);
	assert.equal(parsed.dedup_window_seconds, 120);
	assert.deepEqual(parsed.rules[GatewayErrorCode.upstreamContentFilter], { enabled: true, priority: 'P2' });
	assert.deepEqual(parsed.rules[GatewayErrorCode.upstreamAuthFailed], { enabled: true, priority: 'P1' });
});

test('validateAlertWebhookPolicyInput rejects invalid shapes and normalizes valid input', () => {
	assert.equal(validateAlertWebhookPolicyInput(''), '');
	const normalized = validateAlertWebhookPolicyInput(JSON.stringify(DEFAULT_ALERT_WEBHOOK_POLICY));
	assert.deepEqual(JSON.parse(normalized), DEFAULT_ALERT_WEBHOOK_POLICY);

	assert.throws(() => validateAlertWebhookPolicyInput('{'), /valid JSON/);
	assert.throws(() => validateAlertWebhookPolicyInput('[]'), /JSON object/);
	assert.throws(
		() => validateAlertWebhookPolicyInput(JSON.stringify({ ...DEFAULT_ALERT_WEBHOOK_POLICY, enabled: 1 })),
		/enabled must be a boolean/
	);
	assert.throws(
		() => validateAlertWebhookPolicyInput(JSON.stringify({ ...DEFAULT_ALERT_WEBHOOK_POLICY, dedup_window_seconds: -5 })),
		/dedup_window_seconds/
	);
	assert.throws(
		() =>
			validateAlertWebhookPolicyInput(
				JSON.stringify({
					...DEFAULT_ALERT_WEBHOOK_POLICY,
					rules: {
						[GatewayErrorCode.upstreamAuthFailed]: { enabled: true, priority: 'P0' },
					},
				})
			),
		/priority/
	);
});

test('getAlertWebhookPolicy caches within TTL', async () => {
	let calls = 0;
	const repos = {
		systemConfig: {
			getConfig: async () => {
				calls += 1;
				return JSON.stringify({ ...DEFAULT_ALERT_WEBHOOK_POLICY, dedup_window_seconds: 300 });
			},
		},
	} as unknown as Parameters<typeof getAlertWebhookPolicy>[0];

	const p1 = await getAlertWebhookPolicy(repos, 1000);
	const p2 = await getAlertWebhookPolicy(repos, 2000);
	assert.equal(p1.dedup_window_seconds, 300);
	assert.equal(p2.dedup_window_seconds, 300);
	assert.equal(calls, 1);
});
