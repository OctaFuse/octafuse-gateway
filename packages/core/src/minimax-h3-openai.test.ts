import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	MiniMaxH3OpenAiClientError,
	buildMiniMaxH3ImageEditFieldsFromOpenAi,
	buildMiniMaxH3ImageGenerationBodyFromOpenAi,
	stripMiniMaxH3ConflictingSize,
} from './minimax-h3-openai';

describe('MiniMax H3 OpenAI dialect mapping', () => {
	it('maps 1K/2K/4K size tiers to area and strips unsupported fields', () => {
		const built = buildMiniMaxH3ImageGenerationBodyFromOpenAi('MiniMax-H3-Image', {
			prompt: 'a crystal pavilion',
			n: 2,
			size: '2k',
			quality: 'high',
			background: 'transparent',
			style: 'vivid',
			moderation: 'low',
			output_compression: 90,
			output_format: 'jpeg',
			response_format: 'url',
			user: 'user-9',
			image: 'https://example.com/ignored.png',
		});
		assert.deepEqual(built, {
			model: 'MiniMax-H3-Image',
			prompt: 'a crystal pavilion',
			n: 2,
			output_format: 'jpeg',
			output_compression: 90,
			response_format: 'url',
			user: 'user-9',
			area: '2K',
		});
	});

	it('drops OpenAI size when extras already set area or aspect_ratio', () => {
		const withAspectRatio = buildMiniMaxH3ImageGenerationBodyFromOpenAi(
			'MiniMax-H3-Image-Highspeed',
			{ prompt: 'landscape', size: '1024x1024' },
			{ aspect_ratio: '16:9' },
		);
		assert.equal(withAspectRatio.size, undefined);
		assert.equal(withAspectRatio.area, undefined);

		const merged = stripMiniMaxH3ConflictingSize({
			model: 'MiniMax-H3-Image',
			prompt: 'portrait',
			size: '1024x1024',
			area: '1K',
		});
		assert.equal(merged.size, undefined);
		assert.equal(merged.area, '1K');
	});

	it('supports multipart and JSON edit sanitization without forwarding unsupported fields', () => {
		const multipart = buildMiniMaxH3ImageEditFieldsFromOpenAi('MiniMax-H3-Image', {
			prompt: 'relight scene',
			n: '1',
			size: '1536x1024',
			output_format: 'webp',
			output_compression: '80',
			response_format: 'b64_json',
			user: 'u-1',
		});
		assert.deepEqual(multipart, {
			model: 'MiniMax-H3-Image',
			prompt: 'relight scene',
			n: 1,
			size: '1536x1024',
			output_format: 'webp',
			output_compression: 80,
			response_format: 'b64_json',
			user: 'u-1',
		});

		assert.throws(
			() =>
				buildMiniMaxH3ImageGenerationBodyFromOpenAi('MiniMax-H3-Image', {
					prompt: 'test',
					output_compression: 101,
				}),
			MiniMaxH3OpenAiClientError,
		);

		const jsonEdit = buildMiniMaxH3ImageEditFieldsFromOpenAi(
			'MiniMax-H3-Image',
			{
				jsonBody: {
					prompt: 'relight scene',
					size: '1024x1024',
					quality: 'high',
					background: 'transparent',
					mask: 'ignored',
					images: ['https://example.com/ref.png'],
				},
			},
			{ area: '2K' },
		);
		assert.deepEqual(jsonEdit, {
			model: 'MiniMax-H3-Image',
			prompt: 'relight scene',
			images: ['https://example.com/ref.png'],
		});

		assert.throws(
			() => buildMiniMaxH3ImageGenerationBodyFromOpenAi('MiniMax-H3-Image', { prompt: ' ' }),
			MiniMaxH3OpenAiClientError,
		);
	});
});
