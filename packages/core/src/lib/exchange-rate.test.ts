/**
 * USD→CNY 实时汇率获取单元测试（mock fetch，不打真实网络）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchUsdToCnyRate } from './exchange-rate';

const ORIGINAL_FETCH = globalThis.fetch;

function mockFetch(responses: Array<{ ok: boolean; body?: unknown; throw?: boolean }>) {
	let call = 0;
	globalThis.fetch = (async () => {
		const r = responses[Math.min(call, responses.length - 1)];
		call += 1;
		if (r.throw) throw new Error('network error');
		return {
			ok: r.ok,
			json: async () => r.body,
		} as Response;
	}) as typeof fetch;
}

test.afterEach(() => {
	globalThis.fetch = ORIGINAL_FETCH;
});

test('fetchUsdToCnyRate: 首个源成功即返回', async () => {
	mockFetch([
		{ ok: true, body: { rates: { CNY: 7.1234 } } },
		{ ok: true, body: { rates: { CNY: 999 } } },
	]);
	const result = await fetchUsdToCnyRate();
	assert.equal(result.rate, 7.1234);
	assert.equal(result.source, 'open.er-api.com');
	assert.ok(result.fetchedAt);
});

test('fetchUsdToCnyRate: 首源失败回退第二源', async () => {
	mockFetch([
		{ ok: false },
		{ ok: true, body: { conversion_rates: { CNY: 7.2 } } },
	]);
	const result = await fetchUsdToCnyRate();
	assert.equal(result.rate, 7.2);
	assert.equal(result.source, 'exchangerate-api.com');
});

test('fetchUsdToCnyRate: 首源抛错回退第二源', async () => {
	mockFetch([
		{ ok: false, throw: true },
		{ ok: true, body: { rates: { CNY: 7.3 } } },
	]);
	const result = await fetchUsdToCnyRate();
	assert.equal(result.rate, 7.3);
});

test('fetchUsdToCnyRate: 非法汇率值（超出 0-100）视为失败', async () => {
	mockFetch([
		{ ok: true, body: { rates: { CNY: 0 } } },
		{ ok: true, body: { rates: { CNY: 1000 } } },
	]);
	await assert.rejects(() => fetchUsdToCnyRate());
});

test('fetchUsdToCnyRate: 全部源失败抛错', async () => {
	mockFetch([{ ok: false }, { ok: false }]);
	await assert.rejects(() => fetchUsdToCnyRate(), /All exchange rate sources failed/);
});
