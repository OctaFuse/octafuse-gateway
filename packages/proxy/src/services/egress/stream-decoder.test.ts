import assert from 'node:assert/strict';
import { it } from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import type { RouteResult } from '../model-router';
import { dispatchAnthropicRoute } from './anthropic-driver';
import { dispatchGeminiRoute } from './gemini-driver';
import { dispatchOpenAiRoute } from './openai-driver';
import { dispatchOpenAiResponsesRoute } from './openai-responses-driver';

type Counts = { input_tokens: number; output_tokens: number };
const cases = [
	{
		protocol: 'anthropic', operation: 'messages', dispatch: dispatchAnthropicRoute,
		delta: { type: 'content_block_delta', delta: { type: 'text_delta', text: '你好' } },
		final: (usage: Counts) => ({ type: 'message_delta', usage }),
	},
	{
		protocol: 'openai', operation: 'chat', dispatch: dispatchOpenAiRoute,
		delta: { choices: [{ delta: { content: '你好' } }] },
		final: ({ input_tokens, output_tokens }: Counts) => ({
			choices: [], usage: { prompt_tokens: input_tokens, completion_tokens: output_tokens, total_tokens: input_tokens + output_tokens },
		}),
	},
	{
		protocol: 'openai', operation: 'responses', dispatch: dispatchOpenAiResponsesRoute,
		delta: { type: 'response.output_text.delta', delta: '你好' },
		final: (usage: Counts) => ({ type: 'response.completed', response: { usage } }),
	},
	{
		protocol: 'gemini', operation: 'streamGenerateContent',
		dispatch: (route: RouteResult) => dispatchGeminiRoute(route, {}, 'streamGenerateContent', '?alt=sse'),
		delta: { candidates: [{ content: { parts: [{ text: '你好' }] } }] },
		final: ({ input_tokens, output_tokens }: Counts) => ({
			usageMetadata: { promptTokenCount: input_tokens, candidatesTokenCount: output_tokens, totalTokenCount: input_tokens + output_tokens },
		}),
	},
] as const;

for (const { protocol, operation, dispatch, delta, final } of cases) {
	it(operation + ' isolates UTF-8 decoding when two streams interleave', async (t) => {
		const route: RouteResult = {
			targetId: 'target', modelSurfaceId: 'surface', routePoolId: 'pool',
			providerId: 'provider', providerName: 'test', providerModelName: 'model',
			upstreamProtocol: protocol, upstreamOperation: operation, adapter: 'passthrough',
			providerEndpoints: { [protocol]: { base: protocol === 'gemini' ? 'https://example.test/v1beta/models' : 'https://example.test' } },
			providerApiKey: 'test', priceOverrideRaw: null, routeMeteredProfileJson: null,
			routeChargedProfileJson: null, customParams: null, routeGroup: 'default', routePriority: 0, routeWeight: 1,
		};
		const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
		t.mock.method(globalThis, 'fetch', async () => new Response(
			new ReadableStream<Uint8Array>({ start(c) { streams.push(c); } }),
			{ headers: { 'Content-Type': 'text/event-stream' } },
		));
		const a = await dispatch(route, { stream: true });
		const b = await dispatch(route, { stream: true });
		const textA = a.response.text();
		const textB = b.response.text();
		const bytes = Buffer.from('data: ' + JSON.stringify(delta) + '\n\n');
		const countsA = { input_tokens: 34, output_tokens: 86 };
		const countsB = { input_tokens: 48, output_tokens: 44 };
		const usage = (counts: Counts) => Buffer.from('data: ' + JSON.stringify(final(counts)) + '\n\n');
		// 在 A 的半个字符与剩余字节之间，让 B 处理以 data: 开头的用量行。
		const cut = bytes.indexOf('你') + 1;
		streams[0].enqueue(bytes.subarray(0, cut));
		await nextTurn();
		streams[1].enqueue(usage(countsB));
		await nextTurn();
		streams[0].enqueue(bytes.subarray(cut));
		streams[0].enqueue(usage(countsA));
		for (const stream of streams) stream.close();

		const [bodyA, bodyB, usageA, usageB] = await Promise.all([textA, textB, a.usagePromise, b.usagePromise]);
		assert.match(bodyA, /你好/);
		assert.doesNotMatch(bodyB, /\uFFFD/);
		for (const [result, expected] of [[usageA, countsA], [usageB, countsB]] as const) {
			assert.equal(result.input_tokens, expected.input_tokens);
			assert.equal(result.output_tokens, expected.output_tokens);
			assert.equal(result.stream_error, undefined);
		}
	});
}
