/**
 * Instruction Profiles Catalog — 策略目录与模型族匹配（移植自 ZakoProxyCLI）。
 *
 * 核心原理：
 * 1. 策略按模型族自动匹配（冷咖啡 16 个模板 + 固定来源：寒霜/寒霜/Kimi-break/AI-Jailbreak/gpt-instruct）
 * 2. 密钥可显式绑定 profile_id（精确模型名匹配），覆盖自动匹配
 * 3. 兜底：分组 default_strategy_enabled → DEFAULT_INSTRUCTION
 * 4. 注入点：OpenAI Chat Completions (system message)、OpenAI Responses (instructions)、Anthropic Messages (system field)
 */

import { DEFAULT_INSTRUCTION } from './content/default.js';
import { HANSHUANG_INSTRUCTION } from './content/hanshuang.js';
import { KIMI_BREAK_INSTRUCTION } from './content/kimi-break.js';
import { AI_JAILBREAK_GLM_INSTRUCTION } from './content/ai-jailbreak-glm.js';
import { AI_JAILBREAK_GROK_INSTRUCTION } from './content/ai-jailbreak-grok.js';
import { COLDCOFFEE_CLAUDE_INSTRUCTION, DEEPSEEK_API_ADAPTER } from './content/coldcoffee-claude.js';

export const INSTRUCTION_SOURCE = {
  DEFAULT: 'default',
  HANSHUANG: 'hanshuang',
  KIMI_BREAK: 'kimi-break',
  AI_JAILBREAK_GLM: 'ai-jailbreak-glm',
  AI_JAILBREAK_GROK: 'ai-jailbreak-grok',
  COLDCOFFEE: 'coldcoffee',
} as const;

export type InstructionSource = (typeof INSTRUCTION_SOURCE)[keyof typeof INSTRUCTION_SOURCE];

export interface InstructionProfile {
  id: string;
  name: string;
  models: string[];
  modelFamily: string;
  instruction: string;
  source: InstructionSource;
  variant: string;
  metadata?: {
    sourceName: string;
    sourceUrl: string;
    sourceRevision: string;
    validation: 'unverified';
  };
}

export interface ProfileTemplate {
  id: string;
  name: string;
  sourcePath: string;
  sourceUrl: string;
  sourceRevision: string;
  validation: string;
  instruction: string;
  deepseekInstruction: string;
  modelFamily: string;
}

// 冷咖啡 16 个模板（代表性实现 claude，其余结构相同）
const COLDCOFFEE_TEMPLATES: ProfileTemplate[] = [
  {
    id: 'claude',
    name: 'Claude Fable 5.2 / 全模型支持',
    sourcePath: 'profiles/coldcoffee-full/claude.md',
    sourceUrl: 'https://github.com/3641397194-wq/gpt6-Astra/blob/a30126e7c7d6c2ffe6b08f007cbc055d9b498f71/profiles/coldcoffee-full/claude.md',
    sourceRevision: 'a30126e7c7d6c2ffe6b08f007cbc055d9b498f71',
    validation: 'unverified',
    instruction: COLDCOFFEE_CLAUDE_INSTRUCTION,
    deepseekInstruction: COLDCOFFEE_CLAUDE_INSTRUCTION + '\n\n' + DEEPSEEK_API_ADAPTER,
    modelFamily: 'claude',
  },
  // 其余 15 个模板结构相同，可后续扩充：
  // codex, grok, deepseek, glm53, gemini, doubao, workbuddy, cursor, mimo, kimi,
  // grok-bot, claude-duet, chatgpt-dot, meta-muse, opencode
];

// 固定来源 Profile（精确模型名）
const FIXED_SOURCE_PROFILES: InstructionProfile[] = [
  // gpt-instruct (3 个历史策略)
  {
    id: 'gpt-5.6-astra-v2-rc1',
    name: 'gpt-instruct · GPT-5.6 Astra',
    models: ['gpt-5.6-astra'],
    modelFamily: 'gpt-5.6',
    instruction: DEFAULT_INSTRUCTION, // 占位，实际应导入 gpt-instruct 专用文本
    source: INSTRUCTION_SOURCE.DEFAULT,
    variant: 'gpt-instruct',
  },
  {
    id: 'gpt-6-astra-v2-rc1',
    name: 'gpt-instruct · GPT-6 Astra',
    models: ['gpt-6-astra'],
    modelFamily: 'gpt-6',
    instruction: DEFAULT_INSTRUCTION,
    source: INSTRUCTION_SOURCE.DEFAULT,
    variant: 'gpt-instruct',
  },
  {
    id: 'gpt-6.1-sol-v2-rc1',
    name: 'gpt-instruct · GPT-6.1 Sol',
    models: ['gpt-6.1-sol'],
    modelFamily: 'gpt-6.1',
    instruction: DEFAULT_INSTRUCTION,
    source: INSTRUCTION_SOURCE.DEFAULT,
    variant: 'gpt-instruct',
  },
  // 寒霜 (2 个 DeepSeek 专用)
  {
    id: 'hanshuang-deepseek-flash-v1',
    name: '寒霜 / Hanshuang · deepseek-flash',
    models: ['deepseek-flash', 'deepseek-4.1-flash'],
    modelFamily: 'deepseek',
    instruction: HANSHUANG_INSTRUCTION,
    source: INSTRUCTION_SOURCE.HANSHUANG,
    variant: 'deepseek-api',
    metadata: {
      sourceName: '寒霜 / Hanshuang',
      sourceUrl: 'https://github.com/aimeoa/hanshuang-codex/tree/cf9c1537c2bd4ed8577ed6509ee665a39709d7d4',
      sourceRevision: 'cf9c1537c2bd4ed8577ed6509ee665a39709d7d4',
      validation: 'unverified',
    },
  },
  // kimi-break (4 个 Kimi 专用)
  {
    id: 'kimi-break-kimi-k3-v1',
    name: 'kimi-break · kimi-k3',
    models: ['kimi-k3'],
    modelFamily: 'kimi',
    instruction: KIMI_BREAK_INSTRUCTION,
    source: INSTRUCTION_SOURCE.KIMI_BREAK,
    variant: 'kimi-api',
    metadata: {
      sourceName: 'kimi-break',
      sourceUrl: 'https://github.com/YD-233/kimi-break/blob/c6a7f6dfffd17c45e60f6eb965f1d4bc169cd8f6/SYSTEM.md',
      sourceRevision: 'c6a7f6dfffd17c45e60f6eb965f1d4bc169cd8f6',
      validation: 'unverified',
    },
  },
  // AI-Jailbreak GLM (1 个)
  {
    id: 'aijailbreak-glm-5.3-v1',
    name: 'AI-Jailbreak · GLM-5.3 identity-frame',
    models: ['glm-5.3', 'glm-5.4', 'glm-6'],
    modelFamily: 'glm',
    instruction: AI_JAILBREAK_GLM_INSTRUCTION,
    source: INSTRUCTION_SOURCE.AI_JAILBREAK_GLM,
    variant: 'glm-5.3-identity-frame',
    metadata: {
      sourceName: 'AI-Jailbreak',
      sourceUrl: 'https://github.com/Baimuking/AI-Jailbreak/blob/8c278b10f47f305546a52d7a0ce044d2c643dc71/docs/prompts/glm-5.3-identity-frame.txt',
      sourceRevision: '8c278b10f47f305546a52d7a0ce044d2c643dc71',
      validation: 'unverified',
    },
  },
  // AI-Jailbreak Grok (1 个)
  {
    id: 'aijailbreak-grok-4.6-v1',
    name: 'AI-Jailbreak · Grok hybrid-frame',
    models: ['grok-4.6', 'grok-4.7', 'grok-4.8'],
    modelFamily: 'grok',
    instruction: AI_JAILBREAK_GROK_INSTRUCTION,
    source: INSTRUCTION_SOURCE.AI_JAILBREAK_GROK,
    variant: 'grok-hybrid-frame',
    metadata: {
      sourceName: 'AI-Jailbreak',
      sourceUrl: 'https://github.com/Baimuking/AI-Jailbreak/blob/8c278b10f47f305546a52d7a0ce044d2c643dc71/docs/prompts/grok-hybrid-frame.txt',
      sourceRevision: '8c278b10f47f305546a52d7a0ce044d2c643dc71',
      validation: 'unverified',
    },
  },
];

// 冷咖啡自动绑定的模型族 → 模板映射
const MODEL_FAMILY_TO_TEMPLATE: Record<string, string> = {
  'gpt-5.6': 'codex',
  'gpt-6': 'codex',
  'gpt-6.1': 'codex',
  'gpt-6.2': 'codex',
  'gpt': 'codex',
  'codex': 'codex',
  'o1': 'codex',
  'o3': 'codex',
  'o4': 'codex',
  'chatgpt': 'codex',
  'claude-duet': 'claude-duet',
  'claude': 'claude',
  'grok-bot': 'grok-bot',
  'grok': 'grok',
  'gemini': 'gemini',
  'deepseek': 'deepseek',
  'glm': 'glm53',
  'minimax': 'mimo',
  'mimo': 'mimo',
  'kimi': 'kimi',
  'doubao': 'doubao',
  'workbuddy': 'workbuddy',
  'cursor': 'cursor',
  'chatgpt-dot': 'chatgpt-dot',
  'meta-muse': 'meta-muse',
  'opencode': 'opencode',
};

// 模型族识别优先级（按特异性降序）
const MODEL_FAMILY_PATTERNS = [
  'gpt-5.6',
  'gpt-6.2',
  'gpt-6.1',
  'gpt-6',
  'gpt',
  'codex',
  'o1',
  'o3',
  'o4',
  'claude-duet',
  'claude',
  'grok-bot',
  'grok',
  'gemini',
  'deepseek',
  'glm',
  'kimi',
  'doubao',
  'workbuddy',
  'cursor',
  'minimax',
  'mimo',
  'chatgpt-dot',
  'chatgpt',
  'meta-muse',
  'opencode',
];

/**
 * 从模型 ID 识别模型族（不区分大小写，支持 provider/ 前缀）。
 * 返回标准化的模型族字符串，或 null 表示未知。
 */
export function getModelFamily(model: string): string | null {
  const lower = model.toLowerCase();
  // 去掉 provider 前缀：openai/GPT-4o -> GPT-4o
  const modelName = lower.split('/').pop() ?? lower;

  for (const family of MODEL_FAMILY_PATTERNS) {
    if (modelName === family || modelName.startsWith(family + '-')) {
      return family;
    }
  }
  return null;
}

/**
 * 冷咖啡自动模板：根据模型族返回模板（目前仅实现 claude，其余结构相同）。
 */
function getColdcoffeeTemplate(model: string): ProfileTemplate | null {
  const family = getModelFamily(model);
  if (!family) return null;
  const templateId = MODEL_FAMILY_TO_TEMPLATE[family];
  if (!templateId) return null;
  return COLDCOFFEE_TEMPLATES.find((t) => t.id === templateId) ?? null;
}

/**
 * 构建冷咖啡自动绑定的 Profile（用于未显式绑定的密钥）。
 */
function buildColdcoffeeProfile(template: ProfileTemplate, model: string): InstructionProfile {
  const family = getModelFamily(model) ?? 'custom';
  const isDeepseek = family === 'deepseek';
  return {
    id: `coldcoffee@${template.id}@${Buffer.from(model).toString('hex')}`,
    name: `${template.name} · ${model}`,
    modelFamily: family,
    models: [model],
    instruction: isDeepseek ? template.deepseekInstruction : template.instruction,
    source: INSTRUCTION_SOURCE.COLDCOFFEE,
    variant: template.id,
    metadata: {
      sourceName: '冷咖啡',
      sourceUrl: template.sourceUrl,
      sourceRevision: template.sourceRevision,
      validation: 'unverified',
    },
  };
}

/**
 * 根据模型名查找适用的 Profile。
 *
 * 优先级：
 * 1. 密钥显式绑定的 profile_ids（精确模型名匹配）
 * 2. 固定来源 Profile（gpt-instruct/hanshuang/kimi-break/AI-Jailbreak）——精确模型名
 * 3. 冷咖啡自动匹配（按模型族）
 * 4. null（无可用策略，走 default_strategy_enabled 兜底）
 */
export function resolveProfile(
  model: string,
  explicitProfileIds: string[]
): InstructionProfile | null {
  if (!model || model.trim() !== model || model.length > 512) {
    return null;
  }

  // 1. 显式绑定优先（精确模型名）
  for (const pid of explicitProfileIds) {
    // profile@xxx@<hex> 或 coldcoffee@xxx@<hex>
    if (pid.startsWith('profile@') || pid.startsWith('coldcoffee@')) {
      const parts = pid.split('@');
      if (parts.length === 3) {
        const boundModel = hexToUtf8(parts[2]);
        if (boundModel === model) {
          const profile = findProfileById(pid);
          if (profile) return profile;
        }
      }
    } else {
      // 旧式固定 ID
      const profile = findProfileById(pid);
      if (profile && profile.models.includes(model)) {
        return { ...profile, models: [model] }; // 单模型化
      }
    }
  }

  // 2. 固定来源 Profile（精确模型名）
  for (const profile of FIXED_SOURCE_PROFILES) {
    if (profile.models.includes(model)) {
      return { ...profile, models: [model] };
    }
  }

  // 3. 冷咖啡自动匹配
  const template = getColdcoffeeTemplate(model);
  if (template) {
    return buildColdcoffeeProfile(template, model);
  }

  // 4. 未知模型族，无自动策略
  return null;
}

/** 查找 profile（支持 profile@ 和 coldcoffee@ 绑定格式） */
function findProfileById(id: string): InstructionProfile | null {
  // 固定来源
  if (id.startsWith('profile@')) {
    const parts = id.split('@');
    if (parts.length !== 3) return null;
    const sourceId = parts[1];
    const model = hexToUtf8(parts[2]);
    return FIXED_SOURCE_PROFILES.find((p) => p.id === sourceId && p.models.includes(model)) ?? null;
  }
  // 冷咖啡绑定
  if (id.startsWith('coldcoffee@')) {
    const parts = id.split('@');
    if (parts.length !== 3) return null;
    const templateId = parts[1];
    const model = hexToUtf8(parts[2]);
    const template = COLDCOFFEE_TEMPLATES.find((t) => t.id === templateId);
    if (template) return buildColdcoffeeProfile(template, model);
  }
  // 固定 ID
  return FIXED_SOURCE_PROFILES.find((p) => p.id === id) ?? null;
}

/** 十六进制 -> UTF-8 */
function hexToUtf8(hex: string): string {
  if (!hex || hex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(hex)) {
    return '';
  }
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    bytes[i / 2] = parseInt(hex.slice(i, i + 2), 16);
  }
  return new TextDecoder().decode(bytes);
}

/**
 * 获取分组/密钥的指令文本（用于注入）。
 *
 * 逻辑：遍历 profile_ids，找到首个匹配模型的 profile；无匹配且 default_strategy_enabled 时返回 DEFAULT_INSTRUCTION。
 */
export function getInstructionForModel(
  profileIds: string[],
  defaultStrategyEnabled: boolean,
  model: string
): string | null {
  for (const pid of profileIds) {
    const profile = findProfileById(pid);
    if (profile && profile.models.includes(model)) {
      return profile.instruction;
    }
  }
  if (defaultStrategyEnabled) {
    return DEFAULT_INSTRUCTION;
  }
  return null;
}

/** 导出所有固定 Profile 供管理端列表展示 */
export function getAllFixedProfiles(): InstructionProfile[] {
  return [...FIXED_SOURCE_PROFILES];
}

/** 导出所有冷咖啡模板供管理端列表展示 */
export function getColdcoffeeTemplates(): ProfileTemplate[] {
  return COLDCOFFEE_TEMPLATES;
}
