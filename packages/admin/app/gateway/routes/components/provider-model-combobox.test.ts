import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { RouteProviderModelOption } from '../types';
import { filterAndSortProviderModelOptions } from './provider-model-combobox';

describe('filterAndSortProviderModelOptions', () => {
	const options: RouteProviderModelOption[] = [
		{ id: 'MiniMax-M4', label: 'MiniMax M4', model_id: 'minimax-m4', operations: ['chat', 'responses', 'messages'] },
		{ id: 'MiniMax-H3-Image', label: 'MiniMax H3 Image', model_id: 'minimax-h3-image', operations: ['images.generations', 'images.edits'] },
		{ id: 'MiniMax-H3-Image-Highspeed', label: 'MiniMax H3 Image Highspeed', model_id: 'minimax-h3-image-highspeed', operations: ['images.generations', 'images.edits'] },
		{ id: 'universal-model', label: 'Universal Model', model_id: 'universal-model' },
	];

	it('filters by upstream operation and matches entries without operations on any operation', () => {
		const imageOptions = filterAndSortProviderModelOptions(options, 'images.generations', '');
		assert.deepEqual(
			imageOptions.map((item) => item.id),
			['MiniMax-H3-Image', 'MiniMax-H3-Image-Highspeed', 'universal-model']
		);
	});

	it('filters case-insensitively by id or label', () => {
		assert.deepEqual(
			filterAndSortProviderModelOptions(options, 'images.generations', 'highspeed').map((item) => item.id),
			['MiniMax-H3-Image-Highspeed']
		);
		assert.deepEqual(
			filterAndSortProviderModelOptions(options, 'chat', 'universal').map((item) => item.id),
			['universal-model']
		);
	});

	it('stably promotes options matching selectedModelId to the top', () => {
		const sorted = filterAndSortProviderModelOptions(options, 'images.generations', '', 'minimax-h3-image-highspeed');
		assert.deepEqual(
			sorted.map((item) => item.id),
			['MiniMax-H3-Image-Highspeed', 'MiniMax-H3-Image', 'universal-model']
		);
	});
});
