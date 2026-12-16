import test from 'node:test';
import assert from 'node:assert/strict';
import { releaseStatus } from './release-source';

test('release discovery deduplicates, caches success, preserves stale results, respects backoff and validates 304', async (t) => {
	let now = Date.now(); let calls = 0; let mode = 'success'; let conditional = '';
	t.mock.method(Date, 'now', () => now);
	t.mock.method(globalThis, 'fetch', async (_url: string, options: RequestInit) => {
		calls++; conditional = new Headers(options.headers).get('If-None-Match') || '';
		if (mode === 'limited') return new Response('', { status: 429, headers: { 'Retry-After': '120' } });
		if (mode === 'not-modified') return new Response(null, { status: 304 });
		return Response.json([{ tag_name: 'v999.0.0', draft: false, prerelease: false, published_at: '2026-12-15T00:00:00Z' }], { headers: { ETag: 'fixture-etag' } });
	});
	const [one, two] = await Promise.all([releaseStatus(true), releaseStatus(true)]);
	assert.equal(calls, 1); assert.equal(one.availableRelease?.version, two.availableRelease?.version);
	await releaseStatus(true); assert.equal(calls, 1);
	const checkedAt = one.checkedAt;
	now += 600_001; mode = 'limited';
	const stale = await releaseStatus(true);
	assert.equal(stale.availableRelease?.version, 'v999.0.0'); assert.equal(stale.checkedAt, checkedAt); assert.ok(stale.checkError); assert.equal(stale.retryAfterSeconds, 120);
	await releaseStatus(true); assert.equal(calls, 2);
	now += 120_001; mode = 'not-modified';
	const refreshed = await releaseStatus(true);
	assert.equal(conditional, 'fixture-etag'); assert.equal(refreshed.checkError, null); assert.notEqual(refreshed.checkedAt, checkedAt); assert.equal(calls, 3);
	await releaseStatus(false); assert.equal(calls, 3, 'task polling never checks releases');
});
