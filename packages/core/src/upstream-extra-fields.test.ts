import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	AUDIO_SPEECH_KNOWN_KEYS,
	IMAGE_EDIT_KNOWN_KEYS,
	IMAGE_GENERATION_KNOWN_KEYS,
	UPSTREAM_EXTRA_FIELDS_MAX_BYTES,
	UpstreamExtraFieldsError,
	applyUpstreamExtraFields,
	pickExtraFields,
	pickFormExtraFields,
	protectedUpstreamPathsForRoute,
} from './upstream-extra-fields';

describe('pickExtraFields', () => {
	it('drops OpenAI image fields the gateway already maps', () => {
		assert.deepEqual(
			pickExtraFields(
				{
					model: 'wan',
					prompt: 'a cat',
					n: 2,
					user: 'sdk',
					parameters: { negative_prompt: 'blurry', seed: 42 },
				},
				IMAGE_GENERATION_KNOWN_KEYS,
			),
			{ parameters: { negative_prompt: 'blurry', seed: 42 } },
		);
	});

	it('rejects payloads over the size cap', () => {
		assert.throws(
			() => pickExtraFields({ blob: 'x'.repeat(UPSTREAM_EXTRA_FIELDS_MAX_BYTES) }, AUDIO_SPEECH_KNOWN_KEYS),
			UpstreamExtraFieldsError,
		);
	});

	it('unpacks nested extra_body objects, lets top-level extra fields override, and skips reserved keys', () => {
		assert.deepEqual(
			pickExtraFields(
				{
					model: 'gemini-nano-banana-3',
					prompt: 'a cat',
					n: 1,
					extra_body: {
						model: 'override-ignored',
						prompt: 'override-ignored',
						n: 9,
						stream: true,
						image: 'ignored',
						extra_body: { nested: true },
						generationConfig: {
							imageConfig: { aspectRatio: '1:8', imageSize: '8K' },
							thinkingConfig: { thinkingBudget: 512 },
						},
						aspect_ratio: '16:9',
					},
					generationConfig: {
						imageConfig: { imageSize: '4K' },
					},
				},
				IMAGE_GENERATION_KNOWN_KEYS,
			),
			{
				generationConfig: {
					imageConfig: { aspectRatio: '1:8', imageSize: '4K' },
					thinkingConfig: { thinkingBudget: 512 },
				},
				aspect_ratio: '16:9',
			},
		);
	});

	it('rejects non-object extra_body or oversized unpacked extra_body', () => {
		assert.throws(
			() => pickExtraFields({ model: 'm', prompt: 'p', extra_body: 'invalid' }, IMAGE_GENERATION_KNOWN_KEYS),
			UpstreamExtraFieldsError,
		);
		assert.throws(
			() =>
				pickExtraFields(
					{ model: 'm', prompt: 'p', extra_body: { blob: 'x'.repeat(UPSTREAM_EXTRA_FIELDS_MAX_BYTES) } },
					IMAGE_GENERATION_KNOWN_KEYS,
				),
			UpstreamExtraFieldsError,
		);
	});
});

describe('pickFormExtraFields', () => {
	it('unpacks extra_body JSON from multipart forms and lets top-level fields win', () => {
		assert.deepEqual(
			pickFormExtraFields(
				{
					model: 'minimax-h3-image',
					prompt: 'edit',
					extra_body: JSON.stringify({
						model: 'ignored',
						mask: 'ignored',
						area: '2K',
						aspect_ratio: '16:9',
					}),
					area: '4K',
				},
				IMAGE_EDIT_KNOWN_KEYS,
			),
			{
				area: '4K',
				aspect_ratio: '16:9',
			},
		);
		assert.throws(
			() => pickFormExtraFields({ model: 'm', prompt: 'p', extra_body: 'not-an-object' }, IMAGE_EDIT_KNOWN_KEYS),
			UpstreamExtraFieldsError,
		);
	});
});

describe('applyUpstreamExtraFields', () => {
	it('merges route defaults, the adapter body, then client extras', () => {
		const applied = applyUpstreamExtraFields({
			built: {
				model: 'wan2.7-image',
				parameters: { n: 1, size: '1024*1024' },
			},
			customParams: { body: { parameters: { seed: 7, prompt_extend: true } } },
			extras: { parameters: { negative_prompt: 'blurry', prompt_extend: false } },
			protectedPaths: ['parameters.n'],
		});
		assert.deepEqual(applied.body, {
			model: 'wan2.7-image',
			parameters: {
				seed: 7,
				prompt_extend: false,
				n: 1,
				size: '1024*1024',
				negative_prompt: 'blurry',
			},
		});
		assert.deepEqual(applied.restoredPaths, []);
	});

	it('lets force_override replace extras, then restores protected paths', () => {
		const applied = applyUpstreamExtraFields({
			built: { model: 'image-01', n: 1, response_format: 'url', prompt: 'lantern' },
			customParams: {
				body: { n: 9, prompt_optimizer: true },
				force_override: { body: true },
			},
			extras: { n: 4, aigc_watermark: false },
			protectedPaths: ['n', 'response_format'],
		});
		assert.equal(applied.body.n, 1);
		assert.equal(applied.body.prompt_optimizer, true);
		assert.equal(applied.body.aigc_watermark, false);
		assert.deepEqual(applied.restoredPaths, ['n']);
	});

	it('removes a protected path the adapter did not set', () => {
		const applied = applyUpstreamExtraFields({
			built: { model: 'speech-2.8-hd', text: 'hi' },
			extras: { stream: true },
			protectedPaths: ['stream'],
		});
		assert.equal('stream' in applied.body, false);
		assert.deepEqual(applied.restoredPaths, ['stream']);
	});
});

describe('protectedUpstreamPathsForRoute', () => {
	it('reads conversion adapters by id and passthrough adapters by protocol', () => {
		assert.deepEqual(protectedUpstreamPathsForRoute({
			adapter: 'minimax-image',
			upstreamProtocol: 'minimax',
			upstreamOperation: 'images.generations',
		}), ['n', 'response_format']);
		assert.deepEqual(protectedUpstreamPathsForRoute({
			adapter: 'passthrough',
			upstreamProtocol: 'openai',
			upstreamOperation: 'images.generations',
		}), ['n', 'stream']);
	});
});
