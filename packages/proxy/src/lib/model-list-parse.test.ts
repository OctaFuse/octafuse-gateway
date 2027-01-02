import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	parseModelsKindQuery,
	parseModelsModalityQuery,
	parseModelsRouteGroupsQuery,
	normalizePublicModelVendor,
	DEFAULT_MODELS_ROUTE_GROUPS,
} from './model-list-parse';

describe('parseModelsKindQuery', () => {
	it('defaults to llm when missing or empty', () => {
		assert.equal(parseModelsKindQuery(undefined), 'llm');
		assert.equal(parseModelsKindQuery(''), 'llm');
		assert.equal(parseModelsKindQuery('  '), 'llm');
	});

	it('accepts llm, image, audio, all (case-insensitive)', () => {
		assert.equal(parseModelsKindQuery('llm'), 'llm');
		assert.equal(parseModelsKindQuery('IMAGE'), 'image');
		assert.equal(parseModelsKindQuery('Audio'), 'audio');
		assert.equal(parseModelsKindQuery('All'), 'all');
	});

	it('accepts asr and tts, keeping audio as the ASR + TTS alias', () => {
		assert.equal(parseModelsKindQuery('asr'), 'asr');
		assert.equal(parseModelsKindQuery('TTS'), 'tts');
		assert.equal(parseModelsKindQuery('audio'), 'audio');
	});

	it('falls back to llm for unknown values', () => {
		assert.equal(parseModelsKindQuery('chat'), 'llm');
		assert.equal(parseModelsKindQuery('unknown'), 'llm');
	});
});

describe('parseModelsRouteGroupsQuery', () => {
	it('defaults to default,free when missing', () => {
		assert.deepEqual(parseModelsRouteGroupsQuery(undefined), [...DEFAULT_MODELS_ROUTE_GROUPS]);
	});
});

describe('normalizePublicModelVendor', () => {
	it('falls back to other for empty or whitespace vendors', () => {
		assert.equal(normalizePublicModelVendor(undefined), 'other');
		assert.equal(normalizePublicModelVendor(null), 'other');
		assert.equal(normalizePublicModelVendor(''), 'other');
		assert.equal(normalizePublicModelVendor('   '), 'other');
	});

	it('keeps non-empty vendor values', () => {
		assert.equal(normalizePublicModelVendor('openai'), 'openai');
		assert.equal(normalizePublicModelVendor(' zhipu '), ' zhipu ');
	});
});

describe('parseModelsKindQuery embedding', () => {
	it('accepts embedding and keeps llm as the default', () => {
		assert.equal(parseModelsKindQuery('embedding'), 'embedding');
		assert.equal(parseModelsKindQuery('EMBEDDING'), 'embedding');
		assert.equal(parseModelsKindQuery(undefined), 'llm');
	});
});

describe('parseModelsModalityQuery', () => {
	it('returns empty array when omitted or blank', () => {
		assert.deepEqual(parseModelsModalityQuery(undefined), []);
		assert.deepEqual(parseModelsModalityQuery(''), []);
		assert.deepEqual(parseModelsModalityQuery([' ', ',']), []);
	});

	it('parses CSV and repeated values with case-insensitive deduplication', () => {
		assert.deepEqual(parseModelsModalityQuery('IMAGE,text'), ['image', 'text']);
		assert.deepEqual(parseModelsModalityQuery(['image', 'Video,IMAGE']), ['image', 'video']);
	});
});
