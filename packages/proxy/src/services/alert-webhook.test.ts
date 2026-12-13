import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { createD1StorageContext } from '@octafuse/core';
import { d1 } from '../../../core/test-support/sqlite-d1';
import {
	ALERT_WEBHOOK_POLICY_KEY,
	cloneAlertWebhookPolicy,
	DEFAULT_ALERT_WEBHOOK_POLICY,
	resetAlertWebhookPolicyCacheForTests,
} from '@octafuse/core/lib/alert-webhook-policy';
import {
	buildGatewayErrorAlertSummary,
	classifyGatewayErrorAlert,
	fireGatewayErrorWebhooks,
	resetAlertWebhookDedupForTests,
	type GatewayErrorAlertContext,
} from './alert-webhook';
import { GatewayErrorCode } from './gateway-error-codes';

afterEach(() => {
	resetAlertWebhookDedupForTests();
	resetAlertWebhookPolicyCacheForTests();
});

function baseCtx(overrides: Partial<GatewayErrorAlertContext> = {}): GatewayErrorAlertContext {
	return {
		requestLogId: '04327b16-810f-4a8b-ae95-66fe8079ce98',
		apiKeyId: '002691f8-7fd6-466f-aeef-65371a573c20',
		userEmail: 'user@example.test',
		modelId: 'gemini-3.1-pro-preview',
		modelName: 'Gemini 3.1 Pro Preview',
		providerId: 'e563b43c-62a8-43fb-be5b-a52888bca550',
		providerName: 'Google Vertex',
		providerModelName: 'gemini-3.1-pro-preview',
		routeGroup: 'default',
		requestProtocol: 'gemini',
		upstreamProtocol: 'gemini',
		errorMessage: 'HTTP 524: error code: 524',
		latencyMs: 125733,
		providerKeyId: '7ff25dbb-b439-40b2-84b1-ae9a2790742c',
		providerKeyLabel: 'solo0625',
		providerKeyFingerprint: '...alVg',
		occurredAt: '2026-03-16T12:13:21.580Z',
		...overrides,
	};
}

describe('classifyGatewayErrorAlert', () => {
	it('classifies HTTP 524 as upstream_timeout', () => {
		const meta = classifyGatewayErrorAlert(baseCtx());
		assert.equal(meta.category, 'upstream_timeout');
		assert.equal(meta.label, '上游超时');
		assert.equal(meta.priority, 'P1');
	});

	it('classifies stream usage timeout as upstream_timeout', () => {
		const meta = classifyGatewayErrorAlert(
			baseCtx({ errorMessage: 'Stream usage timeout (no usage within limit)', latencyMs: 5000 })
		);
		assert.equal(meta.category, 'upstream_timeout');
	});

	it('classifies long latency without explicit timeout as upstream_timeout', () => {
		const meta = classifyGatewayErrorAlert(
			baseCtx({ errorMessage: 'HTTP 502: bad gateway', latencyMs: 130_000 })
		);
		assert.equal(meta.category, 'upstream_timeout');
	});

	it('classifies HTTP 401/403 as provider_auth', () => {
		assert.equal(
			classifyGatewayErrorAlert(baseCtx({ errorMessage: 'HTTP 401: invalid api key', latencyMs: 200 })).category
		, 'provider_auth');
		assert.equal(
			classifyGatewayErrorAlert(baseCtx({ errorMessage: 'HTTP 403: permission denied', latencyMs: 200 })).category
		, 'provider_auth');
	});

	it('classifies HTTP 429 as provider_rate_limit', () => {
		const meta = classifyGatewayErrorAlert(baseCtx({ errorMessage: 'HTTP 429: rate limit exceeded', latencyMs: 200 }));
		assert.equal(meta.category, 'provider_rate_limit');
	});

	it('classifies HTTP 5xx (non-524) as provider_server_error', () => {
		const meta = classifyGatewayErrorAlert(baseCtx({ errorMessage: 'HTTP 503: service unavailable', latencyMs: 800 }));
		assert.equal(meta.category, 'provider_server_error');
	});

	it('classifies HTTP 400 safety blocks as sensitive_content', () => {
		assert.equal(
			classifyGatewayErrorAlert(
				baseCtx({
					errorMessage:
						'HTTP 400: System detected potentially unsafe or sensitive content in input or generation. Please avoid using prompts that may generate sensitive content. Thank you for your cooperation.',
					latencyMs: 200,
				})
			).category
		, 'sensitive_content');
		assert.equal(
			classifyGatewayErrorAlert(
				baseCtx({
					errorMessage:
						'HTTP 400: <400> InternalError.Algo.DataInspectionFailed: Input text data may contain inappropriate content.',
					latencyMs: 200,
				})
			).category
		, 'sensitive_content');
		assert.equal(
			classifyGatewayErrorAlert(
				baseCtx({
					errorMessage:
						'HTTP 400: 系统检测到输入或生成内容可能包含不安全或敏感内容，请您避免输入易产生敏感内容的提示词。',
					latencyMs: 200,
				})
			).category
		, 'sensitive_content');
	});

	it('classifies non-HTTP sensitive signals as sensitive_content', () => {
		assert.equal(
			classifyGatewayErrorAlert(
				baseCtx({ errorMessage: 'Blocked by safety filter', latencyMs: 200 })
			).category
		, 'sensitive_content');
	});

	it('classifies HTTP 400/404/422 as client_or_model_error', () => {
		assert.equal(
			classifyGatewayErrorAlert(baseCtx({ errorMessage: 'HTTP 400: bad request', latencyMs: 100 })).category
		, 'client_or_model_error');
		assert.equal(
			classifyGatewayErrorAlert(baseCtx({ errorMessage: 'HTTP 404: model not found', latencyMs: 100 })).category
		, 'client_or_model_error');
	});

	it('classifies route config messages as route_config_error', () => {
		assert.equal(
			classifyGatewayErrorAlert(baseCtx({ errorMessage: 'No routes configured', latencyMs: 10 })).category
		, 'route_config_error');
		assert.equal(
			classifyGatewayErrorAlert(baseCtx({ errorMessage: 'No available route', latencyMs: 10 })).category
		, 'route_config_error');
		assert.equal(
			classifyGatewayErrorAlert(baseCtx({ errorMessage: 'HTTP 404: No available route', latencyMs: 10 })).category
		, 'route_config_error');
	});

	it('falls back to unknown_error', () => {
		const meta = classifyGatewayErrorAlert(baseCtx({ errorMessage: 'something unexpected', latencyMs: 50 }));
		assert.equal(meta.category, 'unknown_error');
	});
});

describe('buildGatewayErrorAlertSummary', () => {
	it('includes structured sections and key identifiers', () => {
		const text = buildGatewayErrorAlertSummary(baseCtx());
		assert.ok(text.includes('[Gateway] - [上游超时] - [P1]'));
		assert.ok(text.includes('模型: Gemini 3.1 Pro Preview'));
		assert.ok(text.includes('摘要: HTTP 524'));
		assert.ok(text.includes('125.7s'));
		assert.ok(text.includes('user@example.test'));
		assert.ok(text.includes('route=default'));
		assert.ok(text.includes('gemini → gemini'));
		assert.ok(text.includes('供应商: Google Vertex · gemini-3.1-pro-preview · default (...alVg) · '));
		assert.ok(text.includes('建议:'));
		assert.ok(!text.includes('定位:'));
		assert.ok(!text.includes('request_log_id='));
		assert.ok(text.includes('原始错误: HTTP 524: error code: 524'));
		assert.ok(text.includes('发生时间: 2026/03/16 20:13:21 (UTC+8)'));

		const originalIdx = text.indexOf('原始错误:');
		const suggestionIdx = text.indexOf('建议:');
		const occurredIdx = text.indexOf('发生时间:');
		assert.ok(originalIdx < suggestionIdx);
		assert.ok(suggestionIdx < occurredIdx);
	});

	it('falls back to modelId and providerId when display names missing', () => {
		const text = buildGatewayErrorAlertSummary(
			baseCtx({ modelName: null, providerName: null })
		);
		assert.ok(text.includes('[Gateway] - [上游超时] - [P1]'));
		assert.ok(text.includes('模型: gemini-3.1-pro-preview'));
		assert.ok(text.includes(
			'供应商: e563b43c-62a8-43fb-be5b-a52888bca550 · gemini-3.1-pro-preview · default (...alVg) · '
		));
	});

	it('formats client_or_model_error alert like production example', () => {
		const text = buildGatewayErrorAlertSummary(
			baseCtx({
				modelId: 'glm-5.2',
				modelName: 'GLM-5.2',
				userEmail: '453991510@qq.com',
				providerName: 'ZAI Coding Plan - Lite',
				providerModelName: 'glm-5.2',
				requestProtocol: 'openai',
				upstreamProtocol: 'openai',
				errorMessage:
					'HTTP 400: System detected potentially unsafe or sensitive content in input or generation. Please avoid using prompts that may generate sensitive content. Thank you for your cooperation.',
				latencyMs: 5600,
				providerKeyLabel: 'default',
				providerKeyFingerprint: '…kGxz',
			})
		);
		assert.ok(text.includes('[Gateway] - [敏感内容拦截] - [P3]'));
		assert.ok(text.includes('模型: GLM-5.2'));
		assert.ok(text.includes('摘要: HTTP 400，耗时 5.6s，上游内容安全策略拦截'));
		assert.ok(text.includes('影响: 453991510@qq.com · route=default · openai → openai'));
		assert.ok(text.includes('供应商: ZAI Coding Plan - Lite · glm-5.2 · default (…kGxz) · '));
	});

	it('includes circuit measures when circuit events are present', () => {
		const text = buildGatewayErrorAlertSummary(
			baseCtx({
				errorMessage: 'HTTP 429: rate limit exceeded',
				latencyMs: 200,
				circuitEvents: [
					{
						kind: 'provider',
						providerId: 'key-1',
						providerName: 'solo0625',
						keyFingerprint: '...alVg',
						failureKind: GatewayErrorCode.upstreamRateLimited,
						openUntil: Date.parse('2026-03-16T12:35:00.000Z'),
						cooldownMs: 60_000,
						openedOrExtended: true,
					},
				],
			})
		);
		assert.ok(text.includes('熔断措施:'));
		assert.ok(text.includes(
			'provider providerId=key-1 name=solo0625 fingerprint=...alVg reason=upstream.rate_limited'
		));
		assert.ok(text.includes('持续 60s'));
		assert.ok(text.includes('恢复时间'));
	});

	it('includes user_model circuit measures for sensitive content breaker', () => {
		const text = buildGatewayErrorAlertSummary(
			baseCtx({
				errorMessage: 'HTTP 400: sensitive content blocked',
				latencyMs: 200,
				circuitEvents: [
					{
						kind: 'user_model',
						userId: 'user-1',
						modelId: 'glm-5.2',
						reason: 'sensitive_content',
						openUntil: Date.parse('2026-03-16T12:35:00.000Z'),
						cooldownMs: 180_000,
					},
				],
			})
		);
		assert.ok(text.includes('user_model user=user-1 model=glm-5.2 reason=敏感内容'));
		assert.ok(text.includes('持续 180s'));
	});
});

function makeConfigRepos(t: import('node:test').TestContext, opts: { wecomUrl: string; policyRaw?: string }) {
	const db = new DatabaseSync(':memory:');
	t.after(() => db.close());
	db.exec('CREATE TABLE system_config (key TEXT PRIMARY KEY, value TEXT)');
	const insert = db.prepare('INSERT INTO system_config (key, value) VALUES (?, ?)');
	insert.run('ALERT_WEBHOOK_WECOM_URL', opts.wecomUrl);
	if (opts.policyRaw) insert.run(ALERT_WEBHOOK_POLICY_KEY, opts.policyRaw);
	return createD1StorageContext(d1(db)).repositories;
}

describe('fireGatewayErrorWebhooks — policy & deduplication', () => {
	it('skips sending when global policy enabled is false or rule enabled is false', async (t) => {
		let sent = 0;
		const fetchImpl = async () => {
			sent += 1;
			return new Response(JSON.stringify({ errcode: 0 }), { status: 200 });
		};

		const globalOff = cloneAlertWebhookPolicy(DEFAULT_ALERT_WEBHOOK_POLICY);
		globalOff.enabled = false;
		await fireGatewayErrorWebhooks(
			makeConfigRepos(t, {
				wecomUrl: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=test',
				policyRaw: JSON.stringify(globalOff),
			}),
			baseCtx({ gatewayErrorCode: GatewayErrorCode.upstreamTimeout }),
			{ fetchImpl, now: 1_000_000 }
		);
		assert.equal(sent, 0);

		resetAlertWebhookPolicyCacheForTests();
		const ruleOff = cloneAlertWebhookPolicy(DEFAULT_ALERT_WEBHOOK_POLICY);
		ruleOff.rules[GatewayErrorCode.upstreamRateLimited].enabled = false;
		await fireGatewayErrorWebhooks(
			makeConfigRepos(t, {
				wecomUrl: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=test',
				policyRaw: JSON.stringify(ruleOff),
			}),
			baseCtx({ gatewayErrorCode: GatewayErrorCode.upstreamRateLimited, errorMessage: 'HTTP 429: rate limited' }),
			{ fetchImpl, now: 1_000_100 }
		);
		assert.equal(sent, 0);
	});

	it('groups users of the same failing route but separates error codes, providers and models', async (t) => {
		const repos = makeConfigRepos(t, { wecomUrl: 'https://alerts.example/test' });
		const sent: string[] = [];
		const fetchImpl = async (_url: string | URL | Request, init?: RequestInit) => {
			sent.push(JSON.parse(String(init?.body)).text.content);
			return Response.json({ errcode: 0 });
		};
		const ctx = baseCtx({ gatewayErrorCode: GatewayErrorCode.upstreamTimeout });
		const send = (overrides: Partial<GatewayErrorAlertContext>) =>
			fireGatewayErrorWebhooks(repos, { ...ctx, ...overrides }, { now: 1_000_000, fetchImpl });
		await send({});
		await send({ requestLogId: 'other-request', apiKeyId: 'other-key', userEmail: 'other@example.test' });
		assert.equal(sent.length, 1);
		await send({ providerId: 'other-provider' });
		await send({ modelId: 'other-model' });
		await send({ gatewayErrorCode: GatewayErrorCode.upstreamServerError, errorMessage: 'HTTP 500' });
		assert.equal(sent.length, 4);
	});

	it('consumes gatewayErrorCode, applies custom rule priority, and deduplicates within window', async (t) => {
		const payloads: string[] = [];
		const fetchImpl = async (_input: string | URL | Request, init?: RequestInit) => {
			const parsed = JSON.parse(String(init?.body ?? '{}')) as { text?: { content?: string } };
			payloads.push(parsed.text?.content ?? '');
			return new Response(JSON.stringify({ errcode: 0 }), { status: 200 });
		};

		const policy = cloneAlertWebhookPolicy(DEFAULT_ALERT_WEBHOOK_POLICY);
		policy.dedup_window_seconds = 30;
		policy.rules[GatewayErrorCode.upstreamRateLimited] = { enabled: true, priority: 'P1' };

		const repos = makeConfigRepos(t, {
			wecomUrl: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=test',
			policyRaw: JSON.stringify(policy),
		});

		const ctx = baseCtx({
			gatewayErrorCode: GatewayErrorCode.upstreamRateLimited,
			errorMessage: 'HTTP 429: too many requests',
			latencyMs: 320,
		});

		await fireGatewayErrorWebhooks(repos, ctx, { fetchImpl, now: 1_000_000 });
		assert.equal(payloads.length, 1);
		assert.ok(payloads[0]!.includes('[供应商限流] - [P1]'));
		assert.ok(payloads[0]!.includes(`错误码: ${GatewayErrorCode.upstreamRateLimited}`));
		assert.ok(!payloads[0]!.includes('去重统计:'));

		// Same (policyCode, providerId, modelId) within 30s window -> suppressed
		await fireGatewayErrorWebhooks(repos, ctx, { fetchImpl, now: 1_005_000 });
		await fireGatewayErrorWebhooks(repos, ctx, { fetchImpl, now: 1_010_000 });
		assert.equal(payloads.length, 1);

		// Next alert exactly at the 30s boundary -> sent with suppressedCount = 2
		await fireGatewayErrorWebhooks(repos, ctx, { fetchImpl, now: 1_030_000 });
		assert.equal(payloads.length, 2);
		assert.ok(payloads[1]!.includes('去重统计: 前一静默窗口内已合并抑制 2 次同类错误'));
	});
});
