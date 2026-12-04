/**
 * Issue 313 document-driven regression against isolated Postgres/MySQL or local workerd D1.
 * npx tsx --tsconfig packages/admin/tsconfig.json scripts/smoke/test-admin-rbac-document.ts postgres|mysql|d1
 * SQL runs require an explicit DATABASE_URL pointing to a loopback database named rbac_retest*.
 */
import assert from 'node:assert/strict';
import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { Hono } from 'hono';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { createD1StorageContext, createMySqlStorageContext, createPostgresStorageContext, type StorageContext } from '../../packages/core/src/storage/context';
import { createAdminApp } from '../../packages/admin/lib/admin-app';
import { resolveAdminStorageContext } from '../../packages/admin/lib/storage-context';
import { authenticateAdminRequest, authenticateAdminSession, generateSessionToken, hashSessionToken, type AdminIdentity } from '../../packages/admin/lib/auth';
import { verifyEmployeePassword } from '../../packages/admin/lib/admin-credentials';
import { employeePrincipal, adminRbacPresets, invalidateAdminPermissions, resolveEmployeePermissions } from '../../packages/admin/lib/admin-rbac';
import type { AdminEnv } from '../../packages/admin/lib/admin-env';
import type { AdminEmployee, AdminRole, AdminRbacAudit, AdminRbacRepository } from '../../packages/core/src/db/admin-rbac.repository';

const driver = process.argv[2];
if (!['postgres', 'mysql', 'd1'].includes(driver)) throw new Error('Specify postgres, mysql or d1');
const output = path.join(tmpdir(), 'octafuse-rbac-doc-retest');
await mkdir(output, { recursive: true });
let mf: Miniflare | undefined;
let storage: StorageContext;
const migrationChecks: string[] = [];
function sqlStatements(sql: string): string[] {
	const statements: string[] = [];
	let current = '', quote = '', lineComment = false, blockComment = false;
	for (let index = 0; index < sql.length; index++) {
		const char = sql[index], next = sql[index + 1];
		if (lineComment) { if (char === '\n') { lineComment = false; current += '\n'; } continue; }
		if (blockComment) { if (char === '*' && next === '/') { blockComment = false; index++; } continue; }
		if (quote) {
			current += char;
			if (char === quote) { if (next === quote) { current += next; index++; } else quote = ''; }
			continue;
		}
		if (char === '-' && next === '-') { lineComment = true; index++; continue; }
		if (char === '/' && next === '*') { blockComment = true; index++; continue; }
		if (char === "'" || char === '"' || char === '`') quote = char;
		if (char === ';') { if (current.trim()) statements.push(current.trim()); current = ''; }
		else current += char;
	}
	if (current.trim()) statements.push(current.trim());
	return statements;
}
if (driver === 'd1') {
	mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default { fetch() { return new Response("test"); } }',
		compatibilityDate: '2025-11-25', d1Databases: { DB: 'rbac-document-test' } }));
	const db = await mf.getD1Database('DB');
	for (const file of (await readdir('packages/core/migrations-d1')).filter((name) => name.endsWith('.sql')).sort()) {
		if (file.startsWith('0039')) await db.batch([
			db.prepare("INSERT INTO admin_sessions (token_hash, username, expires_at) VALUES (?, 'old-console', '2035-01-01T00:00:00.000Z')").bind('a'.repeat(64)),
			db.prepare("INSERT INTO admin_api_keys (id, name, secret_key, key_prefix, permissions_json) VALUES ('migration-key','migration-key',?,'sk-admin-ccc','[\"providers.read\"]')").bind('sk-admin-' + 'c'.repeat(64)),
		]);
		if (file.startsWith('0040')) await db.batch([
			db.prepare("INSERT INTO admin_users (id, username, password_hash, role_id) VALUES ('migration-user','migration-user','fixture','default')"),
			db.prepare("INSERT INTO admin_sessions (token_hash, username, admin_user_id, expires_at) VALUES (?, 'migration-user', 'migration-user', '2035-01-01T00:00:00.000Z')").bind('b'.repeat(64)),
			db.prepare("INSERT INTO admin_sessions (token_hash, username, expires_at) VALUES (?, 'retest', '2035-01-01T00:00:00.000Z')").bind('d'.repeat(64)),
			db.prepare("INSERT INTO admin_rbac_audit (id,actor_id,action,target_type,target_id,detail,result) VALUES ('migration-audit','console:retest','test','user','migration-user','{}','ok')"),
		]);
		if (file.startsWith('0041')) await db.batch([
			db.prepare("INSERT INTO api_key_request_logs (id, model_id, status, created_at) VALUES ('utc_previous', 'migration_fixture', 'success', '2026-12-01 23:59:59')"),
			db.prepare("INSERT INTO api_key_request_logs (id, model_id, status, created_at) VALUES ('utc_midnight', 'migration_fixture', 'success', '2026-12-02 00:00:00')"),
			db.prepare("INSERT INTO api_key_request_logs (id, model_id, status, created_at) VALUES ('utc_offset', 'migration_fixture', 'success', '2026-12-02T08:00:00.125+08:00')"),
			db.prepare("INSERT INTO api_key_request_logs (id, model_id, status, created_at) VALUES ('utc_new', 'migration_fixture', 'success', '2026-12-02T00:00:00.999Z')"),
		]);
		const sql = await readFile(path.join('packages/core/migrations-d1', file), 'utf8');
		await db.batch(sqlStatements(sql).map((statement) => db.prepare(statement)));
		if (file.startsWith('0039')) {
			assert.equal(await db.prepare('SELECT COUNT(*) AS n FROM admin_sessions').first('n'), 1);
			assert.equal(await db.prepare('SELECT admin_user_id FROM admin_sessions WHERE token_hash = ?').bind('a'.repeat(64)).first('admin_user_id'), null);
			assert.equal(await db.prepare("SELECT permissions_json FROM admin_api_keys WHERE id = 'migration-key'").first('permissions_json'), '["providers.read"]');
			migrationChecks.push('0039 preserves old sessions and integration grants');
		}
		if (file.startsWith('0040')) {
			assert.equal(await db.prepare('SELECT COUNT(*) AS n FROM admin_sessions WHERE admin_user_id IS NOT NULL').first('n'), 1);
			assert.equal(await db.prepare('SELECT COUNT(*) AS n FROM admin_sessions WHERE admin_user_id IS NULL').first('n'), 2);
			assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM admin_rbac_audit WHERE id = 'migration-audit'").first('n'), 1);
			migrationChecks.push('0040 preserves every existing session');
		}
	}
	storage = createD1StorageContext(db as unknown as Parameters<typeof createD1StorageContext>[0]);
	const existing = await db.prepare('SELECT * FROM admin_users ORDER BY id').all();
	await resolveAdminStorageContext({ DB: db as unknown as Parameters<typeof createD1StorageContext>[0] });
	assert.deepEqual((await db.prepare('SELECT * FROM admin_users ORDER BY id').all()).results, existing.results);
} else {
	const url = new URL(process.env.DATABASE_URL ?? '');
	if (!['127.0.0.1', 'localhost'].includes(url.hostname) || !/^\/rbac_retest[a-z0-9_]*$/.test(url.pathname)) {
		throw new Error('Only explicitly configured isolated loopback rbac_retest* databases are allowed');
	}
	storage = driver === 'postgres' ? await createPostgresStorageContext(url.href) : await createMySqlStorageContext(url.href);
}
const repos = storage.repositories;
const rbac = repos.adminRbac;
const tag = 'doc_' + crypto.randomUUID().replaceAll('-', '').slice(0, 10);
const password = 'Local-only-fixture-313';
const results: Array<{ ids: string; scenario: string; result: 'pass' | 'fail'; detail?: string }> = [];
const presets = JSON.stringify([{ id: tag + '_trusted', name: 'Trusted regression role', permissions:
	['dashboard.read', 'rbac.roles.read', 'rbac.roles.write', 'rbac.staff.read', 'rbac.staff.write', 'rbac.assign'] },
	{ id: tag + '_noassign', name: 'Manager without assignment', can_manage_rbac: true,
		permissions: ['dashboard.read', 'rbac.roles.read', 'rbac.roles.write', 'rbac.staff.read'] }]);
const consoleIdentity: Extract<AdminIdentity, { type: 'console' }> = { type: 'console', id: 'console:retest', username: 'retest' };
const app = createAdminApp();
const clients = new Hono<AdminEnv>();
clients.use('*', async (c) => {
	const identity = await authenticateAdminRequest(c.req.raw, repos, 'retest');
	return app.fetch(c.req.raw, { STORAGE_CONTEXT: storage, ADMIN_IDENTITY: identity ?? undefined,
		ADMIN_USERNAME: 'retest', ADMIN_RBAC_PRESETS_JSON: presets });
});
type Reply<T> = { success?: boolean; data?: T; total?: number; message?: string; code?: string; page?: number };
type Options = { method?: string; body?: object; cookie?: string | null; bearer?: string; origin?: string };
let consoleCookie: string;
async function session(employee?: AdminEmployee): Promise<string> {
	const token = generateSessionToken();
	const row = { tokenHash: await hashSessionToken(token), username: employee?.username ?? consoleIdentity.username,
		createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString() };
	if (employee) await rbac.mutate(async (tx) => { tx.insertSession({ ...row, employeeId: employee.id }); });
	else await repos.adminAccess.insertSession({ ...row, adminUserId: null });
	return 'admin_session=' + token;
}
async function request<T = unknown>(route: string, status = 200, options: Options = {}): Promise<Reply<T>> {
	const headers = new Headers({ 'Content-Type': 'application/json', Origin: options.origin ?? 'https://rbac.local' });
	if (options.bearer) headers.set('Authorization', 'Bearer ' + options.bearer);
	else if (options.cookie !== null) headers.set('Cookie', options.cookie ?? consoleCookie);
	const response = await clients.request('https://rbac.local/admin' + route, {
		method: options.method ?? 'GET', headers, ...(options.body ? { body: JSON.stringify(options.body) } : {}),
	});
	const reply = await response.json() as Reply<T>;
	assert.equal(response.status, status, `${options.method ?? 'GET'} ${route}: ${response.status}, code=${reply.code}, message=${reply.message}`);
	return reply;
}
async function check(ids: string, scenario: string, run: () => Promise<void>) {
	try { await run(); results.push({ ids, scenario, result: 'pass' }); console.log('PASS', ids, scenario); }
	catch (error) { const detail = error instanceof Error ? error.message : String(error);
		results.push({ ids, scenario, result: 'fail', detail }); console.error('FAIL', ids, scenario, detail); }
}
let readerRoleId: string;
async function createEmployee(suffix: string, roleId = readerRoleId) {
	return (await request<AdminEmployee>('/rbac/users', 201, { method: 'POST', body: { username: tag + '_' + suffix, password, roleId } })).data!;
}
async function seedLegacyPresetFixture(repositories: StorageContext['repositories'], raw: string | undefined) {
	const presets = adminRbacPresets(raw);
	for (const preset of presets) {
		await repositories.adminRbac.mutate(async (tx) => {
			const existing = (await tx.roles()).find((role) => role.id === preset.id);
			if (existing) {
				if (!existing.is_builtin) throw new Error('Trusted preset conflicts with a custom role');
				return;
			}
			const id = preset.id;
			tx.createRole(id, preset.name.trim(), true, preset.can_manage_rbac ?? false);
			tx.replacePermissions(id, [...new Set(preset.permissions)], 'system');
		});
	}
}

async function createRole(suffix: string, permissions: string[] = ['dashboard.read']) {
	return (await request<AdminRole>('/rbac/roles', 201, { method: 'POST', body: { name: suffix, permissions } })).data!;
}
async function assign(employee: AdminEmployee, roleId: string) {
	const current = (await rbac.employeeById(employee.id))!.employee;
	await request('/rbac/users/' + employee.id + '/role', 200, { method: 'PUT', body: { expectedVersion: current.version, roleId } });
}
async function limitedClient(suffix: string, permissions: string[]) {
	const role = await createRole(suffix, permissions);
	const user = await createEmployee(suffix);
	await assign(user, role.id);
	return { role, user, cookie: await session((await rbac.employeeById(user.id))!.employee) };
}
async function audits(target: string) { return rbac.audits({ target_id: target, limit: 100, offset: 0 }); }
const event = (id: string): AdminRbacAudit => ({ id, action: 'regression_fault', actor_id: consoleIdentity.id,
	target_type: 'role', target_id: tag, detail: '{}', result: 'ok' });
type Tx = Parameters<Parameters<AdminRbacRepository['mutate']>[0]>[0];

try {
	consoleCookie = await session();
	await seedLegacyPresetFixture(repos, presets);
	readerRoleId = (await createRole('reader')).id;
	const employee = await createEmployee('reader');
	const manager = await createEmployee('manager');
	const peer = await createEmployee('peer');
	await assign(manager, 'administrator');
	await assign(peer, 'administrator');
	const employeeCookie = await session(employee);
	const managerCookie = await session(manager);
	const ordinary = await createRole('ordinary');
	if (driver === 'd1') await check('REL-01/03', '0039 and 0040 preserve all existing console/employee sessions, keys and audits', async () => {
		assert.equal(migrationChecks.length, 2);
		assert.deepEqual(await authenticateAdminSession('a'.repeat(64), repos, 'old-console'), { type: 'console', id: 'console:old-console', username: 'old-console' });
		assert.equal(await authenticateAdminSession('a'.repeat(64), repos, 'retest'), null);
		const employee = await authenticateAdminSession('b'.repeat(64), repos, 'retest');
		assert.equal(employee?.type, 'employee');
		const allowed = await request<{ permissions: string[] }>('/me/permissions', 200,
			{ cookie: await session((await rbac.employeeById('migration-user'))!.employee) });
		assert.deepEqual(allowed.data?.permissions, ['dashboard.read']);
	});
	if (driver === 'd1') await check('SIM-02', 'legacy timestamps stay unchanged while API filters respect cross-day UTC, offsets and millisecond boundaries', async () => {
		assert.equal(storage.client.driver, 'd1');
		if (storage.client.driver !== 'd1') throw new Error('D1 fixture required');
		const snapshot = async () => storage.client.driver === 'd1'
			? (await storage.client.raw.prepare("SELECT id, created_at FROM api_key_request_logs WHERE model_id = 'migration_fixture' ORDER BY id").all()).results
			: null;
		const before = await snapshot();
		const query = async (start: string, end: string) => (await request<Array<{ id: string; created_at: string }>>('/request-logs?' + new URLSearchParams({
			model_id: 'migration_fixture', start_date: start, end_date: end, page_size: '100',
		}))).data!;
		const utc = await query('2026-12-01T23:59:59Z', '2026-12-02T00:00:00.999Z');
		assert.equal(utc.length, 4);
		assert.ok(utc.every(({ created_at }) => /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(created_at)));
		assert.deepEqual(await query('2026-12-02T07:59:59+08:00', '2026-12-02T08:00:00.999+08:00'), utc);
		assert.deepEqual((await query('2026-12-02T00:00:00.125Z', '2026-12-02T00:00:00.125Z')).map(({ id }) => id), ['utc_offset']);
		assert.deepEqual((await query('2026-12-01T23:59:59Z', '2026-12-01T23:59:59.999Z')).map(({ id }) => id), ['utc_previous']);
		assert.deepEqual(await snapshot(), before);
		assert.equal((await storage.client.raw.prepare("SELECT created_at FROM api_key_request_logs WHERE id = 'utc_previous'").first('created_at')), '2026-12-01 23:59:59');
	});

	await check('AUTH-01/02/03/06 PERM-01', 'real sessions, default permissions, missing identity, HEAD and logout', async () => {
		await request('/rbac/users', 401, { cookie: null });
		await request('/rbac/users', 403, { cookie: employeeCookie });
		await request('/rbac/users', 403, { cookie: employeeCookie, method: 'POST', body: { username: tag + '_blocked', password } });
		const self = await request<{ permissions: string[] }>('/me/permissions', 200, { cookie: employeeCookie });
		assert.deepEqual(self.data?.permissions, ['dashboard.read']);
		const head = await app.request('https://rbac.local/admin/rbac/users', { method: 'HEAD' }, { STORAGE_CONTEXT: storage,
			ADMIN_IDENTITY: await authenticateAdminRequest(new Request('https://rbac.local', { headers: { Cookie: employeeCookie } }), repos, 'retest') ?? undefined });
		assert.equal(head.status, 403);
		await request('/rbac/users', 401, { cookie: 'admin_session=%ZZ' });
		const expiredToken = generateSessionToken();
		await repos.adminAccess.insertSession({ tokenHash: await hashSessionToken(expiredToken), username: 'retest', adminUserId: null,
			createdAt: '2000-01-01T00:00:00.000Z', expiresAt: '2000-01-02T00:00:00.000Z' });
		await request('/me/permissions', 401, { cookie: 'admin_session=' + expiredToken });
		const throwaway = await session();
		await repos.adminAccess.deleteSession(await hashSessionToken(throwaway.slice('admin_session='.length)));
		await request('/me/permissions', 401, { cookie: throwaway });
	});
	await check('AUTH-07/08/12 ROLE-11', 'reset and disable revoke multiple persisted sessions, passwords and role grants', async () => {
		const target = await createEmployee('session');
		const cookies = [await session(target), await session(target)];
		await request(`/rbac/users/${target.id}/reset-password`, 200, { method: 'POST', body: { password: password + '-new', expectedVersion: 0 } });
		for (const cookie of cookies) await request('/me/permissions', 401, { cookie });
		const reset = (await rbac.employeeById(target.id))!;
		assert.equal(await verifyEmployeePassword(password, reset.passwordHash), false);
		assert.equal(await verifyEmployeePassword(password + '-new', reset.passwordHash), true);
		const next = await session(reset.employee);
		await request(`/rbac/users/${target.id}`, 200, { method: 'PATCH', body: { status: 'disabled', expectedVersion: reset.employee.version } });
		await request('/me/permissions', 401, { cookie: next });
		await request(`/rbac/users/${target.id}`, 200, { method: 'PATCH', body: { status: 'active', expectedVersion: reset.employee.version + 1 } });
		await request('/me/permissions', 401, { cookie: next });
		assert.ok(!(JSON.stringify((await audits(target.id)).items)).includes(password));
		assert.ok(!(JSON.stringify((await audits(target.id)).items)).includes('scrypt$'));
		const linked = await createRole('reader_role');
		await assign(target, linked.id);
		const history = (await audits(target.id)).items;
		const created = JSON.parse(history.find(item => item.action === 'create_user')!.detail).after;
		const assigned = JSON.parse(history.find(item => item.action === 'assign_role')!.detail);
		assert.equal(created.role_name, reset.role?.name);
		assert.equal(assigned.before.role_name, created.role_name);
		assert.equal(assigned.after.role_name, linked.name);
		const activeCookie = await session((await rbac.employeeById(target.id))!.employee);
		await request('/me/permissions', 200, { cookie: activeCookie });
		await request(`/rbac/roles/${linked.id}`, 400, { method: 'PATCH', body: { status: 'disabled', expectedVersion: 0 } });
		await request(`/rbac/roles/${linked.id}`, 200, { method: 'PATCH', body: { permissions: [], expectedVersion: 0 } });
		const inactive = await request<{ permissions: string[] }>('/me/permissions', 200, { cookie: activeCookie });
		assert.deepEqual(inactive.data?.permissions, []);
	});
	await check('AUTH-09', 'duplicate, reserved, whitespace and UTF-8 byte limits', async () => {
		await request('/rbac/users', 409, { method: 'POST', body: { username: employee.username, password, roleId: readerRoleId } });
		for (const username of ['retest', ' ', 'u'.repeat(129)]) await request('/rbac/users', 400, { method: 'POST', body: { username, password } });
		await request('/rbac/users', 400, { method: 'POST', body: { username: tag + '_longpw', password: '界'.repeat(342) } });
		await request('/rbac/users', 400, { method: 'POST', body: { username: tag + '_longdisplay', password, displayName: 'd'.repeat(256) } });
		await request('/rbac/users', 201, { method: 'POST', body: { username: (tag + '_max').padEnd(128, 'x'), password: 'p'.repeat(1024), roleId: readerRoleId, displayName: 'd'.repeat(255) } });
	});
	await check('ROLE-01/02/03', 'role grants deduplicate; identifiers, wildcard, unsupported fields and stale versions reject', async () => {
		const created = await createRole('dedup', ['dashboard.read', 'dashboard.read']);
		assert.deepEqual(created.permissions, ['dashboard.read']);
		assert.notEqual((await createRole('dedup')).id, created.id);
		for (const patch of [{ permissions: ['*'] }, { permissions: ['unknown.read'] }, { id: 'administrator' },
			{ roleKey: 'obsolete' }, { is_builtin: true }, { canManageRbac: true }]) {
			await request('/rbac/roles', 400, { method: 'POST', body: { name: 'Invalid', permissions: [], ...patch } });
		}
		await request(`/rbac/roles/${created.id}`, 200, { method: 'PATCH', body: { permissions: [], expectedVersion: 0 } });
		await request(`/rbac/roles/${created.id}`, 409, { method: 'PATCH', body: { name: 'stale', expectedVersion: 0 } });
		await request(`/rbac/roles/${created.id}`, 400, { method: 'PATCH', body: { name: 'missing version' } });
		assert.deepEqual((await rbac.roles()).find(({ id }) => id === created.id)?.permissions, []);
	});
	await check('ROLE-04', 'deletion reference constraints, built-in protection and permission cascade', async () => {
		const empty = await createRole('delete');
		await request(`/rbac/roles/${empty.id}?expectedVersion=0`, 200, { method: 'DELETE' });
		assert.ok(!(await rbac.roles()).some(({ id }) => id === empty.id));
		await request(`/rbac/roles/${empty.id}?expectedVersion=0`, 404, { method: 'DELETE' });
		await request('/rbac/roles/administrator?expectedVersion=0', 403, { method: 'DELETE' });
		await request('/rbac/roles/administrator', 403, { method: 'PATCH', body: { name: 'protected', expectedVersion: 0 } });
		await assign(employee, ordinary.id);
		await request(`/rbac/roles/${ordinary.id}?expectedVersion=0`, 409, { method: 'DELETE' });
		assert.equal((await rbac.roles()).find(({ id }) => id === ordinary.id)?.member_count, 1);
	});
	await check('ROLE-05/06', 'system administrator has fixed full access and cannot be changed', async () => {
		const roles = (await request<AdminRole[]>('/rbac/roles')).data!;
		assert.deepEqual(roles.filter((role) => role.is_builtin).map((role) => role.id), ['administrator']);
		for (const cookie of [consoleCookie, managerCookie]) {
			await request('/rbac/roles/administrator/management-capability', 403,
				{ cookie, method: 'PUT', body: { enabled: false, expectedVersion: 0 } });
			await request('/rbac/roles/administrator?expectedVersion=0', 403, { cookie, method: 'DELETE' });
		}
		const trusted = (await rbac.roles()).find(({ id }) => id === tag + '_trusted')!;
		await request(`/rbac/roles/${trusted.id}`, 200, { method: 'PATCH', body: { name: 'Preserved edit', expectedVersion: 0 } });
		await seedLegacyPresetFixture(repos, presets);
		assert.equal((await rbac.roles()).find(({ id }) => id === trusted.id)?.name, 'Preserved edit');
		await assert.rejects(seedLegacyPresetFixture(repos, '[{"id":"administrator","name":"bad","permissions":[]}]'));
	});
	await check('ROLE-08', 'administrator may create and assign peers but cannot create a super administrator', async () => {
		const candidates = (await request<Array<{ id: string }>>('/rbac/assignable-roles', 200, { cookie: managerCookie })).data!;
		assert.ok(candidates.some(({ id }) => id === 'administrator'));
		assert.ok(!candidates.some(({ id }) => id === 'super_admin'));
		await request('/rbac/users', 201, { cookie: managerCookie, method: 'POST',
			body: { username: tag + '_new_admin', password, roleId: 'administrator' } });
		await request('/rbac/users', 400, { cookie: managerCookie, method: 'POST', body: { username: tag + '_missing_role', password } });
		const before = (await rbac.employeeById(employee.id))!.employee;
		await request(`/rbac/users/${employee.id}/role`, 200, { cookie: managerCookie,
			method: 'PUT', body: { roleId: ordinary.id, expectedVersion: before.version } });
		await assign(peer, ordinary.id);
	});
	await check('ROLE-07/09 PERM-02', 'scoped manager cannot grant unowned permissions, unknown routes default-deny', async () => {
		const trusted = (await rbac.roles()).find(({ id }) => id === tag + '_trusted')!;
		await request(`/rbac/roles/${trusted.id}/management-capability`, 200, { method: 'PUT', body: { enabled: true, expectedVersion: trusted.version } });
		const scoped = await createEmployee('scoped'); await assign(scoped, trusted.id);
		const cookie = await session((await rbac.employeeById(scoped.id))!.employee);
		await request('/rbac/roles', 403, { cookie, method: 'POST', body: { name: 'Escalate', permissions: ['providers.read'] } });
		await request('/rbac-extra/users', 403, { cookie });
		await request('/rbac/users', 403, { cookie, method: 'PUT', body: {} });
		const listed = (await request<AdminRole[]>('/rbac/roles', 200, { cookie })).data!;
		assert.ok(!listed.some(({ id }) => id === 'administrator' || id === 'super_admin'));
		assert.equal(employeePrincipal((await rbac.employeeById(scoped.id))!, undefined).canManageRbac, false);
		await assert.rejects(seedLegacyPresetFixture(repos, JSON.stringify([{ id: ordinary.id, name: 'conflict', permissions: [] }])));
		const noassign = await createEmployee('noassign');
		const limited = (await rbac.roles()).find(({ id }) => id === tag + '_noassign')!;
		await assign(noassign, limited.id);
		const limitedCookie = await session((await rbac.employeeById(noassign.id))!.employee);
		await request('/rbac/assignable-roles', 403, { cookie: limitedCookie });
		const target = (await rbac.roles()).find(({ id }) => id === ordinary.id)!;
		await request('/rbac/roles/' + target.id, 200, { cookie: limitedCookie, method: 'PATCH', body: { name: 'Allowed rename', expectedVersion: target.version } });
		await request('/rbac/roles/' + target.id, 403,
			{ cookie: limitedCookie, method: 'PATCH', body: { permissions: [], expectedVersion: target.version + 1 } });
	});
	await check('ROLE-10/11', 'audit-only identity, filter validation, pagination, sorting and no secrets', async () => {
		const auditRole = await createRole('auditor', ['rbac.audit.read']);
		const auditor = await createEmployee('auditor'); await assign(auditor, auditRole.id);
		const cookie = await session((await rbac.employeeById(auditor.id))!.employee);
		const audit = await request<Array<AdminRbacAudit & { created_at: string }>>('/rbac/audit?page=1&page_size=2&target_id=' + employee.id, 200, { cookie });
		assert.ok(audit.total! >= 1); assert.ok(audit.data!.length <= 2);
		assert.ok(audit.data!.every(({ target_id }) => target_id === employee.id));
		assert.ok(!JSON.stringify(audit).includes(password));
		for (const query of ['page_size=101', 'page=0', 'result=invalid', 'start_date=not-a-date']) await request('/rbac/audit?' + query, 400, { cookie });
		await request('/rbac/users', 403, { cookie }); await request('/rbac/roles', 403, { cookie });
	});
	await check('PERM-04/08/12/13', 'maintenance UTC writes, frozen RBAC, exempt integration metadata and bearer restrictions', async () => {
		const integration = (await request<{ id: string; key: string }>('/access-keys', 201, { method: 'POST', body: { name: tag, permissions: ['*'] } })).data!;
		for (const route of ['/me/permissions', '/rbac/users', '/access-keys']) await request(route, 403, { bearer: integration.key });
		await request('/rbac/users', 403, { method: 'POST', origin: 'https://invalid.example', body: { username: tag + '_csrf', password } });
		await request('/maintenance', 200, { method: 'PUT', body: { enabled: true, block_admin_writes: true } });
		try {
			await request('/rbac/roles', 503, { method: 'POST', body: { name: 'Frozen', permissions: [] } });
			await request('/access-keys/' + integration.id, 200, { method: 'PATCH', body: { description: 'exempt metadata' } });
		} finally { await request('/maintenance', 200, { method: 'PUT', body: { enabled: false } }); }
		const maintenanceRole = await createRole('maintenance', ['maintenance.read']);
		const reader = await createEmployee('maintenance'); await assign(reader, maintenanceRole.id);
		const cookie = await session((await rbac.employeeById(reader.id))!.employee);
		await request('/maintenance', 200, { cookie }); await request('/maintenance', 403, { cookie, method: 'PUT', body: { enabled: true } });
		await request('/config', 403, { cookie });
	});
	await check('PERM-03/05/06/07/10/11', 'single-permission API options, implicit reads and separate plaintext credentials', async () => {
		const writer = await limitedClient('provider_writer', ['providers.write', 'providers.secrets.write']);
		const upstreamSecret = 'isolated-upstream-' + tag;
		const provider = (await request<{ id: string }>('/providers', 200, { cookie: writer.cookie, method: 'POST', body: {
			name: tag, kind: '__custom__', api_key: upstreamSecret, endpoints: { openai: { base: 'https://upstream.invalid/v1' } },
		} })).data!;
		const listed = await request('/providers', 200, { cookie: writer.cookie });
		assert.ok(!JSON.stringify(listed).includes(upstreamSecret));
		await request(`/providers/${provider.id}/api-key`, 200, { cookie: writer.cookie });
		const providerReader = await limitedClient('provider_reader', ['providers.write', 'providers.secrets.read']);
		await request(`/providers/${provider.id}`, 403, { cookie: providerReader.cookie, method: 'PATCH', body: { api_key: '' } });
		await request(`/providers/${provider.id}`, 200, { cookie: providerReader.cookie, method: 'PATCH', body: { note: 'metadata only' } });
		const routeWriter = await limitedClient('route_writer', ['routes.write']);
		const options = (await request<{ providers: Array<Record<string, unknown>> }>('/routes/options', 200, { cookie: routeWriter.cookie })).data!;
		assert.ok(options.providers.length > 0);
		assert.ok(options.providers.every((item) => !('endpoints' in item) && !('api_key' in item)));
		await request('/models/missing', 403, { cookie: routeWriter.cookie, method: 'PATCH', body: { display_name: 'no' } });
		const keyWriter = await limitedClient('key_writer', ['user_keys.write', 'user_keys.secrets.write']);
		await request('/users', 403, { cookie: keyWriter.cookie });
		const created = (await request<{ key_id: string; key: string; user_id: string }>('/keys', 200, { cookie: keyWriter.cookie,
			method: 'POST', body: { email: tag + '@doc.local', external_system: 'rbac-doc', external_user_id: tag } })).data!;
		const keyId = created.key_id;
		assert.ok(created.key && keyId);
		for (const route of ['/keys', '/keys/' + keyId]) assert.ok(!JSON.stringify(await request(route, 200, { cookie: keyWriter.cookie })).includes(created.key));
		await request('/keys/' + keyId + '/secret', 200, { cookie: keyWriter.cookie });
		await rbac.mutate(async (tx) => { tx.replacePermissions(keyWriter.role.id, ['user_keys.secrets.read'], consoleIdentity.id); });
		invalidateAdminPermissions(repos, { roleId: keyWriter.role.id });
		await request('/keys/' + keyId + '/secret', 403, { cookie: keyWriter.cookie });
		await rbac.mutate(async (tx) => { tx.replacePermissions(keyWriter.role.id, ['user_keys.read', 'user_keys.secrets.read'], consoleIdentity.id); });
		invalidateAdminPermissions(repos, { roleId: keyWriter.role.id });
		assert.equal((await request<{ key: string }>('/keys/' + keyId + '/secret', 200, { cookie: keyWriter.cookie })).data?.key, created.key);
		const defaultUser = await createEmployee('dashboard_only');
		const cookie = await session(defaultUser);
		await request('/dashboard', 200, { cookie }); await request('/me/ui-context', 200, { cookie });
		for (const route of ['/stats', '/request-logs', '/analytics/users']) await request(route, 403, { cookie });
		const logReader = await limitedClient('logs_only', ['logs.read']);
		const filters = (await request<Record<string, Array<Record<string, unknown>>>>('/request-logs/filter-options', 200, { cookie: logReader.cookie })).data!;
		for (const entries of Object.values(filters)) assert.ok(entries.every((entry) => Object.keys(entry).every((key) => ['id', 'name'].includes(key))));
	});
	await check('PERM-14/15', 'REST masked and omitted credentials persist; secret changes reject; malformed batches stay atomic', async () => {
		const rest = await limitedClient('rest_writer', ['rest.write']);
		const secret = 'isolated-catalog-' + tag;
		await request('/rest-services', 200, { method: 'PUT', body: { key: 'WEB_SEARCH_CATALOG', value: JSON.stringify({ tavily: { apiKey: secret, cost: 0.001 } }) } });
		const rows = (await request<Array<{ key: string; value: string }>>('/rest-services', 200, { cookie: rest.cookie })).data!;
		assert.ok(!JSON.stringify(rows).includes(secret));
		for (const entry of [{ apiKey: '••••••••', cost: 0.002 }, { cost: 0.003 }]) {
			await request('/rest-services', 200, { cookie: rest.cookie, method: 'PUT', body: { key: 'WEB_SEARCH_CATALOG', value: JSON.stringify({ tavily: entry }) } });
			const value = JSON.parse((await repos.systemConfig.getConfig('WEB_SEARCH_CATALOG'))!);
			assert.equal(value.tavily.apiKey, secret);
		}
		for (const value of [JSON.stringify({ tavily: { apiKey: '', cost: 0.001 } }), JSON.stringify({}), JSON.stringify({ tavily: { apiKey: 'replace', cost: 0.001 } })]) {
			await request('/rest-services', 403, { cookie: rest.cookie, method: 'PUT', body: { key: 'WEB_SEARCH_CATALOG', value } });
		}
		const before = await repos.systemConfig.getConfig('WEB_SEARCH_CATALOG');
		for (const changes of [
			[{ key: 'WEB_SEARCH_CATALOG', value: '{}' }, { key: 'NOT_ALLOWED', value: '1' }],
			[{ key: 'WEB_SEARCH_CATALOG', value: '{}' }, { key: 'WEB_SEARCH_CATALOG', value: '{}' }],
			[{ key: 'WEB_SEARCH_CATALOG', value: 123 }],
		]) {
			await request('/rest-services', 400, { method: 'PUT', body: { changes } });
			assert.equal(await repos.systemConfig.getConfig('WEB_SEARCH_CATALOG'), before);
		}
	});
	await check('TX-01 ROLE-12', 'same-version concurrent role edits commit once with one success audit', async () => {
		const target = await createRole('race');
		const mutate = (name: string) => clients.request('https://rbac.local/admin/rbac/roles/' + target.id, { method: 'PATCH',
			headers: { Cookie: consoleCookie, Origin: 'https://rbac.local', 'Content-Type': 'application/json' }, body: JSON.stringify({ expectedVersion: 0, name }) });
		const statuses = (await Promise.all([mutate('winner_a'), mutate('winner_b')])).map(({ status }) => status).sort();
		assert.deepEqual(statuses, [200, 409]);
		const current = (await rbac.roles()).find(({ id }) => id === target.id)!;
		assert.equal(current.version, 1);
		assert.equal((await audits(target.id)).items.filter(({ action, result }) => action === 'update_role' && result === 'ok').length, 1);
	});
	await check('TX-05/06/07', 'a failed final audit insert rolls back role, permissions, version, sessions and D1 revision', async () => {
		const target = await createRole('rollback');
		const before = (await rbac.roles()).find(({ id }) => id === target.id)!;
		const revision = storage.client.driver === 'd1' ? await storage.client.raw.prepare('SELECT revision FROM admin_rbac_revision WHERE id = 1').first('revision') : undefined;
		const duplicate = crypto.randomUUID();
		await rbac.recordDenial(event(duplicate));
		await assert.rejects(rbac.mutate(async (tx) => {
			tx.updateRole(target.id, { name: 'must rollback' }); tx.replacePermissions(target.id, ['providers.read'], consoleIdentity.id);
			tx.revokeEmployeeSessions(employee.id); tx.audit(event(duplicate));
		}));
		assert.deepEqual((await rbac.roles()).find(({ id }) => id === target.id), before);
		if (storage.client.driver === 'd1') assert.equal(await storage.client.raw.prepare('SELECT revision FROM admin_rbac_revision WHERE id = 1').first('revision'), revision);
		await request('/me/permissions', 200, { cookie: employeeCookie });
	});
	await check('TX-02', 'concurrent assignment and password reset commit one winner with consistent sessions and audit', async () => {
		const target = await createEmployee('assignment_reset_race');
		const cookie = await session(target);
		const originalHash = (await rbac.employeeById(target.id))!.passwordHash;
		const send = (route: string, body: object) => clients.request('https://rbac.local/admin/rbac/users/' + target.id + route, {
			method: route === '/role' ? 'PUT' : 'POST', headers: { Cookie: consoleCookie, Origin: 'https://rbac.local', 'Content-Type': 'application/json' }, body: JSON.stringify(body),
		});
		const [assigned, reset] = await Promise.all([send('/role', { expectedVersion: 0, roleId: ordinary.id }),
			send('/reset-password', { expectedVersion: 0, password: password + '-race' })]);
		assert.deepEqual([assigned.status, reset.status].sort(), [200, 409]);
		const current = (await rbac.employeeById(target.id))!;
		assert.equal(current.employee.version, 1);
		if (assigned.status === 200) {
			assert.equal(current.employee.role_id, ordinary.id); assert.equal(current.passwordHash, originalHash);
			await request('/me/permissions', 200, { cookie });
		} else {
			assert.equal(current.employee.role_id, readerRoleId); assert.equal(await verifyEmployeePassword(password + '-race', current.passwordHash), true);
			await request('/me/permissions', 401, { cookie });
		}
		assert.equal((await audits(target.id)).items.filter(({ action, result }) => ['assign_role', 'reset_password'].includes(action) && result === 'ok').length, 1);
	});
	if (driver !== 'd1') await check('TX-08', 'system role row lock serializes writers, releases on rollback, and allows ordinary reads', async () => {
		for (const rollback of [false, true]) {
			const target = await createRole('lock_' + Number(rollback));
			let release!: () => void, started!: () => void;
			const waiting = new Promise<void>((resolve) => { release = resolve; });
			const reached = new Promise<void>((resolve) => { started = resolve; });
			const first = rbac.mutate(async (tx) => { started(); await waiting;
				if (rollback) throw new Error('injected rollback'); tx.updateRole(target.id, { name: 'committed' }); });
			const firstDone = rollback ? assert.rejects(first, /injected rollback/) : first;
			await reached;
			let entered = false, version = -1;
			const second = rbac.mutate(async (tx) => { entered = true; version = (await tx.roles()).find(({ id }) => id === target.id)!.version; });
			try { await rbac.roles(); assert.equal(entered, false); } finally { release(); }
			await firstDone; await second;
			assert.equal(version, rollback ? 0 : 1);
		}
	});
	await check('TX-11', 'permission cold-load failure returns 503 then recovers without executing writes', async () => {
		const original = rbac.employeeById;
		invalidateAdminPermissions(repos, { userId: employee.id });
		rbac.employeeById = async () => { throw new Error('injected permissions read outage'); };
		try { await request('/me/permissions', 503, { cookie: employeeCookie }); }
		finally { rbac.employeeById = original; }
		await request('/me/permissions', 200, { cookie: employeeCookie });
	});
	await check('TX-03', 'revocation after outer authorization is rechecked inside the transaction', async () => {
		const original = rbac.mutate.bind(rbac);
		let used = false;
		rbac.mutate = (async (build: Parameters<AdminRbacRepository['mutate']>[0]) => {
			if (!used) {
				used = true;
				await original(async (tx) => { tx.updateEmployee(manager.id, { status: 'disabled' }); });
				invalidateAdminPermissions(repos, { userId: manager.id });
			}
			return original(build);
		}) as AdminRbacRepository['mutate'];
		const before = (await rbac.employeeById(employee.id))!.employee;
		try { await request('/rbac/users/' + employee.id, 403, { cookie: managerCookie, method: 'PATCH', body: { displayName: 'must not save', expectedVersion: before.version } }); }
		finally { rbac.mutate = original; }
		assert.deepEqual((await rbac.employeeById(employee.id))!.employee, before);
		assert.equal((await audits(employee.id)).items.filter(({ detail, result }) => result === 'ok' && detail.includes('must not save')).length, 0);
	});
	if (driver === 'd1') await check('TX-05', 'workerd D1 stale revision batch fails before any domain writes', async () => {
		let release!: () => void;
		let started!: () => void;
		const waiting = new Promise<void>((resolve) => { release = resolve; });
		const reached = new Promise<void>((resolve) => { started = resolve; });
		const target = await createRole('revision');
		const stale = rbac.mutate(async (tx: Tx) => { started(); await waiting; tx.updateRole(target.id, { name: 'stale' }); tx.audit(event(crypto.randomUUID())); });
		const rejected = assert.rejects(stale, /admin_rbac_revision_guard/);
		await reached;
		await rbac.mutate(async (tx) => { tx.updateRole(target.id, { name: 'winner' }); });
		release(); await rejected;
		const current = (await rbac.roles()).find(({ id }) => id === target.id)!;
		assert.equal(current.name, 'winner'); assert.equal(current.version, 1);
	});
	await check('ROLE-01', 'real database account and role pagination uses 15/30 and status filters', async () => {
		for (let index = 0; index < 20; index++) await createRole('page_' + index);
		const first = await request<AdminRole[]>('/rbac/roles?page=1&page_size=15');
		const second = await request<AdminRole[]>('/rbac/roles?page=2&page_size=15');
		assert.ok(first.data!.length <= 15); assert.ok(second.data!.length <= 15);
		assert.equal(new Set([...first.data!, ...second.data!].map(({ id }) => id)).size, first.data!.length + second.data!.length);
		await request('/rbac/roles?page=1&page_size=30&status=disabled', 400);
		assert.ok(first.data!.every((role) => !('status' in role)));
	});
} finally {
	await writeFile(path.join(output, 'integration-' + driver + '.json'), JSON.stringify({ driver, tag, results }, null, 2));
	console.log(JSON.stringify({ driver, passed: results.filter(({ result }) => result === 'pass').length, failed: results.filter(({ result }) => result === 'fail').length }));
	if (storage.client.driver === 'postgres') await storage.client.raw.end();
	else if (storage.client.driver === 'mysql') await storage.client.raw.end();
	await mf?.dispose();
}
if (results.some(({ result }) => result === 'fail')) process.exitCode = 1;
