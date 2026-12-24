import assert from 'node:assert/strict';
import { afterEach, describe, it, mock } from 'node:test';
import { Hono } from 'hono';
import type { GatewayRepositories } from '@octafuse/core';
import type { AdminEnv } from '@/lib/admin-env';
import { decodePlaygroundRequestHeadersHeader } from '@/lib/playground/outbound-headers';
import {
	PLAYGROUND_REQUEST_SOURCES_HEADER,
	playgroundBodySourceRows,
	playgroundHeaderSourceRows,
	type PlaygroundRequestInspection,
} from '@/lib/playground/request-sources';
import type { PlaygroundRouteDraft } from '@/lib/playground/route-draft';
import { adminPlaygroundRoutes } from '@/lib/routes/admin/playground';
import { invokePlaygroundUpstream } from './playground-service';
import { parsePlaygroundRouteDraft } from './playground-route-draft';

const draft: PlaygroundRouteDraft = {
	model_id: 'catalog-model',
	provider_id: 'provider',
	provider_model_name: 'unsaved-model',
	request_protocol: 'openai',
	request_operation: 'chat',
	upstream_protocol: 'openai',
	upstream_operation: 'chat',
	adapter: 'passthrough',
	custom_params: null,
};

function repositories(
	options: {
		disabled?: boolean;
		noKey?: boolean;
		noModel?: boolean;
		noEndpoint?: boolean;
		providerParams?: Record<string, unknown>;
		routeParams?: Record<string, unknown>;
	} = {}
) {
	// Only reads are supplied. Any accidental insert/update or route lookup for a draft fails the test.
	return {
		providers: {
			getProviderById: async () => ({
				id: 'provider',
				status: options.disabled ? 'disabled' : 'active',
				endpoints: options.noEndpoint
					? null
					: JSON.stringify({ openai: { base: 'https://upstream.example/v1' } }),
				custom_params: options.providerParams ? JSON.stringify(options.providerParams) : null,
			}),
			getProviderApiKeyPlaintext: async () => ({ api_key: options.noKey ? '' : 'test-secret' }),
		},
		models: {
			getModelDetailWithRouteCounts: async () =>
				options.noModel
					? null
					: { id: 'catalog-model', output_modalities: '["text"]', pricing_profile: null },
		},
		routes: {
			getModelRouteRowById: async (id: string) => {
				assert.equal(id, 'saved-route');
				return {
					...draft,
					provider_model_name: 'saved-model',
					custom_params: options.routeParams ? JSON.stringify(options.routeParams) : null,
				};
			},
		},
	} as unknown as GatewayRepositories;
}

function app(authenticated = true, repos = repositories()) {
	const app = new Hono<AdminEnv>();
	app.use('*', async (c, next) => {
		c.set('repositories', repos);
		if (authenticated) c.set('principal', { type: 'console', id: 'console:test', username: 'test' });
		await next();
	});
	app.route('/playground', adminPlaygroundRoutes);
	return app;
}
function post(body: unknown, authenticated = true, repos?: GatewayRepositories) {
	return app(authenticated, repos).request('/playground', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(body),
	});
}

afterEach(() => mock.restoreAll());

describe('Playground route drafts', () => {
	it('expands provider and draft session headers in previews and actual HTTP requests', async () => {
		const sent: Headers[] = [];
		mock.method(globalThis, 'fetch', async (_url: RequestInfo | URL, init?: RequestInit) => {
			sent.push(new Headers(init?.headers));
			return Response.json({ ok: true });
		});
		const repos = repositories({ providerParams: { openai: { headers: { 'x-opencode-session': '{{session_id}}' } } } });
		const payload = { routeId: 'saved-route', body: { messages: [{ role: 'user', content: 'Hello' }] } };
		const res = await post({ ...payload, preview: true }, true, repos);
		const { data } = await res.json() as { data: PlaygroundRequestInspection };
		const id = data.headers['x-opencode-session'];
		assert.match(id, /^[0-9a-f-]{36}$/);
		assert.equal((await post(payload, true, repos)).status, 200);
		assert.equal(sent[0]?.get('x-opencode-session'), id);
		const draftResult = await post({
			routeDraft: { ...draft, custom_params: { headers: { 'CommandCode-Session-Id': '{{session_id}}' } } },
			body: { metadata: { session_id: 'test-session' } },
		}, true, repos);
		assert.equal(draftResult.status, 200);
		assert.equal(sent[1]?.get('CommandCode-Session-Id'), 'test-session');
		assert.equal(sent[1]?.get('x-opencode-session'), 'test-session');
	});

	it('tests an unsaved mapping and forced custom body/headers using stored provider credentials', async () => {
		const fetchMock = mock.method(globalThis, 'fetch', async (url: RequestInfo | URL, init?: RequestInit) => {
			assert.equal(url, 'https://upstream.example/v1/chat/completions');
			const headers = new Headers(init?.headers);
			assert.equal(headers.get('authorization'), 'Bearer test-secret');
			assert.equal(headers.get('x-route-test'), 'draft');
			assert.deepEqual(JSON.parse(String(init?.body)), {
				model: 'unsaved-model',
				messages: [{ role: 'user', content: 'ping' }],
				temperature: 0.2,
			});
			return Response.json({ choices: [{ message: { content: 'pong' } }] });
		});
		const res = await post({
			routeDraft: {
				...draft,
				// These untrusted fields must never override the stored provider.
				providerApiKey: 'client-secret',
				endpoints: { openai: { base: 'https://untrusted.example' } },
				custom_params: JSON.stringify({
					headers: { 'x-route-test': 'draft' },
					body: { temperature: 0.2 },
					force_override: { body: true },
				}),
			},
			body: { model: 'ignored', messages: [{ role: 'user', content: 'ping' }], temperature: 0.9 },
		});
		assert.equal(res.status, 200);
		assert.equal(fetchMock.mock.callCount(), 1);
		assert.equal(res.headers.get('x-playground-mode'), 'route');
		const wireHeaders = decodeURIComponent(res.headers.get('x-playground-request-headers')!);
		assert.match(wireHeaders, /x-route-test/);
		assert.doesNotMatch(wireHeaders, /test-secret/);
		assert.equal(
			JSON.parse(decodeURIComponent(res.headers.get('x-playground-request-body')!)).temperature,
			0.2
		);
		assert.match(await res.text(), /pong/);
	});

	it('preserves user body precedence unless force override is set', async () => {
		mock.method(globalThis, 'fetch', async (_url: RequestInfo | URL, init?: RequestInit) => {
			assert.equal(JSON.parse(String(init?.body)).temperature, 0.9);
			return Response.json({ ok: true });
		});
		await invokePlaygroundUpstream(repositories(), {
			routeDraft: { ...draft, custom_params: { body: { temperature: 0.2 } } },
			body: { temperature: 0.9 },
		});
	});

	it('keeps saved-route requests compatible', async () => {
		mock.method(globalThis, 'fetch', async (_url: RequestInfo | URL, init?: RequestInit) => {
			assert.equal(JSON.parse(String(init?.body)).model, 'saved-model');
			return Response.json({ ok: true });
		});
		assert.equal((await post({ routeId: 'saved-route', body: {} })).status, 200);
	});

	it('previews and reports the same winning request sources before and after sending', async () => {
		const fetchMock = mock.method(globalThis, 'fetch', async () => Response.json({ ok: true }));
		const payload = {
			routeId: 'saved-route',
			body: { max_tokens: 256, reasoning: { client: true, effort: 'high' }, headers: 'input' },
		};
		const providerParams = {
			openai: {
				headers: { 'x-provider': 'provider', 'x-shared': 'provider' },
				body: { max_tokens: 256, reasoning: 'provider', temperature: 0.2, headers: 'reserved' },
			},
			anthropic: { body: { top_p: 0.1 } },
		};
		const routeParams = {
			headers: { 'X-Shared': 'route' },
			body: { reasoning: { effort: 'low', enabled: true }, model: 'saved-model', image: 'removed' },
		};

		for (const force of [false, true]) {
			const repos = repositories({
				providerParams,
				routeParams: { ...routeParams, force_override: { body: force } },
			});
			const fetchesBeforePreview = fetchMock.mock.callCount();
			const previewResponse = await post({ ...payload, preview: true }, true, repos);
			assert.equal(previewResponse.status, 200);
			assert.equal(fetchMock.mock.callCount(), fetchesBeforePreview);
			const { data: preview } = await previewResponse.json() as { data: PlaygroundRequestInspection };
			assert.equal(preview.headers.Authorization, 'Bearer ••••••••');
			assert.deepEqual(playgroundHeaderSourceRows(preview.headers, preview.sources).filter((row) => row.source !== '.'), [
				{ name: 'x-provider', value: 'provider', source: 'p' },
				{ name: 'X-Shared', value: 'route', source: 'r' },
			]);
			const body = JSON.parse(preview.body);
			assert.deepEqual(body, {
				max_tokens: 256,
				reasoning: { client: true, effort: force ? 'low' : 'high', enabled: true },
				temperature: 0.2,
				headers: 'input',
				model: 'saved-model',
			});
			const expectedSources = [
				...(force ? [
					{ path: 'max_tokens', source: 'p' },
					{ path: 'reasoning.effort', source: 'r' },
				] : []),
				{ path: 'reasoning.enabled', source: 'r' },
				{ path: 'temperature', source: 'p' },
			];
			assert.deepEqual(playgroundBodySourceRows(preview.body, preview.sources), expectedSources);

			const sent = await post({ ...payload, includeRequestSources: true }, true, repos);
			assert.equal(sent.status, 200);
			assert.equal(fetchMock.mock.callCount(), fetchesBeforePreview + 1);
			const wireBody = decodeURIComponent(sent.headers.get('x-playground-request-body')!);
			const wireHeaders = decodePlaygroundRequestHeadersHeader(sent);
			assert.deepEqual(wireHeaders, preview.headers);
			assert.deepEqual(JSON.parse(wireBody), body);
			assert.equal(sent.headers.get(PLAYGROUND_REQUEST_SOURCES_HEADER), preview.sources);
		}
	});

	it('returns streaming responses and forwards request cancellation', async () => {
		const controller = new AbortController();
		let upstreamSignal: AbortSignal | null | undefined;
		const chunks = ['data: {"choices":[{"delta":{"content":"pong"}}]}\n\n', 'data: [DONE]\n\n'];
		mock.method(globalThis, 'fetch', async (_url: RequestInfo | URL, init?: RequestInit) => {
			upstreamSignal = init?.signal;
			return new Response(
				new ReadableStream({
					start(stream) {
						for (const chunk of chunks) stream.enqueue(new TextEncoder().encode(chunk));
						stream.close();
					},
				}),
				{ headers: { 'Content-Type': 'text/event-stream' } }
			);
		});
		const result = await invokePlaygroundUpstream(
			repositories(),
			{ routeDraft: draft, body: { stream: true } },
			controller.signal
		);
		assert.match(result.response.headers.get('content-type')!, /event-stream/);
		assert.equal(await result.response.text(), chunks.join(''));
		controller.abort();
		assert.equal(upstreamSignal?.aborted, true);
	});

	it('rejects invalid targets and JSON before making an upstream request', async () => {
		const fetchMock = mock.method(globalThis, 'fetch', async () => {
			throw new Error('Unexpected fetch');
		});
		for (const payload of [
			null,
			[],
			{ body: {} },
			{ routeId: 'saved-route', routeDraft: draft, body: {} },
			{ toolId: 'tool', routeDraft: draft, body: {} },
			{ toolId: 'tool', preview: true, body: {} },
			{ routeDraft: draft, preview: true, body: {} },
			{ routeDraft: null, body: {} },
			{ routeDraft: draft, body: [] },
			{ routeDraft: { ...draft, provider_id: '' }, body: {} },
			{ routeDraft: { ...draft, upstream_operation: 'invalid' }, body: {} },
			{ routeDraft: { ...draft, custom_params: '{' }, body: {} },
			{ routeDraft: { ...draft, custom_params: { headers: { Authorization: 'injected' } } }, body: {} },
		]) {
			assert.equal((await post(payload)).status, 400, JSON.stringify(payload));
		}
		assert.equal((await post({ routeDraft: draft, body: {} }, false)).status, 401);
		assert.equal(fetchMock.mock.callCount(), 0);
	});

	it('allows testing a disabled provider while still requiring credentials, an endpoint, and an existing model', async () => {
		const okFetch = mock.method(
			globalThis,
			'fetch',
			async () =>
				new Response(JSON.stringify({ id: 'ok', choices: [] }), {
					status: 200,
					headers: { 'content-type': 'application/json' },
				})
		);
		const result = await invokePlaygroundUpstream(repositories({ disabled: true }), { routeDraft: draft, body: {} });
		assert.equal(result.response.status, 200);
		assert.equal(okFetch.mock.callCount(), 1);
		okFetch.mock.restore();

		const rejectFetch = mock.method(globalThis, 'fetch', async () => {
			throw new Error('Unexpected fetch');
		});
		for (const options of [{ noKey: true }, { noEndpoint: true }, { noModel: true }]) {
			await assert.rejects(invokePlaygroundUpstream(repositories(options), { routeDraft: draft, body: {} }), {
				status: 400,
			});
		}
		assert.equal(rejectFetch.mock.callCount(), 0);
	});

	it('validates adapter topology instead of guessing conversion from protocols', () => {
		assert.throws(
			() =>
				parsePlaygroundRouteDraft({ ...draft, request_protocol: 'anthropic', request_operation: 'messages' }),
			{ status: 400 }
		);
	});
});
