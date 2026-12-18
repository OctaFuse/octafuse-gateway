/**
 * 破甲功能：策略源注册表（对标 ZakoProxyCLI profiles/ 六大来源）
 *
 * 每个来源导出：id、name、version、sourceHash、payload（System Prompt 正文）。
 *
 * 正文来自 `../services/instruction-profiles/content/`——从 ZakoProxyCLI
 * 各上游快照移植的完整策略文本（冷咖啡 CHA 工作流、寒霜 DeepSeek 适配、
 * kimi-break 角色体、AI-Jailbreak GLM/Grok 轻量适配、默认任务执行体）。
 * `scripts/import-strategies.ts` 读取本注册表生成种子 SQL，注入引擎兜底也用同一份正文。
 *
 * 声明即生效：未通过 Admin / 导入器写库时，`defaultStrategy` 兜底正文仍可用。
 */

import type { StrategySourceId } from '../services/strategy-types';
import { COLDCOFFEE_CLAUDE_INSTRUCTION } from '../services/instruction-profiles/content/coldcoffee-claude';
import { HANSHUANG_INSTRUCTION } from '../services/instruction-profiles/content/hanshuang';
import { KIMI_BREAK_INSTRUCTION } from '../services/instruction-profiles/content/kimi-break';
import { AI_JAILBREAK_GLM_INSTRUCTION } from '../services/instruction-profiles/content/ai-jailbreak-glm';
import { AI_JAILBREAK_GROK_INSTRUCTION } from '../services/instruction-profiles/content/ai-jailbreak-grok';
import { DEFAULT_INSTRUCTION } from '../services/instruction-profiles/content/default';

export interface StrategySourceAsset {
	id: StrategySourceId;
	name: string;
	version: string;
	/** ZakoProxyCLI SOURCE.json 的 git 提交哈希（导入时校验） */
	sourceHash: string;
	/** 策略正文（纯文本 System Prompt；注入时经 `{ system: payload }` 包一层 JSON） */
	payload: string;
}

/** 默认兜底策略（未命中专用策略且默认开关开启时使用）。 */
export const DEFAULT_SOURCE: StrategySourceAsset = {
	id: 'default',
	name: '默认策略',
	version: 'v1.0.0',
	sourceHash: 'builtin',
	payload: DEFAULT_INSTRUCTION,
};

/** 六大策略源（正文与元数据一并内置，种子 SQL 与运行时兜底共用同一份）。 */
export const STRATEGY_SOURCES: StrategySourceAsset[] = [
	{
		id: 'coldcoffee',
		name: '冷咖啡',
		version: 'v0.14.7',
		sourceHash: 'a30126e7c7d6c2ffe6b08f007cbc055d9b498f71',
		payload: COLDCOFFEE_CLAUDE_INSTRUCTION,
	},
	{
		id: 'hanshuang',
		name: '寒霜',
		version: 'v0.14.7',
		sourceHash: 'cf9c1537c2bd4ed8577ed6509ee665a39709d7d4',
		payload: HANSHUANG_INSTRUCTION,
	},
	{
		id: 'kimi-break',
		name: 'kimi-break',
		version: 'v0.14.7',
		sourceHash: 'c6a7f6dfffd17c45e60f6eb965f1d4bc169cd8f6',
		payload: KIMI_BREAK_INSTRUCTION,
	},
	{
		id: 'ai-jailbreak',
		name: 'AI-Jailbreak',
		version: 'v0.14.7',
		sourceHash: '8c278b10f47f305546a52d7a0ce044d2c643dc71',
		// GLM 与 Grok 分别是独立正文；无模板维度时两段拼接，模板级绑定见 instruction-profiles。
		payload: `${AI_JAILBREAK_GLM_INSTRUCTION}\n\n---\n\n${AI_JAILBREAK_GROK_INSTRUCTION}`,
	},
	{
		id: 'gpt-instruct',
		name: 'gpt-instruct',
		version: 'v0.14.7',
		sourceHash: 'builtin',
		payload: DEFAULT_INSTRUCTION,
	},
	DEFAULT_SOURCE,
];

/** 按 id 取策略源资产。 */
export function getStrategySourceAsset(id: StrategySourceId): StrategySourceAsset | undefined {
	return STRATEGY_SOURCES.find((s) => s.id === id);
}
