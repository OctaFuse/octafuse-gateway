import { DEFAULT_CLIENT_ABORT_POLICY } from '@octafuse/core/lib/client-abort-policy';
import { clientAbortSignalFor, type UpstreamHeadersTimeoutOptions } from './upstream-fetch-timeout';

export type StreamDisconnect = {
	beforeFirstEvent?: AbortSignal;
	attach: (reader: ReadableStreamDefaultReader<Uint8Array>, onDisconnect: () => void, writer?: WritableStreamDefaultWriter<Uint8Array>) => void;
	disconnect: () => void;
	write: (writer: WritableStreamDefaultWriter<Uint8Array>, chunk: Uint8Array) => Promise<void>;
};

/**
 * 一个上游尝试共用一个断连期限，跨响应头、预读和转发阶段，不因阶段切换重置。
 * 首事件前可以选择立即终止。进入 pump 后始终保留限时读取用量的机会。
 */
export async function withStreamDisconnect<T extends { usagePromise: Promise<unknown> }>(
	options: UpstreamHeadersTimeoutOptions | undefined,
	stream: boolean,
	requestSignal: AbortSignal | undefined,
	run: (control: StreamDisconnect) => Promise<T>
): Promise<T> {
	const client = stream ? requestSignal : undefined;
	const deadline = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
	let markCancelled: (() => void) | undefined;
	let releaseWrite: (() => void) | undefined;
	let disconnected = false;
	let finished = false;
	const cancelRead = () => {
		if (reader) void reader.cancel().catch(() => {});
	};
	const disconnect = () => {
		if (finished || disconnected) return;
		disconnected = true;
		markCancelled?.();
		releaseWrite?.();
		timer = setTimeout(() => {
			deadline.abort();
			cancelRead();
		}, options?.drainTimeoutMs ?? DEFAULT_CLIENT_ABORT_POLICY.drain_timeout_ms);
	};
	const clear = () => {
		finished = true;
		client?.removeEventListener('abort', disconnect);
		if (timer !== undefined) clearTimeout(timer);
	};
	client?.addEventListener('abort', disconnect, { once: true });
	if (client?.aborted) disconnect();
	try {
		const result = await run({
			beforeFirstEvent: clientAbortSignalFor(options, stream, client) ?? (client ? deadline.signal : undefined),
			disconnect,
			attach(upstream, onDisconnect, writer) {
				// 部分运行环境只取消下游 readable，不触发 Request.signal。
				void writer?.closed.catch(disconnect);
				reader = upstream;
				markCancelled = onDisconnect;
				if (disconnected) markCancelled();
				if (deadline.signal.aborted) cancelRead();
			},
			async write(writer, chunk) {
				if (disconnected) return;
				// 客户端已离开时不能让下游背压阻塞用量采集。每次只保留一个等待中的写入。
				const stopped = new Promise<void>((resolve) => { releaseWrite = resolve; });
				try {
					await Promise.race([writer.write(chunk), stopped]);
				} finally {
					releaseWrite = undefined;
				}
			},
		});
		void result.usagePromise.then(clear, clear);
		return result;
	} catch (error) {
		clear();
		throw error;
	}
}
