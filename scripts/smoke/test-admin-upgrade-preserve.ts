/** Verify pending SQL migrations against a fresh isolated copy; never modify the supplied database.
 * DATABASE_URL must point to a loopback rbac_retest* database on a dedicated test instance.
 * npx tsx scripts/smoke/test-admin-upgrade-preserve.ts postgres|mysql
 */
import assert from 'node:assert/strict';
import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import postgres from 'postgres';
import mysql from 'mysql2/promise';
import type { RowDataPacket } from 'mysql2/promise';

const driver = process.argv[2];
if (driver !== 'postgres' && driver !== 'mysql') throw new Error('Specify postgres or mysql');
const target = new URL(process.env.DATABASE_URL ?? '');
if (!['localhost', '127.0.0.1'].includes(target.hostname) || !/^\/rbac_retest[a-z0-9_]*$/.test(target.pathname)) {
	throw new Error('Only an explicitly configured loopback rbac_retest* test instance is allowed');
}
const database = 'rbac_retest_preserve_' + crypto.randomUUID().replaceAll('-', '');
const directory = path.join('packages/core/migrations-' + driver);
const files = (await readdir(directory)).filter((file) => file.endsWith('.sql')).sort();
const output = path.join(tmpdir(), 'octafuse-rbac-upgrade-preserve');
await mkdir(output, { recursive: true });
let query: (sql: string, binds?: (string | number | null)[]) => Promise<Record<string, unknown>[]>;
let close: () => Promise<void>;
if (driver === 'postgres') {
	const admin = postgres(target.href, { max: 1 });
	try { await admin.unsafe('CREATE DATABASE ' + database); } finally { await admin.end(); }
	target.pathname = '/' + database;
	const db = postgres(target.href, { max: 1 });
	query = async (text, binds = []) => { let index = 0; return [...await db.unsafe(text.replace(/\?/g, () => '$' + ++index), binds)]; };
	close = () => db.end();
} else {
	const db = await mysql.createConnection({ uri: target.href, multipleStatements: true, dateStrings: true });
	await db.query('CREATE DATABASE ' + database + ' CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
	await db.query('USE ' + database);
	query = async (text, binds = []) => { const [rows] = await db.query<RowDataPacket[]>(text, binds); return Array.isArray(rows) ? rows : []; };
	close = () => db.end();
}
try {
	for (const file of files.filter((file) => file < '0039')) await query(await readFile(path.join(directory, file), 'utf8'));
	await query("INSERT INTO users (id,email) VALUES ('old-user','old@example.test')");
	await query('INSERT INTO api_keys (id,`key`,user_id) VALUES (?,?,?)'.replaceAll('`key`', driver === 'postgres' ? '"key"' : '`key`'), ['old-key', 'fixture-business', 'old-user']);
	await query("INSERT INTO admin_sessions (token_hash,username,expires_at) VALUES (?, 'old-console', '2035-01-01 00:00:00')", ['a'.repeat(64)]);
	await query("INSERT INTO admin_api_keys (id,name,secret_key,key_prefix,permissions_json) VALUES ('old-integration','old-integration',?,'fixture','[\"routes.write\"]')", ['fixture-integration']);
	await query("INSERT INTO api_key_request_logs (id,model_id,status,created_at) VALUES ('old-log','old-model','success','2026-01-01 00:00:00')");
	const tableRows = driver === 'postgres'
		? await query("SELECT table_name AS name FROM information_schema.tables WHERE table_schema='octafuse_gateway' AND table_type='BASE TABLE' ORDER BY table_name")
		: await query('SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE() ORDER BY table_name');
	const tables = tableRows.map(({ name }) => String(name));
	const quote = (name: string) => driver === 'postgres' ? `"${name}"` : '`' + name + '`';
	const columns = new Map<string, string[]>();
	for (const table of tables) {
		const rows = await query('SELECT column_name AS name FROM information_schema.columns WHERE table_schema = ' +
			(driver === 'postgres' ? "'octafuse_gateway'" : 'DATABASE()') + ' AND table_name = ? ORDER BY ordinal_position', [table]);
		columns.set(table, rows.map(({ name }) => String(name)));
	}
	const snapshot = async () => Object.fromEntries(await Promise.all(tables.map(async (table) => {
		const rows = await query(`SELECT ${columns.get(table)!.map(quote).join(',')} FROM ${quote(table)}`);
		return [table, rows.map((row) => JSON.stringify(row)).sort()];
	})));
	const before = await snapshot();
	await query(await readFile(path.join(directory, '0039_admin_rbac.sql'), 'utf8'));
	assert.deepEqual(await snapshot(), before, '0039 must preserve all original columns and records');
	assert.equal((await query("SELECT admin_user_id FROM admin_sessions WHERE token_hash = ?", ['a'.repeat(64)]))[0].admin_user_id, null);
	await query("INSERT INTO admin_users (id,username,password_hash,role_id) VALUES ('old-employee','old-employee','fixture','default')");
	await query("INSERT INTO admin_sessions (token_hash,username,admin_user_id,expires_at) VALUES (?, 'old-employee', 'old-employee', '2035-01-01 00:00:00')", ['b'.repeat(64)]);
	await query("INSERT INTO admin_rbac_audit (id,actor_id,action,target_type,target_id,detail,result) VALUES ('old-audit','console:test','test','user','old-employee','{}','ok')");
	const sessionsBefore = await query('SELECT * FROM admin_sessions ORDER BY token_hash');
	const employeeBefore = await query('SELECT * FROM admin_users ORDER BY id');
	const auditsBefore = await query('SELECT * FROM admin_rbac_audit ORDER BY id');
	const after0039 = await snapshot();
	for (const file of files.filter((file) => file >= '0040')) await query(await readFile(path.join(directory, file), 'utf8'));
	assert.deepEqual(await snapshot(), after0039);
	assert.deepEqual(await query('SELECT * FROM admin_sessions ORDER BY token_hash'), sessionsBefore);
	assert.deepEqual(await query('SELECT * FROM admin_users ORDER BY id'), employeeBefore);
	assert.deepEqual(await query('SELECT * FROM admin_rbac_audit ORDER BY id'), auditsBefore);
	await query(await readFile(path.join(directory, '0040_revoke_admin_employee_sessions.sql'), 'utf8'));
	assert.deepEqual(await query('SELECT * FROM admin_sessions ORDER BY token_hash'), sessionsBefore);
	await writeFile(path.join(output, driver + '.json'), JSON.stringify({ driver, database, result: 'pass', originalTables: tables,
		checks: ['0039 original row/column snapshots unchanged', '0040 preserves employee and console sessions, employee data, audits and integration grants', 'repeating reserved version preserves sessions'], sessions: sessionsBefore.length }, null, 2));
	console.log(driver, 'PASS: original data preserved across versioned upgrade:', database);
} finally { await close(); }
