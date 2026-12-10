import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildRouteRequestBody, normalizeUpstreamMessageRoles } from './route-default-params';
import type { RouteResult } from './model-router';

function route(customParams: Record<string, unknown> | null): RouteResult {
	return {
		targetId: 't1',
		modelSurfaceId: 's1',
		routePoolId: 'p1',
		providerId: 'prov1',
		providerName: 'OpenAI',
		providerModelName: 'gpt-4o-mini',
		upstreamProtocol: 'openai',
		upstreamOperation: 'chat',
		adapter: 'passthrough',
		providerEndpoints: { openai: { base: 'https://api.openai.com/v1' } },
		providerApiKey: 'sk-test',
		priceOverrideRaw: null,
		routeMeteredProfileJson: null,
		routeChargedProfileJson: null,
		customParams,
		routeGroup: 'default',
		routePriority: 0,
		routeWeight: 1,
	};
}

describe('buildRouteRequestBody', () => {
	it('strips custom_params.headers from the upstream JSON body', () => {
		const body = buildRouteRequestBody(
			route({
				temperature: 0.7,
				headers: { 'HTTP-Referer': 'https://example.com' },
			}),
			{ messages: [] },
		);
		assert.equal(body.temperature, 0.7);
		assert.equal(body.headers, undefined);
		assert.deepEqual(body.messages, []);
	});

	it('lets route fields win when force_override.body is on', () => {
		const body = buildRouteRequestBody(
			route({
				body: { max_tokens: 32000 },
				force_override: { body: true },
			}),
			{ messages: [], max_tokens: 8000 },
		);
		assert.equal(body.max_tokens, 32000);
		assert.deepEqual(body.messages, []);
	});

	it('normalizes developer role to system in messages (chat completions)', () => {
		const body = buildRouteRequestBody(route(null), {
			messages: [
				{ role: 'developer', content: 'you are helpful' },
				{ role: 'user', content: 'hi' },
			],
		});
		assert.equal((body.messages as Array<{ role: string }>)[0].role, 'system');
		assert.equal((body.messages as Array<{ role: string }>)[1].role, 'user');
	});
});

describe('normalizeUpstreamMessageRoles', () => {
	it('rewrites developer to system across mixed roles without touching others', () => {
		const input = {
			messages: [
				{ role: 'developer', content: 'dev' },
				{ role: 'system', content: 'sys' },
				{ role: 'assistant', content: 'asst' },
				{ role: 'developer', content: 'dev2' },
			],
		};
		const out = normalizeUpstreamMessageRoles(input) as { messages: Array<{ role: string; content: string }> };
		assert.deepEqual(out.messages.map((m) => m.role), ['system', 'system', 'assistant', 'system']);
		assert.deepEqual(out.messages.map((m) => m.content), ['dev', 'sys', 'asst', 'dev2']);
	});

	it('rewrites developer role in Responses API input items', () => {
		const input = {
			input: [
				{ role: 'developer', content: [{ type: 'input_text', text: 'dev' }] },
				{ role: 'user', content: 'hi' },
			],
		};
		const out = normalizeUpstreamMessageRoles(input) as { input: Array<{ role: string }> };
		assert.equal(out.input[0].role, 'system');
		assert.equal(out.input[1].role, 'user');
	});

	it('does not mutate the original request body', () => {
		const input = { messages: [{ role: 'developer', content: 'dev' }] };
		normalizeUpstreamMessageRoles(input);
		assert.equal((input.messages[0] as { role: string }).role, 'developer');
	});

	it('leaves bodies without messages/input untouched', () => {
		const input = { model: 'x', temperature: 0.5 };
		const out = normalizeUpstreamMessageRoles(input);
		assert.equal(out, input);
	});

	it('leaves non-developer roles unchanged', () => {
		const input = { messages: [{ role: 'system', content: 's' }, { role: 'user', content: 'u' }] };
		const out = normalizeUpstreamMessageRoles(input);
		assert.deepEqual(out.messages, input.messages);
	});
});
