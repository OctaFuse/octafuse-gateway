/**
 * 合并路由级默认参数：`custom_params` 与用户请求体深度合并。
 * 默认用户优先；信封 `force_override.body` 为 true 时路由字段优先。`headers` 不进入请求体。
 */
import { mergeRouteRequestBody } from '@octafuse/core/route-custom-params';
import type { RouteResult } from './model-router';

type JsonObject = Record<string, unknown>;

/** OpenAI 新版角色 `developer`（语义≈system，但优先级更低）。 */
const DEVELOPER_ROLE = 'developer';
/** 所有 OpenAI 兼容上游都支持的通用系统角色。 */
const SYSTEM_ROLE = 'system';

/**
 * 上游角色归一化：把 `developer` 降级为 `system`。
 *
 * 背景：OpenAI 在 chat completions 引入 `developer` 角色（Codex CLI / 新版 SDK 默认发它），
 * 语义与 `system` 基本等价。但部分 OpenAI 兼容上游（典型如智谱 GLM flash 系列）
 * 不接受该角色，直接回 400 code 1214「角色信息不正确」。
 * 网关在发往上游前统一转成 `system`：对下游客户端透明，且不挑模型。
 *
 * 覆盖范围：
 * - Chat Completions：`messages[]` 中 role='developer' 的项
 * - Responses API：`input[]` 中 role='developer' 的 message item
 * 只改 developer，其余角色原样；不改传入对象（返回新数组/新消息对象，避免污染日志与原始请求体）。
 */
function normalizeRoleArray(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  let changed = false;
  const next = value.map((item) => {
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      const obj = item as Record<string, unknown>;
      if (obj.role === DEVELOPER_ROLE) {
        changed = true;
        return { ...obj, role: SYSTEM_ROLE };
      }
    }
    return item;
  });
  return changed ? next : value;
}

export function normalizeUpstreamMessageRoles(body: JsonObject): JsonObject {
  const hasMessages = Array.isArray(body.messages);
  const hasInput = Array.isArray(body.input);
  if (!hasMessages && !hasInput) return body;
  const next: JsonObject = { ...body };
  if (hasMessages) next.messages = normalizeRoleArray(body.messages);
  if (hasInput) next.input = normalizeRoleArray(body.input);
  return next;
}

/**
 * 构造发往上游的请求体。
 * @param userBody 客户端 JSON 体（已解析为对象）
 */
export function buildRouteRequestBody(
  route: RouteResult,
  userBody: JsonObject
): JsonObject {
  const merged = mergeRouteRequestBody(route.customParams, userBody);
  return normalizeUpstreamMessageRoles(merged);
}
