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
 * 协议差异化注入：
 *   - OpenAI Chat Completions：messages 数组头部插入 {role: 'system', content}
 *   - Anthropic Messages：system 字段（字符串前置；块数组首插）
 *   - OpenAI Responses：instructions 前置
 *   - Gemini：systemInstruction 前置
 *
 * 约束：单次请求最多注入 1 个策略；大 body 超阈值降级为透传（守住 Workers CPU 限额）。
 */

import type { D1Database, KVNamespace } from '@cloudflare/workers-types';
import type {
	InjectionResult,
	ResolvedStrategy,
	StrategyBindingRow,
	StrategyProtocol,
	StrategySourceId,
	StrategySourceRow,
	StrategyStore,
} from './strategy-types';
import { DEFAULT_STRATEGY_PAYLOAD, STRATEGY_RESPONSE_HEADER } from './strategy-types';

/** 单次请求 body 超过此字节数时，降级为透传（避免 Workers CPU/内存超限） */
const MAX_INJECT_BODY_BYTES = 200_000;

/** 已有 system 内容的保留策略：策略正文前置，不覆盖用户/原有 system */
export class StrategyInjector {
	private db: D1Database;
	private kv?: KVNamespace;

	constructor(db: D1Database, kv?: KVNamespace) {
		this.db = db;
		this.kv = kv;
	}

	/** 主入口：按协议将策略注入 body，返回新 body 与注入结果 */
	async inject(
		input: {
			clientKey: string | null;
			rawModelId: string;
			baseModelId: string;
			protocol: StrategyProtocol;
			body: Record<string, unknown>;
			enableDefaultFallback: boolean;
			/** 路由节点可选挂载的破甲策略源 ID（优先级低于密钥级绑定，高于全局兜底） */
			routeStrategyId?: string | null;
		}
	): Promise<{ body: Record<string, unknown>; result: InjectionResult }> {
		const { clientKey, baseModelId, protocol, body, enableDefaultFallback, routeStrategyId } = input;

		// 1. 未启用 D1 时，完全透传
		if (!this.db) {
			return { body, result: this.noneResult('no-d1-binding') };
		}

		// 2. 没有客户端密钥明文时，降级透传
		if (!clientKey) {
			return { body, result: this.noneResult('no-client-key') };
		}
		const clientKeyHash = await sha256(clientKey);

		// 3. 精准匹配：密钥级专用绑定 > 路由节点默认 > 全局默认兜底
		let strategy: ResolvedStrategy | null = null;

		// 3a. 密钥级专用绑定
		const binding = await this.getBinding(clientKeyHash, baseModelId);
		if (binding) {
			const source = await this.getSource(binding.strategySourceId);
			if (source) {
				strategy = this.buildResolvedStrategy(source, binding, false);
			}
		}

		// 3b. 未命中且启用路由节点策略：按 routeStrategyId 查策略源
		if (!strategy && routeStrategyId && enableDefaultFallback) {
			const source = await this.getSource(routeStrategyId as StrategySourceId);
			if (source) {
				strategy = {
					sourceId: source.id as StrategySourceId,
					templateId: null,
					payload: source.payloadJson,
					isDefault: false,
				};
			}
		}

		// 3c. 未命中且启用默认兜底：检查 api_keys.strategy_models 或内置默认策略
		if (!strategy && enableDefaultFallback) {
			const defaultBinding = await this.getBinding(clientKeyHash, '__default__');
			if (defaultBinding) {
				const source = await this.getSource(defaultBinding.strategySourceId);
				if (source) {
					strategy = this.buildResolvedStrategy(source, defaultBinding, true);
				}
			} else {
				// 内置默认策略（不依赖数据库）
				strategy = {
					sourceId: 'default',
					templateId: null,
					payload: DEFAULT_STRATEGY_PAYLOAD,
					isDefault: true,
				};
			}
		}

		// 4. 未命中任何策略：纯透传，不改动 body
		if (!strategy) {
			return { body, result: this.noneResult('no-strategy-matched') };
		}

		// 5. body 过大则降级透传（保护 Workers 限额）
		const bodyBytes = new TextEncoder().encode(JSON.stringify(body)).length;
		if (bodyBytes > MAX_INJECT_BODY_BYTES) {
			return {
				body,
				result: {
					...this.noneResult('body-too-large'),
					strategy,
					responseHeaderValue: `${strategy.sourceId}:${strategy.templateId ?? 'fixed'}`,
				},
			};
		}

		// 6. 按协议注入 System Prompt
		const newBody = this.injectByProtocol(body, protocol, strategy.payload);

		return {
			body: newBody,
			result: {
				injected: true,
				strategy,
				responseHeaderValue: `${strategy.sourceId}:${strategy.templateId ?? 'fixed'}`,
			},
		};
	}

	/** 按协议差异化注入 System Prompt */
	private injectByProtocol(
		body: Record<string, unknown>,
		protocol: StrategyProtocol,
		payload: string
	): Record<string, unknown> {
		switch (protocol) {
			case 'openai':
				return this.injectOpenAI(body, payload);
			case 'anthropic':
				return this.injectAnthropic(body, payload);
			case 'gemini':
				return this.injectGemini(body, payload);
			default:
				return body;
		}
	}

	/** OpenAI Chat Completions / Responses：messages 头部插入 system 消息；
	 *  Responses 用 instructions 字段（body.instructions 优先，其次 messages） */
	private injectOpenAI(
		body: Record<string, unknown>,
		payload: string
	): Record<string, unknown> {
		const b = { ...body } as Record<string, unknown>;

		// Responses API：instructions 字段前置
		if ((b as { instructions?: string }).instructions) {
			(b as { instructions?: string }).instructions = `${payload}\n\n${(b as { instructions?: string }).instructions}`;
		} else if (!(b as { messages?: unknown[] }).messages) {
			// 既无 instructions 也无 messages：新增 instructions（Responses 风格兜底）
			(b as { instructions?: string }).instructions = payload;
		}

		// Chat Completions：messages 头部插入 system
		const messages = (b as { messages?: unknown[] }).messages as unknown[] | undefined;
		if (Array.isArray(messages)) {
			const existingSystemIdx = messages.findIndex(
				(m) => (m as { role?: string })?.role === 'system'
			);
			const systemMsg = { role: 'system', content: payload } as Record<string, unknown>;
			if (existingSystemIdx >= 0) {
				// 已有 system：策略正文前置，保留原内容
				(messages[existingSystemIdx] as { content?: string }).content = `${
					payload
				}\n\n${(messages[existingSystemIdx] as { content?: string }).content ?? ''}`;
			} else {
				messages.unshift(systemMsg);
			}
		}

		return b as Record<string, unknown>;
	}

	/** Anthropic Messages：system 字段前置；块数组首插 */
	private injectAnthropic(
		body: Record<string, unknown>,
		payload: string
	): Record<string, unknown> {
		const b = { ...body } as Record<string, unknown>;

		if (typeof b.system === 'string' && (b.system as string).length > 0) {
			b.system = `${payload}\n\n${b.system}`;
		} else if (b.system == null) {
			b.system = payload;
		}
		// 若 system 为块数组（[{type,text}]），首插一个 text 块
		if (Array.isArray(b.system)) {
			const blocks = b.system as { type?: string; text?: string }[];
			blocks.unshift({ type: 'text', text: payload });
		}

		return b as Record<string, unknown>;
	}

	/** Gemini：systemInstruction 前置 */
	private injectGemini(
		body: Record<string, unknown>,
		payload: string
	): Record<string, unknown> {
		const b = { ...body } as Record<string, unknown>;
		const existing = (b as { systemInstruction?: { parts?: { text?: string }[] } }).systemInstruction;
		if (existing?.parts?.[0]?.text) {
			existing.parts[0].text = `${payload}\n\n${existing.parts[0].text}`;
		} else {
			(b as { systemInstruction?: { parts?: { text?: string }[] } }).systemInstruction = {
				parts: [{ text: payload }],
			};
		}
		return b as Record<string, unknown>;
	}

	private buildResolvedStrategy(
		source: StrategySourceRow,
		binding: StrategyBindingRow,
		isDefault: boolean
	): ResolvedStrategy {
		let payload = source.payloadJson;
		try {
			const parsed = JSON.parse(source.payloadJson);
			if (parsed && typeof parsed === 'object' && typeof (parsed as { system?: string }).system === 'string') {
				payload = (parsed as { system: string }).system;
			}
		} catch {
			// 非 JSON 则直接作为纯文本正文使用
		}
		return {
			sourceId: source.id as StrategySourceId,
			templateId: binding.templateId ?? null,
			payload,
			isDefault,
		};
	}

	private noneResult(reason: string): InjectionResult {
		return {
			injected: false,
			strategy: null,
			responseHeaderValue: null,
		};
	}

	// ----- D1/KV 读取（内联，避免额外依赖）-----

	private async getSource(sourceId: StrategySourceId): Promise<StrategySourceRow | null> {
		const kvKey = `strategy:${sourceId}`;
		if (this.kv) {
			try {
				const cached = await this.kv.get(kvKey, 'json');
				if (cached) return cached as StrategySourceRow;
			} catch {
				// KV 读失败降级 D1
			}
		}

		const row = await this.db
			.prepare(
				`SELECT id, name, version, source_hash AS sourceHash, payload_json AS payloadJson
				                 FROM strategy_sources WHERE id = ?1`
				)
			.bind(sourceId)
			.first<StrategySourceRow>();
		if (!row) return null;

		if (this.kv) {
			try {
				await this.kv.put(kvKey, JSON.stringify(row));
			} catch {
				// ignore
			}
		}
		return row;
	}

	private async getBinding(
		clientKeyHash: string,
		actualModelId: string
	): Promise<StrategyBindingRow | null> {
		const kvKey = `binding:${clientKeyHash}:${actualModelId}`;
		if (this.kv) {
			try {
				const cached = await this.kv.get(kvKey, 'json');
				if (cached) return cached as StrategyBindingRow;
			} catch {
				// KV 读失败降级 D1
			}
		}

		const row = await this.db
			.prepare(
				`SELECT client_key_hash AS clientKeyHash, actual_model_id AS actualModelId,
				                  strategy_source_id AS strategySourceId, template_id AS templateId,
				                  is_default AS isDefault
				                 FROM strategy_bindings
				                 WHERE client_key_hash = ?1 AND actual_model_id = ?2`
				)
			.bind(clientKeyHash, actualModelId)
			.first<StrategyBindingRow>();
		if (!row) return null;

		if (this.kv) {
			try {
				await this.kv.put(kvKey, JSON.stringify(row));
			} catch {
				// ignore
			}
		}
		return row;
	}
}

/** SHA-256（Web Crypto API，Cloudflare Workers 原生可用） */
async function sha256(input: string): Promise<string> {
	const data = new TextEncoder().encode(input);
	const digest = await crypto.subtle.digest('SHA-256', data);
	const bytes = Array.from(new Uint8Array(digest));
	return bytes.map((b) => b.toString(16).padStart(2, '0')).join('');
}
