/**
 * `api_key_request_logs` 状态与上游错误摘要：供 v1 代理路由在 `waitUntil` 记账时复用。
 */
import {
  GATEWAY_ERROR_CODE_HEADER,
  GatewayErrorCode,
  type GatewayErrorCodeValue,
} from './gateway-error-codes';
import { clientCancelledResponse } from './gateway-error-response';
import { sanitizeRewrappedHeaders } from './egress/response-headers';
import { classifyUpstreamErrorCode, withUpstreamErrorCodeHeader } from './upstream-error-code';

/** 与 `InsertRequestLogParams.status` / 白名单一致。 */
export type RequestLogRecordedStatus = 'success' | 'error' | 'incomplete' | 'cancelled';

const MAX_BODY_READ_CHARS = 8192;
const MAX_SUMMARY_CHARS = 480;

function collapseWhitespace(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

function truncate(s: string, max: number): string {
  const t = collapseWhitespace(s);
  if (t.length <= max) return t;
  return `${t.slice(0, max)}…`;
}

/** 从常见上游 JSON 错误体中提取一行摘要（OpenAI / Anthropic / Gemini 等）。 */
export function pickSummaryFromJsonBody(obj: unknown): string | null {
  if (obj == null) return null;
  if (typeof obj === 'string') {
    const t = collapseWhitespace(obj);
    return t.length ? truncate(t, MAX_SUMMARY_CHARS) : null;
  }
  if (typeof obj !== 'object') return null;
  const r = obj as Record<string, unknown>;

  const err = r.error;
  if (err && typeof err === 'object' && err !== null) {
    const eo = err as Record<string, unknown>;
    const em = eo.message;
    if (typeof em === 'string' && em.trim()) {
      return truncate(em, MAX_SUMMARY_CHARS);
    }
    const et = eo.type;
    if (typeof et === 'string' && et.trim()) {
      return truncate(et, MAX_SUMMARY_CHARS);
    }
  }

  for (const key of ['message', 'detail', 'error_description']) {
    const v = r[key];
    if (typeof v === 'string' && v.trim()) {
      return truncate(v, MAX_SUMMARY_CHARS);
    }
  }

  const topErr = r.error;
  if (typeof topErr === 'string' && topErr.trim()) {
    return truncate(topErr, MAX_SUMMARY_CHARS);
  }

  return null;
}

/**
 * 记账用状态：取消优先，其次明确 HTTP 失败，再其次用量不完整或网关掐流，其余成功。
 */
export function computeRequestLogStatus(params: {
  cancelled: boolean;
  responseOk: boolean;
  incomplete: boolean;
  streamError?: boolean;
}): RequestLogRecordedStatus {
  if (params.cancelled) return 'cancelled';
  if (!params.responseOk) return 'error';
  if (params.incomplete || params.streamError) return 'incomplete';
  return 'success';
}

/**
 * 非 2xx 时从已物化的响应体文本解析一行摘要，供 `error_message` 持久化（长度受限）。
 */
export function formatHttpErrorTextForRequestLog(
  status: number,
  contentType: string | null,
  text: string
): string {
  const code = status;
  const ct = (contentType || '').toLowerCase();
  if (ct && !ct.includes('json') && !ct.includes('text') && !ct.includes('xml')) {
    return `HTTP ${code}`;
  }
  const slice = text.length > MAX_BODY_READ_CHARS ? text.slice(0, MAX_BODY_READ_CHARS) : text;
  if (!slice.trim()) {
    return `HTTP ${code}`;
  }
  let summary: string | null = null;
  try {
    summary = pickSummaryFromJsonBody(JSON.parse(slice) as unknown);
  } catch {
    summary = truncate(slice, MAX_SUMMARY_CHARS) || null;
  }
  if (summary) return `HTTP ${code}: ${summary}`;
  return `HTTP ${code}`;
}

// 摘要读取结束后，最终响应仍可能在等正文。客户端离开时中断原流，不能再等上游 EOF。
async function readFinalErrorText(response: Response, signal?: AbortSignal): Promise<string | null> {
  if (!signal || !response.body) return response.text();
  const reader = response.body.getReader();
  const stop = () => {
    void reader.cancel().catch(() => {});
  };
  const decoder = new TextDecoder();
  let text = '';
  signal.addEventListener('abort', stop, { once: true });
  try {
    if (signal.aborted) stop();
    while (!signal.aborted) {
      const next = await reader.read();
      if (next.done) break;
      text += decoder.decode(next.value, { stream: true });
    }
    return signal.aborted ? null : text + decoder.decode();
  } catch (error) {
    if (signal.aborted) return null;
    throw error;
  } finally {
    signal.removeEventListener('abort', stop);
    reader.releaseLock();
  }
}

/**
 * 非 2xx 上游响应：一次性读取 body 并重建 Response，避免客户端返回与后台日志争用同一 stream。
 * 同时写入 `X-OctaFuse-Error-Code`（若已存在 `gateway.*` / `circuit.*` 则不覆写）。
 * 读取完成后，`errorBodyText` 用于生成内部摘要，`internalErrorCode` 用于告警分类。读取中取消时没有完整错误体。
 */
export async function materializeNonOkResponse(
  response: Response,
  options?: { requestProtocol?: string | null; requestSignal?: AbortSignal }
): Promise<{
  response: Response;
  errorBodyText: string | null;
  internalErrorCode: GatewayErrorCodeValue | null;
  isGatewaySelfError: boolean;
}> {
  if (response.ok) {
    return {
      response,
      errorBodyText: null,
      internalErrorCode: null,
      isGatewaySelfError: false,
    };
  }
  const existingCode = response.headers.get(GATEWAY_ERROR_CODE_HEADER)?.trim() || null;
  const errorBodyText = await readFinalErrorText(response, existingCode ? undefined : options?.requestSignal);
  if (errorBodyText === null) {
    return {
      response: clientCancelledResponse(),
      errorBodyText: null,
      internalErrorCode: GatewayErrorCode.clientCancelled,
      isGatewaySelfError: true,
    };
  }
  const isGatewaySelfError = Boolean(
    existingCode &&
      (existingCode === GatewayErrorCode.clientCancelled ||
        existingCode.startsWith('gateway.') ||
        existingCode.startsWith('circuit.') ||
        existingCode.startsWith('responses.'))
  );
  const internalErrorCode = existingCode
    ? (existingCode as GatewayErrorCodeValue)
    : classifyUpstreamErrorCode(
        response.status,
        response.headers.get('content-type'),
        errorBodyText
      );
  return {
    response: withUpstreamErrorCodeHeader(
      new Response(errorBodyText, {
        status: response.status,
        statusText: response.statusText,
        headers: sanitizeRewrappedHeaders(response.headers),
      }),
      errorBodyText,
      options
    ),
    errorBodyText,
    internalErrorCode,
    isGatewaySelfError,
  };
}

/**
 * 非 2xx 时从响应体解析一行摘要，供 `error_message` 持久化（长度受限）。
 */
export async function formatHttpErrorForRequestLog(response: Response): Promise<string> {
  try {
    const text = await response.clone().text();
    return formatHttpErrorTextForRequestLog(
      response.status,
      response.headers.get('content-type'),
      text
    );
  } catch {
    return `HTTP ${response.status}`;
  }
}
