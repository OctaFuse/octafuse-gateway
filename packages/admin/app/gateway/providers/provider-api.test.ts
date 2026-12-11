import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	deleteProviderRoutes,
	fetchProviderApiKeyPlaintext,
	fetchProviderRoutes,
	saveProvider,
} from './provider-api';
import { EMPTY_PROVIDER_FORM } from './types';
import { formatProviderEndpointsPreview } from './provider-utils';
import type { RouteListRow } from '../routes/types';

function route(id: string, providerId = 'provider-1'): RouteListRow {
	return {
		id,
		provider_id: providerId,
		model_id: 'model-1',
		provider_model_name: 'upstream-1',
		priority: 0,
		status: 'active',
		route_group: 'default',
		price_override: null,
		custom_params: null,
		upstream_protocol: 'openai',
	};
}

function json(body: unknown) {
	return Response.json(body);
}

describe('provider related routes API', () => {
	it('scopes the query to the encoded provider ID and forwards cancellation', async (context) => {
		const controller = new AbortController();
		const rows = [route('r1')];
		const fetchMock = context.mock.method(
			globalThis,
			'fetch',
			async (url: string, options?: RequestInit) => {
				const parsed = new URL(url, 'http://localhost');
				assert.equal(parsed.pathname, '/api/admin/routes');
				assert.equal(parsed.searchParams.get('provider_id'), 'provider /?&');
				assert.equal([...parsed.searchParams].length, 1);
				assert.equal(options?.signal, controller.signal);
				return json({ success: true, data: rows });
			}
		);
		assert.deepEqual(
			await fetchProviderRoutes('provider /?&', controller.signal),
			rows
		);
		assert.equal(fetchMock.mock.callCount(), 1);
	});

	it('returns an empty list only after a successful response', async (context) => {
		context.mock.method(globalThis, 'fetch', async () =>
			json({ success: true, data: [] })
		);
		assert.deepEqual(await fetchProviderRoutes('provider-1'), []);
	});

	it('does not disguise backend failure as zero related routes', async (context) => {
		context.mock.method(globalThis, 'fetch', async () =>
			json({ success: false, message: 'Access denied' })
		);
		await assert.rejects(fetchProviderRoutes('provider-1'), /Access denied/);
	});

	it('preserves network failure instead of permitting provider deletion', async (context) => {
		context.mock.method(globalThis, 'fetch', async () => {
			throw new Error('Network unavailable');
		});
		await assert.rejects(
			fetchProviderRoutes('provider-1'),
			/Network unavailable/
		);
	});

	it('deletes selected routes once, excluding other providers and unknown IDs', async (context) => {
		const calls: string[] = [];
		context.mock.method(
			globalThis,
			'fetch',
			async (url: string, options?: RequestInit) => {
				calls.push(url);
				assert.equal(options?.method, 'DELETE');
				return json({ success: true });
			}
		);
		const own = route('route /?');
		const result = await deleteProviderRoutes(
			'provider-1',
			[own, own, route('unselected'), route('foreign', 'provider-2')],
			['route /?', 'route /?', 'foreign', 'unknown']
		);
		assert.deepEqual(calls, ['/api/admin/routes/route%20%2F%3F']);
		assert.deepEqual(result, { deletedIds: ['route /?'], failures: [] });
	});

	it('continues after API and network failures and reports exact partial results', async (context) => {
		const calls: string[] = [];
		context.mock.method(globalThis, 'fetch', async (url: string) => {
			calls.push(url);
			if (url.endsWith('/api-failure'))
				return json({ success: false, message: 'Route is locked' });
			if (url.endsWith('/network-failure')) throw new Error('Disconnected');
			return json({ success: true });
		});
		const routes = ['first', 'api-failure', 'network-failure', 'last'].map(
			(id) => route(id)
		);
		const result = await deleteProviderRoutes(
			'provider-1',
			routes,
			routes.map((row) => row.id)
		);
		assert.equal(calls.length, 4);
		assert.deepEqual(result.deletedIds, ['first', 'last']);
		assert.deepEqual(
			result.failures.map(({ route: row, message }) => [row.id, message]),
			[
				['api-failure', 'Route is locked'],
				['network-failure', 'Disconnected'],
			]
		);
	});
});

describe('provider credential form requests', () => {
	for (const apiKey of ['', '  \t  ']) {
		it(`sends an explicit empty credential for ${JSON.stringify(
			apiKey
		)} on edit`, async (context) => {
			context.mock.method(
				globalThis,
				'fetch',
				async (url: string, options: RequestInit) => {
					assert.equal(url, '/api/admin/providers/p1');
					assert.equal(options.method, 'PATCH');
					const body = JSON.parse(String(options.body));
					assert.equal(Object.hasOwn(body, 'api_key'), true);
					assert.equal(body.api_key, '');
					return json({ success: true });
				}
			);
			assert.deepEqual(
				await saveProvider({ ...EMPTY_PROVIDER_FORM, api_key: apiKey }, 'p1'),
				{ success: true }
			);
		});
	}

	it('omits an untouched key, including while it is loading or after a failed load', async (context) => {
		const calls: unknown[] = [];
		context.mock.method(
			globalThis,
			'fetch',
			async (_url: string, options: RequestInit) => {
				const body = JSON.parse(String(options.body));
				calls.push(body);
				assert.equal(Object.hasOwn(body, 'api_key'), false);
				assert.equal(body.name, 'Renamed');
				return json({ success: true });
			}
		);
		for (const apiKey of ['', 'loaded-key']) {
			await saveProvider(
				{ ...EMPTY_PROVIDER_FORM, name: 'Renamed', api_key: apiKey },
				'p1',
				{ updateApiKey: false }
			);
		}
		assert.equal(calls.length, 2);
	});

	it('sends the new credential when the field was edited', async (context) => {
		context.mock.method(
			globalThis,
			'fetch',
			async (_url: string, options: RequestInit) => {
				assert.equal(
					JSON.parse(String(options.body)).api_key,
					'replacement-key'
				);
				return json({ success: true });
			}
		);
		await saveProvider(
			{ ...EMPTY_PROVIDER_FORM, api_key: '  replacement-key  ' },
			'p1'
		);
	});

	it('accepts an empty credential returned by the reveal API', async (context) => {
		context.mock.method(globalThis, 'fetch', async () =>
			json({ success: true, data: { api_key: '' } })
		);
		assert.equal(await fetchProviderApiKeyPlaintext('p1'), '');
	});

	it('does not submit a new provider without a credential', async (context) => {
		const fetchMock = context.mock.method(globalThis, 'fetch');
		assert.equal(
			(await saveProvider(EMPTY_PROVIDER_FORM, null)).success,
			false
		);
		assert.equal(fetchMock.mock.callCount(), 0);
	});

	it('includes preset id on create when non-empty and omits it when empty or patching', async (context) => {
		const calls: Array<{ url: string; method: string; body: Record<string, unknown> }> = [];
		context.mock.method(
			globalThis,
			'fetch',
			async (url: string, options: RequestInit) => {
				calls.push({
					url,
					method: String(options.method),
					body: JSON.parse(String(options.body)) as Record<string, unknown>,
				});
				return json({ success: true });
			}
		);

		await saveProvider(
			{ ...EMPTY_PROVIDER_FORM, id: '  preset-uuid-1  ', api_key: 'sk-test' },
			null
		);
		await saveProvider(
			{ ...EMPTY_PROVIDER_FORM, id: '   ', api_key: 'sk-test' },
			null
		);
		await saveProvider(
			{ ...EMPTY_PROVIDER_FORM, id: 'p1', api_key: 'sk-test' },
			'p1',
			{ updateApiKey: false }
		);

		assert.equal(calls.length, 3);
		assert.equal(calls[0].method, 'POST');
		assert.equal(calls[0].body.id, 'preset-uuid-1');
		assert.equal(calls[1].method, 'POST');
		assert.equal('id' in calls[1].body, false);
		assert.equal(calls[2].method, 'PATCH');
		assert.equal('id' in calls[2].body, false);
	});
});

describe('provider custom_params form requests', () => {
	it('includes the per-protocol custom_params object in the save payload', async (context) => {
		context.mock.method(
			globalThis,
			'fetch',
			async (_url: string, options: RequestInit) => {
				const body = JSON.parse(String(options.body));
				assert.deepEqual(body.custom_params, {
					openai: { headers: { 'X-Title': 'App' }, body: { max_tokens: 4096 } },
				});
				return json({ success: true });
			}
		);
		await saveProvider(
			{
				...EMPTY_PROVIDER_FORM,
				api_key: 'sk-test',
				customParams: {
					openai: {
						headers: [{ name: 'X-Title', value: 'App' }],
						bodyText: '{"max_tokens": 4096}',
					},
				},
			},
			null
		);
	});

	it('rejects an invalid body JSON before making any network request', async (context) => {
		const fetchMock = context.mock.method(globalThis, 'fetch');
		const result = await saveProvider(
			{
				...EMPTY_PROVIDER_FORM,
				api_key: 'sk-test',
				customParams: { openai: { headers: [], bodyText: '{not json' } },
			},
			null
		);
		assert.equal(result.success, false);
		assert.equal(fetchMock.mock.callCount(), 0);
	});

	it('sends an empty custom_params object when no protocol is configured', async (context) => {
		context.mock.method(
			globalThis,
			'fetch',
			async (_url: string, options: RequestInit) => {
				const body = JSON.parse(String(options.body));
				assert.deepEqual(body.custom_params, {});
				return json({ success: true });
			}
		);
		await saveProvider({ ...EMPTY_PROVIDER_FORM, api_key: 'sk-test' }, null);
	});
});

describe('provider endpoint JSON preview', () => {
	it('matches the actual submitted endpoints without exposing credentials or inactive drafts', async (context) => {
		const forms = [
			{
				...EMPTY_PROVIDER_FORM,
				api_key: 'preview-secret-marker',
				note: 'private-note-marker',
				openai: {
					...EMPTY_PROVIDER_FORM.openai,
					mode: 'all' as const,
					base: 'https://example.test/v1',
					chat: 'https://inactive-draft.test/chat',
				},
				anthropic: {
					...EMPTY_PROVIDER_FORM.anthropic,
					mode: 'partial' as const,
					selectedCapabilities: ['messages' as const],
					messages: 'https://example.test/v1/messages',
					base: 'https://inactive-base.test',
				},
			},
			{
				...EMPTY_PROVIDER_FORM,
				api_key: 'preview-secret-marker',
				openai: {
					...EMPTY_PROVIDER_FORM.openai,
					mode: 'partial' as const,
					base: 'https://inactive-base.test',
					chat: 'https://unchecked-draft.test/chat',
					responses: 'https://example.test/v1/responses',
					selectedCapabilities: ['responses' as const],
				},
			},
			{ ...EMPTY_PROVIDER_FORM, api_key: 'preview-secret-marker' },
		];
		let submitted: unknown;
		context.mock.method(
			globalThis,
			'fetch',
			async (_url: string, options: RequestInit) => {
				const body = JSON.parse(String(options.body));
				submitted = body.endpoints;
				return json({ success: true });
			}
		);
		for (const form of forms) {
			const preview = formatProviderEndpointsPreview(form);
			const parsed = JSON.parse(preview);
			assert.deepEqual(Object.keys(parsed), ['endpoints']);
			for (const excluded of [
				'preview-secret-marker',
				'private-note-marker',
				'inactive-draft',
				'inactive-base',
				'unchecked-draft',
				'selectedCapabilities',
				'mode',
			])
				assert.equal(preview.includes(excluded), false);
			await saveProvider(form, 'p-json', { updateApiKey: false });
			assert.deepEqual(parsed.endpoints, submitted);
		}
		assert.deepEqual(
			JSON.parse(formatProviderEndpointsPreview(EMPTY_PROVIDER_FORM)),
			{ endpoints: {} }
		);
	});
});
