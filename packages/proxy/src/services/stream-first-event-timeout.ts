/**
 * 流式首个 SSE 事件预读与故障转移：收到 2xx headers 后若上游长时间不吐出第一个「真事件」，
 * 在换路由前把本次 attempt 判为瞬时失败（524），交给 failover 换下一个候选并重新计时。
 *
 * 「真事件」指带内容的 SSE 行；`: keep-alive` 一类注释心跳和空行不算（上游排队时会一直发心跳）。
 * 阈值统一复用 `stream_first_chunk_timeout_ms`（`UPSTREAM_TIMEOUT_POLICY` > `STREAM_FIRST_CHUNK_TIMEOUT_MS` > 默认 120s），
 * 最后一个候选默认跳过预读。选择首事件前立即取消时仍预读，避免过早发送 200。
 *
 * 作用于文本流式入口：Chat Completions、Responses、Anthropic Messages、Gemini `streamGenerateContent`。
 * Images / Audio / Realtime / Tools 不走此开关。
 */

import {
	createSseProgressScanner,
	readWithIdleTimeout,
} from './egress/stream-idle-timeout';
import { UpstreamClientAbortError } from './egress/upstream-fetch-timeout';

export type FirstEventTimeoutOptions = {
	/** 收到 2xx 后等待首个带内容的 SSE 事件的上限；未设或 ≤0 则不预读。超时返回 524 供 failover。 */
	firstEventTimeoutMs?: number;
};

export function firstEventTimeoutErrorResponse(timeoutMs: number): Response {
	return new Response(
		JSON.stringify({
			error: {
				message: `First SSE event timeout after ${timeoutMs}ms`,
				type: 'first_event_timeout',
			},
		}),
		{ status: 524, headers: { 'Content-Type': 'application/json' } }
	);
}

/**
 * 在转发给客户端之前预读首个真 SSE 事件。超时则返回 524；未开启时原样返回。
 */
export async function peekResponseFirstEvent(
	response: Response,
	timeoutMs: number,
	logLabel: string,
	requestSignal?: AbortSignal
): Promise<{ timedOut: boolean; response: Response }> {
	if (timeoutMs <= 0 || !response.body) {
		return { timedOut: false, response };
	}
	const peeked = await peekFirstStreamChunk(response.body, timeoutMs, requestSignal);
	if (peeked.timedOut) {
		console.warn(`[Gateway Proxy] first SSE event timeout ${logLabel} timeoutMs=${timeoutMs}`);
		return { timedOut: true, response: firstEventTimeoutErrorResponse(timeoutMs) };
	}
	return {
		timedOut: false,
		response: new Response(peeked.body, {
			status: response.status,
			statusText: response.statusText,
			headers: response.headers,
		}),
	};
}

/**
 * 预读上游流直到出现第一个「真事件」（带内容的 SSE 行；注释心跳和空行不算）。
 * 总等待超过 `timeoutMs` 则 cancel 并返回 timedOut；流在此之前自然结束则原样放行。
 * 成功时把已读到的 chunk（含期间的心跳）按序 prepend 回新的 ReadableStream，供后续 pump 使用。
 *
 * 立即取消模式传客户端信号，继续记账模式传断连截止信号。两者均抛 UpstreamClientAbortError。
 */
export async function peekFirstStreamChunk(
	body: ReadableStream<Uint8Array>,
	timeoutMs: number,
	requestSignal?: AbortSignal
): Promise<
	| { timedOut: true }
	| { timedOut: false; body: ReadableStream<Uint8Array> }
> {
	const reader = body.getReader();
	const scanner = createSseProgressScanner();
	const buffered: Uint8Array[] = [];
	const deadline = Date.now() + timeoutMs;
	let streamDone = false;

	const cancelReader = async () => {
		try {
			await reader.cancel();
		} catch {
			// ignore
		}
	};
	if (requestSignal?.aborted) {
		await cancelReader();
		throw new UpstreamClientAbortError();
	}
	// 取消 reader 会让挂起的 read() 立刻 resolve，主循环随后检查 aborted。
	const onClientAbort = () => {
		void cancelReader();
	};
	requestSignal?.addEventListener('abort', onClientAbort, { once: true });

	try {
		while (true) {
			const remaining = deadline - Date.now();
			const next =
				remaining > 0 ? await readWithIdleTimeout(reader, remaining) : { idleTimedOut: true as const };
			if (requestSignal?.aborted) {
				await cancelReader();
				throw new UpstreamClientAbortError();
			}
			if (next.idleTimedOut) {
				await cancelReader();
				return { timedOut: true };
			}
			if (next.done) {
				streamDone = true;
				break;
			}
			const value = next.value;
			if (value && value.byteLength > 0) {
				buffered.push(value);
				if (scanner.feed(value)) break;
			}
		}
	} finally {
		requestSignal?.removeEventListener('abort', onClientAbort);
	}

	return {
		timedOut: false,
		body: prependChunks(reader, buffered, streamDone),
	};
}

function prependChunks(
	reader: ReadableStreamDefaultReader<Uint8Array>,
	chunks: Uint8Array[],
	alreadyDone: boolean
): ReadableStream<Uint8Array> {
	let index = 0;
	return new ReadableStream<Uint8Array>({
		async pull(controller) {
			if (index < chunks.length) {
				controller.enqueue(chunks[index]!);
				index += 1;
				return;
			}
			if (alreadyDone) {
				controller.close();
				return;
			}
			const next = await reader.read();
			if (next.done) {
				controller.close();
				return;
			}
			controller.enqueue(next.value);
		},
		cancel(reason) {
			return reader.cancel(reason);
		},
	});
}
