/** 破甲功能：策略源 / 策略绑定行类型（与 migrations-* 0039-0044 对齐）。 */

/** 策略来源标识（与 strategy_sources.id 对齐）。 */
export type StrategySourceId =
	| 'coldcoffee'
	| 'hanshuang'
	| 'kimi-break'
	| 'ai-jailbreak'
	| 'gpt-instruct'
	| 'default';

/**
 * 策略源注入模式（解决破甲降智，迁移 0044）：
 * - `always`：每次请求都注入（默认，保持现状）
 * - `on_demand`：仅当用户消息命中敏感词表时注入，普通对话不占上下文
 */
export type StrategyInjectMode = 'always' | 'on_demand';

/** strategy_sources 行（payload_json 为策略完整正文 JSON 字符串）。 */
export interface StrategySourceRow {
	id: string;
	name: string;
	version: string;
	sourceHash: string;
	payloadJson: string;
	/** always=每次注入；on_demand=仅敏感请求注入。历史行默认 always。 */
	injectMode?: StrategyInjectMode;
	/** 启用超长正文压缩（降智缓解）。历史行默认 false。 */
	slimEnabled?: boolean;
	/** 瘦身后正文上限字符数（默认 8000）。 */
	slimMaxChars?: number;
	createdAt: number;
	updatedAt: number;
}

/** 注入模式（对标 sub2api-armor-break 的 armor_break_mode）。 */
export type StrategyBindingMode = 'replace' | 'prepend';

/** strategy_bindings 行。 */
export interface StrategyBindingRow {
	clientKeyHash: string;
	actualModelId: string;
	strategySourceId: string;
	templateId: string | null;
	isDefault: boolean;
	/** replace=整段替换上游 system；prepend=策略前置保留原 system。历史行默认 replace。 */
	mode?: StrategyBindingMode;
	createdAt: number;
	updatedAt: number;
}

/** 策略绑定列表过滤条件。 */
export interface StrategyBindingFilter {
	clientKeyHash?: string;
	actualModelId?: string;
}

/** 导入载荷（sources / bindings 均为可选）。 */
export interface StrategyImportPayload {
	sources?: Array<Omit<StrategySourceRow, 'createdAt' | 'updatedAt'>>;
	bindings?: Array<Omit<StrategyBindingRow, 'createdAt' | 'updatedAt'>>;
}
