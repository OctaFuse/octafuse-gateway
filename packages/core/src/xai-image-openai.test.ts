import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	XaiImageOpenAiClientError,
	buildXaiImageEditBodyFromOpenAi,
	buildXaiImageGenerationBodyFromOpenAi,
	mapOpenAiSizeToXai,
} from './xai-image-openai';

describe('xAI Grok Imagine OpenAI dialect mapping', () => {
	it('maps OpenAI size strings into xAI aspect_ratio and resolution', () => {
		assert.deepEqual(mapOpenAiSizeToXai(undefined), {});
		assert.deepEqual(mapOpenAiSizeToXai('auto'), {});
		assert.deepEqual(mapOpenAiSizeToXai('1k'), { resolution: '1k' });
		assert.deepEqual(mapOpenAiSizeToXai('2K'), { resolution: '2k' });
		assert.deepEqual(mapOpenAiSizeToXai('16:9'), { aspect_ratio: '16:9' });
		assert.deepEqual(mapOpenAiSizeToXai('1024x1024'), { aspect_ratio: '1:1', resolution: '1k' });
		assert.deepEqual(mapOpenAiSizeToXai('1792x1024'), { aspect_ratio: '16:9', resolution: '1k' });
		assert.deepEqual(mapOpenAiSizeToXai('2048x1152'), { aspect_ratio: '16:9', resolution: '2k' });
		assert.deepEqual(mapOpenAiSizeToXai('1024x1536'), { aspect_ratio: '2:3', resolution: '1k' });
	});

	it('throws 400 client error for invalid size', () => {
		assert.throws(() => mapOpenAiSizeToXai('giant'), XaiImageOpenAiClientError);
	});

	it('builds generations body and strips unsupported OpenAI fields', () => {
		const built = buildXaiImageGenerationBodyFromOpenAi('grok-imagine-image-2.0', {
			model: 'grok-imagine-image-2.0',
			prompt: '  a futuristic harbor  ',
			n: 2,
			size: '2048x1152',
			quality: 'medium',
			background: 'transparent',
			style: 'vivid',
			output_format: 'png',
			output_compression: 80,
			moderation: 'auto',
			response_format: 'b64_json',
			user: 'user-1',
			extra_body: { seed: 42 },
		});
		assert.deepEqual(built, {
			model: 'grok-imagine-image-2.0',
			prompt: 'a futuristic harbor',
			n: 2,
			quality: 'medium',
			response_format: 'b64_json',
			user: 'user-1',
			aspect_ratio: '16:9',
			resolution: '2k',
		});
	});

	it('converts single and multiple multipart uploads into xAI JSON image/images refs', () => {
		const bytesA = new Uint8Array([1, 2, 3]);
		const bytesB = new Uint8Array([4, 5, 6]);
		const single = buildXaiImageEditBodyFromOpenAi('grok-imagine-image', {
			prompt: 'make it monochrome',
			size: '1024x1024',
			images: [{ mimeType: 'image/png', bytes: bytesA }],
		});
		assert.deepEqual(single, {
			model: 'grok-imagine-image',
			prompt: 'make it monochrome',
			aspect_ratio: '1:1',
			resolution: '1k',
			image: { url: 'data:image/png;base64,AQID', type: 'image_url' },
		});

		const multi = buildXaiImageEditBodyFromOpenAi('grok-imagine-image', {
			prompt: 'blend both photos',
			n: 2,
			images: [
				{ mimeType: 'image/png', bytes: bytesA },
				{ mimeType: 'image/jpeg', bytes: bytesB },
			],
		});
		assert.deepEqual(multi, {
			model: 'grok-imagine-image',
			prompt: 'blend both photos',
			n: 2,
			images: [
				{ url: 'data:image/png;base64,AQID', type: 'image_url' },
				{ url: 'data:image/jpeg;base64,BAUG', type: 'image_url' },
			],
		});
	});

	it('normalizes JSON edits and requires prompt and image', () => {
		const jsonEdit = buildXaiImageEditBodyFromOpenAi('grok-imagine-image-2.0', {
			jsonBody: {
				prompt: 'turn sky golden',
				size: '1792x1024',
				background: 'opaque',
				mask: 'ignored',
				image: 'https://example.com/a.png',
			},
		});
		assert.deepEqual(jsonEdit, {
			model: 'grok-imagine-image-2.0',
			prompt: 'turn sky golden',
			aspect_ratio: '16:9',
			resolution: '1k',
			image: { url: 'https://example.com/a.png', type: 'image_url' },
		});

		assert.throws(
			() => buildXaiImageEditBodyFromOpenAi('grok-imagine-image', { jsonBody: { prompt: 'x' } }),
			XaiImageOpenAiClientError,
		);
		assert.throws(
			() => buildXaiImageEditBodyFromOpenAi('grok-imagine-image', { prompt: '', images: [] }),
			XaiImageOpenAiClientError,
		);
	});
});
