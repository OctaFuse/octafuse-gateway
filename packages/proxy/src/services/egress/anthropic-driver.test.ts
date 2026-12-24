import assert from 'node:assert/strict';
import { afterEach, describe, it, mock } from 'node:test';
import type { RouteResult } from '../model-router';
import {
	dispatchAnthropicRoute,
	hasAnthropicContentDelta,
	hasAnthropicReasoningDelta,
	usageFromAnthropic,
} from './anthropic-driver';

function anthropicRoute(overrides: Partial<RouteResult> = {}): RouteResult {
	return {
		targetId: 't1',
		modelSurfaceId: 's1',
		routePoolId: 'p1',
		providerId: 'prov1',
		providerName: 'Anthropic',
		providerModelName: 'claude-sonnet-4-5',
		upstreamProtocol: 'anthropic',
		upstreamOperation: 'messages',
		adapter: 'passthrough',
		providerEndpoints: {
			anthropic: { base: 'https://api.anthropic.com' },
		},
		providerApiKey: 'sk-ant-test',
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

it('merges compact and multiline usage across chunks and an unterminated final line', async (t) => {
	const parts = [
		'event: message_start\r\ndata:{"type":"message_start",\r',
		'\n: ping\r\nda', 'ta: "message":{"usage":{"input_tokens":62,"output_tokens":1}}}\r\n\r\n',
		'data:{"type":"message_delta","usage":{"output_tokens":15}}',
	];
	t.mock.method(globalThis, 'fetch', async () => new Response(
		new ReadableStream({ start(c) {
			for (const part of parts) c.enqueue(new TextEncoder().encode(part));
			c.close();
		} }), { headers: { 'Content-Type': 'text/event-stream' } },
	));
	const result = await dispatchAnthropicRoute(anthropicRoute(), { stream: true });
	assert.equal(await result.response.text(), parts.join(''));
	const usage = await result.usagePromise;
	assert.deepEqual([usage.input_tokens, usage.output_tokens], [62, 15]);
	assert.equal(usage.stream_error, undefined);
});

describe('usageFromAnthropic', () => {
	it('adds cache buckets onto net input_tokens', () => {
		const usage = usageFromAnthropic({
			input_tokens: 10,
			output_tokens: 4,
			cache_read_input_tokens: 6,
			cache_creation_input_tokens: 2,
		});
		assert.equal(usage.input_tokens, 18);
		assert.equal(usage.output_tokens, 4);
		assert.equal(usage.cache_read_tokens, 6);
		assert.equal(usage.cache_write_tokens, 2);
		assert.equal(usage.reasoning_tokens, 0);
		assert.equal(usage.total_tokens, 22);
	});
});

describe('hasAnthropic*Delta', () => {
	it('detects thinking and text deltas', () => {
		assert.equal(
			hasAnthropicReasoningDelta({
				type: 'content_block_delta',
				delta: { type: 'thinking_delta', thinking: 'hmm' },
			}),
			true
		);
		assert.equal(
			hasAnthropicReasoningDelta({
				type: 'content_block_delta',
				delta: { type: 'text_delta', thinking: 'hmm' },
			}),
			false
		);
		assert.equal(
			hasAnthropicContentDelta({
				type: 'content_block_delta',
				delta: { type: 'text_delta', text: 'hi' },
			}),
			true
		);
		assert.equal(
			hasAnthropicContentDelta({
				type: 'message_delta',
				delta: { partial_json: '{"a":1}' },
			}),
			true
		);
		assert.equal(hasAnthropicContentDelta({ type: 'message_start' }), false);
	});
});

describe('dispatchAnthropicRoute', () => {
	afterEach(() => {
		mock.reset();
	});

	it('parses non-stream JSON usage and message id', async () => {
		const body = JSON.stringify({
			id: 'msg_abc',
			usage: { input_tokens: 7, output_tokens: 3, cache_read_input_tokens: 2 },
		});
		mock.method(globalThis, 'fetch', async () =>
			new Response(body, {
				status: 200,
				headers: {
					'Content-Type': 'application/json',
					'request-id': 'req-ant-1',
				},
			})
		);

		const result = await dispatchAnthropicRoute(anthropicRoute(), { messages: [] });
		assert.equal(result.upstreamRequestId, 'req-ant-1');
		const usage = await result.usagePromise;
		assert.equal(usage.input_tokens, 9);
		assert.equal(usage.output_tokens, 3);
		assert.equal(usage.cache_read_tokens, 2);
		assert.equal(usage.upstreamMessageId, 'msg_abc');
	});

	it('parses SSE usage across chunk boundaries', async () => {
		const encoder = new TextEncoder();
		const start = `data: ${JSON.stringify({
			type: 'message_start',
			message: { id: 'msg_stream', usage: { input_tokens: 5, cache_read_input_tokens: 4, output_tokens: 1 } },
		})}\n`;
		const delta = `data: ${JSON.stringify({
			type: 'content_block_delta',
			delta: { type: 'text_delta', text: 'hi' },
		})}\n`;
		const usageLine = `data: ${JSON.stringify({
			type: 'message_delta',
			usage: { input_tokens: 5, output_tokens: 2, cache_read_input_tokens: 0, cache_creation_input_tokens: 1 },
		})}\n`;
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				const first = encoder.encode(start + delta);
				controller.enqueue(first.slice(0, 18));
				controller.enqueue(first.slice(18));
				controller.enqueue(encoder.encode(usageLine));
				controller.close();
			},
		});
		mock.method(globalThis, 'fetch', async () =>
			new Response(stream, {
				status: 200,
				headers: { 'Content-Type': 'text/event-stream' },
			})
		);

		const result = await dispatchAnthropicRoute(anthropicRoute(), { stream: true });
		const forwarded = await result.response.text();
		assert.match(forwarded, /msg_stream/);
		const usage = await result.usagePromise;
		assert.equal(usage.upstreamMessageId, 'msg_stream');
		assert.equal(usage.input_tokens, 6);
		assert.equal(usage.cache_read_tokens, 0);
		assert.equal(usage.output_tokens, 2);
		assert.equal(usage.cache_write_tokens, 1);
	});

	it('keeps start and cache usage when later events report only cumulative output', async () => {
		const initial = { input_tokens: 10, cache_read_input_tokens: 6, cache_creation_input_tokens: 2, output_tokens: 1 };
		const events = [
			{ type: 'message_start', message: { id: 'msg_split', usage: initial } },
			{ type: 'message_delta', usage: { output_tokens: 3 } },
			{ type: 'message_delta', usage: { input_tokens: null, cache_read_input_tokens: -1, output_tokens: 7 } },
			{ type: 'message_stop' },
		];
		const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('');
		mock.method(globalThis, 'fetch', async () => new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }));

		const result = await dispatchAnthropicRoute(anthropicRoute(), { stream: true });
		assert.equal(await result.response.text(), body);
		const usage = await result.usagePromise;
		assert.equal(usage.input_tokens, 18);
		assert.equal(usage.cache_read_tokens, 6);
		assert.equal(usage.cache_write_tokens, 2);
		assert.equal(usage.output_tokens, 7);
		assert.equal(usage.total_tokens, 25);
		assert.deepEqual(JSON.parse(usage.raw_usage!), { ...initial, output_tokens: 7 });
		assert.equal(usage.stream_error, undefined);
	});

	it('keeps a start-only EOF incomplete even when the first event includes usage', async () => {
		const body = 'data: {"type":"message_start","message":{"usage":{"input_tokens":62,"output_tokens":1}}}';
		mock.method(globalThis, 'fetch', async () => new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }));
		const result = await dispatchAnthropicRoute(anthropicRoute(), { stream: true });
		await result.response.text();
		const usage = await result.usagePromise;
		assert.equal(usage.input_tokens, 62);
		assert.equal(usage.output_tokens, 1);
		assert.equal(usage.stream_error, 'Stream ended before final usage available');
	});

	for (const cancelOnClientAbort of [false, true]) {
		it(`keeps start usage at the drain deadline after the first event (cancelOnClientAbort=${cancelOnClientAbort})`, async () => {
			const client = new AbortController();
			let stopped = false;
			const stream = new ReadableStream<Uint8Array>({
				start(controller) {
					controller.enqueue(new TextEncoder().encode(
						'data: {"type":"message_start","message":{"usage":{"input_tokens":62,"output_tokens":1}}}\n\n'
					));
				},
				cancel() { stopped = true; },
			});
			mock.method(globalThis, 'fetch', async () => new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } }));
			const result = await dispatchAnthropicRoute(anthropicRoute(), { stream: true }, client.signal, null, undefined,
				{ firstEventTimeoutMs: 1000, drainTimeoutMs: 10, cancelOnClientAbort });
			const reader = result.response.body!.getReader();
			assert.equal((await reader.read()).done, false);
			client.abort();
			const usage = await result.usagePromise;
			assert.equal(stopped, true);
			assert.equal(usage.cancelled, true);
			assert.equal(usage.input_tokens, 62);
			assert.equal(usage.output_tokens, 1);
			assert.equal(usage.stream_error, undefined);
			await reader.cancel();
		});
	}

	it('returns empty usage on upstream error', async () => {
		mock.method(globalThis, 'fetch', async () =>
			new Response('overloaded', {
				status: 529,
				headers: { 'request-id': 'req-err' },
			})
		);
		const result = await dispatchAnthropicRoute(anthropicRoute(), { messages: [] });
		assert.equal(result.response.status, 529);
		assert.equal(result.upstreamRequestId, 'req-err');
		const usage = await result.usagePromise;
		assert.equal(usage.input_tokens, 0);
		assert.equal(usage.raw_usage, null);
	});

	it('returns 524 when the first SSE event exceeds firstEventTimeoutMs', async () => {
		const hung = new ReadableStream<Uint8Array>({
			start() {},
			cancel() {},
		});
		mock.method(globalThis, 'fetch', async () =>
			new Response(hung, {
				status: 200,
				headers: { 'Content-Type': 'text/event-stream' },
			})
		);
		const result = await dispatchAnthropicRoute(
			anthropicRoute(),
			{ stream: true },
			undefined,
			null,
			undefined,
			{ firstEventTimeoutMs: 20 }
		);
		assert.equal(result.response.status, 524);
		const usage = await result.usagePromise;
		assert.equal(usage.input_tokens, 0);
	});

	it('writes an SSE error event when the upstream stream goes idle', async () => {
		const encoder = new TextEncoder();
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(
					encoder.encode(
						`data: ${JSON.stringify({ type: 'message_start', message: { id: 'msg_idle' } })}\n\n`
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
		const result = await dispatchAnthropicRoute(
			anthropicRoute(),
			{ stream: true, messages: [] },
			undefined,
			null,
			undefined,
			{ idleTimeoutMs: 40 }
		);
		const [usage, text] = await Promise.all([result.usagePromise, result.response.text()]);
		assert.equal(usage.stream_error, 'Stream idle timeout');
		assert.ok(
			text.endsWith(
				`\nevent: error\ndata: ${JSON.stringify({
					type: 'error',
					error: { type: 'api_error', message: 'Stream idle timeout' },
				})}\n\n`
			),
			text
		);
	});

	it('emits anthropic error frame and records stream_error when upstream stream errors mid-flight', async () => {
		const encoder = new TextEncoder();
		let pulled = 0;
		const stream = new ReadableStream<Uint8Array>({
			pull(controller) {
				pulled += 1;
				if (pulled === 1) {
					controller.enqueue(
						encoder.encode(
							`data: ${JSON.stringify({ type: 'message_start', message: { id: 'msg_err', usage: { input_tokens: 62, output_tokens: 1 } } })}\n\n`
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
		const result = await dispatchAnthropicRoute(anthropicRoute(), { stream: true, messages: [] });
		const [usage, text] = await Promise.all([result.usagePromise, result.response.text()]);
		assert.match(usage.stream_error ?? '', /upstream reset/);
		assert.equal(usage.input_tokens, 62);
		assert.equal(usage.output_tokens, 1);
		assert.ok(
			text.endsWith(
				`\nevent: error\ndata: ${JSON.stringify({
					type: 'error',
					error: { type: 'api_error', message: 'upstream reset' },
				})}\n\n`
			),
			text
		);
	});
});
