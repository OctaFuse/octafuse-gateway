import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFile, readdir } from 'node:fs/promises';
import { CloudflarePlatform } from './platform.mjs';
import { TailWindow } from './observation.mjs';

test('candidate health verifies both application version and pinned commit before promotion', async (t) => {
	const id = '12345678-1234-4123-8123-123456789abc';
	const task = { sourceCommit: 'b'.repeat(40), challenge: 'challenge', prepared: { versions: { proxy: id } },
		record: { updateId: id, targetVersion: 'v2.22.1' } };
	const platform = new CloudflarePlatform({ instance: 'test', proxyUrl: 'https://proxy.example.com', proxyWorker: 'proxy' },
		{ probe: 'local-probe-'.repeat(4) }, { task }, '.');
	let version = '2.22.1', commit = task.sourceCommit;
	t.mock.method(globalThis, 'fetch', async () => Response.json({ protocol: 2, instance: 'test',
		challenge: task.challenge, maintenance: false, versionId: id, version, commit }));
	await platform.probe('proxy', id);
	commit = 'c'.repeat(40);
	await assert.rejects(platform.probe('proxy', id));
	commit = task.sourceCommit;
	version = '2.22.0';
	await assert.rejects(platform.probe('proxy', id));
});

test('platform preflight reads the complete current D1 schema and ignores internal update state', async () => {
	const db = new DatabaseSync(':memory:');
	try {
		const directory = new URL('../../../packages/core/migrations-d1/', import.meta.url);
		for (const name of (await readdir(directory)).filter((name) => name.endsWith('.sql')).sort())
			db.exec(await readFile(new URL(name, directory), 'utf8'));
		assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name='provider_api_keys'").get().n, 0);
		const platform = new CloudflarePlatform({}, {}, {}, '.');
		platform.query = async (sql) => db.prepare(sql).all();
		const before = await platform.configurationFingerprint();
		assert.match(before, /^[a-f0-9]{64}$/);
		db.prepare('INSERT INTO system_config(key,value) VALUES (?,?)').run('__OCTAFUSE_UPDATE_CONTROL_V2', '{}');
		assert.equal(await platform.configurationFingerprint(), before);
	} finally {
		db.close();
	}
});

test('directed synthetic probes cannot satisfy natural traffic gates; ordinary calls still count', () => {
	const config = {
		cohorts: { proxy: '/v1/embeddings', admin: '/api/admin/config' },
		slo: { maxNaturalP95Ms: 1000, maxErrorRate: 0.02 },
	};
	const window = new TailWindow(config, {}, '.');
	const event = (version, headers) => ({
		scriptVersion: { id: version }, wallTime: 1, outcome: 'ok',
		event: { request: { url: 'https://proxy.example.com/v1/embeddings', headers }, response: { status: 200 } },
	});
	for (let i = 0; i < 100; i++)
		window.accept('proxy', event('new', { [i % 2 ? 'Cloudflare-Workers-Version-Overrides' : 'cloudflare-workers-version-overrides']: 'proxy="new"' }));
	assert.equal(window.summary('proxy', 'old', 'new').samples, 0);
	for (const version of ['old', 'new'])
		for (let i = 0; i < 100; i++) window.accept('proxy', event(version, {}));
	assert.equal(window.summary('proxy', 'old', 'new').samples, 100);
	assert.equal(window.summary('proxy', 'old', 'new').comparisonHealthy, true);
	window.accept('proxy', event('new', undefined));
	assert.equal(window.invalid, true, 'Missing request headers cannot prove exclusion of directed probes');
});
