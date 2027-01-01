/**
 * 两段式视觉路由：视觉模型分析图片 → 文本模型加工结果
 *
 * 流程：
 * 1. 检测请求含图片（requestHasImage）
 * 2. 选择视觉路由（filterVisionRoutes，与 route_filter 模式同一套判定）
 * 3. 调用视觉模型分析图片：视觉阶段使用原始请求体（保留图片块与多轮上下文），强制 stream:false
 * 4. 将视觉分析文本追加到最后一条用户消息，移除图片块后调用文本模型
 * 5. 文本阶段保持客户端原始流式设置；两阶段 usage 合并到同一条请求日志计费
 *
 * 计费：mergedUsage = 视觉阶段 + 文本阶段 token 相加（单条请求日志）。
 * 协议：视觉与文本阶段各自按所选路由的 upstreamProtocol 分派。
 * 错误：视觉失败（非 2xx / 空分析）→ 直接返回错误响应；文本失败 → 由 failover 逻辑处理。
 */

import type { GatewayRepositories, UpstreamProtocol } from '@octafuse/core';
import type { RouteResult } from './model-router';
import type { FailoverDispatchOptions, ProxyFailoverResult } from './failover-dispatch';
import {
  extractImageBlocks,
  removeImageBlocks,
  buildVisionAnalysisPrompt,
  buildVisionStageBody,
  requestHasImage,
} from './request-image-detect';
import {
  proxyChatCompletions,
  proxyResponses,
  proxyAnthropicMessages,
  EMPTY_USAGE,
  type ProxyResult,
  type TwoStageTrace,
  type UsageFromStream,
} from './proxy';
import { filterVisionRoutes } from './route-selection';
import { markProviderFailure, markProviderSuccess } from './provider-circuit-breaker';
import { GatewayErrorCode } from './gateway-error-codes';

/**
 * 三期 P3-3：视觉阶段失败上报熔断。
 *
 * `failoverDispatch` 内部已对带 `failureKind` 的 HTTP 失败（429/5xx/40x auth）
 * 调用 `markProviderFailure`；这里只补充分类器判为 `fail_immediately` 且
 * 非 429 的状态码（如视觉路由持续 400：请求格式与上游不兼容），按 `server`
 * 类故障计入连续失败，连续 3 次打开 10s 熔断窗口——避免带图请求在
 * two_stage 模式下反复打到同一个坏掉的视觉上游。
 */
export function reportVisionStageFailure(status: number, providerId?: string): void {
  if (!providerId) return;
  if (status === 200) {
    // 空分析兜底：2xx 不计熔断计数，直接按 server 类故障标记
    markProviderFailure(providerId, GatewayErrorCode.upstreamServerError);
    return;
  }
  if (status === 429) return; // failoverDispatch 已按 rate_limit 处理
  // 按上游错误码口径归类：鉴权/额度类、服务端类；其余 4xx（如视觉路由持续 400）按 server 类累计。
  const kind = status === 401 || status === 402 || status === 403
    ? GatewayErrorCode.upstreamAuthFailed
    : status >= 500 ? GatewayErrorCode.upstreamServerError
    : status >= 400 ? GatewayErrorCode.upstreamServerError
    : undefined;
  if (kind) {
    markProviderFailure(providerId, kind);
  }
}

export type TwoStageDispatchResult = {
  /** 最终响应（文本模型输出） */
  response: Response;
  /** 视觉阶段 usage */
  visionUsage: ProxyResult['usagePromise'];
  /** 文本阶段 usage */
  textUsage: ProxyResult['usagePromise'];
  /** 视觉 + 文本合并后的 usage（计费入口用这个） */
  mergedUsage: ProxyResult['usagePromise'];
  /** 视觉阶段选中的路由 */
  visionRoute: RouteResult;
  /** 文本阶段选中的路由 */
  textRoute: RouteResult;
  /**
   * 三期 P3-4：分阶段明细（写请求日志 route_trace.two_stage）；视觉失败等无文本阶段时为 null。
   * 流式文本阶段：usage 需等下游消费完 SSE 流才 resolve，故这里返回 Promise，
   * 由 pipeline 在后台（非阻塞响应）await 后再写日志，避免同步 await 造成流背压死锁（1101）。
   */
  twoStageTrace: TwoStageTrace | null | Promise<TwoStageTrace>;
};

/** 合并两份 usage：token 字段逐项相加，raw_usage 记录两段快照，错误/取消标记取并集。 */
export function mergeUsages(vision: UsageFromStream, text: UsageFromStream): UsageFromStream {
  const sum = (a: number, b: number) => (Number.isFinite(a) ? a : 0) + (Number.isFinite(b) ? b : 0);
  const merged: UsageFromStream = {
    input_tokens: sum(vision.input_tokens, text.input_tokens),
    output_tokens: sum(vision.output_tokens, text.output_tokens),
    cache_read_tokens: sum(vision.cache_read_tokens, text.cache_read_tokens),
    cache_write_tokens: sum(vision.cache_write_tokens, text.cache_write_tokens),
    reasoning_tokens: sum(vision.reasoning_tokens, text.reasoning_tokens),
    total_tokens: sum(vision.total_tokens, text.total_tokens),
    raw_usage:
      vision.raw_usage != null || text.raw_usage != null
        ? JSON.stringify({ vision: vision.raw_usage, text: text.raw_usage })
        : null,
  };
  if (vision.cancelled || text.cancelled) merged.cancelled = true;
  const streamError = vision.stream_error ?? text.stream_error;
  if (streamError != null) merged.stream_error = streamError;
  const audioCharacters = sum(vision.audio_characters ?? 0, text.audio_characters ?? 0);
  if (audioCharacters > 0) merged.audio_characters = audioCharacters;
  const audioDuration = sum(vision.audio_duration_seconds ?? 0, text.audio_duration_seconds ?? 0);
  if (audioDuration > 0) merged.audio_duration_seconds = audioDuration;
  return merged;
}

/** 从视觉模型响应 body 中抽取分析文本（兼容 OpenAI choices 与 Anthropic content[]）。 */
export function extractVisionAnalysisText(data: unknown): string {
  if (!data || typeof data !== 'object') return '';
  const root = data as {
    choices?: Array<{ message?: { content?: unknown } }>;
    content?: Array<{ type?: string; text?: string }>;
  };
  const choiceContent = root.choices?.[0]?.message?.content;
  if (typeof choiceContent === 'string' && choiceContent.trim().length > 0) return choiceContent.trim();
  if (Array.isArray(choiceContent)) {
    // 兼容 content 为块的形态
    const text = choiceContent
      .map((block) => (block && typeof block === 'object' && (block as { type?: string }).type === 'text' ? (block as { text?: string }).text : ''))
      .filter(Boolean)
      .join('\n');
    if (text.trim().length > 0) return text.trim();
  }
  if (Array.isArray(root.content)) {
    const text = root.content
      .filter((block) => block?.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text as string)
      .join('\n');
    if (text.trim().length > 0) return text.trim();
  }
  return '';
}

/** 把视觉分析结果拼成注入文本阶段的用户消息前缀。 */
export function buildTwoStageUserContent(analysis: string, originalBody: unknown): string {
  return `[Image Analysis]\n${analysis}\n\n[User Request]\n${JSON.stringify(originalBody ?? {})}`;
}

/** 请求体是否 Responses 形态（input 数组且无 messages）。 */
export function isResponsesShapedBody(body: Record<string, unknown>): boolean {
  return Array.isArray(body.input) && !Array.isArray(body.messages);
}

/** 按协议 + 请求形态选择 dispatcher。 */
async function dispatchByProtocol(
  repos: GatewayRepositories,
  protocol: UpstreamProtocol,
  routes: RouteResult[],
  body: Record<string, unknown>,
  requestSignal: AbortSignal | undefined,
  options: FailoverDispatchOptions
): Promise<ProxyResult> {
  if (protocol === 'anthropic') {
    return proxyAnthropicMessages(repos, routes, body, requestSignal, options);
  }
  if (isResponsesShapedBody(body)) {
    return proxyResponses(repos, routes, body, requestSignal, options);
  }
  return proxyChatCompletions(repos, routes, body, requestSignal, options);
}

/** 构造上游协议失败响应（与 pipeline 400 风格一致的 JSON 错误体）。 */
function visionErrorResponse(status: number, code: string, message: string): Response {
  return new Response(
    JSON.stringify({ error: { message, type: code } }),
    { status, headers: { 'Content-Type': 'application/json' } }
  );
}

/**
 * 两段式调度：先视觉后文本
 *
 * @param repos 仓储
 * @param allRoutes 全部候选路由（含视觉和文本）
 * @param body 原始请求 body
 * @param protocol 请求协议（openai / anthropic）
 * @param requestSignal 请求信号
 * @param baseOptions failover 选项（用于文本阶段）
 * @param visionOptions 视觉阶段专用选项（可选，默认复用 baseOptions）
 */
export async function twoStageDispatch(
  repos: GatewayRepositories,
  allRoutes: RouteResult[],
  body: Record<string, unknown>,
  protocol: UpstreamProtocol | readonly UpstreamProtocol[],
  requestSignal: AbortSignal | undefined,
  baseOptions: FailoverDispatchOptions,
  visionOptions?: FailoverDispatchOptions,
  dbModalities?: { input_modalities?: string | null; output_modalities?: string | null } | null
): Promise<TwoStageDispatchResult> {
  // 1. 分离视觉路由和文本路由（三期：DB 模态优先，模型名兜底）
  const visionRoutes = filterVisionRoutes(allRoutes, dbModalities);
  if (visionRoutes.length === 0) {
    throw new Error('No vision-capable route available for two-stage dispatch');
  }
  const textRoutes = allRoutes; // 文本阶段用全部路由（failover 会自己选）

  // 2. 提取图片块，构建视觉分析 prompt
  const imageBlocks = extractImageBlocks(body);
  if (imageBlocks.length === 0) {
    throw new Error('No image blocks found in request body');
  }

  const visionPrompt = buildVisionAnalysisPrompt(imageBlocks, body);
  const protocolStr = Array.isArray(protocol) ? protocol[0] : protocol;

  // 3. 调用视觉模型：构造精简请求体——只保留图片块 + 用户意图 + 分析指令，
  //    剥离 tools / 长历史 / 超大 max_tokens 等重字段，避免撑爆小窗口视觉模型
  //    （如 glm-4v-flash 16384：17847 inputs + 1024 max_new_tokens 会触发 400 code 1210）。
  //    图片块原样保留，视觉模型不会看到空图；多轮上下文与工具仍由文本阶段（第 5 步）使用完整 body。
  //    OpenAI 协议（chat / responses）用精简体；Anthropic 协议视觉路由保持原样透传，避免破坏其 system 结构。
  const visionBody: Record<string, unknown> =
    protocolStr === 'openai'
      ? buildVisionStageBody(body, imageBlocks, visionPrompt)
      : { ...body, stream: false };

  let visionResult: ProxyResult;
  try {
    visionResult = await dispatchByProtocol(
      repos,
      visionRoutes[0].upstreamProtocol,
      visionRoutes,
      visionBody,
      requestSignal,
      { ...baseOptions, ...visionOptions }
    );
  } catch (err) {
    // 视觉阶段异常：返回 502 而非抛出，保持与 pipeline 一致的响应式错误处理
    return {
      response: visionErrorResponse(502, 'vision_error', `Vision stage failed: ${String(err)}`),
      visionUsage: Promise.resolve(EMPTY_USAGE),
      textUsage: Promise.resolve(EMPTY_USAGE),
      mergedUsage: Promise.resolve(EMPTY_USAGE),
      visionRoute: visionRoutes[0],
      textRoute: visionRoutes[0],
      twoStageTrace: null,
    };
  }

  if (!visionResult.response.ok) {
    // 三期 P3-3：补充分类器未触发熔断的兜底（持续 400 等），见 reportVisionStageFailure
    reportVisionStageFailure(visionResult.response.status, visionResult.chosenRoute.providerId);
    // 视觉失败，直接返回错误（usagePromise 仍会解析视觉阶段已产生的 token）
    return {
      response: visionResult.response,
      visionUsage: visionResult.usagePromise,
      textUsage: Promise.resolve(EMPTY_USAGE),
      mergedUsage: visionResult.usagePromise.then((v) => mergeUsages(v, EMPTY_USAGE)),
      visionRoute: visionResult.chosenRoute,
      textRoute: visionResult.chosenRoute,
      twoStageTrace: null,
    };
  }

  // 三期 P3-3：视觉阶段成功，清零该 provider 的连续失败计数
  markProviderSuccess(visionResult.chosenRoute.providerId);

  // 4. 解析视觉结果（response.json() 只能消费一次，这里读完即走）
  let visionData: unknown;
  try {
    visionData = await visionResult.response.json();
  } catch {
    visionData = null;
  }
  const visionDescription = extractVisionAnalysisText(visionData);

  if (!visionDescription) {
    // 三期 P3-3：视觉模型 2xx 但返回空分析（内容过滤/静默失败）——200 不会
    // 触发熔断计数，这里按 server 类故障补记，连续 3 次打开熔断窗口。
    reportVisionStageFailure(200, visionResult.chosenRoute.providerId);
    // 视觉模型没返回内容，视为失败
    return {
      response: visionErrorResponse(502, 'vision_error', 'Vision model returned empty analysis'),
      visionUsage: visionResult.usagePromise,
      textUsage: Promise.resolve(EMPTY_USAGE),
      mergedUsage: visionResult.usagePromise.then((v) => mergeUsages(v, EMPTY_USAGE)),
      visionRoute: visionResult.chosenRoute,
      textRoute: visionResult.chosenRoute,
      twoStageTrace: null,
    };
  }

  // 5. 构造文本阶段请求体：移除图片块，把分析结果注入最后一条用户消息
  const textBody = removeImageBlocks(body);
  const injected = `[Image Analysis]\n${visionDescription}`;

  if (Array.isArray(textBody.messages)) {
    const messages = [...textBody.messages] as Array<Record<string, unknown>>;
    const lastUserIdx = [...messages].reverse().findIndex((m) => m?.role === 'user');
    if (lastUserIdx >= 0) {
      const idx = messages.length - 1 - lastUserIdx;
      const msg = messages[idx];
      const content = msg.content;
      if (typeof content === 'string') {
        msg.content = `${injected}\n\n${content}`;
      } else if (Array.isArray(content)) {
        msg.content = [{ type: 'text', text: injected }, ...content];
      } else {
        msg.content = injected;
      }
      textBody.messages = messages;
    } else {
      // 无用户消息：追加一条
      textBody.messages = [...messages, { role: 'user', content: injected }];
    }
  } else if (Array.isArray(textBody.input)) {
    // Responses API：input 是 item 数组，追加一条 user message item
    textBody.input = [
      ...textBody.input,
      { role: 'user', content: [{ type: 'input_text', text: injected }] },
    ];
  } else {
    // 兜底：无 messages 也无 input，直接构造
    textBody.messages = [{ role: 'user', content: injected }];
  }

  // 文本阶段保持客户端原始流式设置（不覆盖 stream）
  const finalBody = textBody;

  // 6. 调用文本模型（按文本路由的协议分派；stream 保留原值）
  let textResult: ProxyResult;
  try {
    textResult = await dispatchByProtocol(
      repos,
      protocolStr,
      textRoutes,
      finalBody,
      requestSignal,
      baseOptions
    );
  } catch (err) {
    // 文本阶段异常：视觉 token 仍要计费，返回 502
    return {
      response: visionErrorResponse(502, 'text_error', `Text stage failed: ${String(err)}`),
      visionUsage: visionResult.usagePromise,
      textUsage: Promise.resolve(EMPTY_USAGE),
      mergedUsage: visionResult.usagePromise.then((v) => mergeUsages(v, EMPTY_USAGE)),
      visionRoute: visionResult.chosenRoute,
      textRoute: visionResult.chosenRoute,
      twoStageTrace: null,
    };
  }

  // 7. 合并两阶段 usage 用于计费
  const mergedUsagePromise = Promise.all([visionResult.usagePromise, textResult.usagePromise]).then(
    ([v, t]) => mergeUsages(v, t)
  );

  // 三期 P3-4：分阶段明细，写请求日志 route_trace.two_stage。
  // 关键：不在这里同步 await。流式文本阶段的 usagePromise 只有在下游消费完 SSE 流后才
  // resolve；若同步 await 会阻塞响应返回 → 流无人消费 → 背压死锁 → Worker 抛 1101。
  // 返回 Promise 交给 pipeline 在后台 await（usage 已随流消费完成），响应可立即透传。
  const twoStageTrace: Promise<TwoStageTrace> = Promise.all([visionResult.usagePromise, textResult.usagePromise]).then(
    ([vu, tu]): TwoStageTrace => ({
      vision: {
        provider_id: visionResult.chosenRoute.providerId,
        provider_model_name: visionResult.chosenRoute.providerModelName,
      },
      vision_usage: {
        input_tokens: vu.input_tokens,
        output_tokens: vu.output_tokens,
        total_tokens: vu.total_tokens,
      },
      text: {
        provider_id: textResult.chosenRoute.providerId,
        provider_model_name: textResult.chosenRoute.providerModelName,
      },
      text_usage: {
        input_tokens: tu.input_tokens,
        output_tokens: tu.output_tokens,
        total_tokens: tu.total_tokens,
      },
    })
  );

  return {
    response: textResult.response,
    visionUsage: visionResult.usagePromise,
    textUsage: textResult.usagePromise,
    mergedUsage: mergedUsagePromise,
    visionRoute: visionResult.chosenRoute,
    textRoute: textResult.chosenRoute,
    twoStageTrace,
  };
}