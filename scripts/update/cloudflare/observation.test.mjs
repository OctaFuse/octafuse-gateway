import test from 'node:test';
import assert from 'node:assert/strict';
import { JsonObjects, TailWindow, comparison } from './observation.mjs';
import { validateMigrationReport, hash } from './protocol.mjs';
import { processEnvironment } from './process.mjs';

test('Wrangler pretty JSON is framed across arbitrary chunks, including escaped braces; noisy output is not accepted as healthy', () => {
	const values = [],
		parser = new JsonObjects((v) => values.push(v));
	const stream =
		JSON.stringify({ logs: [{ message: 'escaped \\" } {' }], wallTime: 10 }, null, 2) +
		'\n' +
		JSON.stringify({ outcome: 'ok' });
	for (let i = 0; i < stream.length; i += 3) parser.push(stream.slice(i, i + 3));
	assert.equal(values.length, 2);
	assert.equal(values[0].wallTime, 10);
	assert.throws(() => new JsonObjects(() => {}).push('sampled events'));
	assert.throws(() => new JsonObjects(() => {}).push('{' + ' '.repeat(2000001)));
});

test('unknown timing, version attribution and sampling poison collection; unrelated cohorts cannot satisfy latency samples', () => {
	const cfg = {
		cohorts: { proxy: '/v1/embeddings', admin: '/api/admin/updates/status' },
		slo: { maxNaturalP95Ms: 1000, maxErrorRate: 0.02 },
	};
	const window = new TailWindow(cfg, {}, 'unused');
	const event = {
		scriptVersion: { id: 'old' },
		wallTime: 100,
		outcome: 'ok',
		event: { request: { url: 'https://example.com/v1/embeddings', headers: {} }, response: { status: 200 } },
	};
	for (let i = 0; i < 100; i++) {
		window.accept('proxy', event);
		window.accept('proxy', { ...event, scriptVersion: { id: 'new' } });
	}
	window.accept('admin', {
		...event,
		event: { request: { url: 'https://admin.example.com/api/admin/updates/status' } },
	});
	assert.equal(window.summary('proxy', 'old', 'new').comparisonHealthy, true);
	window.accept('proxy', { ...event, wallTime: undefined });
	assert.equal(window.summary('proxy', 'old', 'new').collectionHealthy, false);
	const other = new TailWindow(cfg, {}, 'unused');
	other.accept('proxy', {
		...event,
		event: { request: { url: 'https://example.com/internal/update-health' } },
	});
	assert.equal(other.samples.size, 0);
});

test('missing or malformed HTTP outcomes cannot certify natural traffic as healthy', () => {
	const cfg = {
		cohorts: { proxy: '/v1/embeddings', admin: '/api/admin/updates/status' },
		slo: { maxNaturalP95Ms: 1000, maxErrorRate: 0.02 },
	};
	for (const status of [undefined, null, '', '200', NaN, 0, 99, 200.5, 600]) {
		const window = new TailWindow(cfg, {}, 'unused');
		for (const kind of ['proxy', 'admin']) {
			for (let i = 0; i < 100; i++) window.accept(kind, {
				scriptVersion: { id: 'new' }, wallTime: 10, outcome: 'ok',
				event: { request: { url: 'https://example.com' + cfg.cohorts[kind], headers: {} }, response: { status } },
			});
		}
		assert.equal(window.summary('proxy', 'old', 'new').collectionHealthy, false, String(status));
		assert.equal(window.summary('proxy', 'old', 'new').samples, 0, String(status));
	}
	const valid = new TailWindow(cfg, {}, 'unused');
	for (const status of [200, 400, 429, 500, 599]) valid.accept('proxy', {
		scriptVersion: { id: 'new' }, wallTime: 10, outcome: 'ok',
		event: { request: { url: 'https://example.com/v1/embeddings', headers: {} }, response: { status } },
	});
	assert.equal(valid.samples.get('proxy:new').length, 5);
	assert.equal(valid.samples.get('proxy:new').filter((row) => row.error).length, 2);
});

test('sample counts cannot hide relative latency or error regressions', () => {
	const old = { count: 100, errors: 0, p95: 100 };
	assert.equal(comparison(old, { count: 100, errors: 3, p95: 100 }), false);
	assert.equal(comparison(old, { count: 100, errors: 0, p95: 700 }), false);
	assert.equal(comparison(old, { count: 99, errors: 0, p95: 100 }), false);
});

test('migration validation rejects absent, NaN, stale and unverified budgets', () => {
	const plan = { files: [{ name: '0002_x.sql', sha256: 'a' }], pendingFiles: ['0002_x.sql'] };
	const now = Date.now();
	const report = {
		migrationSetHash: hash(JSON.stringify(plan.files)),
		validatedAt: new Date(now - 1000).toISOString(),
		expiresAt: new Date(now + 10000).toISOString(),
		maxBlockingMs: 50,
		p95IncreaseMs: 20,
		p99IncreaseMs: 100,
		maxBytes: 10000,
		maxWriteQps: 100,
		businessErrors: 0,
		sqlHistoryAtomic: true,
		controlPlaneCompatible: true,
		concurrentAccounting: true,
	};
	const context = { scale: 100, load: 1, remoteVerified: true, now };
	const validate = (r) =>
		validateMigrationReport(r, { validationReportHash: hash(JSON.stringify(r)) }, plan, context);
	validate(report);
	for (const r of [
		{ ...report, maxBlockingMs: undefined },
		{ ...report, maxBlockingMs: NaN },
		{ ...report, expiresAt: 'invalid' },
		{ ...report, p99IncreaseMs: 251 },
		{ ...report, maxBytes: 99 },
		{ ...report, controlPlaneCompatible: 'true' },
	])
		assert.throws(() => validate(r));
	assert.throws(() =>
		validateMigrationReport(report, { validationReportHash: hash(JSON.stringify(report)) }, plan, {
			...context,
			remoteVerified: false,
		})
	);
});

test('build environment never inherits controller, platform or GitHub credentials', () => {
	const before = process.env.CLOUDFLARE_API_TOKEN;
	process.env.CLOUDFLARE_API_TOKEN = 'fixture';
	try {
		const env = processEnvironment();
		assert.equal(env.CLOUDFLARE_API_TOKEN, undefined);
		assert.equal(env.GITHUB_TOKEN, undefined);
		assert.equal(env.OCTAFUSE_UPDATE_CONTROL_SECRET, undefined);
	} finally {
		if (before === undefined) delete process.env.CLOUDFLARE_API_TOKEN;
		else process.env.CLOUDFLARE_API_TOKEN = before;
	}
});
