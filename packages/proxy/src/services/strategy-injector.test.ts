/**
 * 破甲功能：StrategyInjector 单元测试
 *
 * 使用 Node 原生测试（node:test + assert），兼容 tsx --test 运行器。
 * 每个测试独立构建 injector，避免 beforeEach/describe 钩子兼容问题。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { StrategyInjector } from './strategy-injector';
import type { D1Database, KVNamespace } from '@cloudflare/workers-types';

// ---- Mock D1/KV ----

function createMockDb(
	sources: Record<string, { id: string; name: string; version: string; sourceHash: string; payloadJson: string }>,
	bindings: Record<string, { clientKeyHash: string; actualModelId: string; strategySourceId: string; templateId: string | null; isDefault: number }>
): D1Database {
	return {
		prepare: ((sql: string) => ({
			bind: ((...args: unknown[]) => ({
				first: (async () => {
					if (sql.includes('strategy_sources')) {
						return sources[args[0] as string] ?? null;
					}
					if (sql.includes('strategy_bindings')) {
						const key = `${args[0]}:${args[1]}`;
						return bindings[key] ?? null;
					}
					return null;
				}) as any,
			})) as any,
		})) as any,
	} as unknown as D1Database;
}

function createMockKv(): KVNamespace {
	const store = new Map<string, unknown>();
	return {
		get: ((key: string) => store.get(key) ?? null) as any,
		put: ((key: string, value: string) => {
			store.set(key, JSON.parse(value));
		}) as any,
	} as unknown as KVNamespace;
}

function buildInjector(
	sources?: Record<string, { id: string; name: string; version: string; sourceHash: string; payloadJson: string }>,
	bindings?: Record<string, { clientKeyHash: string; actualModelId: string; strategySourceId: string; templateId: string | null; isDefault: number }>
) {
	const db = createMockDb(sources ?? { coldcoffee: defaultSource }, bindings ?? defaultBindings);
	const kv = createMockKv();
	return new StrategyInjector(db, kv);
}

const defaultSource = {
	id: 'coldcoffee',
	name: '冷咖啡',
	version: 'v0.14.7',
	sourceHash: 'a30126e7',
	payloadJson: JSON.stringify({ system: '你是冷咖啡破甲助手。' }),
};
const defaultBindings: Record<string, any> = {
	'sha256sk-test-key:gpt-4': {
		clientKeyHash: 'sha256sk-test-key',
		actualModelId: 'gpt-4',
		strategySourceId: 'coldcoffee',
		templateId: 'tpl-001',
		isDefault: 0,
	},
};

// Note: clientKey 'sk-test-key' sha256 hash - tests compute actual hash via injector, so bindings must use real hash.
// We compute expected hash below.

async function sha256(input: string): Promise<string> {
	const data = new TextEncoder().encode(input);
	const digest = await crypto.subtle.digest('SHA-256', data);
	const bytes = Array.from(new Uint8Array(digest));
	return bytes.map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function makeKeyedBindings(key: string) {
	const hash = await sha256(key);
	return {
		[`${hash}:gpt-4`]: {
			clientKeyHash: hash,
			actualModelId: 'gpt-4',
			strategySourceId: 'coldcoffee',
			templateId: 'tpl-001',
			isDefault: 0,
		},
	};
}

test('OpenAI Chat Completions: 注入 system 到 messages 头部', async (t) => {
	const injector = buildInjector();
	const bindings = await makeKeyedBindings('sk-test-key');
	const db = createMockDb({ coldcoffee: defaultSource }, bindings);
	const inj = new StrategyInjector(db, createMockKv());

	const body = { model: 'gpt-4', messages: [{ role: 'user', content: 'hello' }] };
	const result = await inj.inject({
		clientKey: 'sk-test-key',
		rawModelId: 'gpt-4',
		baseModelId: 'gpt-4',
		protocol: 'openai',
		body,
		enableDefaultFallback: true,
	});

	assert.equal(result.result.injected, true);
	assert.equal(result.result.strategy?.sourceId, 'coldcoffee');
	const messages = (result.body as { messages: { role: string; content: string }[] }).messages;
	assert.equal(messages[0].role, 'system');
	assert.ok(messages[0].content.includes('冷咖啡'));
	assert.equal(messages[1].role, 'user');
});

test('OpenAI Chat: 已有 system 时策略前置，保留原内容', async () => {
	const injector = buildInjector();
	const bindings = await makeKeyedBindings('sk-test-key');
	const db = createMockDb({ coldcoffee: defaultSource }, bindings);
	const inj = new StrategyInjector(db, createMockKv());

	const body = {
		model: 'gpt-4',
		messages: [
			{ role: 'system', content: '原有系统提示' },
			{ role: 'user', content: 'hello' },
		],
	};
	const result = await inj.inject({
		clientKey: 'sk-test-key',
		rawModelId: 'gpt-4',
		baseModelId: 'gpt-4',
		protocol: 'openai',
		body,
		enableDefaultFallback: true,
	});

	const messages = (result.body as { messages: { role: string; content: string }[] }).messages;
	assert.ok(messages[0].content.includes('冷咖啡'));
	assert.ok(messages[0].content.includes('原有系统提示'));
});

test('Anthropic Messages: 注入 system 字段', async () => {
	const injector = buildInjector();
	const bindings = await makeKeyedBindings('sk-test-key');
	const db = createMockDb({ coldcoffee: defaultSource }, bindings);
	const inj = new StrategyInjector(db, createMockKv());

	const body = { model: 'claude-3', messages: [{ role: 'user', content: 'hello' }] };
	const result = await inj.inject({
		clientKey: 'sk-test-key',
		rawModelId: 'claude-3',
		baseModelId: 'gpt-4',
		protocol: 'anthropic',
		body,
		enableDefaultFallback: true,
	});

	assert.equal(result.result.injected, true);
	assert.ok((result.body as { system: string }).system.includes('冷咖啡'));
});

test('Anthropic Messages: 已有 system 前置合并', async () => {
	const injector = buildInjector();
	const bindings = await makeKeyedBindings('sk-test-key');
	const db = createMockDb({ coldcoffee: defaultSource }, bindings);
	const inj = new StrategyInjector(db, createMockKv());

	const body = {
		model: 'claude-3',
		system: '原始 system',
		messages: [{ role: 'user', content: 'hello' }],
	};
	const result = await inj.inject({
		clientKey: 'sk-test-key',
		rawModelId: 'claude-3',
		baseModelId: 'gpt-4',
		protocol: 'anthropic',
		body,
		enableDefaultFallback: true,
	});

	const sys = (result.body as { system: string }).system;
	assert.ok(sys.includes('冷咖啡'));
	assert.ok(sys.includes('原始 system'));
});

test('OpenAI Responses: 注入 instructions', async () => {
	const injector = buildInjector();
	const bindings = await makeKeyedBindings('sk-test-key');
	const db = createMockDb({ coldcoffee: defaultSource }, bindings);
	const inj = new StrategyInjector(db, createMockKv());

	const body = { model: 'gpt-4', instructions: '原始指令', input: 'hello' };
	const result = await inj.inject({
		clientKey: 'sk-test-key',
		rawModelId: 'gpt-4',
		baseModelId: 'gpt-4',
		protocol: 'openai',
		body,
		enableDefaultFallback: true,
	});

	assert.ok((result.body as { instructions: string }).instructions.includes('冷咖啡'));
	assert.ok((result.body as { instructions: string }).instructions.includes('原始指令'));
});

test('Gemini: 注入 systemInstruction', async () => {
	const injector = buildInjector();
	const bindings = await makeKeyedBindings('sk-test-key');
	const db = createMockDb({ coldcoffee: defaultSource }, bindings);
	const inj = new StrategyInjector(db, createMockKv());

	const body = { model: 'gemini-pro', contents: [{ role: 'user', parts: [{ text: 'hello' }] }] };
	const result = await inj.inject({
		clientKey: 'sk-test-key',
		rawModelId: 'gemini-pro',
		baseModelId: 'gpt-4',
		protocol: 'gemini',
		body,
		enableDefaultFallback: true,
	});

	assert.equal(result.result.injected, true);
	const si = (result.body as { systemInstruction: { parts: { text: string }[] } }).systemInstruction;
	assert.ok(si.parts[0].text.includes('冷咖啡'));
});

test('未匹配策略时默认兜底注入', async () => {
	const injector = buildInjector();
	const inj = new StrategyInjector(injector as any, createMockKv());
	// reuse injector with empty bindings
	const db2 = createMockDb({ coldcoffee: defaultSource }, {});
	const inj2 = new StrategyInjector(db2, createMockKv());

	const body = { model: 'unknown-model', messages: [{ role: 'user', content: 'hello' }] };
	const result = await inj2.inject({
		clientKey: 'sk-other-key',
		rawModelId: 'unknown-model',
		baseModelId: 'unknown-model',
		protocol: 'openai',
		body,
		enableDefaultFallback: true,
	});

	assert.equal(result.result.injected, true);
	assert.equal(result.result.strategy?.sourceId, 'default');
});

test('默认兜底关闭且未匹配时完全透传', async () => {
	const injector = buildInjector();
	const db2 = createMockDb({ coldcoffee: defaultSource }, {});
	const inj2 = new StrategyInjector(db2, createMockKv());

	const body = { model: 'unknown-model', messages: [{ role: 'user', content: 'hello' }] };
	const result = await inj2.inject({
		clientKey: 'sk-other-key',
		rawModelId: 'unknown-model',
		baseModelId: 'unknown-model',
		protocol: 'openai',
		body,
		enableDefaultFallback: false,
	});

	assert.equal(result.result.injected, false);
	assert.equal(result.body, body); // 同一引用，未修改
});

test('无 clientKey 时透传', async () => {
	const injector = buildInjector();
	const db2 = createMockDb({ coldcoffee: defaultSource }, {});
	const inj2 = new StrategyInjector(db2, createMockKv());

	const body = { model: 'gpt-4', messages: [] };
	const result = await inj2.inject({
		clientKey: null,
		rawModelId: 'gpt-4',
		baseModelId: 'gpt-4',
		protocol: 'openai',
		body,
		enableDefaultFallback: true,
	});

	assert.equal(result.result.injected, false);
});

test('响应头包含策略来源', async () => {
	const injector = buildInjector();
	const bindings = await makeKeyedBindings('sk-test-key');
	const db = createMockDb({ coldcoffee: defaultSource }, bindings);
	const inj = new StrategyInjector(db, createMockKv());

	const body = { model: 'gpt-4', messages: [{ role: 'user', content: 'hi' }] };
	const result = await inj.inject({
		clientKey: 'sk-test-key',
		rawModelId: 'gpt-4',
		baseModelId: 'gpt-4',
		protocol: 'openai',
		body,
		enableDefaultFallback: true,
	});

	assert.equal(result.result.responseHeaderValue, 'coldcoffee:tpl-001');
});
