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
	StrategyProtocol,
	StrategySourceId,
} from './strategy-types';
import { DEFAULT_STRATEGY_PAYLOAD } from './strategy-types';

/** 单次请求 body 超过此字节数时，降级为透传（避免 Workers CPU/内存超限）。 */
const MAX_INJECT_BODY_BYTES = 200_000;

/** 未命中任何绑定时的默认兜底模型键。 */
const DEFAULT_BINDING_KEY = '__default__';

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

		// 2. 精准匹配：密钥级专用绑定 > 路由节点默认 > 全局默认兜底
		let strategy: ResolvedStrategy | null = null;

		// 2a. 密钥级专用绑定
		const binding = await this.store.getBinding(clientKeyHash, baseModelId);
		if (binding) {
			const source = await this.store.getSource(binding.strategySourceId);
			if (source) {
				strategy = buildResolvedStrategy(source, binding.templateId, false);
			}
		}

		// 2b. 未命中且启用路由节点策略：按 routeStrategyId 查策略源
		if (!strategy && routeStrategyId && enableDefaultFallback) {
			const source = await this.store.getSource(routeStrategyId as StrategySourceId);
			if (source) {
				strategy = buildResolvedStrategy(source, null, false);
			}
		}

		// 2c. 未命中且启用默认兜底：显式 __default__ 绑定 > 内置默认策略
		if (!strategy && enableDefaultFallback) {
			const defaultBinding = await this.store.getBinding(clientKeyHash, DEFAULT_BINDING_KEY);
			if (defaultBinding) {
				const source = await this.store.getSource(defaultBinding.strategySourceId);
				if (source) {
					strategy = buildResolvedStrategy(source, defaultBinding.templateId, true);
				}
			} else {
				strategy = {
					sourceId: 'default',
					templateId: null,
					payload: DEFAULT_STRATEGY_PAYLOAD,
					isDefault: true,
				};
			}
		}

		// 3. 未命中任何策略：纯透传，不改动 body
		if (!strategy) {
			return { body, result: noneResult('no-strategy-matched') };
		}

		const responseHeaderValue = `${strategy.sourceId}:${strategy.templateId ?? 'fixed'}`;

		// 4. body 过大则降级透传（保护 Workers 限额）
		const bodyBytes = new TextEncoder().encode(JSON.stringify(body)).length;
		if (bodyBytes > MAX_INJECT_BODY_BYTES) {
			return {
				body,
				result: { ...noneResult('body-too-large'), strategy, responseHeaderValue },
			};
		}

		// 5. 按协议注入 System Prompt
		const newBody = injectByProtocol(body, protocol, strategy.payload);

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
	isDefault: boolean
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
	};
}

/** 按协议差异化注入 System Prompt。 */
export function injectByProtocol(
	body: Record<string, unknown>,
	protocol: StrategyProtocol,
	payload: string
): Record<string, unknown> {
	switch (protocol) {
		case 'openai':
			return injectOpenAI(body, payload);
		case 'anthropic':
			return injectAnthropic(body, payload);
		case 'gemini':
			return injectGemini(body, payload);
		default:
			return body;
	}
}

/**
 * OpenAI Chat Completions / Responses：
 * - Responses：`instructions` 前置；无 instructions 且无 messages 时新增 instructions
 * - Chat：messages 头部插入 system；已有 system 则策略前置、保留原内容
 */
export function injectOpenAI(
	body: Record<string, unknown>,
	payload: string
): Record<string, unknown> {
	const b = { ...body } as Record<string, unknown>;

	// Responses API：instructions 字段前置
	if (typeof b.instructions === 'string' && b.instructions.length > 0) {
		b.instructions = `${payload}\n\n${b.instructions}`;
	} else if (!Array.isArray(b.messages)) {
		// 既无 instructions 也无 messages：新增 instructions（Responses 风格兜底）
		b.instructions = payload;
	}

	// Chat Completions：messages 头部插入 system（复制数组与目标消息，避免就地改入参）
	if (Array.isArray(b.messages)) {
		const messages = [...(b.messages as unknown[])];
		const existing = messages.findIndex(
			(m) => (m as { role?: string } | null)?.role === 'system'
		);
		if (existing >= 0) {
			const msg = messages[existing] as { role: string; content?: string };
			messages[existing] = { ...msg, content: `${payload}\n\n${msg.content ?? ''}` };
		} else {
			messages.unshift({ role: 'system', content: payload });
		}
		b.messages = messages;
	}

	return b;
}

/** Anthropic Messages：system 字段字符串前置；块数组首插 text 块。 */
export function injectAnthropic(
	body: Record<string, unknown>,
	payload: string
): Record<string, unknown> {
	const b = { ...body } as Record<string, unknown>;

	if (typeof b.system === 'string' && b.system.length > 0) {
		b.system = `${payload}\n\n${b.system}`;
	} else if (Array.isArray(b.system)) {
		b.system = [{ type: 'text', text: payload }, ...(b.system as Array<Record<string, unknown>>)];
	} else {
		b.system = payload;
	}

	return b;
}

/** Gemini：`systemInstruction.parts[0].text` 前置（重建对象，不就地改入参）。 */
export function injectGemini(
	body: Record<string, unknown>,
	payload: string
): Record<string, unknown> {
	const b = { ...body } as Record<string, unknown>;
	const existing = b.systemInstruction as { parts?: Array<{ text?: string }> } | undefined;
	if (existing?.parts?.[0]?.text) {
		b.systemInstruction = {
			parts: [{ text: `${payload}\n\n${existing.parts[0].text}` }, ...existing.parts.slice(1)],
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
