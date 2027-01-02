import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	isAudioModel,
	isEmbeddingModel,
	isAudioSpeechModel,
	isAudioTranscriptionModel,
	isImageGenerationModel,
	isTextLlmModel,
	modelMatchesModalityFilter,
	parseModelInputModalitiesFilter,
	parseModelModalityQuery,
	parseModelModalitiesValue,
	parseModelOutputModalitiesFilter,
} from './model-modalities';

const zeroTierProfile = JSON.stringify({
	tiers: [{ upto: null, input_price: 0, output_price: 0 }],
});

const imageProfile = JSON.stringify({
	tiers: [{ upto: null, input_price: 0, output_price: 0 }],
	image: { default: 0.04 },
});

describe('isImageGenerationModel', () => {
	it('classifies by output_modalities containing image', () => {
		assert.equal(
			isImageGenerationModel({
				output_modalities: JSON.stringify(['image']),
				pricing_profile: zeroTierProfile,
			}),
			true
		);
		assert.equal(
			isImageGenerationModel({
				output_modalities: ['text', 'image'],
				pricing_profile: imageProfile,
			}),
			true
		);
	});

	it('does not treat multimodal LLM input image as image-generation', () => {
		assert.equal(
			isImageGenerationModel({
				output_modalities: JSON.stringify(['text']),
				pricing_profile: imageProfile,
			}),
			false
		);
		assert.equal(
			isTextLlmModel({
				output_modalities: JSON.stringify(['text']),
				pricing_profile: imageProfile,
			}),
			true
		);
	});

	it('falls back to pricing_profile.image when output modalities missing', () => {
		assert.equal(
			isImageGenerationModel({
				output_modalities: null,
				pricing_profile: imageProfile,
			}),
			true
		);
		assert.equal(
			isImageGenerationModel({
				output_modalities: undefined,
				pricing_profile: zeroTierProfile,
			}),
			false
		);
	});
});

describe('audio model kind', () => {
	it('separates ASR duration pricing from TTS character pricing', () => {
		const asr = {
			pricing_profile: JSON.stringify({
				audio_billing_mode: 'per_second',
				audio: { price_per_second: 0.0001 },
			}),
		};
		const tts = {
			input_modalities: ['text'],
			output_modalities: ['audio'],
			pricing_profile: JSON.stringify({
				audio_billing_mode: 'per_character',
				audio: { price_per_character: 0.0001 },
			}),
		};
		assert.equal(isAudioTranscriptionModel(asr), true);
		assert.equal(isAudioModel(asr), true);
		assert.equal(isAudioSpeechModel(asr), false);
		assert.equal(isAudioTranscriptionModel(tts), false);
		assert.equal(isAudioSpeechModel(tts), true);
		assert.equal(isAudioModel(tts), true);
		assert.equal(isTextLlmModel(tts), false);
	});
});

describe('embedding model kind', () => {
	it('detects embedding output and excludes it from other kinds', () => {
		const m = {
			input_modalities: ['text'],
			output_modalities: ['embedding'],
			pricing_profile: zeroTierProfile,
		};
		assert.equal(isEmbeddingModel(m), true);
		assert.equal(isTextLlmModel(m), false);
		assert.equal(isImageGenerationModel(m), false);
		assert.equal(isAudioModel(m), false);
		assert.equal(isEmbeddingModel({ output_modalities: ['text'] }), false);
		assert.equal(isEmbeddingModel({}), false);
	});
});

describe('modality query parsing and filtering', () => {
	it('parses modality values from JSON strings and arrays consistently', () => {
		assert.deepEqual(parseModelModalitiesValue('["Image", "text", "image"]'), ['image', 'text']);
		assert.deepEqual(parseModelModalitiesValue(['Video', 'image', 'IMAGE']), ['image', 'video']);
		assert.equal(parseModelModalitiesValue(null), null);
		assert.equal(parseModelModalitiesValue(''), null);
		assert.equal(parseModelModalitiesValue('not-json'), null);
		assert.equal(parseModelModalitiesValue([]), null);
	});

	it('parses CSV and repeated query params while deduplicating and lowercasing', () => {
		assert.deepEqual(parseModelModalityQuery(undefined), []);
		assert.deepEqual(parseModelModalityQuery('  , '), []);
		assert.deepEqual(parseModelModalityQuery('Image, TEXT, image'), ['image', 'text']);
		assert.deepEqual(parseModelModalityQuery(['image', 'video,TEXT', 'text']), ['image', 'video', 'text']);
		assert.deepEqual(parseModelModalityQuery('unknown,image'), ['unknown', 'image']);
	});

	it('filters UI/URL modality params to known values in canonical order', () => {
		assert.deepEqual(parseModelInputModalitiesFilter('video,unknown,text,image'), ['text', 'image', 'video']);
		assert.deepEqual(parseModelOutputModalitiesFilter(['embedding', 'bogus', 'text']), ['text', 'embedding']);
	});

	it('matches models by single, combined, multi-select, multimodal output, and missing metadata cases', () => {
		const textOnly = { input_modalities: '["text"]', output_modalities: '["text"]' };
		const visionChat = { input_modalities: '["text","image"]', output_modalities: '["text"]' };
		const omni = { input_modalities: ['text', 'image', 'audio', 'video'], output_modalities: ['text', 'audio'] };
		const imageEdit = { input_modalities: '["text","image"]', output_modalities: '["text","image"]' };
		const missingAll = { input_modalities: null, output_modalities: null };
		const missingOutput = { input_modalities: '["text","image"]', output_modalities: null };
		const invalidJson = { input_modalities: '{bad', output_modalities: '["text"]' };

		// Empty filter does not restrict results, even when metadata is missing or model is absent.
		for (const candidate of [textOnly, visionChat, omni, imageEdit, missingAll, missingOutput, invalidJson, null, undefined]) {
			assert.equal(modelMatchesModalityFilter(candidate, {}), true);
		}

		// Single input modality filter: contains match; missing/invalid metadata excluded.
		assert.equal(modelMatchesModalityFilter(textOnly, { input: ['image'] }), false);
		assert.equal(modelMatchesModalityFilter(visionChat, { input: ['image'] }), true);
		assert.equal(modelMatchesModalityFilter(omni, { input: ['image'] }), true);
		assert.equal(modelMatchesModalityFilter(imageEdit, { input: ['image'] }), true);
		assert.equal(modelMatchesModalityFilter(missingAll, { input: ['image'] }), false);
		assert.equal(modelMatchesModalityFilter(missingOutput, { input: ['image'] }), true);
		assert.equal(modelMatchesModalityFilter(invalidJson, { input: ['image'] }), false);

		// Single output modality filter: multimodal outputs (text+audio, text+image) still match text.
		assert.equal(modelMatchesModalityFilter(omni, { output: ['text'] }), true);
		assert.equal(modelMatchesModalityFilter(omni, { output: ['audio'] }), true);
		assert.equal(modelMatchesModalityFilter(imageEdit, { output: ['text'] }), true);
		assert.equal(modelMatchesModalityFilter(imageEdit, { output: ['image'] }), true);
		assert.equal(modelMatchesModalityFilter(missingOutput, { output: ['text'] }), false);

		// Combined input + output filter (e.g. vision + text answer, or image editing).
		assert.equal(modelMatchesModalityFilter(visionChat, { input: ['image'], output: ['text'] }), true);
		assert.equal(modelMatchesModalityFilter(omni, { input: ['image'], output: ['text'] }), true);
		assert.equal(modelMatchesModalityFilter(textOnly, { input: ['image'], output: ['text'] }), false);
		assert.equal(modelMatchesModalityFilter(imageEdit, { input: ['image'], output: ['image'] }), true);
		assert.equal(modelMatchesModalityFilter(visionChat, { input: ['image'], output: ['image'] }), false);
		assert.equal(modelMatchesModalityFilter(missingOutput, { input: ['image'], output: ['text'] }), false);

		// Multiple modalities within the same dimension require ALL selected modalities.
		assert.equal(modelMatchesModalityFilter(visionChat, { input: ['image', 'video'] }), false);
		assert.equal(modelMatchesModalityFilter(omni, { input: ['image', 'video'] }), true);
		assert.equal(modelMatchesModalityFilter(omni, { output: ['text', 'audio'] }), true);
		assert.equal(modelMatchesModalityFilter(visionChat, { output: ['text', 'audio'] }), false);

		// Unknown modality matches no model.
		assert.equal(modelMatchesModalityFilter(omni, { input: ['3d'] }), false);
	});
});
