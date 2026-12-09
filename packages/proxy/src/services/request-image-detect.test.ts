/**
 * 两段式视觉路由单元测试
 */
import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import {
	extractImageBlocks,
	removeImageBlocks,
	buildVisionAnalysisPrompt,
} from './request-image-detect';

describe('request-image-detect: extractImageBlocks', () => {
	it('extracts OpenAI image_url blocks', () => {
		const body = {
			messages: [
				{
					role: 'user',
					content: [
						{ type: 'text', text: 'What is this?' },
						{ type: 'image_url', image_url: { url: 'https://example.com/img.jpg' } },
					],
				},
			],
		};
		const blocks = extractImageBlocks(body);
		assert.equal(blocks.length, 1);
		assert.equal(blocks[0].type, 'image_url');
	});

	it('extracts Anthropic image blocks', () => {
		const body = {
			messages: [
				{
					role: 'user',
					content: [
						{ type: 'text', text: 'Describe this' },
						{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'abc' } },
					],
				},
			],
		};
		const blocks = extractImageBlocks(body);
		assert.equal(blocks.length, 1);
		assert.equal(blocks[0].type, 'image');
	});

	it('extracts OpenAI Responses input_image blocks', () => {
		const body = {
			input: [
				{
					role: 'user',
					content: [
						{ type: 'input_text', text: 'Analyze' },
						{ type: 'input_image', input_image: { url: 'https://example.com/img.png' } },
					],
				},
			],
		};
		const blocks = extractImageBlocks(body);
		assert.equal(blocks.length, 1);
		assert.equal(blocks[0].type, 'input_image');
	});

	it('returns empty array for text-only requests', () => {
		const body = {
			messages: [{ role: 'user', content: 'Hello' }],
		};
		const blocks = extractImageBlocks(body);
		assert.equal(blocks.length, 0);
	});

	it('extracts multiple images from different messages', () => {
		const body = {
			messages: [
				{
					role: 'user',
					content: [{ type: 'image_url', image_url: { url: 'https://example.com/1.jpg' } }],
				},
				{
					role: 'assistant',
					content: [{ type: 'text', text: 'I see an image' }],
				},
				{
					role: 'user',
					content: [{ type: 'image_url', image_url: { url: 'https://example.com/2.jpg' } }],
				},
			],
		};
		const blocks = extractImageBlocks(body);
		assert.equal(blocks.length, 2);
	});
});

describe('request-image-detect: removeImageBlocks', () => {
	it('removes image blocks, keeps text blocks', () => {
		const body = {
			messages: [
				{
					role: 'user',
					content: [
						{ type: 'text', text: 'What is this?' },
						{ type: 'image_url', image_url: { url: 'https://example.com/img.jpg' } },
					],
				},
			],
		};
		const result = removeImageBlocks(body);
		const messages = result.messages as any[];
		assert.equal(messages.length, 1);
		// 只剩一个文本块时简化为字符串
		assert.equal(messages[0].content, 'What is this?');
	});

	it('keeps multiple text blocks as array', () => {
		const body = {
			messages: [
				{
					role: 'user',
					content: [
						{ type: 'text', text: 'First' },
						{ type: 'image_url', image_url: { url: 'https://example.com/img.jpg' } },
						{ type: 'text', text: 'Second' },
					],
				},
			],
		};
		const result = removeImageBlocks(body);
		const messages = result.messages as any[];
		assert.equal(messages.length, 1);
		assert.equal(Array.isArray(messages[0].content), true);
		assert.equal(messages[0].content.length, 2);
	});

	it('removes Anthropic image blocks', () => {
		const body = {
			messages: [
				{
					role: 'user',
					content: [
						{ type: 'text', text: 'Describe' },
						{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'abc' } },
					],
				},
			],
		};
		const result = removeImageBlocks(body);
		const messages = result.messages as any[];
		assert.equal(messages[0].content, 'Describe');
	});

	it('does not modify original body', () => {
		const body = {
			messages: [
				{
					role: 'user',
					content: [{ type: 'image_url', image_url: { url: 'https://example.com/img.jpg' } }],
				},
			],
		};
		const original = JSON.parse(JSON.stringify(body));
		removeImageBlocks(body);
		assert.deepEqual(body, original);
	});
});

describe('request-image-detect: buildVisionAnalysisPrompt', () => {
	it('includes analysis instructions', () => {
		const blocks = [{ type: 'image_url', image_url: { url: 'https://example.com/img.jpg' } }];
		const body = { messages: [] };
		const prompt = buildVisionAnalysisPrompt(blocks, body);
		assert.ok(prompt.includes('analyze'));
		assert.ok(prompt.includes('Number of images to analyze: 1'));
	});

	it('includes user context when present', () => {
		const blocks = [{ type: 'image_url' }];
		const body = {
			messages: [
				{ role: 'user', content: 'What is in this photo?' },
			],
		};
		const prompt = buildVisionAnalysisPrompt(blocks, body);
		assert.ok(prompt.includes('What is in this photo?'));
	});

	it('handles multiple images', () => {
		const blocks = [
			{ type: 'image_url' },
			{ type: 'image_url' },
			{ type: 'image_url' },
		];
		const body = { messages: [] };
		const prompt = buildVisionAnalysisPrompt(blocks, body);
		assert.ok(prompt.includes('Number of images to analyze: 3'));
	});
});
