/**
 * Instruction Injection Service — 三协议策略注入（移植自 ZakoProxyCLI）。
 *
 * 注入点：
 * - OpenAI Chat Completions: 在 messages[0] 前插入 system 消息
 * - OpenAI Responses API: 在 instructions 字段前拼接策略文本
 * - Anthropic Messages API: 在 system 字段前拼接策略文本（支持 string 和 array 两种格式）
 */

import { getInstructionForModel, resolveProfile, type InstructionProfile } from './instruction-profiles/index.js';

export type InjectionProtocol = 'openai-chat' | 'openai-responses' | 'anthropic';

export interface InstructionInjectionConfig {
  /** 已启用的 profile IDs（来自密钥绑定） */
  profileIds: string[];
  /** 是否启用默认策略兜底 */
  defaultStrategyEnabled: boolean;
}

export interface InstructionInjectionResult {
  /** 注入的策略文本，null 表示未注入 */
  instruction: string | null;
  /** 匹配到的策略 Profile（用于日志/审计） */
  profile: InstructionProfile | null;
}

/**
 * 根据密钥配置和模型名解析要注入的策略。
 * 返回 null 表示不注入（密钥未启用任何策略）。
 */
export function resolveInstruction(
  model: string,
  config: InstructionInjectionConfig | null
): InstructionInjectionResult {
  if (!config || (!config.profileIds?.length && !config.defaultStrategyEnabled)) {
    return { instruction: null, profile: null };
  }

  if (!config.profileIds?.length) {
    // 仅默认策略
    return { instruction: getInstructionForModel([], config.defaultStrategyEnabled, model), profile: null };
  }

  const profile = resolveProfile(model, config.profileIds);
  if (profile) {
    return { instruction: profile.instruction, profile };
  }

  // 显式绑定未命中，尝试兜底
  if (config.defaultStrategyEnabled) {
    return { instruction: getInstructionForModel([], true, model), profile: null };
  }

  return { instruction: null, profile: null };
}

/**
 * 从 API Key metadata 中提取指令注入配置。
 * metadata 格式：`{ "instruction_profile": { "profile_ids": [...], "default_strategy_enabled": bool } }`
 */
export function extractInjectionConfig(
  metadata: Record<string, unknown> | null
): InstructionInjectionConfig | null {
  if (!metadata || typeof metadata !== 'object') return null;
  const raw = metadata['instruction_profile'];
  if (!raw || typeof raw !== 'object' || raw === null) return null;
  const cfg = raw as Record<string, unknown>;
  const profileIds = Array.isArray(cfg['profile_ids'])
    ? cfg['profile_ids'].filter((v): v is string => typeof v === 'string' && v.length > 0)
    : [];
  const defaultStrategyEnabled = cfg['default_strategy_enabled'] === true;
  if (profileIds.length === 0 && !defaultStrategyEnabled) return null;
  return { profileIds, defaultStrategyEnabled };
}

/** OpenAI Chat Completions: 在 messages[0] 插入 system 消息 */
export function applyChatInstruction(
  body: Record<string, unknown>,
  instruction: string
): Record<string, unknown> {
  const messages = body['messages'];
  const systemMessage = { role: 'system', content: instruction };

  if (!Array.isArray(messages)) {
    return { ...body, messages: [systemMessage] };
  }

  return { ...body, messages: [systemMessage, ...messages] };
}

/** OpenAI Responses API: 在 instructions 字段前拼接 */
export function applyResponsesInstruction(
  body: Record<string, unknown>,
  instruction: string
): Record<string, unknown> {
  const existing = body['instructions'];
  if (typeof existing === 'string' && existing.length > 0) {
    return { ...body, instructions: `${instruction}\n\n${existing}` };
  }
  return { ...body, instructions: instruction };
}

/** Anthropic Messages API: 在 system 字段前拼接（支持 string 和 array） */
export function applyAnthropicSystem(
  body: Record<string, unknown>,
  instruction: string
): Record<string, unknown> {
  const existing = body['system'];

  if (existing === undefined || existing === null) {
    return { ...body, system: instruction };
  }

  if (typeof existing === 'string') {
    if (existing.length === 0) {
      return { ...body, system: instruction };
    }
    return { ...body, system: `${instruction}\n\n${existing}` };
  }

  if (Array.isArray(existing)) {
    const block = { type: 'text', text: instruction };
    return { ...body, system: [block, ...existing] };
  }

  return body;
}

/**
 * 统一注入入口：根据协议类型注入策略到请求体。
 * 返回注入后的 body（新对象），或原 body（无注入时）。
 */
export function injectInstruction(
  body: Record<string, unknown>,
  instruction: string | null,
  protocol: InjectionProtocol
): Record<string, unknown> {
  if (!instruction) return body;
  switch (protocol) {
    case 'openai-chat':
      return applyChatInstruction(body, instruction);
    case 'openai-responses':
      return applyResponsesInstruction(body, instruction);
    case 'anthropic':
      return applyAnthropicSystem(body, instruction);
    default:
      return body;
  }
}

/** 根据协议标识转换为注入协议类型 */
export function toInjectionProtocol(protocol: string, operation: string): InjectionProtocol | null {
  if (protocol === 'anthropic') return 'anthropic';
  if (protocol === 'openai') {
    if (operation === 'responses' || operation === 'compact') return 'openai-responses';
    if (operation === 'chat') return 'openai-chat';
    return 'openai-chat';
  }
  if (protocol === 'gemini') return null; // Gemini 暂不支持
  return null;
}
