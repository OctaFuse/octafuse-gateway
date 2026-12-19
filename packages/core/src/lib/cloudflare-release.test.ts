import test from 'node:test';
import assert from 'node:assert/strict';
import { cloudflareUpgradeMode, assertCloudflareHistoryAppend } from './cloudflare-release';

const history = (modes: string[]) => ({ releaseSchema: 1, releases: modes.map((mode, i) => ({
	from: `v1.0.${i}`, to: `v1.0.${i + 1}`, mode,
})) });
test('cumulative mode includes every skipped edge and excludes older downtime', () => {
	assert.equal(cloudflareUpgradeMode(history(['online', 'online']), 'v1.0.0', 'v1.0.2'), 'online');
	assert.equal(cloudflareUpgradeMode(history(['offline', 'online']), 'v1.0.0', 'v1.0.2'), 'offline');
	assert.equal(cloudflareUpgradeMode(history(['offline', 'online']), 'v1.0.1', 'v1.0.2'), 'online');
});
test('missing, conflicting, unknown, incomplete or non-latest history is rejected', () => {
	const valid = history(['online', 'online', 'online']);
	for (const releases of [[], valid.releases.filter((_, i) => i !== 1),
		[valid.releases[0], valid.releases[0]], [{ ...valid.releases[0], mode: 'auto' }],
		[{ ...valid.releases[0], from: 'v1.0.1' }], [{ ...valid.releases[0], sql: 'DELETE' }]])
		assert.throws(() => cloudflareUpgradeMode({ ...valid, releases }, 'v1.0.0', 'v1.0.3'));
	assert.throws(() => cloudflareUpgradeMode(valid, 'v0.9.0', 'v1.0.3'));
	assert.throws(() => cloudflareUpgradeMode(valid, 'v1.0.0', 'v1.0.2'));
	assert.throws(() => cloudflareUpgradeMode(valid, 'v1.0.3', 'v1.0.3'));
});
test('release history is append-only, including previously declared modes', () => {
	assert.doesNotThrow(() => assertCloudflareHistoryAppend(history(['online']), history(['online', 'offline'])));
	assert.throws(() => assertCloudflareHistoryAppend(history(['online']), history(['offline', 'online'])));
	assert.throws(() => assertCloudflareHistoryAppend(history(['online', 'offline']), history(['online'])));
});
