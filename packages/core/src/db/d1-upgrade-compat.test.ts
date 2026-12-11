import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { URL } from 'node:url';
import { createD1StorageContext } from '../storage/context';
import type { D1Database } from '@cloudflare/workers-types';
import { normalizeApiTimeString } from '../lib/time-format';

const directory = new URL('../../migrations-d1/', import.meta.url);
const migrations = readdirSync(directory).filter((file) => file.endsWith('.sql')).sort();
const sql = (name: string) => readFileSync(new URL(name, directory), 'utf8');

// D1 runs each migration file as a single transactional batch.
function applyMigration(db: DatabaseSync, name: string) {
	db.exec('BEGIN');
	try {
		db.exec(sql(name));
		db.exec('COMMIT');
	} catch (error) {
		db.exec('ROLLBACK');
		throw error;
	}
}

/** Execute real SQLite SQL through the D1 repository contract. */
function d1(sqlite: DatabaseSync): D1Database {
	return { prepare(query: string) {
		let binds: SQLInputValue[] = [];
		const prepared = {
			bind(...values: SQLInputValue[]) { binds = values; return prepared; },
			async all() { return { results: sqlite.prepare(query).all(...binds) }; },
			async first(column?: string) {
				const row = sqlite.prepare(query).get(...binds);
				return row ? column ? row[column] : row : null;
			},
			async run() { return { success: true, meta: sqlite.prepare(query).run(...binds) }; },
		};
		return prepared;
	} } as unknown as D1Database;
}

function fixture(through = '9999') {
	const sqlite = new DatabaseSync(':memory:');
	sqlite.exec('PRAGMA foreign_keys = ON');
	for (const name of migrations.filter((file) => file < '0039')) applyMigration(sqlite, name);
	sqlite.exec(`
		INSERT INTO users (id,email) VALUES ('old-user','old@example.test');
		INSERT INTO api_keys (id,key,user_id) VALUES ('old-key','old-business-secret','old-user');
		INSERT INTO admin_api_keys (id,name,secret_key,key_prefix,permissions_json)
		VALUES ('old-admin-key','existing','old-integration-secret','old','["routes.write"]');
		INSERT INTO admin_sessions (token_hash,username,created_at,expires_at)
		VALUES ('old-console','admin','2026-01-01 00:00:00','2035-01-01 00:00:00');
	`);
	const insert = sqlite.prepare(`INSERT INTO api_key_request_logs
		(id,user_id,api_key_id,user_email,model_id,provider_id,provider_name,created_at,status,total_tokens,charged_cost)
		VALUES (?, 'old-user','old-key','old@example.test','model-a','p1','Provider',?,'error',10,1)`);
	for (const [id, at] of [
		['previous', '2026-12-01 23:59:59'],
		['legacy', '2026-12-02 00:00:00'],
		['fraction', '2026-12-02 00:00:00.001'],
		['offset', '2026-12-02T08:00:00.125+08:00'],
		['iso', '2026-12-02T00:00:00.999Z'],
		['next', '2026-12-03 00:00:00'],
	]) insert.run(id, at);
	const existingTables = sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(({ name }) => String(name));
	const snapshot = () => Object.fromEntries(existingTables.map((table) => {
		// 0039 / 0040 / 0041 / 0042 / 0043 / 0044 append nullable columns; compare every original column and row.
		const columns = sqlite
			.prepare(`PRAGMA table_info(${table})`)
			.all()
			.map(({ name }) => String(name))
			.filter(
				(name) =>
					(table !== 'admin_sessions' || name !== 'admin_user_id') &&
					(table !== 'api_key_request_logs' || name !== 'provider_kind') &&
					(table !== 'api_keys' || name !== 'strategy_models')
			);
		return [table, sqlite.prepare(`SELECT ${columns.map((name) => `"${name}"`).join(',')} FROM "${table}" ORDER BY rowid`).all()];
	}));
	const before = snapshot();
	for (const name of migrations.filter((file) => file >= '0039' && file.slice(0, 4) <= through)) applyMigration(sqlite, name);
	return { sqlite, snapshot, before, repositories: createD1StorageContext(d1(sqlite)).repositories };
}

test('versioned D1 upgrade preserves every pre-existing table row and value, including sessions and mixed timestamps', () => {
	const f = fixture();
	try {
		assert.deepEqual(f.snapshot(), f.before);
		const roleColumns = f.sqlite.prepare('PRAGMA table_info(admin_roles)').all().map(row => row.name);
		assert.ok(!roleColumns.includes('role_key') && !roleColumns.includes('status') && !roleColumns.includes('can_manage_rbac'));
		assert.deepEqual(f.sqlite.prepare('SELECT id, is_builtin FROM admin_roles').all().map(row => [row.id, row.is_builtin]),
			[['administrator', 1]]);
		assert.deepEqual(f.sqlite.prepare('PRAGMA foreign_key_check').all(), []);
		assert.match(String(f.sqlite.prepare(`EXPLAIN QUERY PLAN SELECT * FROM api_key_request_logs
			WHERE strftime('%Y-%m-%dT%H:%M:%fZ', created_at) >= ? ORDER BY strftime('%Y-%m-%dT%H:%M:%fZ', created_at) DESC`).get('2026-12-02T00:00:00.000Z')?.detail), /idx_request_logs_utc_created_at/);
	} finally { f.sqlite.close(); }
});

test('0039 renames merged 2.21.0 integration-key permissions', () => {
	const sqlite = new DatabaseSync(':memory:');
	try {
		for (const name of migrations.filter((file) => file < '0039')) applyMigration(sqlite, name);
		sqlite.exec(`INSERT INTO admin_api_keys (id,name,secret_key,key_prefix,permissions_json) VALUES
			('portal','portal','portal-secret','portal','["oauth.consent","oauth.read","user_keys.write"]'),
			('ops','ops','ops-secret','ops','["config.secrets.read","mcp.secrets.read","maintenance.write","playground.execute"]')`);
		applyMigration(sqlite, '0039_admin_rbac.sql');
		assert.deepEqual(sqlite.prepare("SELECT id, permissions_json FROM admin_api_keys WHERE id IN ('ops', 'portal') ORDER BY id").all().map(row => [row.id, JSON.parse(String(row.permissions_json))]), [
			['ops', ['config.secrets.read', 'mcp.secrets.read', 'config.write', 'playground.execute']],
			['portal', ['mcp.write', 'mcp.read', 'user_keys.write']],
		]);
	} finally { sqlite.close(); }
});

test('RBAC audit filters combine action, target and result for both the rows and the total', async () => {
	const f = fixture();
	try {
		const insert = f.sqlite.prepare(`INSERT INTO admin_rbac_audit (id, actor_id, action, target_type, target_id, detail, result)
			VALUES (?, 'actor', ?, 'user', ?, '{}', ?)`);
		insert.run('a', 'assign_role', 'account', 'ok');
		insert.run('b', 'assign_role', 'account', 'ok');
		insert.run('c', 'update_user', 'account', 'ok');
		insert.run('d', 'assign_role', 'other', 'ok');
		insert.run('e', 'assign_role', 'account', 'forbidden');
		const filters = { action: 'assign_role', target_id: 'account', result: 'ok' as const, limit: 1 };
		const first = await f.repositories.adminRbac.audits({ ...filters, offset: 0 });
		const second = await f.repositories.adminRbac.audits({ ...filters, offset: 1 });
		assert.equal(first.total, 2);
		assert.equal(second.total, 2);
		assert.deepEqual([...first.items, ...second.items].map(item => item.id).sort(), ['a', 'b']);
	} finally { f.sqlite.close(); }
});

test('D1 lists, summaries, dashboard and analytics read mixed timestamps without updating stored rows', async () => {
	const f = fixture();
	try {
		const { requestLogs, analytics: adminAnalytics } = f.repositories;
		const range = { startDate: '2026-12-02T00:00:00.000Z', endDate: '2026-12-02T00:00:00.999Z' };
		const list = await requestLogs.getRequestLogs({ ...range, pageSize: 30 });
		assert.equal(list.total, 4);
		assert.deepEqual(list.logs.map(({ id }) => id), ['iso', 'offset', 'fraction', 'legacy']);
		assert.deepEqual(await requestLogs.getRequestLogs({ ...range, startDate: '2026-12-02T08:00:00+08:00', endDate: '2026-12-02T08:00:00.999+08:00' }), list);
		const summary = await requestLogs.getRequestLogSummary({ ...range, endDate: '2026-12-02T00:00:01.000Z', groupBy: ['model'], limit: 10 });
		assert.equal(summary[0].request_count, 4);
		const stats = await requestLogs.getRequestStatsByRange(range);
		assert.equal(stats.totalRequests, 4);
		assert.equal(await requestLogs.getDistinctActiveUsersCount(range), 1);
		const buckets = await requestLogs.queryRequestTimeseries({ ...range, granularity: 'hour', timeZone: 'UTC' });
		assert.equal(buckets.reduce((sum, row) => sum + row.requestCount, 0), 4);
		const userBuckets = await requestLogs.queryUserTokenTimeseries({ ...range, granularity: 'hour', userEmails: ['old@example.test'] });
		assert.equal(userBuckets.reduce((sum, row) => sum + row.totalTokens, 0), 40);
		const dashboard = await requestLogs.getDashboardOverview({ ...range, endDate: '2026-12-02T00:00:01.000Z', previousStart: '2026-12-01T00:00:00Z', previousEnd: range.startDate });
		assert.equal(dashboard.current.requests, 4); assert.equal(dashboard.previous.requests, 1);
		const analyticsRange = { start: range.startDate, end: range.endDate };
		for (const rows of [await adminAnalytics.queryModelAnalytics(analyticsRange), await adminAnalytics.queryProviderAnalytics(analyticsRange),
			await adminAnalytics.queryUserAnalytics(analyticsRange), await adminAnalytics.queryKeyAnalytics({ ...analyticsRange, userId: 'old-user' }),
			await adminAnalytics.queryProviderReliability(analyticsRange), await adminAnalytics.queryModelProviderReliability(analyticsRange)]) {
			assert.equal(rows.reduce((sum, row) => sum + Number(row.request_count), 0), 4);
		}
		const recent = await requestLogs.getRecentLogs(3);
		assert.deepEqual(recent.map(({ id }) => id), ['next', 'iso', 'offset']);
		assert.deepEqual((await requestLogs.getRequestLogsByKeyId('old-key', 1, 3)).logs.map(({ id }) => id), recent.map(({ id }) => id));
		assert.deepEqual((await requestLogs.getRecentErrors(3)).map(({ id }) => id), recent.map(({ id }) => id));
		assert.deepEqual(f.snapshot(), f.before);
	} finally { f.sqlite.close(); }
});

test('D1 accepts unexpired legacy/ISO sessions and ordinary expiry cleanup never removes a future legacy session', async () => {
	const f = fixture();
	try {
		f.sqlite.exec(`INSERT INTO admin_sessions (token_hash,username,created_at,expires_at) VALUES
			('future-legacy','admin','2026-01-01 00:00:00','2026-12-02 23:59:59'),
			('future-iso','admin','2026-01-01T00:00:00Z','2026-12-03T07:59:59+08:00'),
			('expired','admin','2026-01-01 00:00:00','2026-12-02 00:00:00');`);
		const now = normalizeApiTimeString('2026-12-02 12:00:00');
		const access = f.repositories.adminAccess;
		for (const id of ['old-console', 'future-legacy', 'future-iso']) assert.ok(await access.getValidSession(id, now));
		assert.equal(await access.getValidSession('expired', now), null);
		await access.deleteExpiredSessions(now);
		assert.deepEqual(f.sqlite.prepare('SELECT token_hash FROM admin_sessions ORDER BY token_hash').all().map(({ token_hash }) => token_hash), ['future-iso', 'future-legacy', 'old-console']);
	} finally { f.sqlite.close(); }
});
