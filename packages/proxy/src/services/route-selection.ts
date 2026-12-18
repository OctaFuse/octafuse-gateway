/**
 * 路由选择策略：按 **有效路由组** 过滤活跃行。
 * 客户端未带 `baseId:group` 后缀时，有效组为 **`default`**；显式后缀则有效组为 trim 后的后缀。
 * 同组匹配为 **字符串相等（忽略大小写）**；行内空 `route_group` 在比较时规范为 `default`。
 */
import { modelAcceptsImages, type ModelRouteRow } from '@octafuse/core';

function normalizeRowRouteGroup(row: ModelRouteRow): string {
  const g = row.route_group;
  if (typeof g === 'string' && g.trim() !== '') {
    return g.trim();
  }
  return 'default';
}

/**
 * 从 active 路由行中选出本次请求可用的集合（供 failover 排序使用）。
 * @param activeRows 已为 `status = active` 且按 priority 排好序的行
 */
export function selectActiveRouteRows(
  activeRows: ModelRouteRow[],
  explicitGroup: string | null = null
): ModelRouteRow[] {
  const effective = explicitGroup?.trim() ? explicitGroup.trim() : 'default';
  const want = effective.toLowerCase();
  return activeRows.filter((r) => normalizeRowRouteGroup(r).toLowerCase() === want);
}

/**
 * 上游模型名是否具备视觉（图片）能力的关键词。
 * 覆盖主流视觉/多模态模型命名：GPT-4o、Claude 3+、Gemini、Qwen-VL、Gemma、
 * Nemotron-VL、GLM-4V、MiniCPM-V、InternVL、LLaVA、Mistral 等。
 * 仅用于「请求带图片时筛选视觉路由」的保底推断；命名不确定的上游模型
 * 宁可漏判（少一条视觉候选）也不误判为视觉，避免图片请求落到纯文本模型。
 */
const VISION_MODEL_PATTERNS: readonly RegExp[] = [
  /(^|[^a-z])vl($|[^a-z])/i,          // 独立 token：glm-4v-flash 不含，qwen-vl 含；用更宽松的下面规则兜底
  /vision/i,
  /-4v\b|\b4v[-_]/i,                   // glm-4v、internvl 等
  /gemma/i,                            // gemma-4 多模态
  /omni/i,                             // nemotron-nano-omni、qwen-omni
  /gpt-4o|gpt-4-v|gpt-4v/i,
  /claude/i,                           // Claude 3+ 全系多模态
  /gemini/i,
  /llava/i,
  /minicpm-v/i,
  /internvl/i,
  /qwen.*vl|vl.*qwen/i,
  /mistral.*vision|pixtral/i,
  /nemotron.*vl|super-vl/i,
  /dots\.(ocr|vl)/i,
];

/** 明确为纯文本/非视觉的排除词（命中则不判视觉，降低误判）。 */
const NON_VISION_EXCLUDE: readonly RegExp[] = [
  /(?:^|[-_])(?:text|chat|instruct|coder|code)(?:[-_]|$)/i,
  /embedding/i,
  /whisper|tts|speech/i,
];

/**
 * 按上游模型名推断是否具备视觉（图片）能力（保底策略，不查库）。
 * 排除词优先：命中排除词直接判否；否则命中任一视觉模式判是。
 */
export function upstreamModelLooksVision(providerModelName: string): boolean {
  const name = (providerModelName ?? '').trim();
  if (!name) return false;
  if (NON_VISION_EXCLUDE.some((re) => re.test(name))) return false;
  return VISION_MODEL_PATTERNS.some((re) => re.test(name));
}

/**
 * 单条**上游路由**是否具备视觉能力。
 *
 * 关键：视觉能力必须按「上游路由自身的模型」判定，绝不能用入口聚合模型
 * （如 `auto`）的模态声明去判定每条上游——聚合模型声明 `["text","image"]`
 * 只代表它作为入口可接受图片，并不代表它的每一条上游都能看图。
 * 早期实现把父模型模态下放到每条上游，导致纯文本上游（如 glm-5.3）被误判为
 * 视觉路由，two_stage 视觉阶段因此挑中文本模型、返回空分析并报 502。
 *
 * 判定顺序（仅针对上游自身）：
 * 1. 若该路由行携带上游模型自身的模态声明（`inputModalities` / `input_modalities`），
 *    以它为准；
 * 2. 否则用上游模型名推断（`upstreamModelLooksVision`，宁可漏判不误判）。
 *
 * @param row 路由行或 RouteResult（需含 providerModelName / provider_model_name）
 * @param _entryModalities 兼容旧签名：入口聚合模型模态。已弃用，不再用于上游判定。
 */
export function routeIsVisionCapable<T extends { providerModelName?: string; provider_model_name?: string }>(
  row: T,
  _entryModalities?: { input_modalities?: string | null; output_modalities?: string | null } | null
): boolean {
  // 1. 上游模型自身的模态声明（若数据链路有携带）
  const own = row as T & {
    inputModalities?: string | string[] | null;
    input_modalities?: string | string[] | null;
  };
  const ownDeclared = own.inputModalities ?? own.input_modalities;
  if (ownDeclared != null) {
    const declared = modelAcceptsImages({ input_modalities: ownDeclared });
    if (declared !== null) return declared;
  }
  // 2. 上游模型名推断（可靠保底）
  const name = row.providerModelName ?? row.provider_model_name ?? '';
  return upstreamModelLooksVision(name);
}

/**
 * 带图片请求的路由过滤：仅保留**上游自身**具备视觉能力的路由。
 * 返回空数组表示无可用视觉路由（调用方应报错而非降级到纯文本路由）。
 *
 * @param _entryModalities 兼容旧签名：入口聚合模型模态。已弃用，判定只看上游自身。
 */
export function filterVisionRoutes<T extends { providerModelName?: string; provider_model_name?: string }>(
  rows: T[],
  _entryModalities?: { input_modalities?: string | null; output_modalities?: string | null } | null
): T[] {
  return rows.filter((r) => routeIsVisionCapable(r));
}

/**
 * 小上下文窗口的视觉模型（典型 8K~16K）。长会话若落到这些模型会触发
 * `inputs + max_new_tokens <= 16384` 的 400（code 1210）。
 * 命中命名关键词即视为小窗口；宁可少列，避免误伤大窗口模型。
 */
const SMALL_WINDOW_VISION_PATTERNS: readonly RegExp[] = [
  /glm-4v/i,        // glm-4v-flash 等 8K~16K 窗口
  /4v-flash/i,
  /minicpm-v/i,     // MiniCPM-V 部分版本窗口偏小
];

/** 上游视觉路由是否为"小窗口"模型。 */
export function isSmallWindowVisionRoute<T extends { providerModelName?: string; provider_model_name?: string }>(
  row: T
): boolean {
  const name = row.providerModelName ?? row.provider_model_name ?? '';
  return SMALL_WINDOW_VISION_PATTERNS.some((re) => re.test(name));
}

/**
 * 按请求上下文长度对视觉路由加权排序（一段式 route_filter 用）。
 *
 * 目标：让 auto 在带图请求上"根据上下文加权选 VLM"——
 * - 短上下文：小窗口快模型（glm-4v-flash）排前面，延迟低、够用；
 * - 长上下文：小窗口模型排后面（或过滤），大窗口 VLM（gemini/qwen-vl/deepseek 等）优先，
 *   避免 1210 窗口超限。
 *
 * 通过返回路由子集实现"加权"：dispatch 只会从返回的候选里按 affinity/weight 选，
 * 因此把小窗口模型从候选里剔除，等价于给它权重归零。
 *
 * @param rows 已筛出的视觉路由候选
 * @param estimatedInputTokens 估算的输入 token（buildRouteFilterVisionBody 之后）
 * @param smallWindowLimit 小窗口模型的安全输入上限（默认 12000，留 max_new_tokens 余量）
 */
export function rankVisionRoutesByContext<
  T extends { providerModelName?: string; provider_model_name?: string }
>(rows: T[], estimatedInputTokens: number, smallWindowLimit = 8000): T[] {
  if (estimatedInputTokens <= smallWindowLimit) return rows;
  // 长上下文：剔除小窗口模型，只保留大窗口 VLM 候选
  const large = rows.filter((r) => !isSmallWindowVisionRoute(r));
  //  safeguard：若剔除后无可用路由，回退全部候选（保证可用，不硬失败）
  return large.length > 0 ? large : rows;
}
