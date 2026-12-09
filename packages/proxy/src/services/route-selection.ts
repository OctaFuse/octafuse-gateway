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
 * 单条路由是否具备视觉能力（三期：DB 模态优先，模型名兜底）。
 *
 * @param row 路由行或 RouteResult（需含 providerModelName / provider_model_name）
 * @param dbModalities 该聚合模型在 `models` 表声明的模态（input/output_modalities 原始 JSON）；
 *   `modelAcceptsImages` 显式判定时以此为准，未知（null）时回退模型名推断。
 */
export function routeIsVisionCapable<T extends { providerModelName?: string; provider_model_name?: string }>(
  row: T,
  dbModalities?: { input_modalities?: string | null; output_modalities?: string | null } | null
): boolean {
  const declared = modelAcceptsImages(dbModalities ?? {});
  if (declared !== null) return declared;
  const name = row.providerModelName ?? row.provider_model_name ?? '';
  return upstreamModelLooksVision(name);
}

/**
 * 带图片请求的路由过滤：仅保留上游具备视觉能力的路由。
 * 返回空数组表示无可用视觉路由（调用方应报错而非降级到纯文本路由）。
 * 接受任意含 `providerModelName` 字段的对象（RouteResult 或 ModelRouteRow）。
 *
 * @param dbModalities 聚合模型在 `models` 表的模态声明；传入后按 DB 判定优先，
 *   未声明模态的旧数据自动回退模型名推断（二期行为）。
 */
export function filterVisionRoutes<T extends { providerModelName?: string; provider_model_name?: string }>(
  rows: T[],
  dbModalities?: { input_modalities?: string | null; output_modalities?: string | null } | null
): T[] {
  return rows.filter((r) => routeIsVisionCapable(r, dbModalities));
}
