/**
 * Anthropic Messages 协议出站，负责组装请求及解析用量。
 */
import { withStreamDisconnect, type StreamDisconnect } from './stream-disconnect';
import { applyRouteExtraHeaders, resolveProviderUpstreamSecret, resolveUpstreamEndpoint } from '@octafuse/core';
import type { RouteResult } from '../model-router';
import type { UsageFromStream } from '../proxy';
import type { ProxyDispatchResult } from '../failover-dispatch';
import { buildRouteRequestBody } from '../route-default-params';
import { sanitizeRewrappedHeaders } from './response-headers';
import { extractUpstreamRequestId, normalizeUpstreamId } from './upstream-request-id';
import type { RequestTimingAttempt, RequestTimingCollector } from '../request-timing';
import {
  peekResponseFirstEvent,
  type FirstEventTimeoutOptions,
} from '../stream-first-event-timeout';
import {
  fetchUntilHeaders,
  type UpstreamHeadersTimeoutOptions,
} from './upstream-fetch-timeout';
import {
  applyStreamIdleTimeout,
  createStreamIdleClock,
  readWithIdleTimeout,
  streamIdleTimeoutErrorFrame,
  streamProtocolErrorFrame,
  type StreamIdleClock,
  type StreamIdleClockOptions,
} from './stream-idle-timeout';

const idleFrameEncoder = new TextEncoder();

const EMPTY_USAGE_LOCAL: UsageFromStream = {
  input_tokens: 0,
  output_tokens: 0,
  cache_read_tokens: 0,
  cache_write_tokens: 0,
  reasoning_tokens: 0,
  total_tokens: 0,
  raw_usage: null,
};

type AnthropicUsage = {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
};

const usageCounters = [
  'input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens',
] as const;

type SSEState = {
  lineBuffer: string;
  reportedUsage?: AnthropicUsage;
  hasUsageUpdate?: boolean;
};

export function usageFromAnthropic(u: AnthropicUsage): UsageFromStream {
  const netInputAfterBreakpoint = u.input_tokens ?? 0;
  const outputTokens = u.output_tokens ?? 0;
  const cacheRead = u.cache_read_input_tokens ?? 0;
  const cacheWrite = u.cache_creation_input_tokens ?? 0;
  // Anthropic: `input_tokens` is only tokens after the last cache breakpoint; cache_* are separate additive buckets.
  // Total input = net + cache_read + cache_creation (see Anthropic prompt caching docs).
  // `computeMeteredCost` expects OpenAI-like semantics: `input_tokens` = total prompt, then
  // regular = input_tokens - cache_read - cache_write.
  const inputTokensTotal = netInputAfterBreakpoint + cacheRead + cacheWrite;
  const rawJson = JSON.stringify(u);
  return {
    input_tokens: inputTokensTotal,
    output_tokens: outputTokens,
    cache_read_tokens: cacheRead,
    cache_write_tokens: cacheWrite,
    reasoning_tokens: 0,
    total_tokens: inputTokensTotal + outputTokens,
    raw_usage: rawJson,
  };
}

function applyUsage(target: UsageFromStream, next: UsageFromStream): void {
  target.input_tokens = next.input_tokens;
  target.output_tokens = next.output_tokens;
  target.cache_read_tokens = next.cache_read_tokens;
  target.cache_write_tokens = next.cache_write_tokens;
  target.reasoning_tokens = next.reasoning_tokens;
  target.total_tokens = next.total_tokens;
  target.raw_usage = next.raw_usage;
}

export function hasAnthropicReasoningDelta(parsed: {
  type?: string;
  delta?: { type?: unknown; thinking?: unknown };
}): boolean {
  if (parsed.type !== 'content_block_delta') return false;
  const delta = parsed.delta;
  if (!delta) return false;
  if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string' && delta.thinking.length > 0) {
    return true;
  }
  return false;
}

export function hasAnthropicContentDelta(parsed: {
  type?: string;
  delta?: { type?: unknown; text?: unknown; partial_json?: unknown };
}): boolean {
  if (parsed.type !== 'content_block_delta' && parsed.type !== 'message_delta') return false;
  const delta = parsed.delta;
  if (!delta) return false;
  if (delta.type === 'text_delta' && typeof delta.text === 'string' && delta.text.length > 0) return true;
  if (typeof delta.text === 'string' && delta.text.length > 0) return true;
  if (typeof delta.partial_json === 'string' && delta.partial_json.length > 0) return true;
  return false;
}

function parseEventData(
  data: string,
  state: SSEState,
  usage: UsageFromStream,
  timing?: RequestTimingCollector | null
): void {
  if (!data || data === '[DONE]') return;
  try {
    const parsed = JSON.parse(data) as {
      type?: string;
      delta?: { type?: unknown; text?: unknown; partial_json?: unknown; thinking?: unknown };
      usage?: AnthropicUsage;
      message?: { id?: string; usage?: AnthropicUsage };
      error?: { type?: unknown; message?: unknown };
    };
    timing?.markFirstEvent();
    if ((parsed.type === 'error' || parsed.error) && !usage.stream_error) {
      const msg =
        (typeof parsed.error?.message === 'string' && parsed.error.message.trim()) ||
        (typeof parsed.error?.type === 'string' && parsed.error.type.trim()) ||
        'Upstream Anthropic stream error';
      usage.stream_error = msg;
    }
    if (hasAnthropicReasoningDelta(parsed)) timing?.markFirstReasoningToken();
    if (hasAnthropicContentDelta(parsed)) timing?.markFirstToken();
    // message id 来自 `message_start` 事件的 `message.id`（如 msg_* / msg_bdrk_*）；只取首个。
    if (!usage.upstreamMessageId) {
      const msgId = normalizeUpstreamId(parsed.message?.id);
      if (msgId) usage.upstreamMessageId = msgId;
    }
    const initial = parsed.type === 'message_start' ? parsed.message?.usage : undefined;
    if (initial || parsed.usage) {
      // message_delta 是累计快照。缺失或无效的计数沿用上次报告，显式的 0 仍然生效。
      const snapshot = { ...state.reportedUsage, ...initial, ...parsed.usage };
      for (const key of usageCounters) {
        const value = snapshot[key];
        if (value == null || !Number.isSafeInteger(value) || value < 0) {
          snapshot[key] = state.reportedUsage?.[key];
        } else if (parsed.usage?.[key] != null) {
          state.hasUsageUpdate = true;
        }
      }
      state.reportedUsage = snapshot;
      applyUsage(usage, usageFromAnthropic(snapshot));
    }
  } catch {
    // ignore
  }
}

function parseSSEChunk(
  decoder: TextDecoder,
  chunk: Uint8Array,
  state: SSEState,
  usage: UsageFromStream,
  timing?: RequestTimingCollector | null
): void {
  state.lineBuffer += decoder.decode(chunk, { stream: true });
  const lines = state.lineBuffer.split('\n');
  state.lineBuffer = lines.pop() ?? '';
  for (const line of lines) {
    if (!line.startsWith('data: ')) continue;
    parseEventData(line.slice(6).trim(), state, usage, timing);
  }
}

function processRemainingLineBuffer(
  state: SSEState,
  usage: UsageFromStream,
  timing?: RequestTimingCollector | null
): void {
  const line = state.lineBuffer.trim();
  if (!line.startsWith('data: ')) return;
  parseEventData(line.slice(6).trim(), state, usage, timing);
}

async function pumpWithUsageTracking(
  upstream: ReadableStream<Uint8Array>,
  downstream: WritableStream<Uint8Array>,
  usage: UsageFromStream,
  resolveUsage: (u: UsageFromStream) => void,
  control: StreamDisconnect,
  idleClock: StreamIdleClock,
  timing?: RequestTimingCollector | null
): Promise<void> {
  const decoder = new TextDecoder();
  const reader = upstream.getReader();
  const writer = downstream.getWriter();
  const state: SSEState = { lineBuffer: '' };
  let clientDisconnected = false;

  control.attach(reader, () => {
    usage.cancelled = true;
    clientDisconnected = true;
  }, writer);

  try {
    while (true) {
      const chunk = await readWithIdleTimeout(reader, idleClock.timeoutMs());
      if (chunk.idleTimedOut) {
        applyStreamIdleTimeout(usage);
        console.log('[Gateway Proxy] anthropic stream idle timeout, resolving with partial usage');
        await reader.cancel();
        // 干净 EOF 会被部分 SDK 当成正常结束；写协议原生终止错误帧让下游可见失败。
        // 透传无行缓冲：若上游恰好停在行中间，下游会解析失败，同样表现为报错（概率极低，不特殊处理）。
        if (!clientDisconnected) {
          try {
            await control.write(writer, idleFrameEncoder.encode(streamIdleTimeoutErrorFrame('anthropic')));
          } catch {
            control.disconnect();
          }
        }
        break;
      }
      const { done, value } = chunk;
      idleClock.noteChunk(value);
      if (done || !value) {
        processRemainingLineBuffer(state, usage, timing);
        // 只有首帧快照时仍按未完整结束记录，不能因已知输入用量而误判成功。
        if (state.reportedUsage && !state.hasUsageUpdate && !usage.cancelled) {
          usage.stream_error ??= 'Stream ended before final usage available';
        }
        break;
      }

      if (value.byteLength > 0) timing?.markFirstByte();
      parseSSEChunk(decoder, value, state, usage, timing);

      if (!clientDisconnected) {
        try {
          await control.write(writer, value);
        } catch {
          control.disconnect();
        }
      }
    }
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    console.warn('[Gateway Proxy] anthropic pump error', errMsg);
    if (!usage.cancelled) {
      usage.stream_error = usage.stream_error ?? (errMsg || 'Upstream stream failed');
      if (!clientDisconnected) {
        try {
          await control.write(writer,
            idleFrameEncoder.encode(streamProtocolErrorFrame('anthropic', errMsg || 'Upstream stream failed'))
          );
        } catch {
          control.disconnect();
        }
      }
    }
  } finally {
    timing?.markStreamComplete();
    resolveUsage(usage);
    try {
      await writer.close();
    } catch (err) {
      console.warn(
        '[Gateway Proxy] anthropic pump writer.close (non-fatal)',
        err instanceof Error ? err.message : String(err),
        { clientDisconnected, usageCancelled: usage.cancelled }
      );
    }
  }
}

function streamResponseWithUsage(
  response: Response,
  control: StreamDisconnect,
  timing?: RequestTimingCollector | null,
  idleOptions?: StreamIdleClockOptions
): Omit<ProxyDispatchResult, 'upstreamRequestId'> {
  let resolveUsage!: (u: UsageFromStream) => void;
  const usagePromise = new Promise<UsageFromStream>((resolve) => {
    resolveUsage = resolve;
  });

  const usage: UsageFromStream = { ...EMPTY_USAGE_LOCAL };
  const idleClock = createStreamIdleClock(idleOptions);
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();

  pumpWithUsageTracking(response.body!, writable, usage, resolveUsage, control, idleClock, timing).catch(() => {
    // resolveUsage in finally
  });

  return {
    response: new Response(readable, {
      status: response.status,
      headers: {
        'Content-Type': response.headers.get('Content-Type') ?? 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      },
    }),
    usagePromise,
    meta: { streamUsage: { usage, lastProgressAt: idleClock.lastProgressAt } },
  };
}

async function nonStreamResponseWithUsage(
  response: Response,
  timing?: RequestTimingCollector | null
): Promise<{ response: Response; usagePromise: Promise<UsageFromStream> }> {
  const contentType = response.headers.get('Content-Type') ?? '';
  if (!contentType.includes('application/json')) {
    return {
      response,
      usagePromise: Promise.resolve(EMPTY_USAGE_LOCAL),
    };
  }
  try {
    const text = await response.text();
    timing?.markStreamComplete();
    const parsed = JSON.parse(text) as { id?: string; usage?: AnthropicUsage };
    const usage = parsed.usage ? usageFromAnthropic(parsed.usage) : { ...EMPTY_USAGE_LOCAL };
    const msgId = normalizeUpstreamId(parsed.id);
    if (msgId) usage.upstreamMessageId = msgId;
    return {
      response: new Response(text, {
        status: response.status,
        statusText: response.statusText,
        headers: sanitizeRewrappedHeaders(response.headers),
      }),
      usagePromise: Promise.resolve(usage),
    };
  } catch {
    timing?.markStreamComplete();
    return {
      response,
      usagePromise: Promise.resolve(EMPTY_USAGE_LOCAL),
    };
  }
}

/**
 * 调用 Anthropic Messages API（`x-api-key` + `anthropic-version`），请求体合并路由默认参数并替换 `model`。
 * 流式用量来自 SSE 事件，非流式用量来自 JSON 根对象的 `usage`。
 * @param requestSignal 下游断开信号，由 withStreamDisconnect 统一处理。
 */
export async function dispatchAnthropicRoute(
  route: RouteResult,
  body: Record<string, unknown>,
  requestSignal?: AbortSignal,
  timing?: RequestTimingCollector | null,
  attempt?: RequestTimingAttempt,
  options?: FirstEventTimeoutOptions & StreamIdleClockOptions & UpstreamHeadersTimeoutOptions
): Promise<ProxyDispatchResult> {
  const url = resolveUpstreamEndpoint('anthropic', 'messages', route.providerEndpoints, {
    providerId: route.providerId,
  });
  const { secret } = await resolveProviderUpstreamSecret(route.providerApiKey);
  const requestBody = {
    ...buildRouteRequestBody(route, body),
    model: route.providerModelName,
  };
  const isStreamRequest = (requestBody as { stream?: unknown }).stream === true;
  return withStreamDisconnect(options, isStreamRequest, requestSignal, async (control) => {
    const response = await fetchUntilHeaders(
      url,
      {
        method: 'POST',
        headers: applyRouteExtraHeaders(
          {
            'Content-Type': 'application/json',
            'x-api-key': secret,
            'anthropic-version': '2023-06-01',
          },
          route.customParams
        ),
        body: JSON.stringify(requestBody),
      },
      isStreamRequest ? options?.headersTimeoutMs : undefined,
      control.beforeFirstEvent
    );
    timing?.markAttemptHeaders(attempt, response.status);
    const upstreamRequestId = extractUpstreamRequestId(response.headers);

    if (response.ok && response.body) {
      const contentType = response.headers.get('Content-Type') ?? '';
      if (contentType.includes('application/json')) {
        const result = await nonStreamResponseWithUsage(response, timing);
        return { ...result, upstreamRequestId };
      }
      const peeked = await peekResponseFirstEvent(
        response,
        options?.firstEventTimeoutMs ?? 0,
        `protocol=anthropic providerId=${route.providerId}`,
        control.beforeFirstEvent
      );
      if (peeked.timedOut) {
        return {
          response: peeked.response,
          usagePromise: Promise.resolve(EMPTY_USAGE_LOCAL),
          upstreamRequestId,
        };
      }
      const result = streamResponseWithUsage(peeked.response, control, timing, {
        firstChunkTimeoutMs: options?.firstChunkTimeoutMs,
        idleTimeoutMs: options?.idleTimeoutMs,
      });
      return { ...result, upstreamRequestId };
    }

    return {
      response,
      usagePromise: Promise.resolve(EMPTY_USAGE_LOCAL),
      upstreamRequestId,
    };
  });
}
