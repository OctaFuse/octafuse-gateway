import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { Hono } from 'hono';
import { createD1StorageContext, grantWalletCreditWithAuditTx } from '@octafuse/core';
import { applyMigration, d1, migrations } from '../../../core/test-support/sqlite-d1';
import type { Env } from '../app';
import { meRoutes } from '../routes/v1/me';
import { webSearchRoutes } from '../routes/v1/tools/web-search';

function fixture(t: TestContext) {
	const db = new DatabaseSync(':memory:');
	t.after(() => db.close());
	db.exec('PRAGMA foreign_keys = ON');
	for (const name of migrations) applyMigration(db, name);
	db.exec(`
		INSERT INTO users (id, email, budget_max) VALUES ('a', 'a@example.test', 0.005), ('b', 'b@example.test', 0);
		INSERT INTO api_keys (id, key, user_id) VALUES ('k1','sk-one','a'), ('k2','sk-two','a');
		INSERT OR REPLACE INTO system_config (key,value) VALUES
			('WEB_SEARCH_ACTIVE','bocha'),
			('WEB_SEARCH_CATALOG','{"bocha":{"apiKey":"test","pricing":{"v":2,"standard":0.01,"chargedFactor":1.2,"meteredFactor":0.8}}}');
	`);
	const { repositories } = createD1StorageContext(d1(db));
	const app = new Hono<Env>();
	app.use('*', async (c, next) => {
		c.set('repositories', repositories);
		await next();
	});
	app.route('/v1/me', meRoutes);
	app.route('/v1/tools/web-search', webSearchRoutes);
	const headers = (key: string) => ({ Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' });
	const search = (key: string) => app.request('/v1/tools/web-search', {
		method: 'POST', headers: headers(key), body: JSON.stringify({ query: 'test' }),
	});
	const balance = async (key: string) => {
		const res = await app.request('/v1/me', { headers: headers(key) });
		assert.equal(res.status, 200);
		return await res.json() as Record<string, number | null>;
	};
	const credit = (userId: string, amount: number, externalRef: string) =>
		grantWalletCreditWithAuditTx(repositories, { userId, amount, externalRef, kind: amount < 0 ? 'refund' : 'topup' });
	return { db, search, balance, credit };
}

test('wallet credit is idempotent per user and a refund needs its own reference', async t => {
	const { db, credit } = fixture(t);
	assert.equal((await credit('a', 2, 'order')).status, 'applied');
	assert.equal((await credit('a', 2, 'order')).status, 'duplicate');
	assert.equal((await credit('b', 2, 'order')).status, 'applied');
	assert.equal((await credit('a', -0.25, 'refund')).walletBalance, 1.75);
	assert.equal((await credit('a', -0.25, 'refund')).status, 'duplicate');
	assert.deepEqual(db.prepare('SELECT wallet_granted FROM users ORDER BY id').all().map(r => r.wallet_granted), [1.75, 2]);
	assert.equal(db.prepare("SELECT COUNT(*) n FROM user_audit_logs WHERE event_type='wallet_credit'").get()?.n, 3);
});

test('two keys share the same balance and an exact-price call spends period funds first', async t => {
	const { db, credit, search, balance } = fixture(t);
	const upstream = t.mock.method(globalThis, 'fetch', async () =>
		Response.json({ code: 200, data: { webPages: { value: [] } } }));
	await credit('a', 0.006999, 'first');
	assert.equal((await search('sk-one')).status, 403);
	assert.equal(upstream.mock.callCount(), 0);
	await credit('a', 0.000001, 'last');
	assert.equal((await balance('sk-two')).total_remaining, 0.012);
	assert.equal((await search('sk-one')).status, 200);
	const after = await balance('sk-two');
	assert.equal(after.budget_spent, 0.005);
	assert.equal(after.wallet_spent, 0.007);
	assert.equal(after.total_remaining, 0);
	assert.equal((await search('sk-two')).status, 403);
	assert.equal(upstream.mock.callCount(), 1);
	const rows = db.prepare('SELECT id, api_key_id, charged_cost, charged_wallet_cost FROM api_key_request_logs').all();
	assert.equal(rows.length, 1);
	assert.equal(rows[0].api_key_id, 'k1');
	assert.equal(rows[0].charged_cost, 0.012);
	assert.equal(rows[0].charged_wallet_cost, 0.007);
	const audits = db.prepare(`
		SELECT request_log_id, api_key_id, reason_code FROM user_audit_logs WHERE event_type = 'usage_charge'
	`).all();
	assert.equal(audits.length, 1);
	assert.equal(audits[0].request_log_id, rows[0].id);
	assert.equal(audits[0].api_key_id, 'k1');
	assert.equal(audits[0].reason_code, 'tool_usage_charged_cost');
});

test('a lazy period reset restores the base and leaves previous wallet charges intact', async t => {
	const { db, credit, balance } = fixture(t);
	await credit('a', 1, 'topup');
	db.exec(`UPDATE users SET budget_period='monthly', budget_base=2, budget_spent=0.005,
		budget_reset_at='2020-01-01T00:00:00.000Z', wallet_spent=0.25 WHERE id='a'`);
	const after = await balance('sk-one');
	assert.equal(after.budget_max, 2);
	assert.equal(after.budget_spent, 0);
	assert.equal(after.wallet_spent, 0.25);
	assert.equal(after.wallet_balance, 0.75);
	assert.equal((await balance('sk-two')).total_remaining, 2.75);
	assert.equal(db.prepare("SELECT COUNT(*) n FROM user_audit_logs WHERE event_type='period_reset'").get()?.n, 1);
});

test('a failed credit rolls back its audit so the same reference can be retried', async t => {
	const { db, credit } = fixture(t);
	db.exec(`CREATE TRIGGER reject_credit BEFORE UPDATE OF wallet_granted ON users
		BEGIN SELECT RAISE(ABORT, 'simulated credit failure'); END`);
	await assert.rejects(credit('a', 1, 'retry'), /simulated credit failure/);
	assert.equal(db.prepare("SELECT COUNT(*) n FROM user_audit_logs WHERE dedup_key='retry'").get()?.n, 0);
	db.exec('DROP TRIGGER reject_credit');
	const result = await credit('a', 1, 'retry');
	assert.equal(result.status, 'applied');
	assert.equal(result.walletBalance, 1);
});
