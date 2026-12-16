/**
 * 两段式视觉路由单元测试
 */
import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import {
	requestHasImage,
	extractImageBlocks,
	removeImageBlocks,
	buildVisionAnalysisPrompt,
	buildRouteFilterVisionBody,
	estimateVisionInputTokens,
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

describe('request-image-detect: buildRouteFilterVisionBody（route_filter 精简回归）', () => {
	const IMG = { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AAA' } };

	it('strips tools / tool_choice / underscore metadata / huge max tokens', () => {
		const body = {
			model: 'auto',
			stream: true,
			max_completion_tokens: 128000,
			max_tokens: 32768,
			store: false,
			tool_choice: 'auto',
			tools: [{ type: 'function', function: { name: 'tool_0' } }],
			_tool_names: ['a', 'b'],
			_tools_count: 182,
			_messages_shape: { user: ['content'] },
			messages: [
				{ role: 'developer', content: 'sys' },
				{ role: 'user', content: [{ type: 'text', text: '什么颜色' }, IMG] },
			],
		};
		const out = buildRouteFilterVisionBody(body);
		// 剥离项
		assert.equal('tools' in out, false);
		assert.equal('tool_choice' in out, false);
		assert.equal('_tool_names' in out, false);
		assert.equal('_tools_count' in out, false);
		assert.equal('_messages_shape' in out, false);
		assert.equal('store' in out, false);
		assert.equal('max_completion_tokens' in out, false);
		assert.equal(out.max_tokens, 1024);
		// 保留项：模型、流式、完整 messages（含图片与多轮历史）
		assert.equal(out.model, 'auto');
		assert.equal(out.stream, true);
		const msgs = out.messages as Array<Record<string, unknown>>;
		assert.equal(msgs.length, 2);
		assert.equal((msgs[0] as { role: string }).role, 'developer');
		const userContent = (msgs[1] as { content: Array<{ type: string }> }).content;
		assert.ok(userContent.some((b) => b.type === 'image_url'), '图片块必须保留');
		assert.ok(userContent.some((b) => b.type === 'text'), '用户文本意图必须保留');
	});

	it('does not mutate the original body', () => {
		const body = { model: 'x', tools: [{ a: 1 }], _meta: 1, messages: [] };
		const out = buildRouteFilterVisionBody(body);
		assert.ok('tools' in body, '原 body 的 tools 未被删除');
		assert.ok('_meta' in body, '原 body 的私有字段未被删除');
		assert.notEqual(out, body);
	});
});

describe('request-image-detect: estimateVisionInputTokens', () => {
	it('counts string messages at ~4 chars/token', () => {
		const tokens = estimateVisionInputTokens({
			messages: [{ role: 'user', content: 'a'.repeat(4000) }],
		});
		assert.equal(tokens, 1000);
	});

	it('counts image blocks with a fixed per-image estimate', () => {
		const tokens = estimateVisionInputTokens({
			messages: [
				{
					role: 'user',
					content: [
						{ type: 'text', text: 'hi' },
						{ type: 'image_url', image_url: { url: 'data:image/jpeg;base64,xxx' } },
					],
				},
			],
		});
		assert.ok(tokens >= 1500, '一张图至少计入 1500 视觉 token');
	});

	it('long history yields a large estimate (distinguishes short vs long context)', () => {
		const msgs = [];
		for (let i = 0; i < 40; i++) {
			msgs.push({ role: 'user', content: 'u'.repeat(1200) });
			msgs.push({ role: 'assistant', content: 'a'.repeat(1200) });
		}
		const tokens = estimateVisionInputTokens({ messages: msgs });
		assert.ok(tokens > 12000, `长历史估算应超过 12000，实际 ${tokens}`);
	});

	it('handles Responses API input items', () => {
		const tokens = estimateVisionInputTokens({
			input: [
				{ role: 'user', content: [{ type: 'input_text', text: 'b'.repeat(800) }] },
				{ type: 'input_image', image_url: { url: 'data:image/png;base64,xxx' } },
			],
		});
		assert.ok(tokens >= 1500, 'Responses 图片块计入视觉 token');
	});
});

describe('request-image-detect: requestHasImage', () => {
	it('detects OpenAI Chat image_url blocks', () => {
		assert.equal(
			requestHasImage({
				messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'https://example.com/a.jpg' } }] }],
			}),
			true
		);
	});

	it('detects Anthropic Messages image blocks', () => {
		assert.equal(
			requestHasImage({
				messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', data: 'xxx' } }] }],
			}),
			true
		);
	});

	it('detects OpenAI Responses message-item input_image blocks', () => {
		// 回归：此前 requestHasImage 把 item（对象）当块数组判定，导致视觉路由被整体绕过。
		const body = {
			input: [{ role: 'user', content: [{ type: 'input_image', image_url: { url: 'https://example.com/b.png' } }] }],
		};
		assert.equal(requestHasImage(body), true);
		assert.equal(extractImageBlocks(body).length, 1, '判定有图时必须能提取到块');
	});

	it('detects OpenAI Responses flat input_image blocks', () => {
		const body = { input: [{ type: 'input_image', image_url: { url: 'data:image/png;base64,xxx' } }] };
		assert.equal(requestHasImage(body), true);
		assert.equal(extractImageBlocks(body).length, 1);
	});

	it('returns false for pure-text bodies across protocols', () => {
		assert.equal(requestHasImage({ messages: [{ role: 'user', content: 'hello' }] }), false);
		assert.equal(requestHasImage({ input: [{ role: 'user', content: [{ type: 'input_text', text: 'hi' }] }] }), false);
		assert.equal(requestHasImage({}), false);
		assert.equal(requestHasImage(null), false);
	});
});
