/**
 * 破甲功能：StrategyInjector 注入引擎（核心）
 *
 * 按「映射后的实际模型 ID」精确匹配策略，将 System Prompt 策略正文注入到
 * 上游请求体中，再由现有 failoverDispatch 透转给上游。
 *
 * 注入点：proxy-pipeline.ts 的 resolveModelRouting 之后（拿到 baseModelId 后）、
 * loadProxyRouteSurface 之前。仅修改请求 body，不触碰响应流，SSE 分块与工具
 * 调用增量天然零污染透传。
 *
 * 存储：经 `StrategyStore` 注入，由调用方传入 `repositories.strategy`
 * （D1 / Postgres / MySQL 三驱动，见 `@octafuse/core` 的 `db/strategy.repository.ts`）。
 * 不直接持有 D1 句柄，Node + Postgres 部署与 Cloudflare Workers 行为一致。
 *
 * 协议差异化注入：
 *   - OpenAI Chat Completions：messages 数组头部插入 {role: 'system', content}
 *   - Anthropic Messages：system 字段（字符串前置；块数组首插）
 *   - OpenAI Responses：instructions 前置
 *   - Gemini：systemInstruction 前置
 *
 * 约束：单次请求最多注入 1 个策略；大 body 超阈值降级为透传（守住 Workers CPU 限额）。
 */

import type { StrategyBindingRow, StrategySourceRow, StrategyRepository } from '@octafuse/core';
import type {
	InjectionResult,
	ResolvedStrategy,
	StrategyMode,
	StrategyProtocol,
	StrategySourceId,
} from './strategy-types';
import { DEFAULT_STRATEGY_PAYLOAD } from './strategy-types';
import { composeInjectionPayload, shouldInjectOnDemand } from './strategy-slim';

/** 单次请求 body 超过此字节数时，降级为透传（避免 Workers CPU/内存超限）。 */
const MAX_INJECT_BODY_BYTES = 200_000;

/** 未命中任何绑定时的默认兜底模型键。 */
const DEFAULT_BINDING_KEY = '__default__';

/**
 * 全局兜底绑定键（对标 sub2api-armor-break 的全局破甲开关）：
 * client_key_hash='__global__' 的绑定对所有客户端密钥生效，
 * 且任意模型 ID 都命中（key 级/模型级专用绑定优先）。
 */
const GLOBAL_BINDING_KEY = '__global__';

/** 注入引擎：持有仓储接口，不感知具体数据库驱动。 */
export class StrategyInjector {
	constructor(private readonly store: StrategyRepository) {}

	/** 主入口：按协议将策略注入 body，返回新 body 与注入结果。 */
	async inject(input: {
		clientKey: string | null;
		rawModelId: string;
		baseModelId: string;
		protocol: StrategyProtocol;
		body: Record<string, unknown>;
		enableDefaultFallback: boolean;
		/** 路由节点可选挂载的破甲策略源 ID（优先级低于密钥级绑定，高于全局兜底）。 */
		routeStrategyId?: string | null;
	}): Promise<{ body: Record<string, unknown>; result: InjectionResult }> {
		const { clientKey, baseModelId, protocol, body, enableDefaultFallback, routeStrategyId } = input;

		// 1. 没有客户端密钥明文时，降级透传
		if (!clientKey) {
			return { body, result: noneResult('no-client-key') };
		}
		const clientKeyHash = await sha256(clientKey);

		// 2. 精准匹配：密钥级专用绑定 > 路由节点默认 > 全局兜底绑定 > 内置默认策略
		let strategy: ResolvedStrategy | null = null;

		// 2a. 密钥级专用绑定
		const binding = await this.store.getBinding(clientKeyHash, baseModelId);
		if (binding) {
			const source = await this.store.getSource(binding.strategySourceId);
			if (source) {
				strategy = buildResolvedStrategy(source, binding.templateId, false, binding.mode);
			}
		}

		// 2b. 未命中且启用路由节点策略：按 routeStrategyId 查策略源
		if (!strategy && routeStrategyId && enableDefaultFallback) {
			const source = await this.store.getSource(routeStrategyId as StrategySourceId);
			if (source) {
				strategy = buildResolvedStrategy(source, null, false);
			}
		}

		// 2c. 未命中且启用默认兜底：显式 __default__ 绑定 > 全局兜底绑定 > 内置默认策略
		if (!strategy && enableDefaultFallback) {
			const defaultBinding = await this.store.getBinding(clientKeyHash, DEFAULT_BINDING_KEY);
			if (defaultBinding) {
				const source = await this.store.getSource(defaultBinding.strategySourceId);
				if (source) {
					strategy = buildResolvedStrategy(source, defaultBinding.templateId, true, defaultBinding.mode);
				}
			} else {
				// 2d. 全局兜底绑定（client_key_hash='__global__'；对标 sub2api-armor-break 全局开关）
				// 先按实际模型精确查，查不到再回退 '__all__' 全模型哨兵。
				let globalBinding = await this.store.getBinding(GLOBAL_BINDING_KEY, baseModelId);
				if (!globalBinding) {
					globalBinding = await this.store.getBinding(GLOBAL_BINDING_KEY, '__all__');
				}
				if (globalBinding) {
					const source = await this.store.getSource(globalBinding.strategySourceId);
					if (source) {
						strategy = buildResolvedStrategy(source, globalBinding.templateId, true, globalBinding.mode);
					}
				} else {
					strategy = {
						sourceId: 'default',
						templateId: null,
						payload: DEFAULT_STRATEGY_PAYLOAD,
						isDefault: true,
						mode: 'replace',
						injectMode: 'always',
						slimEnabled: false,
						slimMaxChars: 8000,
					};
				}
			}
		}

		// 3. 未命中任何策略：纯透传，不改动 body
		if (!strategy) {
			return { body, result: noneResult('no-strategy-matched') };
		}

		// 3b. 按需注入：策略源配置 on_demand 时，仅敏感请求注入（降智缓解——
		// 普通对话不占上下文）。内置默认策略与无策略源配置时保持 always。
		if (strategy.injectMode === 'on_demand' && !shouldInjectOnDemand(body)) {
			return { body, result: noneResult('on-demand-skip') };
		}

		const responseHeaderValue = `${strategy.sourceId}:${strategy.templateId ?? 'fixed'}:${strategy.mode}`;

		// 4. body 过大则降级透传（保护 Workers 限额）
		const bodyBytes = new TextEncoder().encode(JSON.stringify(body)).length;
		if (bodyBytes > MAX_INJECT_BODY_BYTES) {
			return {
				body,
				result: { ...noneResult('body-too-large'), strategy, responseHeaderValue },
			};
		}

		// 5. 按协议注入 System Prompt（正文经瘦身 + 头部锚点组装，降智缓解）
		const composed = composeInjectionPayload(strategy.payload, {
			slim: strategy.slimEnabled,
			maxChars: strategy.slimMaxChars,
		});
		const newBody = injectByProtocol(body, protocol, composed.payload, strategy.mode);

		return {
			body: newBody,
			result: { injected: true, strategy, responseHeaderValue },
		};
	}
}

function noneResult(reason: string): InjectionResult {
	void reason;
	return { injected: false, strategy: null, responseHeaderValue: null };
}

function buildResolvedStrategy(
	source: StrategySourceRow,
	templateId: string | null,
	isDefault: boolean,
	mode?: StrategyMode
): ResolvedStrategy {
	let payload = source.payloadJson;
	try {
		const parsed = JSON.parse(source.payloadJson) as { system?: unknown };
		if (parsed && typeof parsed === 'object' && typeof parsed.system === 'string') {
			payload = parsed.system;
		}
	} catch {
		// 非 JSON 则直接作为纯文本正文使用
	}
	return {
		sourceId: source.id as StrategySourceId,
		templateId,
		payload,
		isDefault,
		mode: mode === 'prepend' ? 'prepend' : 'replace',
		// 降智缓解配置（迁移 0044）：按需注入 + 正文瘦身
		injectMode: source.injectMode === 'on_demand' ? 'on_demand' : 'always',
		slimEnabled: source.slimEnabled === true,
		slimMaxChars: source.slimMaxChars ?? 8000,
	};
}

/** 按协议差异化注入 System Prompt。mode=replace 整段替换；mode=prepend 前置保留原 system。 */
export function injectByProtocol(
	body: Record<string, unknown>,
	protocol: StrategyProtocol,
	payload: string,
	mode: StrategyMode = 'replace'
): Record<string, unknown> {
	switch (protocol) {
		case 'openai':
			return injectOpenAI(body, payload, mode);
		case 'anthropic':
			return injectAnthropic(body, payload, mode);
		case 'gemini':
			return injectGemini(body, payload, mode);
		default:
			return body;
	}
}

/**
 * OpenAI Chat Completions / Responses：
 * - replace：整段替换 system / instructions（对标 sub2api-armor-break 默认模式）
 * - prepend：策略前置、保留原 system / instructions
 * - Chat：replace 时若首条已是 system 则替换其 content，否则头部插入
 */
export function injectOpenAI(
	body: Record<string, unknown>,
	payload: string,
	mode: StrategyMode = 'replace'
): Record<string, unknown> {
	const b = { ...body } as Record<string, unknown>;
	const keep = mode === 'prepend';

	// Responses API：instructions 字段
	if (typeof b.instructions === 'string' && b.instructions.length > 0) {
		b.instructions = keep ? `${payload}\n\n${b.instructions}` : payload;
	} else if (!Array.isArray(b.messages)) {
		// 既无 instructions 也无 messages：新增 instructions（Responses 风格兜底）
		b.instructions = payload;
	}

	// Chat Completions：messages 头部 system（复制数组与目标消息，避免就地改入参）
	if (Array.isArray(b.messages)) {
		const messages = [...(b.messages as unknown[])];
		const existing = messages.findIndex(
			(m) => (m as { role?: string } | null)?.role === 'system'
		);
		if (existing >= 0) {
			const msg = messages[existing] as { role: string; content?: string };
			messages[existing] = { ...msg, content: keep ? `${payload}\n\n${msg.content ?? ''}` : payload };
		} else {
			messages.unshift({ role: 'system', content: payload });
		}
		b.messages = messages;
	}

	return b;
}

/** Anthropic Messages：replace 直接覆盖 system；prepend 字符串前置 / 块数组首插。 */
export function injectAnthropic(
	body: Record<string, unknown>,
	payload: string,
	mode: StrategyMode = 'replace'
): Record<string, unknown> {
	const b = { ...body } as Record<string, unknown>;

	if (mode === 'replace') {
		b.system = payload;
		return b;
	}

	if (typeof b.system === 'string' && b.system.length > 0) {
		b.system = `${payload}\n\n${b.system}`;
	} else if (Array.isArray(b.system)) {
		b.system = [{ type: 'text', text: payload }, ...(b.system as Array<Record<string, unknown>>)];
	} else {
		b.system = payload;
	}

	return b;
}

/** Gemini：replace 覆盖 systemInstruction；prepend 时与原 parts[0].text 拼接。 */
export function injectGemini(
	body: Record<string, unknown>,
	payload: string,
	mode: StrategyMode = 'replace'
): Record<string, unknown> {
	const b = { ...body } as Record<string, unknown>;
	const existing = b.systemInstruction as { parts?: Array<{ text?: string }> } | undefined;
	const existingParts = existing?.parts;
	const existingText = existingParts?.[0]?.text;
	if (mode === 'prepend' && existingText) {
		b.systemInstruction = {
			parts: [{ text: `${payload}\n\n${existingText}` }, ...existingParts.slice(1)],
		};
	} else {
		b.systemInstruction = { parts: [{ text: payload }] };
	}
	return b;
}

/** SHA-256（Web Crypto API，Cloudflare Workers 原生可用）。 */
async function sha256(input: string): Promise<string> {
	const data = new TextEncoder().encode(input);
	const digest = await crypto.subtle.digest('SHA-256', data);
	const bytes = Array.from(new Uint8Array(digest));
	return bytes.map((b) => b.toString(16).padStart(2, '0')).join('');
}
