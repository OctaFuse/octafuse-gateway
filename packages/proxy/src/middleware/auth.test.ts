import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildDashScopeRealtimeAuthProtocol } from '@octafuse/core/realtime-protocol';
import { extractApiKey } from './auth';

function extract(path: string, headers: Record<string, string>) {
	const url = new URL(path, 'https://gateway.test');
	const input = new Headers(headers);
	return extractApiKey({
		req: { path: url.pathname, url: url.href, header: (name) => input.get(name) ?? undefined },
	});
}

describe('protocol-specific API key extraction', () => {
	it('prefers Bearer over SDK credentials and treats the scheme case-insensitively', () => {
		assert.equal(extract('/v1/messages', { Authorization: 'bearer sk-primary', 'x-api-key': 'sk-alt' }), 'sk-primary');
	});

	it('accepts SDK credentials only on the corresponding routes', () => {
		const headers = { 'x-api-key': 'sk-anthropic', 'xi-api-key': 'sk-eleven', 'x-goog-api-key': 'sk-google' };
		assert.equal(extract('/v1/messages', headers), 'sk-anthropic');
		assert.equal(extract('/elevenlabs/v1/speech-to-text', headers), 'sk-eleven');
		assert.equal(extract('/v1beta/models/model:generateContent', headers), 'sk-google');
		assert.equal(extract('/v1beta/models/model:generateContent?key=sk-query', headers), 'sk-query');
		assert.equal(extract('/v1/chat/completions?key=sk-query', headers), null);
	});

	it('reads browser WebSocket credentials on realtime paths only', () => {
		const headers = { 'Sec-WebSocket-Protocol': buildDashScopeRealtimeAuthProtocol('sk-realtime') };
		assert.equal(extract('/dashscope/api-ws/v1/inference', headers), 'sk-realtime');
		assert.equal(extract('/v1/chat/completions', headers), null);
	});
});
