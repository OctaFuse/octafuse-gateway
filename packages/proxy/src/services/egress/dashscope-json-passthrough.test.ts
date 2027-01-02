import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { RouteResult } from '../model-router';
import { countDashScopeImages, dispatchDashScopeJsonPassthrough } from './dashscope-json-passthrough';

function route(operation: string, providerModelName = 'upstream-model'): RouteResult {
	return {
		targetId: 'route-1',
		modelSurfaceId: 'surface-1',
		routePoolId: 'pool-1',
		providerId: 'dashscope',
		providerName: 'DashScope',
		providerModelName,
		upstreamProtocol: 'dashscope',
		upstreamOperation: operation,
		adapter: 'passthrough',
		providerEndpoints: { dashscope: { base: 'https://dashscope.example/api/v1' } },
		providerApiKey: 'sk-test',
		priceOverrideRaw: null,
		routeMeteredProfileJson: null,
		routeChargedProfileJson: null,
		customParams: null,
		routeGroup: 'default',
		routePriority: 0,
		routeWeight: 1,
		providerKeyId: null,
		providerKeyLabel: null,
		providerKeyFingerprint: null,
	};
}

describe('DashScope JSON passthrough', () => {
	it('forwards native image JSON and counts images without reshaping', async () => {
		let seenUrl = '';
		let seenBody = '';
		const upstream = {
			output: { choices: [{ message: { content: [{ image: 'https://oss.example/a.png' }] } }] },
			usage: { image_count: 1 },
		};
		const result = await dispatchDashScopeJsonPassthrough(
			route('images.generations.multimodal', 'qwen-image'),
			'images.generations.multimodal',
			{ model: 'gateway-image', input: { messages: [] } },
			undefined,
			null,
			undefined,
			{
				fetchImpl: async (url, init) => {
					seenUrl = String(url);
					seenBody = String(init?.body ?? '');
					return new Response(JSON.stringify(upstream), {
						status: 200,
						headers: { 'Content-Type': 'application/json' },
					});
				},
			},
		);
		assert.equal(seenUrl, 'https://dashscope.example/api/v1/services/aigc/multimodal-generation/generation');
		assert.equal(JSON.parse(seenBody).model, 'qwen-image');
		const returned = JSON.parse(await result.response.text()) as typeof upstream;
		assert.deepEqual(returned, upstream);
		assert.equal(result.meta?.imageCount, 1);
	});

	it('takes the image size tier and reference count for billing from upstream usage', async () => {
		const image = { image: 'https://oss.example/a.png' };
		const cases = [
			{
				name: 'Qwen usage wins over the request',
				refs: 1,
				output: [image],
				usage: { output_image_type: 'qima_output_2k', input_image_count: 3 },
				expected: { size: '2k', references: 3 },
			},
			{
				name: 'falls back to the request images',
				refs: 2,
				output: [image],
				usage: { image_count: 1, width: 2048, height: 2048 },
				expected: { size: null, references: 2 },
			},
			{
				name: 'no output image means no reference charge',
				refs: 2,
				output: [],
				usage: { input_image_count: 2 },
				expected: { size: null, references: 0 },
			},
		];
		for (const testCase of cases) {
			const content = [...Array.from({ length: testCase.refs }, () => image), { text: 'merge' }];
			const result = await dispatchDashScopeJsonPassthrough(
				route('images.generations.multimodal', 'qwen-image-3.5'),
				'images.generations.multimodal',
				{ input: { messages: [{ role: 'user', content }] } },
				undefined,
				null,
				undefined,
				{
					fetchImpl: async () =>
						new Response(
							JSON.stringify({
								output: { choices: [{ message: { content: testCase.output } }] },
								usage: testCase.usage,
							}),
							{ status: 200, headers: { 'Content-Type': 'application/json' } },
						),
				},
			);
			assert.equal(result.meta?.imageBillingSize, testCase.expected.size, testCase.name);
			assert.equal(result.meta?.imageReferenceCount, testCase.expected.references, testCase.name);
		}
	});

	it('enables SSE for speech stream and reads characters from events', async () => {
		const result = await dispatchDashScopeJsonPassthrough(
			route('audio.speech.stream', 'cosyvoice-v2'),
			'audio.speech.stream',
			{ model: 'gateway-tts', input: { text: 'hi' } },
			undefined,
			null,
			undefined,
			{
				fetchImpl: async (_url, init) => {
					const headers = new Headers(init?.headers);
					assert.equal(headers.get('X-DashScope-SSE'), 'enable');
					const stream = new ReadableStream({
						start(controller) {
							controller.enqueue(new TextEncoder().encode('data: {"usage":{"characters":12}}\n\n'));
							controller.close();
						},
					});
					return new Response(stream, {
						status: 200,
						headers: { 'Content-Type': 'text/event-stream' },
					});
				},
			},
		);
		assert.equal(await result.response.text(), 'data: {"usage":{"characters":12}}\n\n');
		assert.equal((await result.usagePromise).audio_characters, 12);
	});

	it('bills async task duration from transcription_url and returns the task JSON', async () => {
		const task = {
			output: {
				task_status: 'SUCCEEDED',
				results: [{ transcription_url: 'https://oss.example/result.json' }],
			},
		};
		const result = await dispatchDashScopeJsonPassthrough(
			route('audio.transcriptions.async', 'fun-asr'),
			'audio.transcriptions.async',
			null,
			undefined,
			null,
			undefined,
			{
				taskId: 'task-1',
				fetchImpl: async (url) => {
					if (String(url).includes('/tasks/task-1')) {
						return new Response(JSON.stringify(task), {
							status: 200,
							headers: { 'Content-Type': 'application/json' },
						});
					}
					return new Response(JSON.stringify({ usage: { seconds: 3.5 } }), {
						status: 200,
						headers: { 'Content-Type': 'application/json' },
					});
				},
			},
		);
		assert.deepEqual(JSON.parse(await result.response.text()), task);
		assert.equal(result.meta?.audioDurationSeconds, 3.5);
		assert.equal(result.meta?.audioDurationSource, 'upstream');
	});

	it('counts only content parts that contain an image', () => {
		assert.equal(
			countDashScopeImages({
				output: { choices: [{ message: { content: [{ text: 'no' }, { image: 'https://a' }, { image: '' }] } }] },
			}),
			1,
		);
	});

	it('applies IMAGE_TIMEOUT_MS to images, TTS_TIMEOUT_MS to speech, and ASR_TIMEOUT_MS to async transcription', async () => {
		const hangingFetch = (async (_url: string | URL | Request, init?: RequestInit) =>
			new Promise<Response>((_resolve, reject) => {
				const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
				if (init?.signal?.aborted) {
					onAbort();
					return;
				}
				init?.signal?.addEventListener('abort', onAbort, { once: true });
			})) as typeof fetch;

		const delayedOkFetch = (delayMs: number, body: unknown) =>
			(async (_url: string | URL | Request, init?: RequestInit) =>
				new Promise<Response>((resolve, reject) => {
					const onAbort = () => {
						clearTimeout(timer);
						reject(new DOMException('Aborted', 'AbortError'));
					};
					const timer = setTimeout(() => {
						init?.signal?.removeEventListener('abort', onAbort);
						resolve(
							new Response(JSON.stringify(body), {
								status: 200,
								headers: { 'Content-Type': 'application/json' },
							}),
						);
					}, delayMs);
					if (init?.signal?.aborted) {
						onAbort();
						return;
					}
					init?.signal?.addEventListener('abort', onAbort, { once: true });
				})) as typeof fetch;

		const keys = ['IMAGE_TIMEOUT_MS', 'TTS_TIMEOUT_MS', 'ASR_TIMEOUT_MS'] as const;
		const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]])) as Record<string, string | undefined>;
		try {
			process.env.IMAGE_TIMEOUT_MS = '15';
			process.env.TTS_TIMEOUT_MS = '5000';
			process.env.ASR_TIMEOUT_MS = '5000';
			const imgTimeout = await dispatchDashScopeJsonPassthrough(
				route('images.generations.multimodal', 'qwen-image'),
				'images.generations.multimodal',
				{ input: { messages: [] } },
				undefined,
				null,
				undefined,
				{ fetchImpl: hangingFetch },
			);
			assert.equal(imgTimeout.response.status, 504);
			assert.equal(imgTimeout.meta?.imageAbortReason, 'gateway_timeout');
			assert.match(await imgTimeout.response.text(), /15ms/);

			process.env.IMAGE_TIMEOUT_MS = '5000';
			process.env.TTS_TIMEOUT_MS = '15';
			const imgOkWhenTtsShort = await dispatchDashScopeJsonPassthrough(
				route('images.generations.multimodal', 'qwen-image'),
				'images.generations.multimodal',
				{ input: { messages: [] } },
				undefined,
				null,
				undefined,
				{ fetchImpl: delayedOkFetch(35, { output: { choices: [] } }) },
			);
			assert.equal(imgOkWhenTtsShort.response.status, 200);

			const ttsTimeout = await dispatchDashScopeJsonPassthrough(
				route('audio.speech', 'cosyvoice-v2'),
				'audio.speech',
				{ input: { text: 'hi' } },
				undefined,
				null,
				undefined,
				{ fetchImpl: hangingFetch },
			);
			assert.equal(ttsTimeout.response.status, 504);
			assert.equal(ttsTimeout.meta?.imageAbortReason, undefined);
			assert.match(await ttsTimeout.response.text(), /15ms/);

			process.env.TTS_TIMEOUT_MS = '5000';
			process.env.ASR_TIMEOUT_MS = '15';
			const asrTimeout = await dispatchDashScopeJsonPassthrough(
				route('audio.transcriptions.async', 'fun-asr'),
				'audio.transcriptions.async',
				{ input: { file_urls: ['https://example.com/a.mp3'] } },
				undefined,
				null,
				undefined,
				{ fetchImpl: hangingFetch },
			);
			assert.equal(asrTimeout.response.status, 504);
			assert.equal(asrTimeout.meta?.imageAbortReason, undefined);
			assert.match(await asrTimeout.response.text(), /15ms/);
		} finally {
			for (const k of keys) {
				if (saved[k] === undefined) delete process.env[k];
				else process.env[k] = saved[k];
			}
		}
	});
});
