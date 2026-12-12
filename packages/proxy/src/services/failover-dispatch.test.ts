import { beforeEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import type { GatewayRepositories } from '@octafuse/core';
import type { RouteResult } from './model-router';
import { makeRoute } from '../testing/route-fixture';
import { EMPTY_USAGE, textStreamDispatchOptions } from './proxy';
import { failoverDispatch, isSuccessfulDispatchResponse } from './failover-dispatch';
import {
	UpstreamClientAbortError,
	UpstreamHeadersTimeoutError,
} from './egress/upstream-fetch-timeout';
import { RequestTimingCollector } from './request-timing';
import { GatewayErrorCode } from './gateway-error-codes';
import {
	isProviderCircuitOpen,
	markProviderFailure,
	resetProviderCircuitStateForTests,
} from './provider-circuit-breaker';
import { setCircuitBreakerPolicyForTests } from './circuit-policy-store';
import { createCircuitBreakerPreset } from '@octafuse/core/lib/circuit-breaker-policy';

const emptyRepos = {} as GatewayRepositories;

const defaultOptions = {
	affinityKey: 'u|m|default|openai',
	tierKeyPrefix: 'm|default|openai',
	strategy: 'weight_priority' as const,
};

beforeEach(() => {
	resetProviderCircuitStateForTests();
	setCircuitBreakerPolicyForTests(null);
});

describe('dispatch success response', () => {
	it('accepts Cloudflare WebSocket 101 responses in addition to HTTP 2xx', () => {
		assert.equal(
			isSuccessfulDispatchResponse({
				ok: false,
				status: 101,
				webSocket: {},
			} as Response),
			true
		);
	});
});

describe('failoverDispatch — all providers unavailable', () => {
	it('returns 429 + Retry-After when every provider is circuit-open (no upstream dispatch)', async () => {
		markProviderFailure('p1', GatewayErrorCode.upstreamRateLimited, 5_000);
		const dispatch = mock.fn(async () => assert.fail('Unexpected upstream dispatch'));
		const routes = [makeRoute('p1')];

		const result = await failoverDispatch(emptyRepos, routes, 'openai', dispatch, undefined, defaultOptions);

		assert.equal(dispatch.mock.callCount(), 0);
		assert.equal(result.response.status, 429);
		assert.ok(result.response.headers.get('Retry-After'));
		const retryAfter = Number(result.response.headers.get('Retry-After'));
		assert.ok(retryAfter > 0);
		assert.ok(retryAfter <= 5);
		const body = (await result.response.json()) as {
			error: { code: string; retry_after_seconds: number; message: string };
		};
		assert.equal(body.error.code, 'circuit.upstream_capacity_exhausted');
		assert.equal(body.error.retry_after_seconds, retryAfter);
		assert.match(body.error.message, /providers are cooling down/i);
		assert.equal(result.suppressErrorAlert, true);
		assert.deepEqual(result.circuitEvents, []);
	});

	it('dispatches when at least one provider is eligible', async () => {
		const dispatch = mock.fn(async () => ({
			response: new Response('ok', { status: 200 }),
			usagePromise: Promise.resolve(EMPTY_USAGE),
			upstreamRequestId: null,
		}));
		const routes = [makeRoute('p1')];

		const result = await failoverDispatch(emptyRepos, routes, 'openai', dispatch, undefined, defaultOptions);

		assert.equal(dispatch.mock.callCount(), 1);
		assert.equal(result.response.status, 200);
	});

	it('accepts mixed protocol targets for an adapter-backed surface', async () => {
		const dispatch = mock.fn(async () => ({
			response: new Response('ok', { status: 200 }),
			usagePromise: Promise.resolve(EMPTY_USAGE),
			upstreamRequestId: null,
		}));
		const routes = [
			makeRoute('dashscope', {
				upstreamProtocol: 'dashscope',
				providerEndpoints: {
					dashscope: { base: 'https://workspace.example/api/v1' },
				},
			}),
		];

		const result = await failoverDispatch(
			emptyRepos,
			routes,
			['openai', 'dashscope'],
			dispatch,
			undefined,
			defaultOptions
		);

		assert.equal(dispatch.mock.callCount(), 1);
		assert.equal(result.chosenRoute.upstreamProtocol, 'dashscope');
	});

	it('returns 404 gateway.no_route when no routes match the expected protocol', async () => {
		const dispatch = mock.fn(async () => assert.fail('Unexpected upstream dispatch'));
		const routes = [
			makeRoute('anthropic', {
				upstreamProtocol: 'anthropic',
				providerEndpoints: {
					anthropic: { base: 'https://example.com' },
				},
			}),
		];

		const result = await failoverDispatch(emptyRepos, routes, 'openai', dispatch, undefined, defaultOptions);

		assert.equal(dispatch.mock.callCount(), 0);
		assert.equal(result.response.status, 404);
		assert.equal(result.response.headers.get('X-OctaFuse-Error-Code'), 'gateway.no_route');
		const body = (await result.response.json()) as { error: string; code: string };
		assert.equal(body.error, 'No available route');
		assert.equal(body.code, 'gateway.no_route');
	});

	it('returns 404 gateway.no_route when the candidate list is empty', async () => {
		const dispatch = mock.fn(async () => assert.fail('Unexpected upstream dispatch'));
		const result = await failoverDispatch(emptyRepos, [], 'openai', dispatch, undefined, defaultOptions);

		assert.equal(dispatch.mock.callCount(), 0);
		assert.equal(result.response.status, 404);
		const body = (await result.response.json()) as { error: string; code: string };
		assert.equal(body.error, 'No available route');
		assert.equal(body.code, 'gateway.no_route');
	});
});

describe('failoverDispatch — image abort (no failover)', () => {
	it('does not try next provider when meta.imageAbortReason is client_abort', async () => {
		const dispatch = mock.fn(async () => ({
			response: new Response(
				JSON.stringify({
					error: { message: 'cancelled', abort_reason: 'client_abort' },
				}),
				{ status: 504 }
			),
			usagePromise: Promise.resolve(EMPTY_USAGE),
			upstreamRequestId: null,
			meta: { imageAbortReason: 'client_abort' as const, parsedBody: { error: {} }, imageUsage: null },
		}));
		const routes = [makeRoute('p1'), makeRoute('p2')];

		const result = await failoverDispatch(emptyRepos, routes, 'openai', dispatch, undefined, defaultOptions);

		assert.equal(dispatch.mock.callCount(), 1);
		assert.equal(result.response.status, 504);
		assert.equal(result.meta?.imageAbortReason, 'client_abort');
	});

	it('does not try next provider when meta.imageAbortReason is gateway_timeout', async () => {
		const dispatch = mock.fn(async () => ({
			response: new Response(
				JSON.stringify({
					error: { message: 'timeout', abort_reason: 'gateway_timeout' },
				}),
				{ status: 504 }
			),
			usagePromise: Promise.resolve(EMPTY_USAGE),
			upstreamRequestId: null,
			meta: {
				imageAbortReason: 'gateway_timeout' as const,
				parsedBody: { error: {} },
				imageUsage: null,
			},
		}));
		const routes = [makeRoute('p1'), makeRoute('p2')];

		const result = await failoverDispatch(emptyRepos, routes, 'openai', dispatch, undefined, defaultOptions);

		assert.equal(dispatch.mock.callCount(), 1);
		assert.equal(result.response.status, 504);
	});

	it('still retries ordinary 504 without imageAbortReason', async () => {
		let calls = 0;
		const dispatch = mock.fn(async () => {
			calls += 1;
			if (calls === 1) {
				return {
					response: new Response('gateway timeout', { status: 504 }),
					usagePromise: Promise.resolve(EMPTY_USAGE),
					upstreamRequestId: null,
				};
			}
			return {
				response: new Response('ok', { status: 200 }),
				usagePromise: Promise.resolve(EMPTY_USAGE),
				upstreamRequestId: null,
			};
		});
		const routes = [makeRoute('p1'), makeRoute('p2')];

		const result = await failoverDispatch(emptyRepos, routes, 'openai', dispatch, undefined, defaultOptions);

		assert.equal(dispatch.mock.callCount(), 2);
		assert.equal(result.response.status, 200);
	});
});

describe('failoverDispatch — soft server failures', () => {
	it('does not open circuit after upstream 524 so the next request still dispatches', async () => {
		let calls = 0;
		const dispatch = mock.fn(async () => {
			calls += 1;
			if (calls === 1) {
				return {
					response: new Response('timeout', { status: 524 }),
					usagePromise: Promise.resolve(EMPTY_USAGE),
					upstreamRequestId: null,
				};
			}
			return {
				response: new Response('ok', { status: 200 }),
				usagePromise: Promise.resolve(EMPTY_USAGE),
				upstreamRequestId: null,
			};
		});
		const routes = [makeRoute('p1')];

		const first = await failoverDispatch(emptyRepos, routes, 'openai', dispatch, undefined, defaultOptions);
		assert.equal(first.response.status, 524);
		assert.equal(isProviderCircuitOpen('p1'), false);

		const second = await failoverDispatch(emptyRepos, routes, 'openai', dispatch, undefined, defaultOptions);
		assert.equal(dispatch.mock.callCount(), 2);
		assert.equal(second.response.status, 200);
	});

	it('does not open circuit after fetch failure so the next request still dispatches', async () => {
		let calls = 0;
		const dispatch = mock.fn(async () => {
			calls += 1;
			if (calls === 1) throw new Error('network reset');
			return {
				response: new Response('ok', { status: 200 }),
				usagePromise: Promise.resolve(EMPTY_USAGE),
				upstreamRequestId: null,
			};
		});
		const routes = [makeRoute('p1')];

		const first = await failoverDispatch(emptyRepos, routes, 'openai', dispatch, undefined, defaultOptions);
		assert.equal(first.response.status, 502);
		assert.equal(isProviderCircuitOpen('p1'), false);

		const second = await failoverDispatch(emptyRepos, routes, 'openai', dispatch, undefined, defaultOptions);
		assert.equal(dispatch.mock.callCount(), 2);
		assert.equal(second.response.status, 200);
	});

	it('does not block the next request after a single ordinary 5xx', async () => {
		let calls = 0;
		const dispatch = mock.fn(async () => {
			calls += 1;
			if (calls === 1) {
				return {
					response: new Response('error', { status: 503 }),
					usagePromise: Promise.resolve(EMPTY_USAGE),
					upstreamRequestId: null,
				};
			}
			return {
				response: new Response('ok', { status: 200 }),
				usagePromise: Promise.resolve(EMPTY_USAGE),
				upstreamRequestId: null,
			};
		});
		const routes = [makeRoute('p1')];

		const first = await failoverDispatch(emptyRepos, routes, 'openai', dispatch, undefined, defaultOptions);
		assert.equal(first.response.status, 503);
		assert.equal(isProviderCircuitOpen('p1'), false);

		const second = await failoverDispatch(emptyRepos, routes, 'openai', dispatch, undefined, defaultOptions);
		assert.equal(dispatch.mock.callCount(), 2);
		assert.equal(second.response.status, 200);
	});

	it('returns 429 after three consecutive ordinary 5xx failures exhaust the only provider', async () => {
		const dispatch = mock.fn(async () => ({
			response: new Response('error', { status: 500 }),
			usagePromise: Promise.resolve(EMPTY_USAGE),
			upstreamRequestId: null,
		}));
		const routes = [makeRoute('p1')];

		await failoverDispatch(emptyRepos, routes, 'openai', dispatch, undefined, defaultOptions);
		await failoverDispatch(emptyRepos, routes, 'openai', dispatch, undefined, defaultOptions);
		await failoverDispatch(emptyRepos, routes, 'openai', dispatch, undefined, defaultOptions);

		const blocked = await failoverDispatch(emptyRepos, routes, 'openai', dispatch, undefined, defaultOptions);
		assert.equal(dispatch.mock.callCount(), 3);
		assert.equal(blocked.response.status, 429);
		assert.equal(isProviderCircuitOpen('p1', undefined, 'model-x'), true);
		assert.equal(blocked.suppressErrorAlert, true);
	});

	it('records provider circuit event when upstream 429 opens circuit', async () => {
		const dispatch = mock.fn(async () => ({
			response: new Response('rate limited', { status: 429 }),
			usagePromise: Promise.resolve(EMPTY_USAGE),
			upstreamRequestId: null,
		}));
		const routes = [makeRoute('p1')];

		const result = await failoverDispatch(emptyRepos, routes, 'openai', dispatch, undefined, defaultOptions);

		assert.equal(result.response.status, 429);
		assert.equal(result.circuitEvents.length, 1);
		assert.equal(result.circuitEvents[0]?.kind, 'provider');
		assert.equal((result.circuitEvents[0] as { providerId: string }).providerId, 'p1');
		assert.equal(result.circuitEvents[0]?.failureKind, 'upstream.rate_limited');
		assert.equal(result.circuitEvents[0]?.openedOrExtended, true);
		assert.equal(result.suppressErrorAlert, false);
	});

	it('skips same providerId mid-request after first target opens circuit', async () => {
		let calls = 0;
		const dispatch = mock.fn(async (route: RouteResult) => {
			calls += 1;
			if (calls === 1) {
				return {
					response: new Response('rate limited', {
						status: 429,
						headers: { 'Retry-After': '30' },
					}),
					usagePromise: Promise.resolve(EMPTY_USAGE),
					upstreamRequestId: null,
				};
			}
			return {
				response: new Response('ok', { status: 200 }),
				usagePromise: Promise.resolve(EMPTY_USAGE),
				upstreamRequestId: null,
			};
		});
		// Two targets on same provider, then a different provider
		const routes = [
			makeRoute('p1', { targetId: 't1', routePriority: 10 }),
			makeRoute('p1', { targetId: 't2', routePriority: 10 }),
			makeRoute('p2', { targetId: 't3', routePriority: 1 }),
		];

		const result = await failoverDispatch(emptyRepos, routes, 'openai', dispatch, undefined, defaultOptions);

		assert.equal(dispatch.mock.callCount(), 2);
		assert.equal(result.response.status, 200);
		assert.equal(result.chosenRoute.providerId, 'p2');
		assert.equal(isProviderCircuitOpen('p1', undefined, 'model-x'), true);
	});

	it('failovers across providers in priority order', async () => {
		const seen: string[] = [];
		const dispatch = mock.fn(async (route: RouteResult) => {
			seen.push(route.providerId);
			if (route.providerId === 'high') {
				return {
					response: new Response('error', { status: 503 }),
					usagePromise: Promise.resolve(EMPTY_USAGE),
					upstreamRequestId: null,
				};
			}
			return {
				response: new Response('ok', { status: 200 }),
				usagePromise: Promise.resolve(EMPTY_USAGE),
				upstreamRequestId: null,
			};
		});
		const routes = [makeRoute('low', { routePriority: 1 }), makeRoute('high', { routePriority: 10 })];

		const result = await failoverDispatch(emptyRepos, routes, 'openai', dispatch, undefined, defaultOptions);

		assert.deepEqual(seen, ['high', 'low']);
		assert.equal(result.response.status, 200);
		assert.equal(result.chosenRoute.providerId, 'low');
	});
});

describe('failoverDispatch — attempt context', () => {
	it('reports canFailover=false once every remaining candidate is cooling down', async () => {
		const seen: Array<[string, boolean | undefined]> = [];
		const dispatch = mock.fn(
			async (
				route: RouteResult,
				_signal?: AbortSignal,
				_timing?: RequestTimingCollector | null,
				_attempt?: unknown,
				context?: { canFailover: boolean }
			) => {
				seen.push([route.targetId, context?.canFailover]);
				return {
					response:
						route.providerId === 'p1'
							? new Response('rate limited', { status: 429, headers: { 'Retry-After': '30' } })
							: new Response('error', { status: 503 }),
					usagePromise: Promise.resolve(EMPTY_USAGE),
					upstreamRequestId: null,
				};
			}
		);
		// t1 的 429 让 p1 熔断，t2 之后只剩同 provider 的 t3
		const routes = [
			makeRoute('p1', { targetId: 't1', routePriority: 30 }),
			makeRoute('p2', { targetId: 't2', routePriority: 20 }),
			makeRoute('p1', { targetId: 't3', routePriority: 10 }),
		];

		await failoverDispatch(emptyRepos, routes, 'openai', dispatch, undefined, defaultOptions);

		assert.deepEqual(seen, [
			['t1', true],
			['t2', false],
		]);
	});

	it('treats an upstream headers timeout as upstream.timeout (504) without opening the circuit by default', async () => {
		const timing = new RequestTimingCollector();
		const dispatch = mock.fn(async () => {
			throw new UpstreamHeadersTimeoutError(60_000);
		});

		const result = await failoverDispatch(emptyRepos, [makeRoute('p1')], 'openai', dispatch, undefined, {
			...defaultOptions,
			timing,
		});

		assert.equal(result.response.status, 504);
		const metadata = JSON.parse(timing.snapshot().timingMetadata ?? '{}') as {
			attempts?: Array<{ failure_kind: string | null }>;
		};
		assert.equal(metadata.attempts?.[0]?.failure_kind, GatewayErrorCode.upstreamTimeout);
		assert.equal(isProviderCircuitOpen('p1'), false);
	});

	it('opens the provider circuit on headers timeout when upstream.timeout circuit is enabled', async () => {
		const policy = createCircuitBreakerPreset('production');
		policy.provider.rules[GatewayErrorCode.upstreamTimeout].enabled = true;
		policy.provider.rules[GatewayErrorCode.upstreamTimeout].trigger_threshold = 1;
		setCircuitBreakerPolicyForTests(policy);

		const dispatch = mock.fn(async () => {
			throw new UpstreamHeadersTimeoutError(60_000);
		});

		const result = await failoverDispatch(emptyRepos, [makeRoute('p1')], 'openai', dispatch, undefined, defaultOptions);

		assert.equal(isProviderCircuitOpen('p1', Date.now(), 'model-x'), true);
		assert.equal(result.circuitEvents.length, 1);
		assert.equal(result.circuitEvents[0]?.errorCode, GatewayErrorCode.upstreamTimeout);
	});

	it('fails over on headers timeout by the upstream.timeout rule even when request_failed failover is disabled', async () => {
		const policy = createCircuitBreakerPreset('production');
		policy.failover.rules[GatewayErrorCode.upstreamRequestFailed].enabled = false;
		setCircuitBreakerPolicyForTests(policy);

		const dispatch = mock.fn(async (route: RouteResult) => {
			if (route.providerId === 'p1') throw new UpstreamHeadersTimeoutError(60_000);
			return {
				response: new Response('ok', { status: 200 }),
				usagePromise: Promise.resolve(EMPTY_USAGE),
				upstreamRequestId: null,
			};
		});

		const result = await failoverDispatch(
			emptyRepos,
			[makeRoute('p1', { routePriority: 30 }), makeRoute('p2', { routePriority: 20 })],
			'openai',
			dispatch,
			undefined,
			defaultOptions
		);

		assert.equal(dispatch.mock.callCount(), 2);
		assert.equal(result.response.status, 200);
	});

	it('does not fail over on headers timeout when upstream.timeout failover is disabled, even if request_failed is enabled', async () => {
		setCircuitBreakerPolicyForTests(createCircuitBreakerPreset('strict'));

		const dispatch = mock.fn(async () => {
			throw new UpstreamHeadersTimeoutError(60_000);
		});

		const result = await failoverDispatch(
			emptyRepos,
			[makeRoute('p1', { routePriority: 30 }), makeRoute('p2', { routePriority: 20 })],
			'openai',
			dispatch,
			undefined,
			defaultOptions
		);

		assert.equal(dispatch.mock.callCount(), 1);
		assert.equal(result.response.status, 504);
	});

	it('consumes the upstream.timeout max_switches budget on headers timeout', async () => {
		const policy = createCircuitBreakerPreset('production');
		policy.failover.rules[GatewayErrorCode.upstreamTimeout].max_switches = 1;
		setCircuitBreakerPolicyForTests(policy);

		const dispatch = mock.fn(async () => {
			throw new UpstreamHeadersTimeoutError(60_000);
		});

		await failoverDispatch(
			emptyRepos,
			[
				makeRoute('p1', { routePriority: 30 }),
				makeRoute('p2', { routePriority: 20 }),
				makeRoute('p3', { routePriority: 10 }),
			],
			'openai',
			dispatch,
			undefined,
			defaultOptions
		);

		assert.equal(dispatch.mock.callCount(), 2);
	});

	it('keeps real fetch errors on gateway.upstream_request_failed (502, no circuit)', async () => {
		const dispatch = mock.fn(async () => {
			throw new Error('connect ECONNREFUSED');
		});

		const result = await failoverDispatch(emptyRepos, [makeRoute('p1')], 'openai', dispatch, undefined, defaultOptions);

		assert.equal(result.response.status, 502);
		assert.equal(
			result.response.headers.get('X-OctaFuse-Error-Code'),
			GatewayErrorCode.upstreamRequestFailed
		);
		assert.equal(isProviderCircuitOpen('p1'), false);
	});
});

describe('failoverDispatch — slow upstream error bodies', { timeout: 3000 }, () => {
	const primary = makeRoute('primary', { routePriority: 30 });
	const backup = makeRoute('backup', { routePriority: 10 });
	const result = (response: Response) => ({
		response, usagePromise: Promise.resolve(EMPTY_USAGE), upstreamRequestId: null,
	});

	it('switches after the prefix deadline without waiting for the upstream to finish cancelling', async () => {
		const cancelled = mock.fn(() => new Promise<void>(() => {}));
		const body = new ReadableStream<Uint8Array>({ cancel: cancelled });
		const dispatch = mock.fn(async (route: RouteResult) => result(
			route.providerId === primary.providerId
				? new Response(body, { status: 503 })
				: new Response('backup')
		));
		const outcome = await failoverDispatch(emptyRepos, [primary, backup], 'openai', dispatch, undefined, defaultOptions);
		assert.equal(dispatch.mock.callCount(), 2);
		assert.equal(await outcome.response.text(), 'backup');
		assert.equal(cancelled.mock.callCount(), 1);
	});

	it('preserves the final status, headers and late body when no backup is available', async () => {
		let upstream!: ReadableStreamDefaultController<Uint8Array>;
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				upstream = controller;
				controller.enqueue(new TextEncoder().encode('first '));
			},
		});
		const outcome = await failoverDispatch(emptyRepos, [primary], 'openai', async () =>
			result(new Response(body, { status: 503, headers: { 'Retry-After': '15' } })), undefined, defaultOptions);
		upstream.enqueue(new TextEncoder().encode('last'));
		upstream.close();
		assert.equal(outcome.response.status, 503);
		assert.equal(outcome.response.headers.get('Retry-After'), '15');
		assert.equal(await outcome.response.text(), 'first last');
	});

	it('stops at the character limit without truncating the returned error', async () => {
		const text = 'x'.repeat(9000);
		let upstream!: ReadableStreamDefaultController<Uint8Array>;
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				upstream = controller;
				controller.enqueue(new TextEncoder().encode(text));
			},
		});
		const outcome = await failoverDispatch(emptyRepos, [primary], 'openai', async () =>
			result(new Response(body, { status: 400 })), undefined, defaultOptions);
		upstream.close();
		assert.equal(await outcome.response.text(), text);
	});

	for (const mode of ['cancel', 'drain'] as const) {
		it('releases a pending error body on client abort without retrying (' + mode + ')', async () => {
			const client = new AbortController();
			const cancelled = mock.fn();
			const body = new ReadableStream<Uint8Array>({ cancel: cancelled });
			const dispatch = mock.fn(async () => {
				setTimeout(() => client.abort(), 10);
				return result(new Response(body, { status: 503 }));
			});
			const outcome = await failoverDispatch(emptyRepos, [primary, backup], 'openai', dispatch, client.signal, {
				...defaultOptions,
				clientAbortPolicy: { before_first_event: mode, drain_timeout_ms: 1000 },
			});
			assert.equal(dispatch.mock.callCount(), 1);
			assert.equal(outcome.response.status, 499);
			assert.equal((await outcome.usagePromise).cancelled, true);
			assert.equal(cancelled.mock.callCount(), 1);
		});
	}
});

describe('failoverDispatch — client abort', () => {
	it('stops without failover, circuit or alert when the client aborts while waiting for headers', async () => {
		const policy = createCircuitBreakerPreset('production');
		policy.provider.rules[GatewayErrorCode.upstreamTimeout].enabled = true;
		policy.provider.rules[GatewayErrorCode.upstreamTimeout].trigger_threshold = 1;
		setCircuitBreakerPolicyForTests(policy);

		const dispatch = mock.fn(async () => {
			throw new UpstreamClientAbortError();
		});

		const result = await failoverDispatch(
			emptyRepos,
			[makeRoute('p1', { routePriority: 30 }), makeRoute('p2', { routePriority: 20 })],
			'openai',
			dispatch,
			undefined,
			defaultOptions
		);

		assert.equal(dispatch.mock.callCount(), 1);
		assert.equal(result.response.status, 499);
		assert.equal(result.suppressErrorAlert, true);
		assert.deepEqual(result.circuitEvents, []);
		assert.equal(isProviderCircuitOpen('p1', Date.now(), 'model-x'), false);
		assert.equal((await result.usagePromise).cancelled, true);
	});

	it('does not try the next candidate after a failed attempt once the client is gone', async () => {
		const controller = new AbortController();
		const dispatch = mock.fn(async () => {
			controller.abort();
			return {
				response: new Response('gateway timeout', { status: 524 }),
				usagePromise: Promise.resolve(EMPTY_USAGE),
				upstreamRequestId: null,
			};
		});

		const result = await failoverDispatch(
			emptyRepos,
			[makeRoute('p1', { routePriority: 30 }), makeRoute('p2', { routePriority: 20 })],
			'openai',
			dispatch,
			controller.signal,
			defaultOptions
		);

		assert.equal(dispatch.mock.callCount(), 1);
		assert.equal(result.response.status, 499);
		assert.equal(result.suppressErrorAlert, true);
	});

	it('keeps a successful upstream result (and its usage) when the client left before it answered', async () => {
		const controller = new AbortController();
		const usage = { ...EMPTY_USAGE, input_tokens: 12, output_tokens: 34 };
		const dispatch = mock.fn(async () => {
			controller.abort();
			return {
				response: new Response('data: ok\n\n', { status: 200 }),
				usagePromise: Promise.resolve(usage),
				upstreamRequestId: null,
			};
		});

		const result = await failoverDispatch(
			emptyRepos,
			[makeRoute('p1', { routePriority: 30 }), makeRoute('p2', { routePriority: 20 })],
			'openai',
			dispatch,
			controller.signal,
			defaultOptions
		);

		assert.equal(dispatch.mock.callCount(), 1);
		assert.equal(result.response.status, 200);
		assert.equal((await result.usagePromise).output_tokens, 34);
	});

	it('stops after a fetch failure once the client is gone, without trying the next candidate', async () => {
		const controller = new AbortController();
		const dispatch = mock.fn(async () => {
			controller.abort();
			throw new Error('fetch failed');
		});

		const result = await failoverDispatch(
			emptyRepos,
			[makeRoute('p1', { routePriority: 30 }), makeRoute('p2', { routePriority: 20 })],
			'openai',
			dispatch,
			controller.signal,
			defaultOptions
		);

		assert.equal(dispatch.mock.callCount(), 1);
		assert.equal(result.response.status, 499);
	});

	it('returns a cancelled outcome even when there is no next candidate', async () => {
		for (const error of [new UpstreamHeadersTimeoutError(1000), new Error('fetch failed')]) {
			const controller = new AbortController();
			const result = await failoverDispatch(emptyRepos, [makeRoute('single')], 'openai', async () => {
				controller.abort();
				throw error;
			}, controller.signal, defaultOptions);
			assert.equal(result.response.status, 499);
			assert.equal(result.response.headers.get('X-OctaFuse-Error-Code'), 'client.cancelled');
			assert.equal(result.suppressErrorAlert, true);
			assert.equal((await result.usagePromise).cancelled, true);
		}
	});

	it('still records a headers timeout as a provider fault when the client left meanwhile', async () => {
		const policy = createCircuitBreakerPreset('production');
		policy.provider.rules[GatewayErrorCode.upstreamTimeout].enabled = true;
		policy.provider.rules[GatewayErrorCode.upstreamTimeout].trigger_threshold = 1;
		setCircuitBreakerPolicyForTests(policy);

		const controller = new AbortController();
		const dispatch = mock.fn(async () => {
			controller.abort();
			throw new UpstreamHeadersTimeoutError(60_000);
		});

		const result = await failoverDispatch(
			emptyRepos,
			[makeRoute('p1', { routePriority: 30 }), makeRoute('p2', { routePriority: 20 })],
			'openai',
			dispatch,
			controller.signal,
			defaultOptions
		);

		assert.equal(dispatch.mock.callCount(), 1);
		assert.equal(result.response.status, 499);
		assert.equal(isProviderCircuitOpen('p1', Date.now(), 'model-x'), true);
	});
});

describe('textStreamDispatchOptions', () => {
	const options = { ...defaultOptions, firstChunkTimeoutMs: 120_000, idleTimeoutMs: 90_000, headersTimeoutMs: 60_000 };

	it('reuses firstChunkTimeoutMs for pre-read failover while another candidate is available', () => {
		const resolved = textStreamDispatchOptions(options, { canFailover: true });
		assert.equal(resolved.firstEventTimeoutMs, 120_000);
		assert.equal(resolved.headersTimeoutMs, 60_000);
	});

	it('defaults firstEventTimeoutMs to 120s when firstChunkTimeoutMs is omitted', () => {
		const resolved = textStreamDispatchOptions(undefined, { canFailover: true });
		assert.equal(resolved.firstEventTimeoutMs, 120_000);
	});

	it('keeps cancellation active until the first event on a single candidate', () => {
		assert.equal(textStreamDispatchOptions(undefined, { canFailover: true }).cancelOnClientAbort, false);
		const resolved = textStreamDispatchOptions({
			...defaultOptions,
			clientAbortPolicy: { before_first_event: 'cancel', drain_timeout_ms: 5000 },
		}, { canFailover: false });
		assert.equal(resolved.cancelOnClientAbort, true);
		assert.equal(resolved.firstEventTimeoutMs, 120_000);
		assert.equal(resolved.drainTimeoutMs, 5000);
	});

	it('drops the pre-read timeout and widens the headers wait on the last candidate', () => {
		const resolved = textStreamDispatchOptions(options, { canFailover: false });
		assert.equal(resolved.firstEventTimeoutMs, 0);
		assert.equal(resolved.headersTimeoutMs, 120_000);
	});

	it('leaves the headers wait unlimited when it is not configured', () => {
		const resolved = textStreamDispatchOptions(
			{ ...defaultOptions, firstChunkTimeoutMs: 120_000 },
			{ canFailover: false }
		);
		assert.equal(resolved.headersTimeoutMs, undefined);
	});
});

describe('failoverDispatch — provider sticky', () => {
	const stickyRepoExtras = {
		deleteStaleBefore: mock.fn(async () => 0),
	};

	it('tries sticky low-priority target before higher priority tiers', async () => {
		const now = Date.now();
		const seen: string[] = [];
		// expires far enough that last-touch approximation is outside 60s throttle window
		const getBinding = mock.fn(async () => ({
			route_pool_id: 'pool-1',
			affinity_hash: 'x',
			route_target_id: 'low-target',
			binding_token: 'tok-1',
			pool_epoch: 0,
			expires_at: new Date(now + (3_600 - 120) * 1000).toISOString(),
		}));
		const touchBinding = mock.fn(async () => true);
		const repos = {
			routePoolSticky: {
				getBinding,
				touchBinding,
				tryBind: mock.fn(),
				clearBinding: mock.fn(),
				...stickyRepoExtras,
			},
		} as unknown as GatewayRepositories;
		const dispatch = mock.fn(async (route: RouteResult) => {
			seen.push(route.targetId);
			return {
				response: new Response('ok', { status: 200 }),
				usagePromise: Promise.resolve(EMPTY_USAGE),
				upstreamRequestId: null,
			};
		});
		const routes = [
			makeRoute('high', { targetId: 'high-target', routePriority: 10 }),
			makeRoute('low', { targetId: 'low-target', routePriority: 1 }),
		];

		const result = await failoverDispatch(repos, routes, 'openai', dispatch, undefined, {
			...defaultOptions,
			routePoolId: 'pool-1',
			sticky: { enabled: true, idleTtlSeconds: 3600, epoch: 0 },
		});

		assert.deepEqual(seen, ['low-target']);
		assert.equal(result.response.status, 200);
		const trace = await result.stickyTrace!();
		assert.equal(trace.lookup, 'hit');
		assert.equal(trace.result, 'kept');
		assert.ok(result.stickyMutationPromise);
		await result.stickyMutationPromise;
		assert.equal(touchBinding.mock.callCount(), 1);
	});

	it('clears sticky on provider failure and continues normal plan without retrying same target', async () => {
		const now = Date.now();
		const seen: string[] = [];
		const clearBinding = mock.fn(async () => true);
		const tryBind = mock.fn(async () => true);
		const repos = {
			routePoolSticky: {
				getBinding: async () => ({
					route_pool_id: 'pool-1',
					affinity_hash: 'x',
					route_target_id: 'low-target',
					binding_token: 'tok-1',
					pool_epoch: 0,
					expires_at: new Date(now + 3_600_000).toISOString(),
				}),
				clearBinding,
				tryBind,
				touchBinding: mock.fn(async () => true),
				...stickyRepoExtras,
			},
		} as unknown as GatewayRepositories;
		const dispatch = mock.fn(async (route: RouteResult) => {
			seen.push(route.targetId);
			if (route.targetId === 'low-target') {
				return {
					response: new Response('busy', { status: 429 }),
					usagePromise: Promise.resolve(EMPTY_USAGE),
					upstreamRequestId: null,
				};
			}
			return {
				response: new Response('ok', { status: 200 }),
				usagePromise: Promise.resolve(EMPTY_USAGE),
				upstreamRequestId: null,
			};
		});
		const routes = [
			makeRoute('high', { targetId: 'high-target', routePriority: 10 }),
			makeRoute('low', { targetId: 'low-target', routePriority: 1 }),
		];

		const result = await failoverDispatch(repos, routes, 'openai', dispatch, undefined, {
			...defaultOptions,
			routePoolId: 'pool-1',
			sticky: { enabled: true, idleTtlSeconds: 3600, epoch: 0 },
		});

		assert.deepEqual(seen, ['low-target', 'high-target']);
		assert.equal(result.response.status, 200);
		assert.equal(clearBinding.mock.callCount(), 1);
		const trace = await result.stickyTrace!();
		assert.equal(trace.result, 'rebound');
		assert.ok(result.stickyMutationPromise);
		await result.stickyMutationPromise;
		assert.equal(tryBind.mock.callCount(), 1);
	});

	for (const { name, error, clears } of [
		{ name: 'keeps sticky for invalid input', error: { message: 'invalid temperature' }, clears: 0 },
		{
			name: 'clears sticky for unpaid upstream quota',
			error: { code: 'Arrearage', message: 'Access denied, please make sure your account is in good standing.' },
			clears: 1,
		},
	]) {
		it('HTTP 400 with failover disabled: ' + name, async () => {
			const policy = createCircuitBreakerPreset('production');
			policy.failover.enabled = false;
			setCircuitBreakerPolicyForTests(policy);
			const now = Date.now();
			const clearBinding = mock.fn(async () => true);
			const repos = {
				routePoolSticky: {
					getBinding: async () => ({
						route_pool_id: 'pool-1',
						affinity_hash: 'x',
						route_target_id: 't1',
						binding_token: 'tok-1',
						pool_epoch: 0,
						expires_at: new Date(now + 3_600_000).toISOString(),
					}),
					clearBinding,
					tryBind: mock.fn(),
					touchBinding: mock.fn(),
					...stickyRepoExtras,
				},
			} as unknown as GatewayRepositories;
			const dispatch = mock.fn(async () => ({
				response: new Response(JSON.stringify({ error }), {
					status: 400,
					headers: { 'Content-Type': 'application/json' },
				}),
				usagePromise: Promise.resolve(EMPTY_USAGE),
				upstreamRequestId: null,
			}));
			const routes = [makeRoute('p1', { targetId: 't1' }), makeRoute('p2', { targetId: 't2' })];

			const result = await failoverDispatch(repos, routes, 'openai', dispatch, undefined, {
				...defaultOptions,
				routePoolId: 'pool-1',
				sticky: { enabled: true, idleTtlSeconds: 3600, epoch: 0 },
			});

			assert.equal(dispatch.mock.callCount(), 1);
			await result.stickyMutationPromise;
			assert.equal(clearBinding.mock.callCount(), clears);
			const trace = await result.stickyTrace!();
			assert.equal(trace.lookup, 'hit');
		});
	}

	it('binds on first success when sticky enabled and storage miss', async () => {
		const tryBind = mock.fn(async (_input: { poolEpoch: number }) => true);
		const repos = {
			routePoolSticky: {
				getBinding: async () => null,
				tryBind,
				touchBinding: mock.fn(),
				clearBinding: mock.fn(),
				...stickyRepoExtras,
			},
		} as unknown as GatewayRepositories;
		const dispatch = mock.fn(async () => ({
			response: new Response('ok', { status: 200 }),
			usagePromise: Promise.resolve(EMPTY_USAGE),
			upstreamRequestId: null,
		}));
		const result = await failoverDispatch(
			repos,
			[makeRoute('p1', { targetId: 't1' })],
			'openai',
			dispatch,
			undefined,
			{
				...defaultOptions,
				routePoolId: 'pool-1',
				sticky: { enabled: true, idleTtlSeconds: 3600, epoch: 3 },
			}
		);
		const trace = await result.stickyTrace!();
		assert.equal(trace.lookup, 'miss');
		assert.equal(trace.result, 'bound');
		assert.equal(trace.attempted_target, 't1');
		await result.stickyMutationPromise;
		assert.equal(tryBind.mock.callCount(), 1);
		assert.equal(tryBind.mock.calls[0]!.arguments[0].poolEpoch, 3);
	});

	it('records unchanged when tryBind loses CAS', async () => {
		const tryBind = mock.fn(async () => false);
		const repos = {
			routePoolSticky: {
				getBinding: async () => null,
				tryBind,
				touchBinding: mock.fn(),
				clearBinding: mock.fn(),
				...stickyRepoExtras,
			},
		} as unknown as GatewayRepositories;
		const dispatch = mock.fn(async () => ({
			response: new Response('ok', { status: 200 }),
			usagePromise: Promise.resolve(EMPTY_USAGE),
			upstreamRequestId: null,
		}));
		const result = await failoverDispatch(
			repos,
			[makeRoute('p1', { targetId: 't1' })],
			'openai',
			dispatch,
			undefined,
			{
				...defaultOptions,
				routePoolId: 'pool-1',
				sticky: { enabled: true, idleTtlSeconds: 3600, epoch: 0 },
			}
		);
		const trace = await result.stickyTrace!();
		assert.equal(trace.lookup, 'miss');
		assert.equal(trace.result, 'unchanged');
	});

	it('skips rebind when sticky target is circuit-open but another provider succeeds', async () => {
		resetProviderCircuitStateForTests();
		const now = Date.now();
		markProviderFailure('p-sticky', GatewayErrorCode.upstreamRateLimited, 60_000);
		const tryBind = mock.fn(async () => true);
		const repos = {
			routePoolSticky: {
				getBinding: async () => ({
					route_pool_id: 'pool-1',
					affinity_hash: 'x',
					route_target_id: 'sticky-target',
					binding_token: 'tok-1',
					pool_epoch: 0,
					expires_at: new Date(now + 3_600_000).toISOString(),
				}),
				clearBinding: mock.fn(),
				tryBind,
				touchBinding: mock.fn(),
				...stickyRepoExtras,
			},
		} as unknown as GatewayRepositories;
		const dispatch = mock.fn(async () => ({
			response: new Response('ok', { status: 200 }),
			usagePromise: Promise.resolve(EMPTY_USAGE),
			upstreamRequestId: null,
		}));
		const result = await failoverDispatch(
			repos,
			[
				makeRoute('p-sticky', { targetId: 'sticky-target', routePriority: 1 }),
				makeRoute('p-other', { targetId: 'other-target', routePriority: 10 }),
			],
			'openai',
			dispatch,
			undefined,
			{
				...defaultOptions,
				routePoolId: 'pool-1',
				sticky: { enabled: true, idleTtlSeconds: 3600, epoch: 0 },
			}
		);
		assert.equal(result.response.status, 200);
		assert.equal(result.chosenRoute.targetId, 'other-target');
		assert.equal(tryBind.mock.callCount(), 0);
		const trace = await result.stickyTrace!();
		assert.equal(trace.lookup, 'invalid_circuit');
		assert.equal(trace.result, 'unchanged');
		resetProviderCircuitStateForTests();
	});

	it('skips sticky attempt when all candidates are circuit-open and leaves binding untouched', async () => {
		resetProviderCircuitStateForTests();
		const now = Date.now();
		markProviderFailure('p1', GatewayErrorCode.upstreamRateLimited, 60_000);
		const clearBinding = mock.fn(async () => true);
		const tryBind = mock.fn(async () => true);
		const repos = {
			routePoolSticky: {
				getBinding: async () => ({
					route_pool_id: 'pool-1',
					affinity_hash: 'x',
					route_target_id: 't1',
					binding_token: 'tok-1',
					pool_epoch: 0,
					expires_at: new Date(now + 3_600_000).toISOString(),
				}),
				clearBinding,
				tryBind,
				touchBinding: mock.fn(),
				...stickyRepoExtras,
			},
		} as unknown as GatewayRepositories;
		const dispatch = mock.fn(async () => ({
			response: new Response('ok', { status: 200 }),
			usagePromise: Promise.resolve(EMPTY_USAGE),
			upstreamRequestId: null,
		}));

		const result = await failoverDispatch(
			repos,
			[makeRoute('p1', { targetId: 't1' })],
			'openai',
			dispatch,
			undefined,
			{
				...defaultOptions,
				routePoolId: 'pool-1',
				sticky: { enabled: true, idleTtlSeconds: 3600, epoch: 0 },
			}
		);

		assert.equal(dispatch.mock.callCount(), 0);
		assert.equal(clearBinding.mock.callCount(), 0);
		assert.equal(tryBind.mock.callCount(), 0);
		const trace = await result.stickyTrace!();
		assert.equal(trace.lookup, 'invalid_circuit');
		resetProviderCircuitStateForTests();
	});
});

function captureWarns(): { warns: string[]; restore: () => void } {
	const warns: string[] = [];
	const original = console.warn;
	console.warn = (...args: unknown[]) => {
		warns.push(args.map((part) => String(part)).join(' '));
	};
	return {
		warns,
		restore: () => {
			console.warn = original;
		},
	};
}

describe('failoverDispatch — failover logs', () => {
	it('logs the upstream error and the next provider, and keeps the failed body readable', async () => {
		const timing = new RequestTimingCollector();
		const dispatch = mock.fn(async (route: RouteResult) => {
			if (route.providerId === 'p1') {
				return {
					response: new Response(
						JSON.stringify({ error: { message: 'rate limit exceeded for model-x' } }),
						{ status: 429, headers: { 'content-type': 'application/json' } }
					),
					usagePromise: Promise.resolve(EMPTY_USAGE),
					upstreamRequestId: null,
				};
			}
			return {
				response: new Response('ok', { status: 200 }),
				usagePromise: Promise.resolve(EMPTY_USAGE),
				upstreamRequestId: null,
			};
		});
		const logs = captureWarns();
		try {
			const result = await failoverDispatch(
				emptyRepos,
				[makeRoute('p1', { providerName: 'Alpha' }), makeRoute('p2', { providerName: 'Beta' })],
				'openai',
				dispatch,
				undefined,
				{ ...defaultOptions, timing }
			);
			assert.equal(result.response.status, 200);
			assert.equal(result.chosenRoute.providerId, 'p2');
		} finally {
			logs.restore();
		}

		const failover = logs.warns.find((line) => line.includes('trying next candidate'));
		assert.ok(failover, logs.warns.join('\n'));
		assert.match(failover!, /candidate=1\/2/);
		assert.match(failover!, /providerId=p1/);
		assert.match(failover!, /provider=Alpha/);
		assert.match(failover!, /target=target-p1/);
		assert.match(failover!, /status=429/);
		assert.match(failover!, /kind=upstream\.rate_limited/);
		assert.match(failover!, /circuit=open/);
		assert.match(failover!, /nextProviderId=p2/);
		assert.match(failover!, /nextProvider=Beta/);
		assert.match(failover!, /nextTarget=target-p2/);
		assert.match(failover!, /rate limit exceeded for model-x/);

		const metadata = JSON.parse(timing.snapshot().timingMetadata ?? '{}') as {
			attempts: Array<{
				provider_id: string;
				target_id: string | null;
				status: number | null;
				error: string | null;
				failure_kind: string | null;
				selected: boolean;
			}>;
		};
		assert.equal(metadata.attempts[0]?.failure_kind, 'upstream.rate_limited');
		assert.equal(metadata.attempts[0]?.target_id, 'target-p1');
		assert.match(metadata.attempts[0]?.error ?? '', /rate limit exceeded/);
		assert.equal(metadata.attempts[1]?.selected, true);
		assert.equal(metadata.attempts[1]?.failure_kind, null);
		assert.equal(metadata.attempts[1]?.error, null);
	});

	it('logs auth failures once, with the upstream message and no second non-OK line', async () => {
		const dispatch = mock.fn(async (route: RouteResult) => {
			if (route.providerId === 'p1') {
				return {
					response: new Response(JSON.stringify({ error: { message: 'invalid api key' } }), {
						status: 401,
						headers: { 'content-type': 'application/json' },
					}),
					usagePromise: Promise.resolve(EMPTY_USAGE),
					upstreamRequestId: null,
				};
			}
			return {
				response: new Response('ok', { status: 200 }),
				usagePromise: Promise.resolve(EMPTY_USAGE),
				upstreamRequestId: null,
			};
		});
		const logs = captureWarns();
		try {
			const result = await failoverDispatch(
				emptyRepos,
				[makeRoute('p1'), makeRoute('p2')],
				'openai',
				dispatch,
				undefined,
				defaultOptions
			);
			assert.equal(result.response.status, 200);
		} finally {
			logs.restore();
		}

		const auth = logs.warns.filter((line) => line.includes('provider auth or quota issue'));
		assert.equal(auth.length, 1);
		assert.match(auth[0]!, /trying next provider/);
		assert.match(auth[0]!, /status=401/);
		assert.match(auth[0]!, /kind=upstream\.auth_failed/);
		assert.match(auth[0]!, /invalid api key/);
		assert.equal(
			logs.warns.filter((line) => line.includes('provider non-OK')).length,
			0
		);
	});

	it('logs fetch failures with the next candidate and does not say a next hop exists on the last one', async () => {
		const dispatch = mock.fn(async (route: RouteResult) => {
			if (route.providerId === 'p1') throw new Error('connect ECONNREFUSED 10.0.0.8:443');
			return {
				response: new Response('upstream down', {
					status: 503,
					headers: { 'content-type': 'text/plain' },
				}),
				usagePromise: Promise.resolve(EMPTY_USAGE),
				upstreamRequestId: null,
			};
		});
		const logs = captureWarns();
		try {
			const result = await failoverDispatch(
				emptyRepos,
				[makeRoute('p1', { providerName: 'Alpha' }), makeRoute('p2', { providerName: 'Beta' })],
				'openai',
				dispatch,
				undefined,
				defaultOptions
			);
			assert.equal(result.response.status, 503);
			const body = await result.response.text();
			assert.equal(body, 'upstream down');
		} finally {
			logs.restore();
		}

		const fetchLine = logs.warns.find((line) => line.includes('fetch failed'));
		assert.ok(fetchLine);
		assert.match(fetchLine!, /trying next candidate/);
		assert.match(fetchLine!, /kind=fetch/);
		assert.match(fetchLine!, /circuit=none/);
		assert.match(fetchLine!, /nextProviderId=p2/);
		assert.match(fetchLine!, /ECONNREFUSED/);

		const last = logs.warns.find((line) => line.includes('no remaining candidate'));
		assert.ok(last);
		assert.match(last!, /providerId=p2/);
		assert.match(last!, /status=503/);
		assert.match(last!, /kind=upstream\.server_error/);
		assert.match(last!, /circuit=closed/);
		assert.match(last!, /next=none/);
		assert.match(last!, /upstream down/);
		assert.doesNotMatch(last!, /trying next/);
	});

	it('does not log a failover hop when the failure must stop immediately', async () => {
		const dispatch = mock.fn(async () => ({
			response: new Response(JSON.stringify({ error: { message: 'bad request' } }), {
				status: 400,
				headers: { 'content-type': 'application/json' },
			}),
			usagePromise: Promise.resolve(EMPTY_USAGE),
			upstreamRequestId: null,
		}));
		const logs = captureWarns();
		try {
			const result = await failoverDispatch(
				emptyRepos,
				[makeRoute('p1'), makeRoute('p2')],
				'openai',
				dispatch,
				undefined,
				defaultOptions
			);
			assert.equal(result.response.status, 400);
			assert.equal(dispatch.mock.callCount(), 1);
		} finally {
			logs.restore();
		}
		assert.equal(
			logs.warns.filter((line) => line.includes('trying next') || line.includes('no remaining candidate')).length,
			0
		);
	});

	it('preserves upstreamRequestId from the last attempt when all failover candidates fail', async () => {
		const dispatch = mock.fn(async (route: RouteResult) => ({
			response: new Response(JSON.stringify({ error: { message: `down-${route.providerId}` } }), {
				status: 503,
				headers: { 'content-type': 'application/json' },
			}),
			usagePromise: Promise.resolve(EMPTY_USAGE),
			upstreamRequestId: `req-${route.providerId}`,
		}));

		const result = await failoverDispatch(
			emptyRepos,
			[makeRoute('p1'), makeRoute('p2')],
			'openai',
			dispatch,
			undefined,
			defaultOptions
		);

		assert.equal(result.response.status, 503);
		assert.equal(result.upstreamRequestId, 'req-p2');
	});

	it('fails over on HTTP 400 Arrearage quota error and marks provider circuit', async () => {
		const dispatch = mock.fn(async (route: RouteResult) => {
			if (route.providerId === 'p1') {
				return {
					response: new Response(
						JSON.stringify({
							error: { code: 'Arrearage', message: 'Access denied, please make sure your account is in good standing.' },
						}),
						{
							status: 400,
							headers: { 'content-type': 'application/json' },
						}
					),
					usagePromise: Promise.resolve(EMPTY_USAGE),
					upstreamRequestId: null,
				};
			}
			return {
				response: new Response('ok', { status: 200 }),
				usagePromise: Promise.resolve(EMPTY_USAGE),
				upstreamRequestId: 'req-ok',
			};
		});

		const result = await failoverDispatch(
			emptyRepos,
			[makeRoute('p1'), makeRoute('p2')],
			'openai',
			dispatch,
			undefined,
			defaultOptions
		);

		assert.equal(dispatch.mock.callCount(), 2);
		assert.equal(result.response.status, 200);
		assert.equal(result.chosenRoute.providerId, 'p2');
		assert.equal(isProviderCircuitOpen('p1', undefined, 'model-x'), true);
	});

	it('stops immediately on HTTP 403 content filter without marking provider circuit', async () => {
		const dispatch = mock.fn(async () => ({
			response: new Response(
				JSON.stringify({
					error: { code: 'content_policy_violation', message: 'Your request was rejected by safety system.' },
				}),
				{
					status: 403,
					headers: { 'content-type': 'application/json' },
				}
			),
			usagePromise: Promise.resolve(EMPTY_USAGE),
			upstreamRequestId: 'req-cf',
		}));

		const result = await failoverDispatch(
			emptyRepos,
			[makeRoute('p1'), makeRoute('p2')],
			'openai',
			dispatch,
			undefined,
			defaultOptions
		);

		assert.equal(dispatch.mock.callCount(), 1);
		assert.equal(result.response.status, 403);
		assert.equal(isProviderCircuitOpen('p1', undefined, 'model-x'), false);
		assert.equal(isProviderCircuitOpen('p1'), false);
	});

	it('retries next candidate on HTTP 408 timeout without opening provider circuit by default', async () => {
		const dispatch = mock.fn(async (route: RouteResult) => {
			if (route.providerId === 'p1') {
				return {
					response: new Response('request timeout', { status: 408 }),
					usagePromise: Promise.resolve(EMPTY_USAGE),
					upstreamRequestId: null,
				};
			}
			return {
				response: new Response('ok', { status: 200 }),
				usagePromise: Promise.resolve(EMPTY_USAGE),
				upstreamRequestId: null,
			};
		});

		const result = await failoverDispatch(
			emptyRepos,
			[makeRoute('p1'), makeRoute('p2')],
			'openai',
			dispatch,
			undefined,
			defaultOptions
		);

		assert.equal(dispatch.mock.callCount(), 2);
		assert.equal(result.response.status, 200);
		assert.equal(result.chosenRoute.providerId, 'p2');
		assert.equal(isProviderCircuitOpen('p1', undefined, 'model-x'), false);
	});
});

describe('failoverDispatch — configurable failover policy', () => {
	it('stops after 1st candidate on HTTP 429 when failover.enabled=false while still opening provider circuit', async () => {
		const policy = createCircuitBreakerPreset('production');
		policy.failover.enabled = false;
		setCircuitBreakerPolicyForTests(policy);

		const dispatch = mock.fn(async () => ({
			response: new Response('rate limited', { status: 429 }),
			usagePromise: Promise.resolve(EMPTY_USAGE),
			upstreamRequestId: 'req-429',
		}));

		const result = await failoverDispatch(
			emptyRepos,
			[makeRoute('p1'), makeRoute('p2')],
			'openai',
			dispatch,
			undefined,
			defaultOptions
		);

		assert.equal(dispatch.mock.callCount(), 1);
		assert.equal(result.response.status, 429);
		assert.equal(result.chosenRoute.providerId, 'p1');
		assert.equal(isProviderCircuitOpen('p1', undefined, 'model-x'), true);
		assert.equal(result.circuitEvents.length, 1);
	});

	it('stops after 1st candidate on fetch error when failover.enabled=false', async () => {
		const policy = createCircuitBreakerPreset('production');
		policy.failover.enabled = false;
		setCircuitBreakerPolicyForTests(policy);

		const dispatch = mock.fn(async () => {
			throw new Error('ECONNREFUSED');
		});

		const result = await failoverDispatch(
			emptyRepos,
			[makeRoute('p1'), makeRoute('p2')],
			'openai',
			dispatch,
			undefined,
			defaultOptions
		);

		assert.equal(dispatch.mock.callCount(), 1);
		assert.equal(result.response.status, 502);
		assert.equal(result.chosenRoute.providerId, 'p1');
	});

	it('caps per-error switches via rules[code].max_switches while skipping cooled targets and isolating mixed error budgets', async () => {
		// Test 1: upstream.server_error.max_switches = 1 -> p1 switches once to p2, then stops on p2 without calling p3
		const policy = createCircuitBreakerPreset('production');
		policy.failover.rules[GatewayErrorCode.upstreamServerError].max_switches = 1;
		setCircuitBreakerPolicyForTests(policy);

		const dispatchThree = mock.fn(async (route: RouteResult) => ({
			response: new Response(`err-${route.providerId}`, { status: 500 }),
			usagePromise: Promise.resolve(EMPTY_USAGE),
			upstreamRequestId: `req-${route.providerId}`,
		}));

		const res1 = await failoverDispatch(
			emptyRepos,
			[
				makeRoute('p1', { routePriority: 30 }),
				makeRoute('p2', { routePriority: 20 }),
				makeRoute('p3', { routePriority: 10 }),
			],
			'openai',
			dispatchThree,
			undefined,
			defaultOptions
		);
		assert.equal(dispatchThree.mock.callCount(), 2);
		assert.equal(res1.chosenRoute.providerId, 'p2');

		// Test 2: p1 has 2 targets (p1-a, p1-b); p1-a 401 opens provider circuit for p1,
		// so p1-b is skipped without consuming switch budget and p2 succeeds (1 switch = 2 dispatches).
		resetProviderCircuitStateForTests();
		const policyAuthCap = createCircuitBreakerPreset('production');
		policyAuthCap.failover.rules[GatewayErrorCode.upstreamAuthFailed].max_switches = 1;
		setCircuitBreakerPolicyForTests(policyAuthCap);
		const dispatchWithSameProviderSkip = mock.fn(async (route: RouteResult) => {
			if (route.providerId === 'p1') {
				return {
					response: new Response('bad key', { status: 401 }),
					usagePromise: Promise.resolve(EMPTY_USAGE),
					upstreamRequestId: null,
				};
			}
			return {
				response: new Response('ok', { status: 200 }),
				usagePromise: Promise.resolve(EMPTY_USAGE),
				upstreamRequestId: 'req-p2-ok',
			};
		});

		const res2 = await failoverDispatch(
			emptyRepos,
			[
				makeRoute('p1', { targetId: 't-p1-a', routePriority: 30 }),
				makeRoute('p1', { targetId: 't-p1-b', routePriority: 20 }),
				makeRoute('p2', { targetId: 't-p2', routePriority: 10 }),
			],
			'openai',
			dispatchWithSameProviderSkip,
			undefined,
			defaultOptions
		);
		assert.equal(dispatchWithSameProviderSkip.mock.callCount(), 2);
		assert.equal(res2.response.status, 200);
		assert.equal(res2.chosenRoute.providerId, 'p2');

		// Test 3: Mixed errors: p1 (429 unlimited) -> p2 (504, max_switches=1) -> p3 (504 stops without calling p4)
		resetProviderCircuitStateForTests();
		const policyMixed = createCircuitBreakerPreset('production');
		policyMixed.failover.rules[GatewayErrorCode.upstreamTimeout].max_switches = 1;
		setCircuitBreakerPolicyForTests(policyMixed);
		const dispatchMixed = mock.fn(async (route: RouteResult) => {
			if (route.providerId === 'p1') {
				return {
					response: new Response('rate limited', { status: 429 }),
					usagePromise: Promise.resolve(EMPTY_USAGE),
					upstreamRequestId: 'req-p1-429',
				};
			}
			if (route.providerId === 'p2' || route.providerId === 'p3') {
				return {
					response: new Response('gateway timeout', { status: 504 }),
					usagePromise: Promise.resolve(EMPTY_USAGE),
					upstreamRequestId: `req-${route.providerId}-504`,
				};
			}
			return {
				response: new Response('ok', { status: 200 }),
				usagePromise: Promise.resolve(EMPTY_USAGE),
				upstreamRequestId: 'req-p4-ok',
			};
		});

		const res3 = await failoverDispatch(
			emptyRepos,
			[
				makeRoute('p1', { routePriority: 40 }),
				makeRoute('p2', { routePriority: 30 }),
				makeRoute('p3', { routePriority: 20 }),
				makeRoute('p4', { routePriority: 10 }),
			],
			'openai',
			dispatchMixed,
			undefined,
			defaultOptions
		);
		assert.equal(dispatchMixed.mock.callCount(), 3);
		assert.equal(res3.response.status, 504);
		assert.equal(res3.chosenRoute.providerId, 'p3');

		// Test 4: fetch error max_switches = 1 -> p1 fails -> p2 fails -> stops without calling p3
		resetProviderCircuitStateForTests();
		const policyFetchCap = createCircuitBreakerPreset('production');
		policyFetchCap.failover.rules[GatewayErrorCode.upstreamRequestFailed].max_switches = 1;
		setCircuitBreakerPolicyForTests(policyFetchCap);
		const dispatchFetch = mock.fn(async () => {
			throw new Error('connect timeout');
		});
		const res4 = await failoverDispatch(
			emptyRepos,
			[
				makeRoute('p1', { routePriority: 30 }),
				makeRoute('p2', { routePriority: 20 }),
				makeRoute('p3', { routePriority: 10 }),
			],
			'openai',
			dispatchFetch,
			undefined,
			defaultOptions
		);
		assert.equal(dispatchFetch.mock.callCount(), 2);
		assert.equal(res4.response.status, 502);
		assert.equal(res4.chosenRoute.providerId, 'p2');
	});

	it('stops immediately on HTTP 504 timeout when failover.rules[upstream.timeout].enabled=false and still records circuit if enabled', async () => {
		const policy = createCircuitBreakerPreset('production');
		policy.failover.rules[GatewayErrorCode.upstreamTimeout].enabled = false;
		policy.provider.rules[GatewayErrorCode.upstreamTimeout].enabled = true;
		policy.provider.rules[GatewayErrorCode.upstreamTimeout].trigger_threshold = 1;
		setCircuitBreakerPolicyForTests(policy);

		const dispatch = mock.fn(async () => ({
			response: new Response('gateway timeout', { status: 504 }),
			usagePromise: Promise.resolve(EMPTY_USAGE),
			upstreamRequestId: 'req-504',
		}));

		const result = await failoverDispatch(
			emptyRepos,
			[makeRoute('p1'), makeRoute('p2')],
			'openai',
			dispatch,
			undefined,
			defaultOptions
		);

		assert.equal(dispatch.mock.callCount(), 1);
		assert.equal(result.response.status, 504);
		assert.equal(isProviderCircuitOpen('p1', undefined, 'model-x'), true);
		assert.equal(result.circuitEvents.length, 1);
	});

	it('fails over on HTTP 404 when failover.rules[upstream.not_found].enabled=true without opening provider circuit', async () => {
		const policy = createCircuitBreakerPreset('production');
		policy.failover.rules[GatewayErrorCode.upstreamNotFound].enabled = true;
		setCircuitBreakerPolicyForTests(policy);

		const dispatch = mock.fn(async (route: RouteResult) => {
			if (route.providerId === 'p1') {
				return {
					response: new Response('model not found', { status: 404 }),
					usagePromise: Promise.resolve(EMPTY_USAGE),
					upstreamRequestId: null,
				};
			}
			return {
				response: new Response('ok', { status: 200 }),
				usagePromise: Promise.resolve(EMPTY_USAGE),
				upstreamRequestId: 'req-404-ok',
			};
		});

		const result = await failoverDispatch(
			emptyRepos,
			[makeRoute('p1'), makeRoute('p2')],
			'openai',
			dispatch,
			undefined,
			defaultOptions
		);

		assert.equal(dispatch.mock.callCount(), 2);
		assert.equal(result.response.status, 200);
		assert.equal(result.chosenRoute.providerId, 'p2');
		assert.equal(isProviderCircuitOpen('p1', undefined, 'model-x'), false);
		assert.equal(isProviderCircuitOpen('p1'), false);
	});

	it('stops immediately on fetch error when failover.rules[gateway.upstream_request_failed].enabled=false', async () => {
		const policy = createCircuitBreakerPreset('production');
		policy.failover.rules[GatewayErrorCode.upstreamRequestFailed].enabled = false;
		setCircuitBreakerPolicyForTests(policy);

		const dispatch = mock.fn(async () => {
			throw new Error('socket hang up');
		});

		const result = await failoverDispatch(
			emptyRepos,
			[makeRoute('p1'), makeRoute('p2')],
			'openai',
			dispatch,
			undefined,
			defaultOptions
		);

		assert.equal(dispatch.mock.callCount(), 1);
		assert.equal(result.response.status, 502);
		assert.equal(result.chosenRoute.providerId, 'p1');
	});

	it('allows opt-in failover on client-side upstream.content_filter when explicitly enabled', async () => {
		const policy = createCircuitBreakerPreset('production');
		policy.failover.rules[GatewayErrorCode.upstreamContentFilter].enabled = true;
		setCircuitBreakerPolicyForTests(policy);

		const dispatch = mock.fn(async (route: RouteResult) => {
			if (route.providerId === 'p1') {
				return {
					response: new Response(
						JSON.stringify({
							error: { code: 'content_policy_violation', message: 'Blocked on p1' },
						}),
						{
							status: 400,
							headers: { 'content-type': 'application/json' },
						}
					),
					usagePromise: Promise.resolve(EMPTY_USAGE),
					upstreamRequestId: 'req-cf-p1',
				};
			}
			return {
				response: new Response('ok', { status: 200 }),
				usagePromise: Promise.resolve(EMPTY_USAGE),
				upstreamRequestId: 'req-cf-p2',
			};
		});

		const result = await failoverDispatch(
			emptyRepos,
			[makeRoute('p1'), makeRoute('p2')],
			'openai',
			dispatch,
			undefined,
			defaultOptions
		);

		assert.equal(dispatch.mock.callCount(), 2);
		assert.equal(result.response.status, 200);
		assert.equal(result.chosenRoute.providerId, 'p2');
		assert.equal(isProviderCircuitOpen('p1', undefined, 'model-x'), false);
		assert.equal(isProviderCircuitOpen('p1'), false);
	});

	it('passes canFailover=false to dispatch when upstream.timeout failover is disabled', async () => {
		setCircuitBreakerPolicyForTests(createCircuitBreakerPreset('strict'));

		const seen: Array<[string, boolean | undefined]> = [];
		const dispatch = mock.fn(
			async (
				route: RouteResult,
				_signal?: AbortSignal,
				_timing?: RequestTimingCollector | null,
				_attempt?: unknown,
				context?: { canFailover: boolean }
			) => {
				seen.push([route.targetId, context?.canFailover]);
				return {
					response: new Response('ok', { status: 200 }),
					usagePromise: Promise.resolve(EMPTY_USAGE),
					upstreamRequestId: null,
				};
			}
		);

		const result = await failoverDispatch(
			emptyRepos,
			[makeRoute('p1'), makeRoute('p2')],
			'openai',
			dispatch,
			undefined,
			defaultOptions
		);

		assert.equal(result.response.status, 200);
		assert.deepEqual(seen, [['target-p1', false]]);
	});

	it('invalidates sticky on 401/fetch even when failover is off, and keeps sticky on opt-in 400 failover', async () => {
		const now = Date.now();

		// 1. Upstream 401 with failover disabled still invalidates bad sticky binding
		{
			const policy = createCircuitBreakerPreset('production');
			policy.failover.rules[GatewayErrorCode.upstreamAuthFailed].enabled = false;
			setCircuitBreakerPolicyForTests(policy);
			const clearBinding = mock.fn(async () => true);
			const repos = {
				routePoolSticky: {
					getBinding: async () => ({
						route_pool_id: 'pool-1',
						affinity_hash: 'x',
						route_target_id: 'target-p1',
						binding_token: 'tok-1',
						pool_epoch: 0,
						expires_at: new Date(now + 3_600_000).toISOString(),
					}),
					clearBinding,
					tryBind: mock.fn(async () => true),
					touchBinding: mock.fn(),
					deleteStaleBefore: mock.fn(async () => 0),
				},
			} as unknown as GatewayRepositories;
			const dispatch = mock.fn(async () => ({
				response: new Response(JSON.stringify({ error: { message: 'invalid api key' } }), {
					status: 401,
					headers: { 'content-type': 'application/json' },
				}),
				usagePromise: Promise.resolve(EMPTY_USAGE),
				upstreamRequestId: null,
			}));
			const res = await failoverDispatch(
				repos,
				[makeRoute('p1'), makeRoute('p2')],
				'openai',
				dispatch,
				undefined,
				{
					...defaultOptions,
					routePoolId: 'pool-1',
					sticky: { enabled: true, idleTtlSeconds: 3600, epoch: 0 },
				}
			);
			const trace = await res.stickyTrace!();
			assert.equal(dispatch.mock.callCount(), 1);
			assert.equal(clearBinding.mock.callCount(), 1);
			assert.equal(trace.result, 'cleared');
		}

		// 2. Fetch failure with failover disabled still invalidates bad sticky binding
		{
			resetProviderCircuitStateForTests();
			const policy = createCircuitBreakerPreset('production');
			policy.failover.rules[GatewayErrorCode.upstreamRequestFailed].enabled = false;
			setCircuitBreakerPolicyForTests(policy);
			const clearBinding = mock.fn(async () => true);
			const repos = {
				routePoolSticky: {
					getBinding: async () => ({
						route_pool_id: 'pool-1',
						affinity_hash: 'x',
						route_target_id: 'target-p1',
						binding_token: 'tok-2',
						pool_epoch: 0,
						expires_at: new Date(now + 3_600_000).toISOString(),
					}),
					clearBinding,
					tryBind: mock.fn(async () => true),
					touchBinding: mock.fn(),
					deleteStaleBefore: mock.fn(async () => 0),
				},
			} as unknown as GatewayRepositories;
			const dispatch = mock.fn(async () => {
				throw new Error('connect ECONNREFUSED');
			});
			const res = await failoverDispatch(
				repos,
				[makeRoute('p1'), makeRoute('p2')],
				'openai',
				dispatch,
				undefined,
				{
					...defaultOptions,
					routePoolId: 'pool-1',
					sticky: { enabled: true, idleTtlSeconds: 3600, epoch: 0 },
				}
			);
			const trace = await res.stickyTrace!();
			assert.equal(dispatch.mock.callCount(), 1);
			assert.equal(clearBinding.mock.callCount(), 1);
			assert.equal(trace.result, 'cleared');
		}

		// 3. Opt-in failover on client 400 does NOT clear healthy sticky binding
		{
			resetProviderCircuitStateForTests();
			const policy = createCircuitBreakerPreset('production');
			policy.failover.rules[GatewayErrorCode.upstreamInvalidRequest].enabled = true;
			setCircuitBreakerPolicyForTests(policy);
			const clearBinding = mock.fn(async () => true);
			const touchBinding = mock.fn(async () => true);
			const tryBind = mock.fn(async () => true);
			const repos = {
				routePoolSticky: {
					getBinding: async () => ({
						route_pool_id: 'pool-1',
						affinity_hash: 'x',
						route_target_id: 'target-p1',
						binding_token: 'tok-3',
						pool_epoch: 0,
						expires_at: new Date(now + 3_600_000).toISOString(),
					}),
					clearBinding,
					tryBind,
					touchBinding,
					deleteStaleBefore: mock.fn(async () => 0),
				},
			} as unknown as GatewayRepositories;
			const dispatch = mock.fn(async () => ({
				response: new Response(JSON.stringify({ error: { message: 'bad param' } }), {
					status: 400,
					headers: { 'content-type': 'application/json' },
				}),
				usagePromise: Promise.resolve(EMPTY_USAGE),
				upstreamRequestId: null,
			}));
			const res = await failoverDispatch(
				repos,
				[makeRoute('p1'), makeRoute('p2')],
				'openai',
				dispatch,
				undefined,
				{
					...defaultOptions,
					routePoolId: 'pool-1',
					sticky: { enabled: true, idleTtlSeconds: 3600, epoch: 0 },
				}
			);
			const trace = await res.stickyTrace!();
			assert.equal(dispatch.mock.callCount(), 2);
			assert.equal(res.response.status, 400);
			assert.equal(clearBinding.mock.callCount(), 0);
			assert.equal(trace.result, 'unchanged');
		}
	});

	it('records timing failure details on fail_immediately and avoids counting same-provider circuit-open routes as next candidates', async () => {
		// Part A: fail_immediately via disabled failover rule still populates failure_kind/error/status
		{
			const policy = createCircuitBreakerPreset('production');
			policy.failover.rules[GatewayErrorCode.upstreamServerError].enabled = false;
			setCircuitBreakerPolicyForTests(policy);
			const timing = new RequestTimingCollector();
			const dispatch = mock.fn(async () => ({
				response: new Response(JSON.stringify({ error: { message: 'boom 500' } }), {
					status: 500,
					headers: { 'content-type': 'application/json' },
				}),
				usagePromise: Promise.resolve(EMPTY_USAGE),
				upstreamRequestId: null,
			}));
			const res = await failoverDispatch(
				emptyRepos,
				[makeRoute('p1'), makeRoute('p2')],
				'openai',
				dispatch,
				undefined,
				{ ...defaultOptions, timing }
			);
			assert.equal(res.response.status, 500);
			const snap = timing.snapshot();
			const metadata = JSON.parse(snap.timingMetadata ?? '{}') as {
				attempts: Array<{ status: number | null; error: string | null; failure_kind: string | null }>;
			};
			assert.equal(metadata.attempts[0]?.status, 500);
			assert.equal(metadata.attempts[0]?.failure_kind, GatewayErrorCode.upstreamServerError);
			assert.match(metadata.attempts[0]?.error ?? '', /boom 500/);
			assert.equal(snap.upstreamFailoverCount, 0);
		}

		// Part B: second route on same provider skipped after whole-provider 401 circuit -> 0 failovers logged
		{
			resetProviderCircuitStateForTests();
			setCircuitBreakerPolicyForTests(createCircuitBreakerPreset('production'));
			const timing = new RequestTimingCollector();
			const dispatch = mock.fn(async () => ({
				response: new Response(JSON.stringify({ error: { message: 'bad key' } }), {
					status: 401,
					headers: { 'content-type': 'application/json' },
				}),
				usagePromise: Promise.resolve(EMPTY_USAGE),
				upstreamRequestId: null,
			}));
			const logs = captureWarns();
			try {
				await failoverDispatch(
					emptyRepos,
					[
						makeRoute('p1', { targetId: 't1-a' }),
						makeRoute('p1', { targetId: 't1-b', providerModelName: 'model-y' }),
					],
					'openai',
					dispatch,
					undefined,
					{ ...defaultOptions, timing }
				);
			} finally {
				logs.restore();
			}
			const snap = timing.snapshot();
			assert.equal(snap.upstreamFailoverCount, 0);
			assert.equal(
				logs.warns.some((line) => line.includes('trying next provider')),
				false
			);
			assert.equal(
				logs.warns.some((line) => line.includes('no remaining candidate')),
				true
			);
		}
	});
});
