/**
 * 供应商统计名称回退：目录名优先，否则用请求日志快照；空 provider_id 不计入。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { createD1AdminAnalyticsRepository } from './d1/admin-analytics.impl';
import type { D1DatabaseClient } from '../storage/database-client';

const START = '2026-09-01 00:00:00';
const END = '2026-09-02 00:00:00';
const AT = '2026-09-01 12:00:00';

function createAnalyticsDb(setup?: (sqlite: DatabaseSync) => void) {
	const sqlite = new DatabaseSync(':memory:');
	sqlite.exec(`
		CREATE TABLE providers (id TEXT PRIMARY KEY, name TEXT);
		CREATE TABLE api_key_request_logs (
			id TEXT PRIMARY KEY,
			provider_id TEXT,
			provider_name TEXT,
			provider_kind TEXT,
			provider_model_name TEXT,
			model_id TEXT,
            route_group TEXT DEFAULT 'default',
			created_at TEXT,
			charged_cost REAL DEFAULT 0,
			metered_cost REAL DEFAULT 0,
			standard_cost REAL DEFAULT 0,
			input_tokens INTEGER DEFAULT 0,
			output_tokens INTEGER DEFAULT 0,
			cache_read_tokens INTEGER DEFAULT 0,
			cache_write_tokens INTEGER DEFAULT 0,
			status TEXT,
			latency_ms INTEGER,
			upstream_response_ms INTEGER,
			stream_duration_ms INTEGER,
			upstream_failover_count INTEGER,
			upstream_attempt_count INTEGER,
			first_reasoning_token_ms INTEGER,
			first_token_ms INTEGER
		);
	`);
	sqlite.prepare('INSERT INTO providers (id, name) VALUES (?, ?)').run('live', 'Live Name');
	const insert = sqlite.prepare(
		`INSERT INTO api_key_request_logs (id, provider_id, provider_name, provider_kind, model_id, created_at, status, charged_cost)
		 VALUES (?, ?, ?, ?, ?, ?, 'success', 1)`
	);
	insert.run('live-log', 'live', 'Stale Snapshot', 'OpenAI', 'model-a', AT);
	insert.run('deleted-log', 'gone', 'Deleted Snapshot', 'DeepSeek', 'model-a', AT);
	insert.run('blank-name-log', 'gone-noname', '', null, 'model-a', AT);
	insert.run('tools-log', 'octafuse-tools', 'OctaFuse Tools', null, 'tool:web-search', AT);
	insert.run('empty-provider-log', '', '', null, 'model-a', AT);
	setup?.(sqlite);
	const raw = {
		prepare(sql: string) {
			return {
				bind(...values: unknown[]) {
					return {
						async all() {
							const rows = sqlite.prepare(sql).all(...(values as Array<string | number | null>));
							return { results: rows };
						},
					};
				},
			};
		},
	};
	return createD1AdminAnalyticsRepository({ raw } as unknown as D1DatabaseClient);
}

describe('provider analytics name fallback', () => {
	it('reads log provider name and kind snapshots without joining providers and drops empty provider ids', async () => {
		const analytics = createAnalyticsDb();
		const rows = await analytics.queryProviderAnalytics({ start: START, end: END });
		const byId = new Map(rows.map((row) => [row.provider_id, row]));

		assert.equal(byId.get('live')?.provider_name, 'Stale Snapshot');
		assert.equal(byId.get('live')?.provider_kind, 'OpenAI');
		assert.equal(byId.get('gone')?.provider_name, 'Deleted Snapshot');
		assert.equal(byId.get('gone')?.provider_kind, 'DeepSeek');
		assert.equal(byId.get('gone-noname')?.provider_name ?? '', '');
		assert.equal(byId.get('gone-noname')?.provider_kind ?? null, null);
		assert.equal(byId.get('octafuse-tools')?.provider_name, 'OctaFuse Tools');
		assert.equal(byId.has(''), false);
		assert.equal(rows.length, 4);
	});

	it('splits REST engines and MCP services while keeping one row per model provider account', async () => {
		const db = createAnalyticsDb(sqlite => {
			sqlite.exec('DELETE FROM api_key_request_logs');
			const insert = sqlite.prepare('INSERT INTO api_key_request_logs (provider_id, provider_model_name, model_id, created_at, charged_cost) VALUES (?, ?, ?, ?, 1)');
			for (const id of ['live', 'octafuse-tools', 'octafuse-mcp']) {
				for (const name of ['one', 'two', 'one']) insert.run(id, name, 'model-a', AT);
			}
		});
		const range = { start: START, end: END };
		for (const rows of [await db.queryProviderAnalytics(range), await db.queryProviderReliability(range), await db.queryModelProviderReliability(range)]) {
			assert.equal(rows.length, 5);
			assert.equal(rows.find(row => row.provider_id === 'live')?.request_count, 3);
			for (const id of ['octafuse-tools', 'octafuse-mcp']) {
				assert.equal(rows.find(row => row.provider_id === id && row.service_name === 'one')?.charged_cost, 2);
				assert.equal(rows.find(row => row.provider_id === id && row.service_name === 'two')?.request_count, 1);
			}
		}
		const detail = await db.queryModelAnalytics({ ...range, providerId: 'octafuse-mcp', serviceName: 'one' });
		assert.equal(detail[0].request_count, 2);
	});

	it('applies the same snapshot fields on reliability aggregates without joining providers', async () => {
		const analytics = createAnalyticsDb();
		const providers = await analytics.queryProviderReliability({ start: START, end: END });
		const models = await analytics.queryModelProviderReliability({ start: START, end: END });

		assert.equal(providers.find((row) => row.provider_id === 'gone')?.provider_name, 'Deleted Snapshot');
		assert.equal(providers.find((row) => row.provider_id === 'gone')?.provider_kind, 'DeepSeek');
		assert.equal(providers.find((row) => row.provider_id === 'live')?.provider_name, 'Stale Snapshot');
		assert.equal(providers.some((row) => row.provider_id === ''), false);
		assert.equal(models.find((row) => row.provider_id === 'gone')?.provider_name, 'Deleted Snapshot');
		assert.equal(models.find((row) => row.provider_id === 'gone')?.provider_kind, 'DeepSeek');
		assert.equal(models.some((row) => row.provider_id === ''), false);
	});
});


describe('analytics sampled quality metrics', () => {
  it('keeps legacy fields while bounding request failover share and excluding non-stream/error tokens', async () => {
    const analytics = createAnalyticsDb(sqlite => {
      sqlite.exec(`DELETE FROM api_key_request_logs;
        INSERT INTO api_key_request_logs
          (id, provider_id, model_id, created_at, status, output_tokens, stream_duration_ms, upstream_failover_count)
        VALUES
          ('stream', 'live', 'model-a', '${AT}', 'success', 100, 2000, 4),
          ('nonstream', 'live', 'model-a', '${AT}', 'success', 9000, NULL, 0),
          ('failed', 'live', 'model-a', '${AT}', 'error', 800, 1000, 0);`);
    });
    for (const rows of [
      await analytics.queryModelAnalytics({ start: START, end: END }),
      await analytics.queryProviderAnalytics({ start: START, end: END }),
    ]) {
      const row = rows[0];
      assert.equal(row.request_count, 3);
      assert.equal(row.output_tokens, 9900);
      assert.equal(row.tokens_per_second, 3300); // legacy contract
      assert.equal(row.stream_tokens_per_second, 50);
      assert.equal(row.stream_sample_count, 1);
      assert.equal(row.failover_request_count, 1);
      assert.equal(row.failover_request_rate, 100 / 3);
      assert.equal(row.failover_rate, 400 / 3); // legacy event rate retained
    }
    for (const rows of [
      await analytics.queryProviderReliability({ start: START, end: END }),
      await analytics.queryModelProviderReliability({ start: START, end: END }),
    ]) {
      assert.equal(rows[0].failover_request_count, 1);
      assert.equal(rows[0].failover_request_rate, 100 / 3);
    }
  });

  it('returns null speed without positive measured successful stream durations', async () => {
    const analytics = createAnalyticsDb();
    const rows = await analytics.queryProviderAnalytics({ start: START, end: END });
    assert.ok(rows.every(r => r.stream_tokens_per_second === null && r.stream_sample_count === 0));
    assert.ok(rows.every(r => r.failover_request_rate === 0));
    assert.deepEqual(await analytics.queryModelAnalytics({ start: END, end: END }), []);
  });

  it('averages first-token timings on reliability rows and ignores requests without a sample', async () => {
    const analytics = createAnalyticsDb(sqlite => {
      sqlite.exec(`DELETE FROM api_key_request_logs;
        INSERT INTO api_key_request_logs
          (id, provider_id, model_id, created_at, status, first_reasoning_token_ms, first_token_ms)
        VALUES
          ('reasoned', 'live', 'model-a', '${AT}', 'success', 100, 400),
          ('content', 'live', 'model-a', '${AT}', 'success', NULL, 200),
          ('none', 'live', 'model-a', '${AT}', 'error', NULL, NULL);`);
    });
    const near = (actual: unknown, expected: number) => {
      assert.equal(typeof actual, 'number');
      assert.ok(Math.abs(Number(actual) - expected) < 1e-6, `${actual} ~= ${expected}`);
    };
    for (const rows of [
      await analytics.queryProviderReliability({ start: START, end: END }),
      await analytics.queryModelProviderReliability({ start: START, end: END }),
    ]) {
      const row = rows[0];
      near(row.avg_first_reasoning_token_ms, 100);
      near(row.avg_first_token_ms, 300);
      near(row.avg_effective_ttft_ms, 150);
      near(row.avg_reasoning_phase_ms, 300);
      near(row.reasoning_ttft_rate, 100 / 3);
      near(row.content_ttft_rate, 200 / 3);
    }
  });
});
