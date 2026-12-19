import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { createD1StorageContext } from '@octafuse/core';
import { applyMigration, d1, migrations } from '../../../../core/test-support/sqlite-d1';
import { createAdminApp } from '../../admin-app';
import type { AdminIdentity } from '../../auth';
import { resetMaintenanceModeCacheForTests } from '@octafuse/core/lib/maintenance-mode';
import { CloudflareUpdateStore } from '../../updates/cloudflare-update-store';
import { UPDATE_CONTROL_KEY } from '@octafuse/core/lib/update-control';

test('ordinary Node maintenance still validates and writes without a Docker update integration', async (t) => {
	const db = new DatabaseSync(':memory:');
	resetMaintenanceModeCacheForTests();
	t.after(() => { db.close(); resetMaintenanceModeCacheForTests(); });
	for (const migration of migrations) applyMigration(db, migration);
	const app = createAdminApp();
	const storage = createD1StorageContext(d1(db));
	const request = (body: unknown) => app.request('/admin/maintenance', {
		method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
	}, { STORAGE_CONTEXT: storage, ADMIN_IDENTITY: { type: 'console', id: 'console:test', username: 'test' }, ADMIN_CSRF_SAME_ORIGIN: true });
	assert.equal((await request(null)).status, 400);
	assert.equal((await request({ enabled: true, message: 'manual maintenance' })).status, 200);
	assert.equal(JSON.parse(String(db.prepare("SELECT value FROM system_config WHERE key='MAINTENANCE_MODE'").get()?.value)).enabled, true);
	assert.equal((await request({ enabled: false })).status, 200);
});

test('update routes enforce console, same-origin, exact freeze exemption and Worker unavailability', async (t) => {
	const db = new DatabaseSync(':memory:');
	resetMaintenanceModeCacheForTests();
	t.after(() => { db.close(); resetMaintenanceModeCacheForTests(); });
	for (const migration of migrations) applyMigration(db, migration);
	db.exec(`INSERT INTO admin_users (id,username,password_hash,role_id) VALUES ('staff','staff','unused','administrator');
		INSERT OR REPLACE INTO system_config (key,value) VALUES ('MAINTENANCE_MODE','{"enabled":true,"block_admin_writes":true}');`);
	const storage = createD1StorageContext(d1(db));
	const app = createAdminApp();
	const request = (identity: AdminIdentity, url: string, body?: unknown, sameOrigin = true) => app.request(url, body === undefined ? {} : {
		method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
	}, { STORAGE_CONTEXT: storage, ASSETS: {}, ADMIN_IDENTITY: identity, ADMIN_CSRF_SAME_ORIGIN: sameOrigin });
	const consoleIdentity: AdminIdentity = { type: 'console', id: 'console:test', username: 'test' };
	const employee: AdminIdentity = { type: 'employee', id: 'employee:staff', userId: 'staff', username: 'staff', sessionHash: 'fixture' };
	const key: AdminIdentity = { type: 'api_key', id: 'admin_key:other', keyId: 'other', permissions: ['config.read', 'config.write'] };
	for (const identity of [employee, key]) {
		assert.equal((await request(identity, '/admin/updates/status')).status, 403);
		assert.equal((await request(identity, '/admin/updates', {})).status, 403);
	}
	assert.equal((await request(consoleIdentity, '/admin/updates', {}, false)).status, 403);
	const result = await request(consoleIdentity, '/admin/updates/status');
	assert.equal(result.status, 200); assert.equal(result.headers.get('Cache-Control'), 'no-store');
	assert.equal((await result.json() as { data: { enabled: boolean } }).data.enabled, false);
	const valid = { updateId: '12345678-1234-4123-8123-123456789abc', targetVersion: 'v999.0.0', backupConfirmed: true, downtimeConfirmed: true };
	const unavailable = await request(consoleIdentity, '/admin/updates', valid);
	assert.equal(unavailable.status, 409); assert.equal((await unavailable.json() as { code: string }).code, 'UPDATE_CLIENT_UPGRADE_REQUIRED');
	for (const identity of [employee, key]) {
		assert.equal((await request(identity, '/admin/updates/prepare', valid)).status, 403);
		assert.equal((await request(identity, `/admin/updates/${valid.updateId}/install`, {})).status, 403);
	}
	assert.equal((await request(consoleIdentity, '/admin/updates/prepare', valid, false)).status, 403);
	const unavailableInstall = await request(consoleIdentity, `/admin/updates/${valid.updateId}/install`, { installationConfirmed: true, backupConfirmed: true, downtimeConfirmed: true, preparedFingerprint: 'a'.repeat(64) });
	assert.equal(unavailableInstall.status, 409);
	assert.equal((await request(consoleIdentity, '/admin/users', {})).status, 503, 'unrelated writes remain frozen');
});

test('Cloudflare maintenance retains validation, permissions and manual operation without update integration', async t => {
	const db = new DatabaseSync(':memory:');
	resetMaintenanceModeCacheForTests();
	t.after(() => { db.close(); resetMaintenanceModeCacheForTests(); });
	for (const migration of migrations) applyMigration(db, migration);
	const DB = d1(db);
	const storage = createD1StorageContext(DB);
	const store = new CloudflareUpdateStore(DB);
	const app = createAdminApp();
	const request = (body: unknown, apiKey = false, sameOrigin = true) => app.request('/admin/maintenance', {
		method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
	}, { DB, STORAGE_CONTEXT: storage, ADMIN_IDENTITY: apiKey
		? { type: 'api_key', id: 'admin_key:reader', keyId: 'reader', permissions: ['config.read'] }
		: { type: 'console', id: 'console:test', username: 'test' }, ADMIN_CSRF_SAME_ORIGIN: sameOrigin });
	for (const invalid of [null, [], true, {}, { enabled: 'yes' }, { enabled: true, duration_minutes: -1 }]) {
		assert.equal((await request(invalid)).status, 400);
	}
	assert.equal(db.prepare('SELECT value FROM system_config WHERE key=?').get(UPDATE_CONTROL_KEY), undefined, 'invalid requests must not initialize update state');
	assert.equal((await request({ enabled: true }, true)).status, 403);
	assert.equal((await request({ enabled: true }, false, false)).status, 403);
	const enabled = await request({ enabled: true, block_admin_writes: true, message: 'operator maintenance' });
	assert.equal(enabled.status, 200);
	assert.equal((await enabled.json() as { data: { config: { message: string } } }).data.config.message, 'operator maintenance');
	assert.equal((await request({ enabled: false })).status, 200);
	await store.mutate(control => { control.active = { id: '12345678-1234-4123-8123-123456789abc', mode: 'install' }; });
	const before = await store.maintenanceRaw();
	const denied = await request({ enabled: true });
	assert.equal(denied.status, 409);
	assert.equal((await denied.json() as { code: string }).code, 'UPDATE_OWNS_MAINTENANCE');
	assert.equal(await store.maintenanceRaw(), before, 'disabled integration still protects existing occupancy');
});
