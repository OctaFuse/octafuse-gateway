import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { RouteResult } from '../model-router';
import {
	buildDashScopeTtsBody,
	dispatchDashScopeMiniMaxTts,
	dispatchDashScopeQwenTts,
	dispatchDashScopeSpeechSynthesizer,
	dispatchOpenAiAudioSpeech,
	type NormalizedAudioSpeechRequest,
} from './audio-speech-driver';

function route(overrides: Partial<RouteResult> = {}): RouteResult {
	return {
		targetId: 'target-tts',
		modelSurfaceId: 'surface-tts',
		routePoolId: 'pool-tts',
		providerId: 'aliyun',
		providerName: 'Aliyun',
		providerModelName: 'cosyvoice-v3-flash',
		upstreamProtocol: 'dashscope',
		upstreamOperation: 'audio.speech',
		adapter: 'dashscope-tts-speech',
		providerEndpoints: { dashscope: { base: 'https://workspace.example/api/v1' } },
		providerApiKey: 'sk-test',
		priceOverrideRaw: null,
		routeMeteredProfileJson: null,
		routeChargedProfileJson: null,
		customParams: null,
		routeGroup: 'default',
		routePriority: 1,
		routeWeight: 1,
		...overrides,
	};
}

function request(overrides: Partial<NormalizedAudioSpeechRequest> = {}): NormalizedAudioSpeechRequest {
	return {
		input: '你好',
		voice: 'longxiaochun',
		responseFormat: 'mp3',
		speed: 1,
		streamFormat: 'audio',
		...overrides,
	};
}

function sse(...events: unknown[]): Response {
	return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), {
		status: 200,
		headers: { 'Content-Type': 'text/event-stream' },
	});
}

describe('DashScope TTS request mapping', () => {
	it('maps SpeechSynthesizer fields and keeps nested route defaults', () => {
		assert.deepEqual(
			buildDashScopeTtsBody(
				route({ customParams: { input: { sample_rate: 24000, volume: 60 } } }),
				request({ responseFormat: 'wav', speed: 1.2, instructions: '温柔一些' }),
				'speech'
			),
			{
				model: 'cosyvoice-v3-flash',
				input: {
					sample_rate: 24000,
					volume: 60,
					text: '你好',
					voice: 'longxiaochun',
					format: 'wav',
					rate: 1.2,
					instruction: '温柔一些',
				},
			}
		);
	});

	it('keeps the Qwen-Audio SpeechSynthesizer body independent of CosyVoice', () => {
		assert.deepEqual(
			buildDashScopeTtsBody(
				route({
					adapter: 'dashscope-tts-qwen-audio',
					providerModelName: 'qwen-audio-3.1-tts-flash',
				}),
				request({ responseFormat: 'mp3', voice: 'longanhuan_v3.1', speed: 1 }),
				'qwen-audio',
			),
			{
				model: 'qwen-audio-3.1-tts-flash',
				input: {
					text: '你好',
					voice: 'longanhuan_v3.1',
					format: 'mp3',
					rate: 1,
				},
			},
		);
	});

	it('merges extra voice settings without replacing the billed format', () => {
		const body = buildDashScopeTtsBody(
			route({ adapter: 'dashscope-tts-minimax', providerModelName: 'speech-02-hd' }),
			request({
				extraFields: {
					input: { voice_setting: { emotion: 'happy' }, audio_setting: { format: 'wav' } },
					language_boost: 'Chinese',
				},
			}),
			'minimax',
		);
		const input = body.input as Record<string, unknown>;
		const voiceSetting = input.voice_setting as Record<string, unknown>;
		const audioSetting = input.audio_setting as Record<string, unknown>;
		assert.equal(voiceSetting.emotion, 'happy');
		assert.equal(audioSetting.format, 'mp3');
		assert.equal(body.language_boost, 'Chinese');
	});

	it('uses distinct Qwen and MiniMax body shapes', () => {
		assert.deepEqual(
			buildDashScopeTtsBody(
				route({ providerModelName: 'qwen3-tts-flash' }),
				request({ responseFormat: 'wav', voice: { id: 'Cherry' }, instructions: 'cheerful' }),
				'qwen'
			),
			{
				model: 'qwen3-tts-flash',
				input: { text: '你好', voice: 'Cherry', instructions: 'cheerful' },
			}
		);
		assert.deepEqual(
			buildDashScopeTtsBody(
				route({ providerModelName: 'MiniMax/speech-2.8-hd' }),
				request({ responseFormat: 'flac', voice: 'male-qn-qingse', speed: 1.1 }),
				'minimax'
			),
			{
				model: 'MiniMax/speech-2.8-hd',
				input: {
					text: '你好',
					voice_setting: { voice_id: 'male-qn-qingse', speed: 1.1 },
					audio_setting: { format: 'flac' },
					stream_options: { exclude_aggregated_audio: true },
				},
			}
		);
	});
});

describe('DashScope TTS streaming conversion', () => {
	it('decodes SpeechSynthesizer Base64 chunks and captures characters', async () => {
		let upstreamBody: unknown;
		const result = await dispatchDashScopeSpeechSynthesizer(
			route(),
			request(),
			undefined,
			null,
			undefined,
			{
				fetchImpl: async (_input, init) => {
					upstreamBody = JSON.parse(String(init?.body));
					return sse(
						{
							request_id: 'req-tts',
							output: { finish_reason: 'null', audio: { data: 'AQI=' } },
							usage: { characters: 2 },
						},
						{
							request_id: 'req-tts',
							output: { finish_reason: 'stop', audio: { data: '' } },
							usage: { characters: 2 },
						}
					);
				},
			}
		);
		assert.equal(result.upstreamRequestId, 'req-tts');
		assert.deepEqual(new Uint8Array(await result.response.arrayBuffer()), new Uint8Array([1, 2]));
		assert.equal((await result.usagePromise).audio_characters, 2);
		assert.equal((upstreamBody as { model: string }).model, 'cosyvoice-v3-flash');
	});

	it('converts MiniMax hex chunks into OpenAI speech SSE events without tail duplication', async () => {
		const result = await dispatchDashScopeMiniMaxTts(
			route({
				providerModelName: 'MiniMax/speech-2.8-hd',
				upstreamOperation: 'audio.speech.multimodal',
				adapter: 'dashscope-tts-minimax',
			}),
			request({ streamFormat: 'sse' }),
			undefined,
			null,
			undefined,
			{
				fetchImpl: async () =>
					sse(
						{
							output: {
								base_resp: { status_code: 0, status_msg: 'success' },
								data: { audio: '0102', status: 1 },
							},
							usage: { characters: 2 },
						},
						{
							output: {
								base_resp: { status_code: 0, status_msg: 'success' },
								data: { audio: '', status: 2 },
							},
							usage: { characters: 2 },
						}
					),
			}
		);
		const text = await result.response.text();
		assert.match(text, /"type":"speech\.audio\.delta","audio":"AQI="/);
		assert.match(text, /"type":"speech\.audio\.done"/);
		assert.equal((await result.usagePromise).audio_characters, 2);
	});

	it('turns a first-frame Qwen application error into an HTTP failure before streaming', async () => {
		const result = await dispatchDashScopeQwenTts(
			route({
				providerModelName: 'qwen3-tts-flash',
				upstreamOperation: 'audio.speech.multimodal',
				adapter: 'dashscope-tts-qwen',
			}),
			request({ responseFormat: 'wav' }),
			undefined,
			null,
			undefined,
			{ fetchImpl: async () => sse({ code: 'InvalidParameter', message: 'bad voice' }) }
		);
		assert.equal(result.response.status, 502);
		assert.match(await result.response.text(), /bad voice/);
	});
});

describe('OpenAI speech passthrough', () => {
	it('preserves SSE bytes while extracting the done-event token usage', async () => {
		const upstream = [
			{ type: 'speech.audio.delta', audio: 'AQI=' },
			{ type: 'speech.audio.done', usage: { input_tokens: 3, output_tokens: 5, total_tokens: 8 } },
		];
		const result = await dispatchOpenAiAudioSpeech(
			route({
				upstreamProtocol: 'openai',
				upstreamOperation: 'audio.speech',
				adapter: 'passthrough',
				providerEndpoints: { openai: { base: 'https://openai.example/v1' } },
			}),
			request({ streamFormat: 'sse' }),
			undefined,
			null,
			undefined,
			{ fetchImpl: async () => sse(...upstream) }
		);
		assert.deepEqual(
			(await result.response.text()).trim().split('\n\n'),
			upstream.map((event) => `data: ${JSON.stringify(event)}`)
		);
		assert.deepEqual(await result.usagePromise, {
			input_tokens: 3,
			output_tokens: 5,
			cache_read_tokens: 0,
			cache_write_tokens: 0,
			reasoning_tokens: 0,
			total_tokens: 8,
			raw_usage: JSON.stringify(upstream[1]!.usage),
		});
	});
});

describe('TTS timeout and abort protection', () => {
	const hangingFetch: typeof fetch = ((_url: unknown, init?: RequestInit) =>
		new Promise<Response>((_resolve, reject) => {
			const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
			if (init?.signal?.aborted) {
				onAbort();
				return;
			}
			init?.signal?.addEventListener('abort', onAbort, { once: true });
		})) as typeof fetch;

	it('returns 504 when OpenAI or DashScope TTS times out waiting for response', async () => {
		const openAiTimeout = await dispatchOpenAiAudioSpeech(
			route({
				upstreamProtocol: 'openai',
				upstreamOperation: 'audio.speech',
				adapter: 'passthrough',
				providerEndpoints: { openai: { base: 'https://openai.example/v1' } },
			}),
			request(),
			undefined,
			null,
			undefined,
			{ fetchImpl: hangingFetch, timeoutMs: 10 }
		);
		assert.equal(openAiTimeout.response.status, 504);

		const dashScopeTimeout = await dispatchDashScopeSpeechSynthesizer(
			route(),
			request(),
			undefined,
			null,
			undefined,
			{ fetchImpl: hangingFetch, timeoutMs: 10 }
		);
		assert.equal(dashScopeTimeout.response.status, 504);
	});

	it('returns 499 when requestSignal aborts OpenAI or DashScope TTS', async () => {
		const controller = new AbortController();
		controller.abort();

		const openAiAborted = await dispatchOpenAiAudioSpeech(
			route({
				upstreamProtocol: 'openai',
				upstreamOperation: 'audio.speech',
				adapter: 'passthrough',
				providerEndpoints: { openai: { base: 'https://openai.example/v1' } },
			}),
			request(),
			controller.signal,
			null,
			undefined,
			{ fetchImpl: hangingFetch, timeoutMs: 5_000 }
		);
		assert.equal(openAiAborted.response.status, 499);

		const dashScopeAborted = await dispatchDashScopeSpeechSynthesizer(
			route(),
			request(),
			controller.signal,
			null,
			undefined,
			{ fetchImpl: hangingFetch, timeoutMs: 5_000 }
		);
		assert.equal(dashScopeAborted.response.status, 499);
	});

	it('does not abort ongoing audio stream after headers / first event arrive', async () => {
		const slowOpenAiFetch: typeof fetch = (async (_url, init) => {
			let aborted = false;
			init?.signal?.addEventListener('abort', () => {
				aborted = true;
			});
			const stream = new ReadableStream<Uint8Array>({
				async start(controller) {
					controller.enqueue(new Uint8Array([1, 2]));
					await new Promise((resolve) => setTimeout(resolve, 35));
					if (aborted) {
						controller.error(new Error('stream aborted unexpectedly'));
						return;
					}
					controller.enqueue(new Uint8Array([3, 4]));
					controller.close();
				},
			});
			return new Response(stream, { status: 200, headers: { 'Content-Type': 'audio/mpeg' } });
		}) as typeof fetch;

		const openAiRes = await dispatchOpenAiAudioSpeech(
			route({
				upstreamProtocol: 'openai',
				upstreamOperation: 'audio.speech',
				adapter: 'passthrough',
				providerEndpoints: { openai: { base: 'https://openai.example/v1' } },
			}),
			request(),
			undefined,
			null,
			undefined,
			{ fetchImpl: slowOpenAiFetch, timeoutMs: 15 }
		);
		assert.equal(openAiRes.response.status, 200);
		assert.deepEqual(new Uint8Array(await openAiRes.response.arrayBuffer()), new Uint8Array([1, 2, 3, 4]));

		const slowDashScopeFetch: typeof fetch = (async (_url, init) => {
			let aborted = false;
			init?.signal?.addEventListener('abort', () => {
				aborted = true;
			});
			const encoder = new TextEncoder();
			const stream = new ReadableStream<Uint8Array>({
				async start(controller) {
					controller.enqueue(
						encoder.encode(`data: ${JSON.stringify({ output: { audio: { data: 'AQI=' } } })}\n\n`)
					);
					await new Promise((resolve) => setTimeout(resolve, 35));
					if (aborted) {
						controller.error(new Error('dashscope stream aborted unexpectedly'));
						return;
					}
					controller.enqueue(
						encoder.encode(
							`data: ${JSON.stringify({ output: { finish_reason: 'stop' }, usage: { characters: 2 } })}\n\n`
						)
					);
					controller.close();
				},
			});
			return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
		}) as typeof fetch;

		const dashRes = await dispatchDashScopeSpeechSynthesizer(
			route(),
			request(),
			undefined,
			null,
			undefined,
			{ fetchImpl: slowDashScopeFetch, timeoutMs: 15 }
		);
		assert.equal(dashRes.response.status, 200);
		assert.deepEqual(new Uint8Array(await dashRes.response.arrayBuffer()), new Uint8Array([1, 2]));
		assert.equal((await dashRes.usagePromise).audio_characters, 2);
	});

	it('forwards mid-stream requestSignal abort to upstream fetch in OpenAI and DashScope TTS', async () => {
		let openAiUpstreamAborted = false;
		const openAiClient = new AbortController();
		let openAiSentFirst = false;
		const openAiRes = await dispatchOpenAiAudioSpeech(
			route({
				upstreamProtocol: 'openai',
				upstreamOperation: 'audio.speech',
				adapter: 'passthrough',
				providerEndpoints: { openai: { base: 'https://openai.example/v1' } },
			}),
			request(),
			openAiClient.signal,
			null,
			undefined,
			{
				timeoutMs: 5_000,
				fetchImpl: (async (_url, init) => {
					init?.signal?.addEventListener('abort', () => {
						openAiUpstreamAborted = true;
					});
					const stream = new ReadableStream<Uint8Array>({
						pull(controller) {
							if (!openAiSentFirst) {
								openAiSentFirst = true;
								controller.enqueue(new Uint8Array([1]));
								return;
							}
							return new Promise((resolve) => {
								const onAbort = () => {
									controller.error(new DOMException('Aborted', 'AbortError'));
									resolve();
								};
								if (init?.signal?.aborted) {
									onAbort();
									return;
								}
								init?.signal?.addEventListener('abort', onAbort, { once: true });
							});
						},
					});
					return new Response(stream, { status: 200, headers: { 'Content-Type': 'audio/mpeg' } });
				}) as typeof fetch,
			}
		);
		assert.equal(openAiRes.response.status, 200);
		assert.equal(openAiUpstreamAborted, false);
		const openAiReader = openAiRes.response.body!.getReader();
		const firstOpenAiChunk = await openAiReader.read();
		assert.deepEqual(firstOpenAiChunk.value, new Uint8Array([1]));
		openAiClient.abort();
		assert.equal(openAiUpstreamAborted, true);
		await assert.rejects(() => openAiReader.read(), /Aborted/);
		const openAiUsage = await openAiRes.usagePromise;
		assert.match(openAiUsage.stream_error ?? '', /Aborted/);

		let dashUpstreamAborted = false;
		const dashClient = new AbortController();
		const encoder = new TextEncoder();
		let dashSentFirst = false;
		const dashRes = await dispatchDashScopeSpeechSynthesizer(
			route(),
			request(),
			dashClient.signal,
			null,
			undefined,
			{
				timeoutMs: 5_000,
				fetchImpl: (async (_url, init) => {
					init?.signal?.addEventListener('abort', () => {
						dashUpstreamAborted = true;
					});
					const stream = new ReadableStream<Uint8Array>({
						pull(controller) {
							if (!dashSentFirst) {
								dashSentFirst = true;
								controller.enqueue(
									encoder.encode(`data: ${JSON.stringify({ output: { audio: { data: 'AQI=' } } })}\n\n`)
								);
								return;
							}
							return new Promise((resolve) => {
								const onAbort = () => {
									controller.error(new DOMException('Aborted', 'AbortError'));
									resolve();
								};
								if (init?.signal?.aborted) {
									onAbort();
									return;
								}
								init?.signal?.addEventListener('abort', onAbort, { once: true });
							});
						},
					});
					return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
				}) as typeof fetch,
			}
		);
		assert.equal(dashRes.response.status, 200);
		assert.equal(dashUpstreamAborted, false);
		const dashReader = dashRes.response.body!.getReader();
		const firstDashChunk = await dashReader.read();
		assert.deepEqual(firstDashChunk.value, new Uint8Array([1, 2]));
		dashClient.abort();
		assert.equal(dashUpstreamAborted, true);
		await assert.rejects(() => dashReader.read(), /Aborted/);
		const dashUsage = await dashRes.usagePromise;
		assert.match(dashUsage.stream_error ?? '', /Aborted/);
	});
});
