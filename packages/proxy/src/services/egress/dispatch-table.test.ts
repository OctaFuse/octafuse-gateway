import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { getAdapterByOptionKey } from '@octafuse/core/adapters/registry';
import { routeMatchesSurface } from '../model-router';
import { makeRoute } from '../../testing/route-fixture';
import {
	dispatchAudioSpeech,
	dispatchAudioTranscriptions,
	implementedConversionAdapterIds,
	registryConversionAdapterIds,
} from './dispatch-table';

describe('adapter dispatch table', () => {
	it('lists every conversion ID exactly once and has no orphan entries', () => {
		assert.deepEqual([...implementedConversionAdapterIds()].sort(), [...registryConversionAdapterIds()].sort());
	});

	it('maps OpenAI speech to the ElevenLabs voice endpoint and returns audio', async (t) => {
		const upstream = t.mock.method(globalThis, 'fetch', async () =>
			new Response('audio', { headers: { 'x-character-count': '5' } })
		);
		const result = await dispatchAudioSpeech(elevenLabsRoute('elevenlabs-tts', 'eleven_multilingual_v2'), {
			input: 'hello', voice: 'voice1', responseFormat: 'mp3', speed: 1, streamFormat: 'audio',
		});
		assert.equal(upstream.mock.callCount(), 1);
		const [url, init] = upstream.mock.calls[0]!.arguments;
		assert.equal(new URL(String(url)).pathname, '/v1/text-to-speech/voice1');
		assert.equal(JSON.parse(String(init?.body)).model_id, 'eleven_multilingual_v2');
		assert.equal(await result.response.text(), 'audio');
		assert.equal((await result.usagePromise).audio_characters, 5);
	});

	it('maps OpenAI transcriptions to the ElevenLabs file endpoint and returns text', async (t) => {
		const upstream = t.mock.method(globalThis, 'fetch', async () =>
			Response.json({ text: 'hello', audio_duration_secs: 4 })
		);
		const result = await dispatchAudioTranscriptions(elevenLabsRoute('elevenlabs-asr-file', 'scribe_v2'), {
			file: { filename: 'a.mp3', mimeType: 'audio/mpeg', bytes: new Uint8Array([1, 2, 3]) },
			clientResponseFormat: 'json',
		});
		assert.equal(upstream.mock.callCount(), 1);
		const [url, init] = upstream.mock.calls[0]!.arguments;
		assert.equal(new URL(String(url)).pathname, '/v1/speech-to-text');
		assert.ok(init?.body instanceof FormData);
		assert.equal(init.body.get('model_id'), 'scribe_v2');
		assert.deepEqual(await result.response.json(), { text: 'hello' });
		assert.equal(result.meta?.audioDurationSeconds, 4);
	});
});

function elevenLabsRoute(id: 'elevenlabs-tts' | 'elevenlabs-asr-file', providerModelName: string) {
	const adapter = getAdapterByOptionKey(id);
	assert.ok(adapter);
	const route = makeRoute('elevenlabs', {
		adapter: adapter.id,
		providerModelName,
		upstreamProtocol: adapter.upstream.protocol,
		upstreamOperation: adapter.upstream.operations[0],
		providerEndpoints: { elevenlabs: { base: 'https://elevenlabs.example/v1' } },
	});
	const operation = id === 'elevenlabs-tts' ? 'audio.speech' : 'audio.transcriptions';
	assert.ok(routeMatchesSurface(route, { protocol: 'openai', operation }));
	return route;
}
