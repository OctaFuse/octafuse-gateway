import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { resolveCustomParamsLayers } from './provider-custom-params';
import { configuredHeaderSources } from './request-parameter-sources';
import { overlayClientHeadersOnRouteCustomParams } from './route-custom-params';
import { hasSessionIdTemplate, resolveSessionId, validSessionId } from './session-id';

describe('session ID resolution', () => {
	it('accepts agent headers, with the explicit gateway ID and headers ahead of body hints', async () => {
		for (const name of ['session-id', 'session_id', 'X-Claude-Code-Session-Id', 'X-Session-Id',
			'X-OpenCode-Session', 'CommandCode-Session-Id', 'x-session-affinity', 'x-deepseek-harness-session-id',
			'agent-session-id', 'x-conversation-id']) {
			const headers = new Headers({ [name]: 'client', 'x-client-request-id': 'one-request' });
			const body = { metadata: { session_id: 'body' } };
			assert.deepEqual(await resolveSessionId({ headers, body }), { id: 'client', generated: false });
			headers.set('X-OctaFuse-Session-Id', 'continued');
			assert.equal((await resolveSessionId({ headers, body })).id, 'continued');
		}
	});

	it('reads only explicit conversation fields, skipping malformed or unsafe IDs', async () => {
		for (const body of [
			{ session_id: 's' }, { conversation_id: 's' }, { conversation: 's' }, { conversation: { id: 's' } },
			{ metadata: { session_id: 's' } }, { metadata: { conversation_id: 's' } },
		]) {
			const headers = new Headers({ 'session-id': 'null', 'x-session-id': '{{session_id}}' });
			assert.deepEqual(await resolveSessionId({ headers, body }), { id: 's', generated: false });
		}
		for (const value of ['', '   ', 'null', 'undefined', '🚫', 'x\r\nY: z', 'a'.repeat(257), {}, 42]) {
			assert.equal(validSessionId(value), undefined);
		}
		assert.equal(validSessionId('a'.repeat(256))?.length, 256);
		const request = {
			headers: new Headers({ 'x-client-request-id': 'transient' }), scope: 'one',
			body: { previous_response_id: 'transient', user: 'shared', prompt_cache_key: 'shared', metadata: { user_id: 'shared' } },
		};
		const first = await resolveSessionId(request);
		assert.equal(first.generated, true);
		assert.notEqual((await resolveSessionId(request)).id, first.id);
	});

	it('keeps the same opening across Chat, Messages, Responses and Gemini, without hashing later turns', async () => {
		const text = '我想写一个命令行工具';
		const turn = { role: 'user', content: text };
		const scope = 'key-1';
		const first = await resolveSessionId({ scope, body: { messages: [turn] } });
		assert.equal(first.generated, true);
		assert.match(first.id, /^[a-f0-9]{8}-[a-f0-9]{4}-8[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
		for (const body of [
			{ messages: [{ role: 'system', content: 'instructions' }, turn, { role: 'user', content: '继续' }] },
			{ messages: [{ role: 'user', content: '<system-reminder>time</system-reminder>' },
				{ role: 'user', content: [{ type: 'text', text }] }, { role: 'assistant', content: 'OK' }] },
			{ input: text }, { input: [{ role: 'user', content: [{ type: 'input_text', text }] }] },
			{ contents: [{ parts: [{ text }] }] },
			{ contents: [{ parts: [{ text: '<system-reminder>context</system-reminder>' }, { text },
				{ text: '<system-reminder>time</system-reminder>' }] }] },
			{ contents: [{ role: 'user', parts: [{ text }] }, { role: 'model', parts: [{ text: 'OK' }] }] },
		]) assert.deepEqual(await resolveSessionId({ scope, body }), first);
		assert.notEqual((await resolveSessionId({ scope: 'key-2', body: { input: text } })).id, first.id);
		assert.notEqual((await resolveSessionId({ scope, body: { input: 'another' } })).id, first.id);
	});

	it('only resolves entire configured header values after merging, without changing saved data', () => {
		const template = '{{session_id}}';
		const provider = JSON.stringify({ openai: { headers: { 'X-ID': template, 'X-Other': 'text' } } });
		const route = JSON.stringify({ body: { note: template }, headers: { 'x-literal': 'prefix-{{session_id}}' } });
		const layers = resolveCustomParamsLayers(provider, route, 'openai');
		const config = layers.effective;
		assert.equal(hasSessionIdTemplate(config), true);
		assert.equal(hasSessionIdTemplate(resolveCustomParamsLayers(provider, route, 'anthropic').effective), false);
		const clientHeaders = new Headers({ 'x-id': 'client', 'x-other': template, 'x-unlisted': 'ignore' });
		const options = { clientHeaders, sessionId: 'resolved' };
		const overlay = () => overlayClientHeadersOnRouteCustomParams(config, options);
		assert.deepEqual(overlay(), {
			headers: { 'X-ID': 'client', 'X-Other': template, 'x-literal': 'prefix-{{session_id}}' },
			body: { note: template },
		});
		assert.equal(configuredHeaderSources(layers, clientHeaders)[0]?.source, 'input');
		assert.deepEqual(overlayClientHeadersOnRouteCustomParams(config, { ...options, forceOverride: true })?.headers,
			{ 'X-ID': 'resolved', 'X-Other': 'text', 'x-literal': 'prefix-{{session_id}}' });
		clientHeaders.set('x-id', 'undefined');
		assert.equal(configuredHeaderSources(layers, clientHeaders)[0]?.source, 'provider');
		assert.deepEqual(overlay()?.headers, { 'X-ID': 'resolved', 'X-Other': template, 'x-literal': 'prefix-{{session_id}}' });
		assert.equal(hasSessionIdTemplate(config), true);
	});
});
