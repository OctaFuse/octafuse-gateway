import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { StorageContext } from '@octafuse/core';
import { createProxyApp } from './app';

const app = createProxyApp(async () => {
	const storage = {
		client: {},
		repositories: {},
	};
	return storage as unknown as StorageContext;
});

async function preflight(path: string, requestHeaders?: string) {
	const headers: Record<string, string> = {
		Origin: 'https://octarouter.com',
		'Access-Control-Request-Method': 'POST',
	};
	if (requestHeaders !== undefined) {
		headers['Access-Control-Request-Headers'] = requestHeaders;
	}
	return app.request(path, { method: 'OPTIONS', headers });
}

function assertEchoedCorsHeaders(res: Response, expectedHeaders: string) {
	assert.equal(res.status, 204);
	assert.equal(res.headers.get('Access-Control-Allow-Origin'), '*');
	assert.equal(res.headers.get('Access-Control-Allow-Headers'), expectedHeaders);
	assert.ok(
		res.headers
			.get('Vary')
			?.toLowerCase()
			.includes('access-control-request-headers'),
	);
}

describe('proxy CORS preflight', () => {
	it('allows Anthropic browser SDK headers on /v1/messages and exposes gateway headers', async () => {
		const requested =
			'content-type, x-api-key, anthropic-version, anthropic-beta, anthropic-dangerous-direct-browser-access';
		const res = await preflight('/v1/messages', requested);
		assertEchoedCorsHeaders(
			res,
			'content-type,x-api-key,anthropic-version,anthropic-beta,anthropic-dangerous-direct-browser-access',
		);
		const expose = res.headers.get('Access-Control-Expose-Headers') ?? '';
		assert.ok(expose.includes('X-OctaFuse-Request-Id'));
		assert.ok(expose.includes('X-OctaFuse-Session-Id'));
		assert.ok(expose.includes('X-OctaFuse-Error-Code'));
	});

	it('allows Gemini SDK headers on /v1beta/models/:modelAction', async () => {
		const res = await preflight(
			'/v1beta/models/gemini-2.5-pro:generateContent',
			'content-type, x-goog-api-key, x-goog-api-client',
		);
		assertEchoedCorsHeaders(res, 'content-type,x-goog-api-key,x-goog-api-client');
	});

	it('allows DashScope native headers and route-configured custom headers on their matching endpoints', async () => {
		const dashscopeRes = await preflight(
			'/dashscope/api/v1/services/audio/tts/SpeechSynthesizer',
			'authorization, content-type, x-dashscope-sse',
		);
		assertEchoedCorsHeaders(dashscopeRes, 'authorization,content-type,x-dashscope-sse');

		const chatRes = await preflight('/v1/chat/completions', 'authorization, content-type, http-referer');
		assertEchoedCorsHeaders(chatRes, 'authorization,content-type,http-referer');
	});

	it('returns 204 without Access-Control-Allow-Headers when preflight requests no custom headers', async () => {
		const res = await preflight('/v1/messages');
		assert.equal(res.status, 204);
		assert.equal(res.headers.get('Access-Control-Allow-Origin'), '*');
		assert.equal(res.headers.get('Access-Control-Allow-Headers'), null);
	});
});
