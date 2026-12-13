import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import {
	clientAbortSignalFor,
	fetchUntilHeaders,
	UpstreamClientAbortError,
	UpstreamHeadersTimeoutError,
} from './upstream-fetch-timeout';

const realFetch = globalThis.fetch;

afterEach(() => {
	globalThis.fetch = realFetch;
});

describe('fetchUntilHeaders', () => {
	it('passes straight through when no timeout is configured', async () => {
		let seenInit: RequestInit | undefined;
		globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
			seenInit = init;
			return new Response('ok');
		}) as typeof fetch;
		const response = await fetchUntilHeaders('https://u.test', { method: 'POST' });
		assert.equal(await response.text(), 'ok');
		assert.equal(seenInit?.signal, undefined);
	});

	it('rejects with a headers-timeout error when the upstream never answers', async () => {
		globalThis.fetch = ((_url: unknown, init?: RequestInit) =>
			new Promise((_resolve, reject) => {
				init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
			})) as typeof fetch;
		await assert.rejects(
			fetchUntilHeaders('https://u.test', { method: 'POST' }, 20),
			(err: unknown) =>
				err instanceof UpstreamHeadersTimeoutError &&
				err.timeoutMs === 20 &&
				/Upstream response headers timeout after 20ms/.test(err.message)
		);
	});

	const hangingFetch = ((_url: unknown, init?: RequestInit) =>
		new Promise((_resolve, reject) => {
			init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
		})) as typeof fetch;

	it('rejects with a client-abort error when the request signal fires before headers', async () => {
		globalThis.fetch = hangingFetch;
		const controller = new AbortController();
		setTimeout(() => controller.abort(), 10);
		await assert.rejects(
			fetchUntilHeaders('https://u.test', { method: 'POST' }, 5_000, controller.signal),
			(err: unknown) => err instanceof UpstreamClientAbortError
		);
	});

	it('aborts on the request signal even when no headers timeout is configured', async () => {
		globalThis.fetch = hangingFetch;
		const controller = new AbortController();
		setTimeout(() => controller.abort(), 10);
		await assert.rejects(
			fetchUntilHeaders('https://u.test', { method: 'POST' }, undefined, controller.signal),
			(err: unknown) => err instanceof UpstreamClientAbortError
		);
	});

	it('does not call fetch when the request signal is already aborted', async () => {
		let called = false;
		globalThis.fetch = (async () => {
			called = true;
			return new Response('ok');
		}) as typeof fetch;
		const controller = new AbortController();
		controller.abort();
		await assert.rejects(
			fetchUntilHeaders('https://u.test', { method: 'POST' }, 1000, controller.signal),
			(err: unknown) => err instanceof UpstreamClientAbortError
		);
		assert.equal(called, false);
	});

	it('detaches from the request signal once headers have arrived', async () => {
		let signal: AbortSignal | undefined;
		globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
			signal = init?.signal ?? undefined;
			return new Response('streaming');
		}) as typeof fetch;
		const controller = new AbortController();
		const response = await fetchUntilHeaders('https://u.test', { method: 'POST' }, 1000, controller.signal);
		controller.abort();
		assert.equal(signal?.aborted, false);
		assert.equal(await response.text(), 'streaming');
	});

	it('does not call fetch when init.signal is already aborted', async () => {
		let called = false;
		globalThis.fetch = (async () => {
			called = true;
			return new Response('ok');
		}) as typeof fetch;
		const own = new AbortController();
		own.abort();
		await assert.rejects(
			fetchUntilHeaders('https://u.test', { method: 'POST', signal: own.signal }, 1000),
			(err: unknown) => err instanceof UpstreamClientAbortError
		);
		assert.equal(called, false);
	});

	it('merges an existing init.signal instead of overwriting it', async () => {
		globalThis.fetch = hangingFetch;
		const own = new AbortController();
		setTimeout(() => own.abort(), 10);
		await assert.rejects(
			fetchUntilHeaders('https://u.test', { method: 'POST', signal: own.signal }, 5_000),
			(err: unknown) => err instanceof UpstreamClientAbortError
		);
	});

	it('detaches from init.signal once headers have arrived', async () => {
		let signal: AbortSignal | undefined;
		globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
			signal = init?.signal ?? undefined;
			return new Response('streaming');
		}) as typeof fetch;
		const own = new AbortController();
		const response = await fetchUntilHeaders('https://u.test', { method: 'POST', signal: own.signal }, 1000);
		own.abort();
		assert.equal(signal?.aborted, false);
		assert.equal(await response.text(), 'streaming');
	});

	it('does not abort the body after headers have arrived', async () => {
		let signal: AbortSignal | undefined;
		globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
			signal = init?.signal ?? undefined;
			return new Response('streaming');
		}) as typeof fetch;
		const response = await fetchUntilHeaders('https://u.test', { method: 'POST' }, 20);
		await new Promise((resolve) => setTimeout(resolve, 50));
		assert.equal(signal?.aborted, false);
		assert.equal(await response.text(), 'streaming');
	});

	it('rethrows non-timeout fetch errors unchanged', async () => {
		globalThis.fetch = (async () => {
			throw new Error('connect ECONNREFUSED');
		}) as typeof fetch;
		await assert.rejects(
			fetchUntilHeaders('https://u.test', { method: 'POST' }, 1000),
			/connect ECONNREFUSED/
		);
	});
});

describe('clientAbortSignalFor', () => {
	const signal = new AbortController().signal;

	it('returns the request signal only for streaming requests under the cancel policy', () => {
		assert.equal(clientAbortSignalFor({ cancelOnClientAbort: true }, true, signal), signal);
	});

	it('returns undefined for the drain policy (default)', () => {
		assert.equal(clientAbortSignalFor({ cancelOnClientAbort: false }, true, signal), undefined);
		assert.equal(clientAbortSignalFor({}, true, signal), undefined);
		assert.equal(clientAbortSignalFor(undefined, true, signal), undefined);
	});

	it('never binds the signal for non-stream requests, even under cancel', () => {
		assert.equal(clientAbortSignalFor({ cancelOnClientAbort: true }, false, signal), undefined);
	});
});
