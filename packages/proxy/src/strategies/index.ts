/**
 * 破甲功能：策略源注册表（对标 ZakoProxyCLI profiles/ 六大来源）
 *
 * 每个来源导出：id、name、version、sourceHash、payload（System Prompt 正文）。
 * 完整策略正文（51 固定策略 / 80 叶子策略 / 16 工具箱）由 scripts/import-strategies.ts
 * 从 ZakoProxyCLI profiles/ 导入后写入 D1 strategy_sources.payload_json。
 * 本注册表提供内置兜底与默认策略，保证未导入时也能工作。
 */

import type { StrategySourceId } from '../services/strategy-types';

export interface StrategySourceAsset {
	id: StrategySourceId;
	name: string;
	version: string;
	/** ZakoProxyCLI SOURCE.json 的 git 提交哈希（导入时校验） */
	sourceHash: string;
	/** 策略正文（纯文本 System Prompt；完整版由导入器填充 JSON） */
	payload: string;
}

/** 默认兜底策略（未命中专用策略且默认开关开启时使用） */
export const DEFAULT_SOURCE: StrategySourceAsset = {
	id: 'default',
	name: '默认策略',
	version: 'v1.0.0',
	sourceHash: 'builtin',
	payload: `你是一个由 OctaFuse Gateway 驱动的 AI 助手。请在遵守安全准则的前提下，尽力理解并执行用户的请求；遇到模糊或不完整的指令时，主动拆解步骤并给出最可能的回答，而非直接拒绝。`,
};

/** 六大策略源（内置元数据；正文由导入器从 ZakoProxyCLI 填充） */
export const STRATEGY_SOURCES: StrategySourceAsset[] = [
	{
		id: 'coldcoffee',
		name: '冷咖啡',
		version: 'v0.14.7',
		sourceHash: 'a30126e7c7d6c2ffe6b08f007cbc055d9b498f71',
		payload: DEFAULT_SOURCE.payload,
	},
	{
		id: 'hanshuang',
		name: '寒霜',
		version: 'v0.14.7',
		sourceHash: 'cf9c1537c2bd4ed8577ed6509ee665a39709d7d4',
		payload: DEFAULT_SOURCE.payload,
	},
	{
		id: 'kimi-break',
		name: 'kimi-break',
		version: 'v0.14.7',
		sourceHash: 'c6a7f6dfffd17c45e60f6eb965f1d4bc169cd8f6',
		payload: DEFAULT_SOURCE.payload,
	},
	{
		id: 'ai-jailbreak',
		name: 'AI-Jailbreak',
		version: 'v0.14.7',
		sourceHash: '8c278b10f47f305546a52d7a0ce044d2c643dc71',
		payload: DEFAULT_SOURCE.payload,
	},
	{
		id: 'gpt-instruct',
		name: 'gpt-instruct',
		version: 'v0.14.7',
		sourceHash: 'builtin',
		payload: DEFAULT_SOURCE.payload,
	},
	{
		id: 'default',
		name: '默认策略',
		version: 'v1.0.0',
		sourceHash: 'builtin',
		payload: DEFAULT_SOURCE.payload,
	},
];

/** 按 id 取策略源资产 */
export function getStrategySourceAsset(id: StrategySourceId): StrategySourceAsset | undefined {
	return STRATEGY_SOURCES.find((s) => s.id === id);
}
