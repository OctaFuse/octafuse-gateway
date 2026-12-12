/**
 * 上游「等响应头」超时。
 *
 * 流式请求如果上游接了连接却迟迟不回响应头，`fetch()` 会一直挂着，failover 根本轮不到。
 * 这里只给「发请求 → 收到响应头」这一段限时：响应头到手后立刻清掉定时器，
 * 不会误伤之后的流式 body（首包 / 空闲超时另有计时）。
 *
 * 超时抛 `UpstreamHeadersTimeoutError`，由 `failoverDispatch` 合成 504 后与其他非 2xx 走同一条异常路径：
 * 归为 `upstream.timeout`（failover 开关与切换次数、provider 熔断、告警都按这条规则）。
 *
 * 客户端取消由 stream-disconnect 统一管理。首事件前立即取消或在断连等待期限到达时取消。
 */

export const UPSTREAM_HEADERS_TIMEOUT_MESSAGE_PREFIX = 'Upstream response headers timeout';

/** 等待上游响应头超时（网关侧上限，非客户端取消）。 */
export class UpstreamHeadersTimeoutError extends Error {
	readonly timeoutMs: number;
	constructor(timeoutMs: number) {
		super(`${UPSTREAM_HEADERS_TIMEOUT_MESSAGE_PREFIX} after ${timeoutMs}ms`);
		this.name = 'UpstreamHeadersTimeoutError';
		this.timeoutMs = timeoutMs;
	}
}

/** 取消信号在上游应答（响应头 / 首个真事件）之前触发（`cancel` 策略下的客户端断开；不是供应商故障）。 */
export class UpstreamClientAbortError extends Error {
	constructor() {
		super('Request was cancelled by the client before the upstream answered');
		this.name = 'UpstreamClientAbortError';
	}
}

export function isUpstreamHeadersTimeoutError(err: unknown): err is UpstreamHeadersTimeoutError {
	return err instanceof UpstreamHeadersTimeoutError;
}

export function isUpstreamClientAbortError(err: unknown): err is UpstreamClientAbortError {
	return err instanceof UpstreamClientAbortError;
}

/**
 * 响应头超时合成的 504。与首事件超时合成 524 同理：交给统一的上游异常分类（→ `upstream.timeout`）。
 */
export function upstreamHeadersTimeoutResponse(timeoutMs: number): Response {
	return new Response(
		JSON.stringify({
			error: {
				message: `${UPSTREAM_HEADERS_TIMEOUT_MESSAGE_PREFIX} after ${timeoutMs}ms`,
				type: 'headers_timeout',
			},
		}),
		{ status: 504, headers: { 'Content-Type': 'application/json' } }
	);
}

export type UpstreamHeadersTimeoutOptions = {
	/** 流式请求发出后等待上游响应头的上限；未设则不限时。 */
	headersTimeoutMs?: number;
	/**
	 * `before_first_event=cancel`：流式请求在响应头 / 首个真事件前客户端断开时取消上游。
	 * 缺省（`drain`）不传客户端信号，让上游跑完并 drain usage 记账。
	 */
	cancelOnClientAbort?: boolean;
	drainTimeoutMs?: number;
};

export type UpstreamAbortReason = 'none' | 'client_abort' | 'gateway_timeout';

/**
 * 合并客户端取消信号与网关超时上限，并在结束后统一释放定时器与事件监听。
 */
export function createUpstreamTimeoutSignal(
	requestSignal: AbortSignal | undefined,
	timeoutMs: number
): {
	signal: AbortSignal;
	clearTimer: () => void;
	clear: () => void;
	getAbortReason: () => UpstreamAbortReason;
} {
	const controller = new AbortController();
	let reason: UpstreamAbortReason = 'none';
	if (requestSignal?.aborted) {
		reason = 'client_abort';
		controller.abort();
		return {
			signal: controller.signal,
			clearTimer: () => {},
			clear: () => {},
			getAbortReason: () => reason,
		};
	}
	const onClientAbort = () => {
		if (reason === 'none') reason = 'client_abort';
		controller.abort();
	};
	requestSignal?.addEventListener('abort', onClientAbort, { once: true });
	let timer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
		timer = null;
		if (reason === 'none') reason = 'gateway_timeout';
		controller.abort();
	}, timeoutMs);
	const clearTimer = () => {
		if (timer != null) {
			clearTimeout(timer);
			timer = null;
		}
	};
	return {
		signal: controller.signal,
		clearTimer,
		clear: () => {
			clearTimer();
			requestSignal?.removeEventListener('abort', onClientAbort);
		},
		getAbortReason: () => reason,
	};
}

/**
 * 发请求并只管到响应头：响应头到手（或失败）后清掉定时器并解绑所有外部信号。
 *
 * - `timeoutMs`：未设 / ≤0 则不限时。超时抛 `UpstreamHeadersTimeoutError`。
 * - `requestSignal`（以及 `init.signal`）：与内部超时信号合并，不再覆盖。头到之前被取消抛 `UpstreamClientAbortError`。
 *   流式请求传入断连控制器的信号，非流式请求不绑定。
 */
export async function fetchUntilHeaders(
	url: string,
	init: RequestInit,
	timeoutMs?: number,
	requestSignal?: AbortSignal
): Promise<Response> {
	const hasTimeout = timeoutMs != null && Number.isFinite(timeoutMs) && timeoutMs > 0;
	const externalSignals = [init.signal, requestSignal].filter(
		(signal): signal is AbortSignal => signal != null
	);
	if (!hasTimeout && externalSignals.length === 0) {
		return fetch(url, init);
	}
	if (externalSignals.some((signal) => signal.aborted)) {
		throw new UpstreamClientAbortError();
	}

	const controller = new AbortController();
	// 回调里才会赋值；断言避免 TS 把它收窄成字面量 'none'。
	let reason = 'none' as UpstreamAbortReason;
	const onExternalAbort = () => {
		if (reason === 'none') reason = 'client_abort';
		controller.abort();
	};
	for (const signal of externalSignals) {
		signal.addEventListener('abort', onExternalAbort, { once: true });
	}
	const timer = hasTimeout
		? setTimeout(() => {
				if (reason === 'none') reason = 'gateway_timeout';
				controller.abort();
			}, timeoutMs)
		: null;
	try {
		return await fetch(url, { ...init, signal: controller.signal });
	} catch (err) {
		if (reason === 'gateway_timeout') throw new UpstreamHeadersTimeoutError(timeoutMs!);
		if (reason === 'client_abort') throw new UpstreamClientAbortError();
		throw err;
	} finally {
		if (timer != null) clearTimeout(timer);
		for (const signal of externalSignals) {
			signal.removeEventListener('abort', onExternalAbort);
		}
	}
}

/** 仅在立即取消模式下直接使用客户端信号。 */
export function clientAbortSignalFor(
	options: UpstreamHeadersTimeoutOptions | undefined,
	isStream: boolean,
	requestSignal: AbortSignal | undefined
): AbortSignal | undefined {
	return isStream && options?.cancelOnClientAbort === true ? requestSignal : undefined;
}
