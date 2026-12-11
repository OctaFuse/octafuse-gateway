import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	GatewayErrorCode,
	UPSTREAM_INTERNAL_ERROR_CODES,
} from './gateway-error-codes';
import {
	buildSanitizedProviderUnavailableBody,
	normalizeUpstreamError,
	SANITIZED_PROVIDER_UNAVAILABLE_MESSAGE,
} from './upstream-error-normalizer';

describe('normalizeUpstreamError — multi-provider matrix', () => {
	it('covers all UPSTREAM_INTERNAL_ERROR_CODES via representative samples', () => {
		const produced = new Set<string>();
		const samples: Array<{ status: number; bodyText: string; expected: string }> = [
			{
				status: 400,
				bodyText: JSON.stringify({ error: { code: 'content_policy_violation', message: 'Rejected' } }),
				expected: GatewayErrorCode.upstreamContentFilter,
			},
			{
				status: 400,
				bodyText: JSON.stringify({ error: { code: 'context_length_exceeded', message: 'Too long' } }),
				expected: GatewayErrorCode.upstreamContextLengthExceeded,
			},
			{
				status: 400,
				bodyText: JSON.stringify({ error: { message: 'Invalid value for moderation: expected auto or low' } }),
				expected: GatewayErrorCode.upstreamInvalidRequest,
			},
			{
				status: 429,
				bodyText: JSON.stringify({ error: { message: 'Rate limit reached' } }),
				expected: GatewayErrorCode.upstreamRateLimited,
			},
			{
				status: 400,
				bodyText: JSON.stringify({ error: { code: 'Arrearage', message: 'Access denied' } }),
				expected: GatewayErrorCode.upstreamQuotaExhausted,
			},
			{
				status: 401,
				bodyText: JSON.stringify({ error: { message: 'Incorrect API key provided' } }),
				expected: GatewayErrorCode.upstreamAuthFailed,
			},
			{
				status: 529,
				bodyText: JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }),
				expected: GatewayErrorCode.upstreamOverloaded,
			},
			{
				status: 404,
				bodyText: JSON.stringify({ error: { message: 'Model not found' } }),
				expected: GatewayErrorCode.upstreamNotFound,
			},
			{
				status: 500,
				bodyText: JSON.stringify({ error: { message: 'Internal server error' } }),
				expected: GatewayErrorCode.upstreamServerError,
			},
			{
				status: 524,
				bodyText: 'error code: 524',
				expected: GatewayErrorCode.upstreamTimeout,
			},
		];

		for (const sample of samples) {
			const result = normalizeUpstreamError({
				status: sample.status,
				contentType: 'application/json',
				bodyText: sample.bodyText,
			});
			assert.equal(result.internalCode, sample.expected);
			produced.add(result.internalCode);
		}

		for (const code of UPSTREAM_INTERNAL_ERROR_CODES) {
			assert.ok(produced.has(code), `Expected sample coverage for ${code}`);
		}
	});

	it('normalizes content filter across 400/403/422/451 from all major vendors to HTTP 400', () => {
		const vendorPayloads: Array<{ vendor: string; status: number; body: string }> = [
			{
				vendor: 'OpenAI',
				status: 400,
				body: JSON.stringify({ error: { code: 'content_policy_violation', message: 'safety system' } }),
			},
			{
				vendor: 'Azure OpenAI',
				status: 400,
				body: JSON.stringify({
					error: {
						code: 'content_filter',
						innererror: { code: 'ResponsibleAIPolicyViolation' },
					},
				}),
			},
			{
				vendor: 'Anthropic',
				status: 400,
				body: JSON.stringify({
					type: 'error',
					error: { type: 'invalid_request_error', message: 'Output blocked by content filtering policy' },
				}),
			},
			{
				vendor: 'Gemini',
				status: 400,
				body: JSON.stringify({ error: { message: 'Response blocked due to PROHIBITED_CONTENT' } }),
			},
			{
				vendor: 'DashScope',
				status: 400,
				body: JSON.stringify({ code: 'DataInspectionFailed', message: 'Input data may contain inappropriate content.' }),
			},
			{
				vendor: 'Volcengine',
				status: 400,
				body: JSON.stringify({ error: { code: 'InputTextSensitiveContentDetected', message: 'sensitive' } }),
			},
			{
				vendor: 'Zhipu',
				status: 400,
				body: JSON.stringify({ error: { code: '1301', message: '系统检测到输入或生成内容可能包含不安全或敏感内容' } }),
			},
			{
				vendor: 'MiniMax',
				status: 400,
				body: JSON.stringify({ base_resp: { status_code: 1027, status_msg: 'output sensitive' } }),
			},
			{
				vendor: 'WAF 403/422/451',
				status: 403,
				body: JSON.stringify({ error: { message: 'Blocked by safety filter' } }),
			},
			{
				vendor: 'Legal 451',
				status: 451,
				body: JSON.stringify({ error: { message: 'Policy violation detected' } }),
			},
		];

		for (const item of vendorPayloads) {
			const res = normalizeUpstreamError({
				status: item.status,
				contentType: 'application/json',
				bodyText: item.body,
			});
			assert.equal(res.internalCode, GatewayErrorCode.upstreamContentFilter, item.vendor);
			assert.equal(res.clientCode, GatewayErrorCode.upstreamContentFilter, item.vendor);
			assert.equal(res.clientStatus, 400, item.vendor);
			assert.equal(res.failoverAction, 'fail_immediately', item.vendor);
			assert.equal(res.providerCircuitCode, null, item.vendor);
			assert.equal(res.userModelCircuitCode, GatewayErrorCode.upstreamContentFilter, item.vendor);
		}
	});

	it('sanitizes auth_failed and quota_exhausted to 503 upstream.provider_unavailable for clients', () => {
		const auth = normalizeUpstreamError({
			status: 401,
			contentType: 'application/json',
			bodyText: JSON.stringify({ error: { message: 'Invalid provider key' } }),
		});
		assert.equal(auth.internalCode, GatewayErrorCode.upstreamAuthFailed);
		assert.equal(auth.clientCode, GatewayErrorCode.upstreamProviderUnavailable);
		assert.equal(auth.clientStatus, 503);
		assert.equal(auth.sanitizeClientBody, true);
		assert.equal(auth.failoverAction, 'retry_key');
		assert.equal(auth.providerCircuitCode, GatewayErrorCode.upstreamAuthFailed);

		const deepseekQuota = normalizeUpstreamError({
			status: 402,
			contentType: 'application/json',
			bodyText: JSON.stringify({ error: { message: 'Insufficient Balance' } }),
		});
		assert.equal(deepseekQuota.internalCode, GatewayErrorCode.upstreamQuotaExhausted);
		assert.equal(deepseekQuota.clientCode, GatewayErrorCode.upstreamProviderUnavailable);
		assert.equal(deepseekQuota.clientStatus, 503);
		assert.equal(deepseekQuota.sanitizeClientBody, true);
		assert.equal(deepseekQuota.failoverAction, 'retry_key');
		assert.equal(deepseekQuota.providerCircuitCode, GatewayErrorCode.upstreamQuotaExhausted);
	});

	it('classifies 408 and 504 as upstream.timeout and retries next provider', () => {
		for (const status of [408, 504, 524]) {
			const res = normalizeUpstreamError({ status, contentType: 'text/plain', bodyText: 'timeout' });
			assert.equal(res.internalCode, GatewayErrorCode.upstreamTimeout);
			assert.equal(res.failoverAction, 'retry_key');
			assert.equal(res.providerCircuitCode, GatewayErrorCode.upstreamTimeout);
		}
	});

	it('does not misclassify Gemini 429 RESOURCE_EXHAUSTED rate limit as quota_exhausted', () => {
		const geminiRateLimit = normalizeUpstreamError({
			status: 429,
			contentType: 'application/json',
			bodyText: JSON.stringify({
				error: {
					code: 429,
					status: 'RESOURCE_EXHAUSTED',
					message: 'You exceeded your current quota, please check your plan and billing details.',
				},
			}),
		});
		assert.equal(geminiRateLimit.internalCode, GatewayErrorCode.upstreamRateLimited);
		assert.equal(geminiRateLimit.clientCode, GatewayErrorCode.upstreamRateLimited);
		assert.equal(geminiRateLimit.clientStatus, 429);
		assert.equal(geminiRateLimit.sanitizeClientBody, false);
		assert.equal(geminiRateLimit.providerCircuitCode, GatewayErrorCode.upstreamRateLimited);

		const openaiQuota = normalizeUpstreamError({
			status: 429,
			contentType: 'application/json',
			bodyText: JSON.stringify({
				error: {
					code: 'insufficient_quota',
					message: 'You exceeded your current quota, please check your plan and billing details.',
				},
			}),
		});
		assert.equal(openaiQuota.internalCode, GatewayErrorCode.upstreamQuotaExhausted);
		assert.equal(openaiQuota.clientCode, GatewayErrorCode.upstreamProviderUnavailable);
		assert.equal(openaiQuota.clientStatus, 503);
		assert.equal(openaiQuota.sanitizeClientBody, true);
	});

	it('enforces pure status buckets and narrow inspection boundaries', () => {
		const r451 = normalizeUpstreamError({ status: 451, contentType: 'text/plain', bodyText: 'blocked' });
		assert.equal(r451.internalCode, GatewayErrorCode.upstreamContentFilter);
		assert.equal(r451.clientStatus, 400);

		const r413 = normalizeUpstreamError({ status: 413, contentType: 'text/plain', bodyText: 'payload too large' });
		assert.equal(r413.internalCode, GatewayErrorCode.upstreamContextLengthExceeded);
		assert.equal(r413.clientStatus, 413);

		// 401 keeps upstream.auth_failed even if text contains quota keywords
		const r401 = normalizeUpstreamError({
			status: 401,
			contentType: 'application/json',
			bodyText: JSON.stringify({ error: { message: 'insufficient quota on key' } }),
		});
		assert.equal(r401.internalCode, GatewayErrorCode.upstreamAuthFailed);
		assert.equal(r401.clientStatus, 503);

		// Zhipu 429 code 1113 and Volcengine 403 AccountOverdueError -> quota_exhausted
		const zhipu429 = normalizeUpstreamError({
			status: 429,
			contentType: 'application/json',
			bodyText: JSON.stringify({ error: { code: '1113', message: '账户已欠费' } }),
		});
		assert.equal(zhipu429.internalCode, GatewayErrorCode.upstreamQuotaExhausted);

		const volc403 = normalizeUpstreamError({
			status: 403,
			contentType: 'application/json',
			bodyText: JSON.stringify({ error: { code: 'AccountOverdueError', message: 'overdue' } }),
		});
		assert.equal(volc403.internalCode, GatewayErrorCode.upstreamQuotaExhausted);
	});

	it('formats sanitized 503 body according to entry protocol', () => {
		const openai = JSON.parse(buildSanitizedProviderUnavailableBody('openai')) as {
			error: { message: string; code: string; type: string };
		};
		assert.equal(openai.error.code, GatewayErrorCode.upstreamProviderUnavailable);
		assert.equal(openai.error.message, SANITIZED_PROVIDER_UNAVAILABLE_MESSAGE);

		const anthropic = JSON.parse(buildSanitizedProviderUnavailableBody('anthropic')) as {
			type: string;
			error: { type: string; message: string };
			code: string;
		};
		assert.equal(anthropic.type, 'error');
		assert.equal(anthropic.error.type, 'api_error');
		assert.equal(anthropic.code, GatewayErrorCode.upstreamProviderUnavailable);

		const gemini = JSON.parse(buildSanitizedProviderUnavailableBody('gemini')) as {
			error: { code: number; status: string; message: string };
			code: string;
		};
		assert.equal(gemini.error.code, 503);
		assert.equal(gemini.error.status, 'UNAVAILABLE');
		assert.equal(gemini.code, GatewayErrorCode.upstreamProviderUnavailable);
	});
});
