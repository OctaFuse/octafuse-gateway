import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	isContextLengthExceededError,
	isSensitiveContentErrorMessage,
	isUpstreamOverloadedError,
	isUpstreamQuotaExhaustedError,
} from './sensitive-content-detector';

describe('isSensitiveContentErrorMessage', () => {
	it('detects structured content-filter codes across OpenAI, Azure, Gemini, Volcengine, Zhipu, MiniMax', () => {
		const samples = [
			JSON.stringify({ error: { code: 'content_policy_violation', message: 'Safety system blocked.' } }),
			JSON.stringify({ error: { innererror: { code: 'ResponsibleAIPolicyViolation' } } }),
			JSON.stringify({ error: { message: 'Output blocked due to content filtering policy.' } }),
			JSON.stringify({ error: { details: [{ reason: 'PROHIBITED_CONTENT' }] } }),
			JSON.stringify({ error: { code: 'SensitiveContentDetected', message: 'blocked' } }),
			JSON.stringify({ error: { code: '1301', message: 'rejected' } }),
			JSON.stringify({ base_resp: { status_code: 1027, status_msg: 'output sensitive' } }),
		];
		for (const sample of samples) {
			assert.equal(isSensitiveContentErrorMessage(sample), true, sample);
		}
	});

	it('does not misclassify OpenAI moderation parameter validation error as content filter', () => {
		const body = JSON.stringify({
			error: {
				code: 'invalid_value',
				message: "Invalid value for 'moderation': expected 'auto' or 'low'",
			},
		});
		assert.equal(isSensitiveContentErrorMessage(body), false);
	});

	it('detects English upstream safety blocks', () => {
		assert.equal(
			isSensitiveContentErrorMessage(
				'HTTP 400: System detected potentially unsafe or sensitive content in input or generation.'
			)
		, true);
		assert.equal(
			isSensitiveContentErrorMessage(
				'HTTP 400: <400> InternalError.Algo.DataInspectionFailed: Input text data may contain inappropriate content.'
			)
		, true);
	});

	it('detects Chinese upstream safety blocks', () => {
		assert.equal(
			isSensitiveContentErrorMessage(
				'HTTP 400: 系统检测到输入或生成内容可能包含不安全或敏感内容，请您避免输入易产生敏感内容的提示词。'
			)
		, true);
		assert.equal(isSensitiveContentErrorMessage('内容审核未通过'), true);
	});

	it('does not classify generic client errors as sensitive', () => {
		assert.equal(isSensitiveContentErrorMessage('HTTP 400: bad request'), false);
		assert.equal(isSensitiveContentErrorMessage('HTTP 404: model not found'), false);
	});
});

describe('context length, quota exhausted, and overloaded detectors', () => {
	it('detects context_length_exceeded by code or message', () => {
		assert.equal(
			isContextLengthExceededError(
				JSON.stringify({ error: { code: 'context_length_exceeded', message: 'too many tokens' } })
			),
			true
		);
		assert.equal(
			isContextLengthExceededError(
				JSON.stringify({ error: { code: '1261', message: 'Prompt 超长' } })
			),
			true
		);
		assert.equal(
			isContextLengthExceededError('prompt is too long: 210000 tokens > 200000 maximum'),
			true
		);
		assert.equal(
			isContextLengthExceededError('Total tokens of image and text exceed max message tokens'),
			true
		);
		assert.equal(
			isContextLengthExceededError('InternalError.Algo.InvalidParameter: Range of input length should be [1, 262144]'),
			true
		);
		assert.equal(
			isContextLengthExceededError('Request has too many tokens for this model'),
			true
		);
		assert.equal(
			isContextLengthExceededError('Input prompt is too long for requested model'),
			true
		);
		assert.equal(
			isContextLengthExceededError('Rate limit exceeded: tokens per minute limit exceeded'),
			false
		);
		assert.equal(isContextLengthExceededError('temperature exceeds max allowed value 2.0'), false);
		assert.equal(isContextLengthExceededError('invalid temperature'), false);
	});

	it('detects upstream quota exhausted across 402 and JSON codes', () => {
		assert.equal(isUpstreamQuotaExhaustedError(402, ''), true);
		assert.equal(
			isUpstreamQuotaExhaustedError(
				400,
				JSON.stringify({ error: { code: 'Arrearage', message: 'account in arrears' } })
			),
			true
		);
		assert.equal(
			isUpstreamQuotaExhaustedError(
				429,
				JSON.stringify({ error: { code: 'insufficient_quota', message: 'exceeded quota' } })
			),
			true
		);
		assert.equal(
			isUpstreamQuotaExhaustedError(
				429,
				JSON.stringify({ error: { code: '1113', message: '您的账户已欠费，请充值后重试' } })
			),
			true
		);
		assert.equal(
			isUpstreamQuotaExhaustedError(
				429,
				JSON.stringify({ error: { type: 'enforced_spend_limit_reached', message: 'spend limit reached' } })
			),
			true
		);
		assert.equal(
			isUpstreamQuotaExhaustedError(
				429,
				JSON.stringify({ error: { code: 'credit_balance_exhausted', message: 'no credits' } })
			),
			true
		);
		assert.equal(
			isUpstreamQuotaExhaustedError(
				400,
				JSON.stringify({ error: { message: 'You exceeded your current quota, please check your plan.' } })
			),
			true
		);
		assert.equal(
			isUpstreamQuotaExhaustedError(
				429,
				JSON.stringify({
					error: {
						code: 429,
						status: 'RESOURCE_EXHAUSTED',
						message: 'You exceeded your current quota, please check your plan and billing details.',
					},
				})
			),
			false
		);
		assert.equal(
			isUpstreamQuotaExhaustedError(
				429,
				'HTTP 429: You exceeded your current quota, please check your plan and billing details.'
			),
			false
		);
		assert.equal(isUpstreamQuotaExhaustedError(429, JSON.stringify({ error: { message: 'rate limit' } })), false);
	});

	it('detects upstream overloaded across 529 and overloaded_error', () => {
		assert.equal(isUpstreamOverloadedError(529, ''), true);
		assert.equal(
			isUpstreamOverloadedError(503, JSON.stringify({ error: { type: 'overloaded_error', message: 'busy' } })),
			true
		);
		assert.equal(isUpstreamOverloadedError(500, 'internal server error'), false);
	});
});
