import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { createProxyApp } from '../app';
import { GATEWAY_ERROR_CODE_HEADER, GATEWAY_REQUEST_ID_HEADER, GatewayErrorCode } from './gateway-error-codes';
import {
	classifyUpstreamErrorCode,
	gatewayErrorJson,
	gatewayErrorResponse,
	withGatewayRequestIdHeader,
	withUpstreamErrorCodeHeader,
} from './gateway-error-response';
import { materializeNonOkResponse } from './request-log-record-status';

describe('withGatewayRequestIdHeader', () => {
	it('sets the gateway log id without reading a stream body', async () => {
		const encoder = new TextEncoder();
		const body = new ReadableStream({
			start(controller) {
				controller.enqueue(encoder.encode('data: hi\n\n'));
				controller.close();
			},
		});
		const original = new Response(body, {
			status: 200,
			headers: { 'content-type': 'text/event-stream', 'x-request-id': 'upstream-req' },
		});
		const wrapped = withGatewayRequestIdHeader(original, 'log-id-1');
		assert.equal(wrapped.headers.get(GATEWAY_REQUEST_ID_HEADER), 'log-id-1');
		assert.equal(wrapped.headers.get('x-request-id'), 'upstream-req');
		assert.equal(await wrapped.text(), 'data: hi\n\n');
	});
});

describe('gateway-error-response', () => {
	it('cancels a slow final error after failover has already returned the response', async () => {
		const client = new AbortController();
		let cancelled = false;
		const body = new ReadableStream<Uint8Array>({
			start(controller) { controller.enqueue(new TextEncoder().encode('partial')); },
			cancel() { cancelled = true; },
		});
		const pending = materializeNonOkResponse(new Response(body, { status: 503 }), {
			requestSignal: client.signal,
		});
		await new Promise((resolve) => setTimeout(resolve, 0));
		client.abort();
		const result = await pending;
		assert.equal(cancelled, true);
		assert.equal(result.response.status, 499);
		assert.equal(result.internalErrorCode, GatewayErrorCode.clientCancelled);
		assert.equal(result.isGatewaySelfError, true);
		assert.equal(result.errorBodyText, null);
	});


	it('keeps flat error string for Agent compatibility and adds top-level code + header', async () => {
		const app = new Hono();
		app.get('/x', (c) =>
			gatewayErrorJson(c, {
				status: 403,
				code: GatewayErrorCode.budgetExceeded,
				message: 'Budget exceeded',
			})
		);
		const res = await app.request('/x');
		assert.equal(res.status, 403);
		assert.equal(res.headers.get(GATEWAY_ERROR_CODE_HEADER), GatewayErrorCode.budgetExceeded);
		const body = (await res.json()) as { error: unknown; code: string };
		assert.equal(typeof body.error, 'string');
		assert.equal(body.error, 'Budget exceeded');
		assert.equal(body.code, GatewayErrorCode.budgetExceeded);
	});

	it('gatewayErrorResponse mirrors flat shape', async () => {
		const res = gatewayErrorResponse({
			status: 401,
			code: GatewayErrorCode.authFailed,
			message: 'Invalid API key',
		});
		const body = (await res.json()) as { error: string; code: string };
		assert.equal(body.error, 'Invalid API key');
		assert.equal(body.code, GatewayErrorCode.authFailed);
		assert.equal(res.headers.get(GATEWAY_ERROR_CODE_HEADER), GatewayErrorCode.authFailed);
	});

	it('classifies upstream 400 as content_filter vs invalid_request', () => {
		assert.equal(
			classifyUpstreamErrorCode(
				400,
				'application/json',
				JSON.stringify({ error: { message: 'sensitive content blocked' } })
			),
			GatewayErrorCode.upstreamContentFilter
		);
		assert.equal(
			classifyUpstreamErrorCode(400, 'application/json', JSON.stringify({ error: { message: 'bad param' } })),
			GatewayErrorCode.upstreamInvalidRequest
		);
	});

	it('withUpstreamErrorCodeHeader does not alter body', async () => {
		const raw = JSON.stringify({ error: { message: 'rate limited', type: 'rate_limit' } });
		const res = withUpstreamErrorCodeHeader(new Response(raw, { status: 429 }), raw);
		assert.equal(res.status, 429);
		assert.equal(res.headers.get(GATEWAY_ERROR_CODE_HEADER), GatewayErrorCode.upstreamRateLimited);
		assert.equal(await res.text(), raw);
	});

	it('preserves existing gateway.* and circuit.* error headers without overwriting or sanitizing', async () => {
		const raw = JSON.stringify({ error: 'Quota exceeded', code: GatewayErrorCode.budgetExceeded });
		const res = withUpstreamErrorCodeHeader(
			new Response(raw, {
				status: 403,
				headers: {
					'content-type': 'application/json',
					[GATEWAY_ERROR_CODE_HEADER]: GatewayErrorCode.budgetExceeded,
				},
			}),
			raw
		);
		assert.equal(res.status, 403);
		assert.equal(res.headers.get(GATEWAY_ERROR_CODE_HEADER), GatewayErrorCode.budgetExceeded);
		assert.equal(await res.text(), raw);

		const materialized = await materializeNonOkResponse(
			new Response(raw, {
				status: 401,
				headers: {
					'content-type': 'application/json',
					[GATEWAY_ERROR_CODE_HEADER]: GatewayErrorCode.authFailed,
				},
			})
		);
		assert.equal(materialized.isGatewaySelfError, true);
		assert.equal(materialized.internalErrorCode, GatewayErrorCode.authFailed);
		assert.equal(materialized.response.status, 401);
		assert.equal(materialized.response.headers.get(GATEWAY_ERROR_CODE_HEADER), GatewayErrorCode.authFailed);
	});

	it('sanitizes upstream 401 and 402 provider failures to HTTP 503 while preserving internal code and raw body', async () => {
		const raw401 = JSON.stringify({ error: { message: 'Incorrect API key provided: sk-secret-123' } });
		const mat401 = await materializeNonOkResponse(
			new Response(raw401, { status: 401, headers: { 'content-type': 'application/json' } })
		);
		assert.equal(mat401.isGatewaySelfError, false);
		assert.equal(mat401.internalErrorCode, GatewayErrorCode.upstreamAuthFailed);
		assert.equal(mat401.errorBodyText, raw401);
		assert.equal(mat401.response.status, 503);
		assert.equal(mat401.response.headers.get(GATEWAY_ERROR_CODE_HEADER), GatewayErrorCode.upstreamProviderUnavailable);
		const body401 = (await mat401.response.json()) as { error: { code: string; message: string } };
		assert.equal(body401.error.code, GatewayErrorCode.upstreamProviderUnavailable);
		assert.ok(!body401.error.message.includes('sk-secret-123'));

		const raw402 = JSON.stringify({ error: { message: 'Insufficient Balance' } });
		const mat402 = await materializeNonOkResponse(
			new Response(raw402, { status: 402, headers: { 'content-type': 'application/json' } })
		);
		assert.equal(mat402.internalErrorCode, GatewayErrorCode.upstreamQuotaExhausted);
		assert.equal(mat402.errorBodyText, raw402);
		assert.equal(mat402.response.status, 503);
		assert.equal(mat402.response.headers.get(GATEWAY_ERROR_CODE_HEADER), GatewayErrorCode.upstreamProviderUnavailable);
	});

	it('normalizes 403 and 451 content filter responses to HTTP 400 with original body preserved', async () => {
		for (const status of [403, 451] as const) {
			const raw = JSON.stringify({
				error: { code: 'content_policy_violation', message: 'Blocked by safety filter' },
			});
			const mat = await materializeNonOkResponse(
				new Response(raw, { status, headers: { 'content-type': 'application/json' } })
			);
			assert.equal(mat.internalErrorCode, GatewayErrorCode.upstreamContentFilter);
			assert.equal(mat.response.status, 400);
			assert.equal(mat.response.headers.get(GATEWAY_ERROR_CODE_HEADER), GatewayErrorCode.upstreamContentFilter);
			assert.equal(await mat.response.text(), raw);
		}
	});

	it('returns structured 500 JSON with gateway.internal_error when an unhandled exception occurs', async () => {
		const app = createProxyApp(async () => {
			throw new Error('simulated database crash');
		});
		const res = await app.request('/v1/chat/completions', { method: 'POST' });
		assert.equal(res.status, 500);
		assert.equal(res.headers.get(GATEWAY_ERROR_CODE_HEADER), GatewayErrorCode.internalError);
		const body = (await res.json()) as { error: string; code: string };
		assert.equal(body.code, GatewayErrorCode.internalError);
		assert.equal(body.error, 'Internal gateway error');
	});

	it('shapes sanitized 503 body according to entry protocol (anthropic / gemini)', async () => {
		const raw = JSON.stringify({ error: { message: 'secret key sk-abc revoked' } });

		const matAnthropic = await materializeNonOkResponse(
			new Response(raw, { status: 401, headers: { 'content-type': 'application/json' } }),
			{ requestProtocol: 'anthropic' }
		);
		assert.equal(matAnthropic.response.status, 503);
		assert.equal(
			matAnthropic.response.headers.get(GATEWAY_ERROR_CODE_HEADER),
			GatewayErrorCode.upstreamProviderUnavailable
		);
		const antBody = (await matAnthropic.response.json()) as {
			type: string;
			error: { type: string; message: string };
			code: string;
		};
		assert.equal(antBody.type, 'error');
		assert.equal(antBody.error.type, 'api_error');
		assert.equal(antBody.code, GatewayErrorCode.upstreamProviderUnavailable);
		assert.ok(!antBody.error.message.includes('sk-abc'));

		const matGemini = await materializeNonOkResponse(
			new Response(raw, { status: 402, headers: { 'content-type': 'application/json' } }),
			{ requestProtocol: 'gemini' }
		);
		assert.equal(matGemini.response.status, 503);
		assert.equal(
			matGemini.response.headers.get(GATEWAY_ERROR_CODE_HEADER),
			GatewayErrorCode.upstreamProviderUnavailable
		);
		const gemBody = (await matGemini.response.json()) as {
			error: { code: number; status: string; message: string };
			code: string;
		};
		assert.equal(gemBody.error.code, 503);
		assert.equal(gemBody.error.status, 'UNAVAILABLE');
		assert.equal(gemBody.code, GatewayErrorCode.upstreamProviderUnavailable);
	});
});
