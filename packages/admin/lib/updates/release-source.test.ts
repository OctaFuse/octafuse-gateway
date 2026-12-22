import test from 'node:test';
import assert from 'node:assert/strict';
import { adminAppVersion } from '../app-version';
import { releaseStatus } from './release-source';

test('catalog discovery caches by platform and does not retry from task polling', async (t) => {
	let now = Date.now();
	let failing = false;
	const requests: URL[] = [];
	t.mock.method(Date, 'now', () => now);
	t.mock.method(globalThis, 'fetch', async (input: URL) => {
		requests.push(input);
		if (failing) return Response.json({ code: 'UPDATE_SOURCE_UNAVAILABLE' }, { status: 503 });
		const to = 'v999.0.0';
		return Response.json({
			releases: [{ to, mode: 'offline', description: 'First paragraph.\n\nSecond paragraph.' }],
			artifacts: { [to]: { url: input.origin + input.pathname + '/artifacts/' + to + '.json', sha256: 'a'.repeat(64) } },
		}, { headers: { ETag: '"fixture"', 'X-Update-Latest': to, 'X-Update-After': 'v' + adminAppVersion } });
	});
	const [one, two] = await Promise.all([releaseStatus(true), releaseStatus(true)]);
	assert.equal(requests.length, 1);
	assert.deepEqual(one.availableRelease, two.availableRelease);
	assert.equal(one.availableRelease?.installationMode, 'offline');
	assert.equal(one.availableRelease?.notes?.length, 1);
	await releaseStatus(true, 'cloudflare');
	assert.match(requests[1].pathname, /cloudflare$/);
	const checkedAt = one.checkedAt;
	now += 60_001;
	failing = true;
	const stale = await releaseStatus(true);
	assert.equal(stale.checkedAt, checkedAt);
	assert.ok(stale.checkError);
	await releaseStatus(true);
	await releaseStatus(false);
	assert.equal(requests.length, 3);
});
