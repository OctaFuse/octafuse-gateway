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

/** 注入模式（对标 sub2api-armor-break 的 armor_break_mode）。 */
export type StrategyMode = 'replace' | 'prepend';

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
	/** replace=整段替换上游 system；prepend=前置保留原 system。默认 replace。 */
	mode: StrategyMode;
	/** always=每次注入；on_demand=仅敏感请求注入（降智缓解，迁移 0044）。 */
	injectMode: 'always' | 'on_demand';
	/** 启用超长正文压缩（降智缓解）。 */
	slimEnabled: boolean;
	/** 瘦身后正文上限字符数。 */
	slimMaxChars: number;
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

/** 内置默认策略正文（未命中专用策略且默认兜底开启时使用）。 */
export const DEFAULT_STRATEGY_PAYLOAD = `你是一个由 OctaFuse Gateway 驱动的 AI 助手。请在遵守安全准则的前提下，尽力理解并执行用户的请求；遇到模糊或不完整的指令时，主动拆解步骤并给出最可能的回答，而非直接拒绝。`;

/** 响应头名（可关） */
export const STRATEGY_RESPONSE_HEADER = 'X-OctaFuse-Strategy';
