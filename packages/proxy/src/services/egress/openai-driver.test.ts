import assert from 'node:assert/strict';
import { afterEach, describe, it, mock } from 'node:test';
import type { RouteResult } from '../model-router';
import { UpstreamClientAbortError } from './upstream-fetch-timeout';
import {
	dispatchOpenAiRoute,
	hasOpenAiContentDelta,
	hasOpenAiReasoningDelta,
	normalizeInputTokensFromPrompt,
	transformStreamUsageForClient,
	usageFromProvider,
} from './openai-driver';

function openaiRoute(overrides: Partial<RouteResult> = {}): RouteResult {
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
		providerEndpoints: {
			openai: { base: 'https://api.openai.com/v1' },
		},
		providerApiKey: 'sk-test',
		priceOverrideRaw: null,
		routeMeteredProfileJson: null,
		routeChargedProfileJson: null,
		customParams: null,
		routeGroup: 'default',
		routePriority: 0,
		routeWeight: 1,
		...overrides,
	};
}

it('bills multiline usage before stripping intermediate snapshots from Chat output', async (t) => {
	const body = 'data:{"choices":[{"delta":{"content":"hi"}}],\ndata:"usage":{"prompt_tokens":62,"completion_tokens":15}}\n\ndata:[DONE]\n\n';
	t.mock.method(globalThis, 'fetch', async () => new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }));
	const result = await dispatchOpenAiRoute(openaiRoute(), { stream: true });
	const text = await result.response.text();
	assert.match(text, /"hi"/);
	assert.doesNotMatch(text, /"usage"/);
	assert.match(text, /\[DONE\]/);
	const usage = await result.usagePromise;
	assert.deepEqual([usage.input_tokens, usage.output_tokens], [62, 15]);
});

describe('usageFromProvider', () => {
	it('maps OpenAI prompt/completion and cache details', () => {
		const usage = usageFromProvider({
			prompt_tokens: 20,
			completion_tokens: 8,
			total_tokens: 28,
			prompt_tokens_details: { cached_tokens: 6, cache_creation_tokens: 2 },
			completion_tokens_details: { reasoning_tokens: 3 },
		});
		assert.equal(usage.input_tokens, 20);
		assert.equal(usage.output_tokens, 8);
		assert.equal(usage.cache_read_tokens, 6);
		assert.equal(usage.cache_write_tokens, 2);
		assert.equal(usage.reasoning_tokens, 3);
		assert.equal(usage.total_tokens, 28);
	});

	it('accepts input_tokens / output_tokens aliases', () => {
		const usage = usageFromProvider({
			input_tokens: 4,
			output_tokens: 2,
		});
		assert.equal(usage.input_tokens, 4);
		assert.equal(usage.output_tokens, 2);
		assert.equal(usage.total_tokens, 6);
	});
});

describe('normalizeInputTokensFromPrompt', () => {
	it('returns prompt when there is no cache', () => {
		assert.equal(
			normalizeInputTokensFromPrompt({
				promptTokens: 10,
				completionTokens: 2,
				cacheRead: 0,
				cacheWrite: 0,
			}),
			10
		);
	});

	it('adds cache when prompt is smaller than cache total', () => {
		assert.equal(
			normalizeInputTokensFromPrompt({
				promptTokens: 3,
				completionTokens: 1,
				cacheRead: 8,
				cacheWrite: 2,
			}),
			13
		);
	});

	it('uses total_tokens to pick the compatible pure-input prompt口径', () => {
		assert.equal(
			normalizeInputTokensFromPrompt({
				promptTokens: 10,
				completionTokens: 5,
				cacheRead: 4,
				cacheWrite: 0,
				totalTokens: 19,
			}),
			14
		);
	});

	it('defaults to OpenAI included-cache口径 when totals match', () => {
		assert.equal(
			normalizeInputTokensFromPrompt({
				promptTokens: 10,
				completionTokens: 5,
				cacheRead: 4,
				cacheWrite: 0,
				totalTokens: 15,
			}),
			10
		);
	});
});

describe('hasOpenAi*Delta', () => {
	it('detects content, tool calls, and reasoning', () => {
		assert.equal(hasOpenAiContentDelta({ choices: [{ delta: { content: 'hi' } }] }), true);
		assert.equal(hasOpenAiContentDelta({ choices: [{ delta: { tool_calls: [{}] } }] }), true);
		assert.equal(hasOpenAiContentDelta({ choices: [{ delta: { content: '' } }] }), false);
		assert.equal(hasOpenAiReasoningDelta({ choices: [{ delta: { reasoning_content: 'think' } }] }), true);
		assert.equal(hasOpenAiReasoningDelta({ choices: [{ delta: { thinking: 'x' } }] }), true);
		assert.equal(hasOpenAiReasoningDelta({ choices: [{ delta: { reasoning: 'y' } }] }), true);
		assert.equal(hasOpenAiReasoningDelta({ choices: [{ delta: { content: 'no' } }] }), false);
	});
});

describe('transformStreamUsageForClient', () => {
	it('strips usage from in-progress delta chunks', () => {
		const line = `data: ${JSON.stringify({
			choices: [{ delta: { content: 'a' }, finish_reason: null }],
			usage: { prompt_tokens: 1, completion_tokens: 1 },
		})}`;
		const out = transformStreamUsageForClient(line);
		assert.equal(JSON.parse(out.slice(6)).usage, undefined);
	});

	it('keeps usage on terminal finish_reason or empty choices', () => {
		const terminal = `data: ${JSON.stringify({
			choices: [{ finish_reason: 'stop' }],
			usage: { prompt_tokens: 2 },
		})}`;
		assert.equal(transformStreamUsageForClient(terminal), terminal);
		const empty = `data: ${JSON.stringify({
			choices: [],
			usage: { prompt_tokens: 2 },
		})}`;
		assert.equal(transformStreamUsageForClient(empty), empty);
	});

	it('leaves [DONE] and non-data lines unchanged', () => {
		assert.equal(transformStreamUsageForClient('data: [DONE]'), 'data: [DONE]');
		assert.equal(transformStreamUsageForClient('event: ping'), 'event: ping');
	});
});

describe('dispatchOpenAiRoute', () => {
	afterEach(() => {
		mock.reset();
	});

	it('parses non-stream JSON usage and message id', async () => {
		const body = JSON.stringify({
			id: 'chatcmpl-abc',
			usage: { prompt_tokens: 11, completion_tokens: 4, total_tokens: 15 },
		});
		mock.method(globalThis, 'fetch', async () =>
			new Response(body, {
				status: 200,
				headers: {
					'Content-Type': 'application/json',
					'x-request-id': 'req-openai-1',
				},
			})
		);

		const result = await dispatchOpenAiRoute(openaiRoute(), { messages: [] });
		assert.equal(result.upstreamRequestId, 'req-openai-1');
		const usage = await result.usagePromise;
		assert.equal(usage.input_tokens, 11);
		assert.equal(usage.output_tokens, 4);
		assert.equal(usage.upstreamMessageId, 'chatcmpl-abc');
		assert.equal(await result.response.text(), body);
	});

	it('parses SSE usage across chunk boundaries and strips mid-stream usage', async () => {
		const encoder = new TextEncoder();
		const delta = `data: ${JSON.stringify({
			id: 'chatcmpl-stream',
			choices: [{ delta: { content: 'hel' }, finish_reason: null }],
			usage: { prompt_tokens: 3, completion_tokens: 1 },
		})}\n`;
		const done = `data: ${JSON.stringify({
			id: 'chatcmpl-stream',
			choices: [{ finish_reason: 'stop' }],
			usage: { prompt_tokens: 9, completion_tokens: 6, total_tokens: 15 },
		})}\n`;
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				const first = encoder.encode(delta);
				controller.enqueue(first.slice(0, 20));
				controller.enqueue(first.slice(20));
				controller.enqueue(encoder.encode(done));
				controller.close();
			},
		});
		mock.method(globalThis, 'fetch', async () =>
			new Response(stream, {
				status: 200,
				headers: { 'Content-Type': 'text/event-stream' },
			})
		);

		const result = await dispatchOpenAiRoute(openaiRoute(), { stream: true });
		const forwarded = await result.response.text();
		assert.equal(JSON.parse(forwarded.split('\n')[0]!.slice(6)).usage, undefined);
		assert.equal(JSON.parse(forwarded.trim().split('\n').at(-1)!.slice(6)).usage.prompt_tokens, 9);
		const usage = await result.usagePromise;
		assert.equal(usage.input_tokens, 9);
		assert.equal(usage.output_tokens, 6);
		assert.equal(usage.upstreamMessageId, 'chatcmpl-stream');
	});

	it('returns empty usage on upstream error', async () => {
		mock.method(globalThis, 'fetch', async () =>
			new Response(JSON.stringify({ error: { message: 'overloaded' } }), {
				status: 429,
				headers: { 'Content-Type': 'application/json', 'x-request-id': 'req-err' },
			})
		);
		const result = await dispatchOpenAiRoute(openaiRoute(), { messages: [] });
		assert.equal(result.response.status, 429);
		assert.equal(result.upstreamRequestId, 'req-err');
		const usage = await result.usagePromise;
		assert.equal(usage.input_tokens, 0);
		assert.equal(usage.raw_usage, null);
	});

	it('injects custom_params.headers without overriding Authorization or leaking into body', async () => {
		let captured: { headers: Headers; body: string } | null = null;
		mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
			captured = {
				headers: new Headers(init?.headers),
				body: String(init?.body ?? ''),
			};
			return new Response(JSON.stringify({ id: 'chatcmpl-hdr', usage: { prompt_tokens: 1, completion_tokens: 1 } }), {
				status: 200,
				headers: { 'Content-Type': 'application/json' },
			});
		});
		await dispatchOpenAiRoute(
			openaiRoute({
				customParams: {
					temperature: 0.4,
					headers: {
						'HTTP-Referer': 'https://example.com',
						Authorization: 'Bearer stolen',
					},
				},
			}),
			{ messages: [{ role: 'user', content: 'hi' }] }
		);
		assert.ok(captured);
		assert.equal(captured.headers.get('HTTP-Referer'), 'https://example.com');
		assert.equal(captured.headers.get('Authorization'), 'Bearer sk-test');
		const sent = JSON.parse(captured.body) as { temperature?: number; headers?: unknown };
		assert.equal(sent.temperature, 0.4);
		assert.equal(sent.headers, undefined);
	});

	it('resolves usage on stream idle timeout instead of hanging', async () => {
		const encoder = new TextEncoder();
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(
					encoder.encode(
						`data: ${JSON.stringify({
							id: 'chatcmpl-idle',
							choices: [{ delta: { content: 'hel' }, finish_reason: null }],
							usage: { prompt_tokens: 4, completion_tokens: 1 },
						})}\n`
					)
				);
			},
			cancel() {
				// hanging source: cancel must resolve so the pump can finish
			},
		});
		mock.method(globalThis, 'fetch', async () =>
			new Response(stream, {
				status: 200,
				headers: { 'Content-Type': 'text/event-stream' },
			})
		);

		const result = await dispatchOpenAiRoute(openaiRoute(), { stream: true }, undefined, null, undefined, {
			idleTimeoutMs: 40,
		});
		const [usage, text] = await Promise.all([result.usagePromise, result.response.text()]);
		assert.equal(usage.input_tokens, 4);
		assert.equal(usage.output_tokens, 1);
		assert.equal(usage.upstreamMessageId, 'chatcmpl-idle');
		assert.equal(usage.stream_error, 'Stream idle timeout');
		// 下游必须收到协议原生终止错误帧，而不是干净 EOF。
		assert.ok(
			text.endsWith(
				`\ndata: ${JSON.stringify({
					error: { message: 'Stream idle timeout', type: 'server_error', code: 'stream_idle_timeout' },
				})}\n\n`
			),
			text
		);
	});

	it('does not write the idle error frame after the client disconnected', async () => {
		const encoder = new TextEncoder();
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(
					encoder.encode(
						`data: ${JSON.stringify({
							id: 'chatcmpl-gone',
							choices: [{ delta: { content: 'hel' }, finish_reason: null }],
						})}\n`
					)
				);
			},
			cancel() {},
		});
		mock.method(globalThis, 'fetch', async () =>
			new Response(stream, {
				status: 200,
				headers: { 'Content-Type': 'text/event-stream' },
			})
		);
		const controller = new AbortController();
		const result = await dispatchOpenAiRoute(openaiRoute(), { stream: true }, controller.signal, null, undefined, {
			idleTimeoutMs: 60,
		});
		setTimeout(() => controller.abort(), 10);
		const [, text] = await Promise.all([result.usagePromise, result.response.text()]);
		assert.ok(!text.includes('stream_idle_timeout'), text);
	});

	it('waits longer for the first SSE chunk than for later idle gaps', async () => {
		const encoder = new TextEncoder();
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				setTimeout(() => {
					controller.enqueue(
						encoder.encode(
							`data: ${JSON.stringify({
								id: 'chatcmpl-slow-first',
								choices: [{ finish_reason: 'stop' }],
								usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
							})}\n`
						)
					);
					controller.close();
				}, 40);
			},
		});
		mock.method(globalThis, 'fetch', async () =>
			new Response(stream, {
				status: 200,
				headers: { 'Content-Type': 'text/event-stream' },
			})
		);
		const result = await dispatchOpenAiRoute(openaiRoute(), { stream: true }, undefined, null, undefined, {
			firstChunkTimeoutMs: 200,
			idleTimeoutMs: 20,
		});
		const [usage] = await Promise.all([result.usagePromise, result.response.text()]);
		assert.equal(usage.input_tokens, 1);
		assert.equal(usage.output_tokens, 1);
		assert.equal(usage.stream_error, undefined);
	});

	it('returns 524 when the first SSE event exceeds firstEventTimeoutMs', async () => {
		const hung = new ReadableStream<Uint8Array>({
			start() {
				// never enqueue
			},
			cancel() {},
		});
		mock.method(globalThis, 'fetch', async () =>
			new Response(hung, {
				status: 200,
				headers: { 'Content-Type': 'text/event-stream' },
			})
		);
		const result = await dispatchOpenAiRoute(openaiRoute(), { stream: true }, undefined, null, undefined, {
			firstEventTimeoutMs: 20,
		});
		assert.equal(result.response.status, 524);
		const usage = await result.usagePromise;
		assert.equal(usage.input_tokens, 0);
	});

	it('still forwards SSE when firstEventTimeoutMs is set and the first chunk arrives', async () => {
		const encoder = new TextEncoder();
		const delta = `data: ${JSON.stringify({
			id: 'chatcmpl-peek',
			choices: [{ delta: { content: 'ok' }, finish_reason: null }],
		})}\n`;
		const done = `data: ${JSON.stringify({
			id: 'chatcmpl-peek',
			choices: [{ finish_reason: 'stop' }],
			usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
		})}\n`;
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(encoder.encode(delta));
				controller.enqueue(encoder.encode(done));
				controller.close();
			},
		});
		mock.method(globalThis, 'fetch', async () =>
			new Response(stream, {
				status: 200,
				headers: { 'Content-Type': 'text/event-stream' },
			})
		);
		const result = await dispatchOpenAiRoute(openaiRoute(), { stream: true }, undefined, null, undefined, {
			firstEventTimeoutMs: 200,
		});
		assert.equal(result.response.status, 200);
		const [usage] = await Promise.all([result.usagePromise, result.response.text()]);
		assert.equal(usage.input_tokens, 2);
		assert.equal(usage.output_tokens, 1);
	});

	it('emits openai error frame and records stream_error when upstream stream errors mid-flight', async () => {
		const encoder = new TextEncoder();
		let pulled = 0;
		const stream = new ReadableStream<Uint8Array>({
			pull(controller) {
				pulled += 1;
				if (pulled === 1) {
					controller.enqueue(
						encoder.encode(
							`data: ${JSON.stringify({
								id: 'chatcmpl-err',
								choices: [{ delta: { content: 'hi' }, finish_reason: null }],
							})}\n\n`
						)
					);
					return;
				}
				controller.error(new Error('upstream reset'));
			},
		});
		mock.method(globalThis, 'fetch', async () =>
			new Response(stream, {
				status: 200,
				headers: { 'Content-Type': 'text/event-stream' },
			})
		);
		const result = await dispatchOpenAiRoute(openaiRoute(), { stream: true });
		const [usage, text] = await Promise.all([result.usagePromise, result.response.text()]);
		assert.match(usage.stream_error ?? '', /upstream reset/);
		assert.ok(
			text.endsWith(
				`\ndata: ${JSON.stringify({
					error: {
						message: 'upstream reset',
						type: 'server_error',
						code: 'upstream_stream_error',
					},
				})}\n\n`
			),
			text
		);
	});
});

describe('dispatchOpenAiRoute — client abort before the upstream answers', () => {
	afterEach(() => {
		mock.reset();
	});

	function sseWithUsage(): ReadableStream<Uint8Array> {
		const encoder = new TextEncoder();
		const delta = `data: ${JSON.stringify({
			id: 'chatcmpl-abort',
			choices: [{ delta: { content: 'hi' }, finish_reason: null }],
		})}\n\n`;
		const done = `data: ${JSON.stringify({
			id: 'chatcmpl-abort',
			choices: [{ finish_reason: 'stop' }],
			usage: { prompt_tokens: 7, completion_tokens: 5, total_tokens: 12 },
		})}\n\n`;
		return new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(encoder.encode(delta));
				controller.enqueue(encoder.encode(done));
				controller.close();
			},
		});
	}

	/** fetch 在 `delayMs` 后才返回响应头，期间可观察传给上游的 signal 是否被取消。 */
	function mockSlowHeaders(delayMs: number): { upstreamSignal: () => AbortSignal | undefined } {
		let captured: AbortSignal | undefined;
		mock.method(globalThis, 'fetch', async (_input: unknown, init?: RequestInit) => {
			captured = init?.signal ?? undefined;
			await new Promise((resolve, reject) => {
				const timer = setTimeout(resolve, delayMs);
				captured?.addEventListener('abort', () => {
					clearTimeout(timer);
					reject(new DOMException('aborted', 'AbortError'));
				});
			});
			return new Response(sseWithUsage(), {
				status: 200,
				headers: { 'Content-Type': 'text/event-stream' },
			});
		});
		return { upstreamSignal: () => captured };
	}

	it('drain (default): keeps the upstream request alive and still bills usage', async () => {
		const upstream = mockSlowHeaders(40);
		const controller = new AbortController();
		setTimeout(() => controller.abort(), 5);

		const result = await dispatchOpenAiRoute(
			openaiRoute(),
			{ stream: true },
			controller.signal,
			null,
			undefined,
			{ headersTimeoutMs: 1000, firstEventTimeoutMs: 200, cancelOnClientAbort: false }
		);

		assert.equal(upstream.upstreamSignal()?.aborted, false);
		assert.equal(result.response.status, 200);
		const [usage] = await Promise.all([result.usagePromise, result.response.text().catch(() => '')]);
		assert.equal(usage.input_tokens, 7);
		assert.equal(usage.output_tokens, 5);
	});

	it('cancel: aborts the upstream request while waiting for headers', async () => {
		const upstream = mockSlowHeaders(500);
		const controller = new AbortController();
		setTimeout(() => controller.abort(), 5);

		await assert.rejects(
			dispatchOpenAiRoute(openaiRoute(), { stream: true }, controller.signal, null, undefined, {
				headersTimeoutMs: 1000,
				firstEventTimeoutMs: 200,
				cancelOnClientAbort: true,
			}),
			(err: unknown) => err instanceof UpstreamClientAbortError
		);
		assert.equal(upstream.upstreamSignal()?.aborted, true);
	});

	it('cancel: aborts while peeking for the first SSE event', async () => {
		let cancelled = false;
		const hung = new ReadableStream<Uint8Array>({
			start() {
				// never enqueue
			},
			cancel() {
				cancelled = true;
			},
		});
		mock.method(globalThis, 'fetch', async () =>
			new Response(hung, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
		);
		const controller = new AbortController();
		setTimeout(() => controller.abort(), 10);

		await assert.rejects(
			dispatchOpenAiRoute(openaiRoute(), { stream: true }, controller.signal, null, undefined, {
				firstEventTimeoutMs: 1000,
				cancelOnClientAbort: true,
			}),
			(err: unknown) => err instanceof UpstreamClientAbortError
		);
		assert.equal(cancelled, true);
	});

	it('preserves usage after the first event even if a downstream write is blocked', { timeout: 2000 }, async () => {
		mock.method(globalThis, 'fetch', async () => new Response(sseWithUsage(), {
			headers: { 'Content-Type': 'text/event-stream' },
		}));
		const client = new AbortController();
		const result = await dispatchOpenAiRoute(openaiRoute(), { stream: true }, client.signal, null, undefined, {
			firstEventTimeoutMs: 1000, cancelOnClientAbort: true,
		});
		await new Promise((resolve) => setTimeout(resolve, 0));
		client.abort();
		const usage = await result.usagePromise;
		assert.equal(usage.cancelled, true);
		assert.equal(usage.output_tokens, 5);
		await result.response.body?.cancel();
	});

	it('bounds drain even before headers arrive', async () => {
		const upstream = mockSlowHeaders(500);
		const client = new AbortController();
		setTimeout(() => client.abort(), 5);
		await assert.rejects(dispatchOpenAiRoute(openaiRoute(), { stream: true }, client.signal, null, undefined, {
			headersTimeoutMs: 1000, drainTimeoutMs: 10,
		}), UpstreamClientAbortError);
		assert.equal(upstream.upstreamSignal()?.aborted, true);
	});

	it('cancel never applies to non-stream requests (the body must be read for billing)', async () => {
		let captured: AbortSignal | undefined;
		mock.method(globalThis, 'fetch', async (_input: unknown, init?: RequestInit) => {
			captured = init?.signal ?? undefined;
			return new Response(
				JSON.stringify({ id: 'chatcmpl-ns', usage: { prompt_tokens: 3, completion_tokens: 2 } }),
				{ status: 200, headers: { 'Content-Type': 'application/json' } }
			);
		});
		const controller = new AbortController();
		controller.abort();

		const result = await dispatchOpenAiRoute(
			openaiRoute(),
			{ messages: [] },
			controller.signal,
			null,
			undefined,
			{ headersTimeoutMs: 1000, cancelOnClientAbort: true }
		);
		assert.equal(captured, undefined);
		const usage = await result.usagePromise;
		assert.equal(usage.input_tokens, 3);
	});
});
