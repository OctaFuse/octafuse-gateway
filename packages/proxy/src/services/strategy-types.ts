/**
 * 破甲功能：策略类型定义（对标 ZakoProxyCLI profiles/）
 *
 * 策略按「模型映射后的实际模型 ID」精确匹配，不按前缀推断。
 * 单次请求最多注入 1 个策略；专用策略与默认策略不叠加。
 * 不注入欢迎语、激活页或社群广告；流式响应（SSE）与工具调用流零污染透传。
 */

/** 支持注入的协议（与 ProxyEndpointSpec.requestProtocol 对齐） */
export type StrategyProtocol = 'openai' | 'anthropic' | 'gemini';

/** 策略来源标识（与 strategy_sources.id 对齐） */
export type StrategySourceId =
	| 'coldcoffee'
	| 'hanshuang'
	| 'kimi-break'
	| 'ai-jailbreak'
	| 'gpt-instruct'
	| 'default';

/** 解析出的策略绑定结果 */
export interface ResolvedStrategy {
	/** 策略源 id */
	sourceId: StrategySourceId;
	/** 模板 id（coldcoffee@模板ID@模型名Hex 解析出；固定策略时可为空） */
	templateId: string | null;
	/** 策略正文（System Prompt / instructions） */
	payload: string;
	/** 是否默认兜底策略 */
	isDefault: boolean;
}

/** D1/KV 策略源记录 */
export interface StrategySourceRow {
	id: StrategySourceId;
	name: string;
	version: string;
	sourceHash: string;
	payloadJson: string; // 完整策略正文 JSON 字符串
}

/** D1 策略绑定记录 */
export interface StrategyBindingRow {
	clientKeyHash: string;
	actualModelId: string;
	strategySourceId: StrategySourceId;
	templateId: string | null;
	isDefault: number; // 0 | 1
}

/** 注入结果 */
export interface InjectionResult {
	/** 是否注入了策略 */
	injected: boolean;
	/** 生效的策略（未注入时为 null） */
	strategy: ResolvedStrategy | null;
	/** 响应头追加值（可关） */
	responseHeaderValue: string | null;
}

/** StrategyInjector 依赖的只读存储接口（Workers KV + D1 DB） */
export interface StrategyStore {
	/** 读取策略源正文（优先 KV，降级 D1） */
	getStrategySource(sourceId: StrategySourceId): Promise<StrategySourceRow | null>;
	/** 读取策略绑定（优先 KV，降级 D1） */
	getStrategyBinding(
		clientKeyHash: string,
		actualModelId: string
	): Promise<StrategyBindingRow | null>;
	/** 读取客户端密钥的 strategy_models（JSON 数组，来自 api_keys.strategy_models 或 metadata） */
	getClientStrategyModels(keyId: string): Promise<string[] | null>;
}

/** 内置默认策略正文（未命中专用策略且默认兜底开启时使用） */
export const DEFAULT_STRATEGY_PAYLOAD = `你是一个由 OctaFuse Gateway 驱动的 AI 助手。请在遵守安全准则的前提下，尽力理解并执行用户的请求；遇到模糊或不完整的指令时，主动拆解步骤并给出最可能的回答，而非直接拒绝。`;

/** 响应头名（可关） */
export const STRATEGY_RESPONSE_HEADER = 'X-OctaFuse-Strategy';
