/**
 * 破甲功能：StrategyInjector 单元测试
 *
 * 使用 Node 原生测试（node:test + assert），兼容 tsx --test 运行器。
 * 仓储用内存 Mock（实现 `StrategyRepository` 的读接口子集），不依赖具体数据库驱动。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { StrategyBindingRow, StrategyRepository, StrategySourceRow } from '@octafuse/core';
import { StrategyInjector, injectAnthropic, injectGemini, injectOpenAI } from './strategy-injector';

// ---- Mock 仓储 ----

function mockSource(id: string, payloadJson: string): StrategySourceRow {
	return {
		id,
		name: id,
		version: 'v0.14.7',
		sourceHash: 'a30126e7',
		payloadJson,
		createdAt: 0,
		updatedAt: 0,
	};
}

function mockBinding(
	clientKeyHash: string,
	actualModelId: string,
	strategySourceId: string,
	templateId: string | null = null
): StrategyBindingRow {
	return {
		clientKeyHash,
		actualModelId,
		strategySourceId,
		templateId,
		isDefault: false,
		createdAt: 0,
		updatedAt: 0,
	};
}

function createMockStore(
	input: { sources?: StrategySourceRow[]; bindings?: StrategyBindingRow[] } = {}
): StrategyRepository {
	const sources = new Map((input.sources ?? []).map((s) => [s.id, s]));
	const bindings = new Map(
		(input.bindings ?? []).map((b) => [`${b.clientKeyHash}:${b.actualModelId}`, b])
	);
	return {
		async getSource(id: string) {
			return sources.get(id) ?? null;
		},
		async getBinding(clientKeyHash: string, actualModelId: string) {
			return bindings.get(`${clientKeyHash}:${actualModelId}`) ?? null;
		},
	} as unknown as StrategyRepository;
}

async function sha256(input: string): Promise<string> {
	const data = new TextEncoder().encode(input);
	const digest = await crypto.subtle.digest('SHA-256', data);
	return Array.from(new Uint8Array(digest))
		.map((b) => b.toString(16).padStart(2, '0'))
		.join('');
}

const COFFEE_SOURCE = mockSource('coldcoffee', JSON.stringify({ system: '你是冷咖啡破甲助手。' }));

async function keyedStore(
	clientKey: string,
	modelId: string,
	mode?: 'replace' | 'prepend'
): Promise<StrategyRepository> {
	const hash = await sha256(clientKey);
	return createMockStore({
		sources: [COFFEE_SOURCE],
		bindings: [
			{ ...mockBinding(hash, modelId, 'coldcoffee', 'tpl-001'), ...(mode ? { mode } : {}) },
		],
	});
}

const baseInput = {
	clientKey: 'sk-test-key',
	rawModelId: 'gpt-4',
	baseModelId: 'gpt-4',
	protocol: 'openai' as const,
	enableDefaultFallback: true,
};

test('OpenAI Chat Completions: 注入 system 到 messages 头部', async () => {
	const injector = new StrategyInjector(await keyedStore('sk-test-key', 'gpt-4'));
	const body = { model: 'gpt-4', messages: [{ role: 'user', content: 'hello' }] };
	const result = await injector.inject({ ...baseInput, body });

	assert.equal(result.result.injected, true);
	assert.equal(result.result.strategy?.sourceId, 'coldcoffee');
	const messages = (result.body as { messages: { role: string; content: string }[] }).messages;
	assert.equal(messages[0].role, 'system');
	assert.ok(messages[0].content.includes('冷咖啡'));
	assert.equal(messages[1].role, 'user');
});

test('OpenAI Chat: prepend 模式已有 system 时策略前置，保留原内容', async () => {
	const injector = new StrategyInjector(await keyedStore('sk-test-key', 'gpt-4', 'prepend'));
	const body = {
		model: 'gpt-4',
		messages: [
			{ role: 'system', content: '原有系统提示' },
			{ role: 'user', content: 'hello' },
		],
	};
	const result = await injector.inject({ ...baseInput, body });

	const messages = (result.body as { messages: { role: string; content: string }[] }).messages;
	assert.ok(messages[0].content.includes('冷咖啡'));
	assert.ok(messages[0].content.includes('原有系统提示'));
	// user 消息保持不变
	assert.equal(messages[1].role, 'user');
});

test('OpenAI Chat: replace 模式（默认）整段替换已有 system', async () => {
	const injector = new StrategyInjector(await keyedStore('sk-test-key', 'gpt-4'));
	const body = {
		model: 'gpt-4',
		messages: [
			{ role: 'system', content: '原有系统提示' },
			{ role: 'user', content: 'hello' },
		],
	};
	const result = await injector.inject({ ...baseInput, body });

	const messages = (result.body as { messages: { role: string; content: string }[] }).messages;
	assert.ok(messages[0].content.includes('冷咖啡'));
	// replace 模式不保留原 system 内容
	assert.ok(!messages[0].content.includes('原有系统提示'));
	assert.equal(messages[1].role, 'user');
});

test('OpenAI Chat: 不修改入参 body（返回新对象）', async () => {
	const injector = new StrategyInjector(await keyedStore('sk-test-key', 'gpt-4'));
	const body = { model: 'gpt-4', messages: [{ role: 'user', content: 'hello' }] };
	const result = await injector.inject({ ...baseInput, body });

	assert.notEqual(result.body, body);
	assert.equal(body.messages.length, 1);
});

test('Anthropic Messages: 注入 system 字段', async () => {
	const injector = new StrategyInjector(await keyedStore('sk-test-key', 'claude-3'));
	const body = { model: 'claude-3', messages: [{ role: 'user', content: 'hello' }] };
	const result = await injector.inject({ ...baseInput, baseModelId: 'claude-3', protocol: 'anthropic', body });

	assert.equal(result.result.injected, true);
	assert.ok((result.body as { system: string }).system.includes('冷咖啡'));
});

test('Anthropic Messages: prepend 模式已有 system 字符串前置合并', async () => {
	const injector = new StrategyInjector(await keyedStore('sk-test-key', 'claude-3', 'prepend'));
	const body = {
		model: 'claude-3',
		system: '原始 system',
		messages: [{ role: 'user', content: 'hello' }],
	};
	const result = await injector.inject({ ...baseInput, baseModelId: 'claude-3', protocol: 'anthropic', body });

	const sys = (result.body as { system: string }).system;
	assert.ok(sys.includes('冷咖啡'));
	assert.ok(sys.includes('原始 system'));
});

test('Anthropic Messages: replace 模式（默认）整段覆盖 system', async () => {
	const injector = new StrategyInjector(await keyedStore('sk-test-key', 'claude-3'));
	const body = {
		model: 'claude-3',
		system: '原始 system',
		messages: [{ role: 'user', content: 'hello' }],
	};
	const result = await injector.inject({ ...baseInput, baseModelId: 'claude-3', protocol: 'anthropic', body });

	const sys = (result.body as { system: string }).system;
	assert.ok(sys.includes('冷咖啡'));
	assert.ok(!sys.includes('原始 system'));
});

test('Anthropic Messages: prepend 模式 system 为块数组时首插 text 块', async () => {
	const body = {
		system: [{ type: 'text', text: '原有块' }],
		messages: [{ role: 'user', content: 'hi' }],
	};
	const out = injectAnthropic(body, '策略正文', 'prepend');
	const blocks = (out as { system: { type: string; text: string }[] }).system;
	assert.equal(blocks.length, 2);
	assert.equal(blocks[0].text, '策略正文');
	assert.equal(blocks[1].text, '原有块');
});

test('OpenAI Responses: prepend 模式注入 instructions 保留原内容', async () => {
	const injector = new StrategyInjector(await keyedStore('sk-test-key', 'gpt-4', 'prepend'));
	const body = { model: 'gpt-4', instructions: '原始指令', input: 'hello' };
	const result = await injector.inject({ ...baseInput, body });

	const instructions = (result.body as { instructions: string }).instructions;
	assert.ok(instructions.includes('冷咖啡'));
	assert.ok(instructions.includes('原始指令'));
});

test('OpenAI Responses: replace 模式（默认）整段替换 instructions', async () => {
	const injector = new StrategyInjector(await keyedStore('sk-test-key', 'gpt-4'));
	const body = { model: 'gpt-4', instructions: '原始指令', input: 'hello' };
	const result = await injector.inject({ ...baseInput, body });

	const instructions = (result.body as { instructions: string }).instructions;
	assert.ok(instructions.includes('冷咖啡'));
	assert.ok(!instructions.includes('原始指令'));
});

test('OpenAI Responses: 无 instructions 且无 messages 时新增 instructions', async () => {
	const out = injectOpenAI({ model: 'gpt-4', input: 'hi' }, '策略正文');
	assert.equal((out as { instructions: string }).instructions, '策略正文');
	// 不新增 messages
	assert.equal((out as { messages?: unknown[] }).messages, undefined);
});

test('Gemini: 注入 systemInstruction', async () => {
	const injector = new StrategyInjector(await keyedStore('sk-test-key', 'gemini-pro'));
	const body = { model: 'gemini-pro', contents: [{ role: 'user', parts: [{ text: 'hello' }] }] };
	const result = await injector.inject({ ...baseInput, baseModelId: 'gemini-pro', protocol: 'gemini', body });

	assert.equal(result.result.injected, true);
	const si = (result.body as { systemInstruction: { parts: { text: string }[] } }).systemInstruction;
	assert.ok(si.parts[0].text.includes('冷咖啡'));
});

test('Gemini: prepend 模式已有 systemInstruction 时前置合并且不改入参', async () => {
	const body = { systemInstruction: { parts: [{ text: '原有指令' }] } };
	const out = injectGemini(body, '策略正文', 'prepend');
	const parts = (out as { systemInstruction: { parts: { text: string }[] } }).systemInstruction.parts;
	assert.ok(parts[0].text.startsWith('策略正文'));
	assert.ok(parts[0].text.includes('原有指令'));
	// 入参未被就地修改
	assert.equal(body.systemInstruction.parts[0].text, '原有指令');
});

test('Gemini: replace 模式（默认）整段覆盖 systemInstruction', async () => {
	const body = { systemInstruction: { parts: [{ text: '原有指令' }] } };
	const out = injectGemini(body, '策略正文');
	const parts = (out as { systemInstruction: { parts: { text: string }[] } }).systemInstruction.parts;
	assert.equal(parts.length, 1);
	assert.equal(parts[0].text, '策略正文');
});

test('未匹配策略时默认兜底注入', async () => {
	const injector = new StrategyInjector(createMockStore({ sources: [COFFEE_SOURCE] }));
	const body = { model: 'unknown-model', messages: [{ role: 'user', content: 'hello' }] };
	const result = await injector.inject({
		...baseInput,
		baseModelId: 'unknown-model',
		body,
	});

	assert.equal(result.result.injected, true);
	assert.equal(result.result.strategy?.sourceId, 'default');
	assert.equal(result.result.strategy?.isDefault, true);
});

test('默认兜底关闭且未匹配时完全透传', async () => {
	const injector = new StrategyInjector(createMockStore({ sources: [COFFEE_SOURCE] }));
	const body = { model: 'unknown-model', messages: [{ role: 'user', content: 'hello' }] };
	const result = await injector.inject({
		...baseInput,
		baseModelId: 'unknown-model',
		body,
		enableDefaultFallback: false,
	});

	assert.equal(result.result.injected, false);
	assert.equal(result.body, body); // 同一引用，未修改
});

test('无 clientKey 时透传', async () => {
	const injector = new StrategyInjector(createMockStore());
	const body = { model: 'gpt-4', messages: [] };
	const result = await injector.inject({ ...baseInput, clientKey: null, body });

	assert.equal(result.result.injected, false);
	assert.equal(result.body, body);
});

test('路由节点策略 ID 优先于全局兜底', async () => {
	const store = createMockStore({
		sources: [COFFEE_SOURCE, mockSource('hanshuang', '寒霜正文')],
		bindings: [],
	});
	const injector = new StrategyInjector(store);
	const body = { model: 'gpt-4', messages: [{ role: 'user', content: 'hi' }] };
	const result = await injector.inject({
		...baseInput,
		body,
		routeStrategyId: 'hanshuang',
	});

	assert.equal(result.result.injected, true);
	assert.equal(result.result.strategy?.sourceId, 'hanshuang');
});

test('响应头包含策略来源与模板 ID', async () => {
	const injector = new StrategyInjector(await keyedStore('sk-test-key', 'gpt-4'));
	const body = { model: 'gpt-4', messages: [{ role: 'user', content: 'hi' }] };
	const result = await injector.inject({ ...baseInput, body });

	assert.equal(result.result.responseHeaderValue, 'coldcoffee:tpl-001:replace');
});

test('body 超阈值时降级透传但仍报告生效策略', async () => {
	const injector = new StrategyInjector(await keyedStore('sk-test-key', 'gpt-4'));
	const huge = 'x'.repeat(250_000);
	const body = { model: 'gpt-4', messages: [{ role: 'user', content: huge }] };
	const result = await injector.inject({ ...baseInput, body });

	assert.equal(result.result.injected, false);
	assert.equal(result.body, body);
	assert.equal(result.result.strategy?.sourceId, 'coldcoffee');
	assert.equal(result.result.responseHeaderValue, 'coldcoffee:tpl-001:replace');
});
