import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { countJsonEditReferenceImages, validateImagesEditsContentType } from './images';

describe('validateImagesEditsContentType', () => {
	it('accepts multipart/form-data and application/json', () => {
		assert.equal(
			validateImagesEditsContentType('multipart/form-data; boundary=----WebKitFormBoundary7MA4YWxk'),
			null
		);
		assert.equal(validateImagesEditsContentType('application/json'), null);
		assert.equal(validateImagesEditsContentType('application/json; charset=utf-8'), null);
	});

	it('rejects missing Content-Type', () => {
		assert.match(validateImagesEditsContentType(null) ?? '', /\(missing\)/);
		assert.match(validateImagesEditsContentType('') ?? '', /\(missing\)/);
	});

	it('rejects application/x-www-form-urlencoded for edits', () => {
		const err = validateImagesEditsContentType('application/x-www-form-urlencoded');
		assert.match(err ?? '', /Unsupported Content-Type/i);
		assert.match(err ?? '', /multipart\/form-data or application\/json/);
	});
});

describe('countJsonEditReferenceImages', () => {
	it('counts MiniMax images[] objects, xAI image.url objects, and string items', () => {
		assert.equal(
			countJsonEditReferenceImages({
				images: [{ image_url: 'https://a.png' }, { image_url: 'https://b.png' }],
			}),
			2
		);
		assert.equal(
			countJsonEditReferenceImages({
				image: { url: 'https://a.png' },
			}),
			1
		);
		assert.equal(
			countJsonEditReferenceImages({
				image: ['https://a.png', ' '],
			}),
			1
		);
		assert.equal(countJsonEditReferenceImages({}), 0);
	});
});
