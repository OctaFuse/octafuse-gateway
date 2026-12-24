import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { createD1StorageContext } from '@octafuse/core';
import { resetMaintenanceModeCacheForTests } from '@octafuse/core/lib/maintenance-mode';
import { applyMigration, d1, migrations } from '../../../../core/test-support/sqlite-d1';
import { createAdminApp } from '@/lib/admin-app';
import { MASKED_ADMIN_SECRET } from '@/lib/admin-config-secrets';
import type { AdminPermission } from '@/lib/admin-principal';

const catalogKey = 'WEB_SEARCH_CATALOG';
const activeKey = 'WEB_SEARCH_ACTIVE';
const webhookKey = 'ALERT_WEBHOOK_WECOM_URL';
const webhook = 'https://alerts.example.test/hook';
const pricing = { v: 2, standard: 0.01, chargedFactor: 1, meteredFactor: 1 };
const catalog = JSON.stringify({ bocha: { apiKey: 'test-bocha', pricing } });

function fixture(t: TestContext, permissions: AdminPermission[]) {
	const db = new DatabaseSync(':memory:');
	resetMaintenanceModeCacheForTests();
	t.after(() => {
		resetMaintenanceModeCacheForTests();
		db.close();
	});
	db.exec('PRAGMA foreign_keys = ON');
	for (const migration of migrations) applyMigration(db, migration);
	db.exec(`
		INSERT INTO admin_roles (id, name) VALUES ('ops', 'Operations');
		INSERT INTO admin_users (id, username, password_hash, role_id) VALUES ('staff', 'staff', 'unused', 'ops');
	`);
	const grant = db.prepare("INSERT INTO admin_role_permissions (role_id, perm_code, granted_by) VALUES ('ops', ?, 'console:test')");
	for (const permission of permissions) grant.run(permission);
	const seed = db.prepare('INSERT OR REPLACE INTO system_config (key, value) VALUES (?, ?)');
	seed.run(catalogKey, catalog);
	seed.run(activeKey, 'bocha');
	seed.run(webhookKey, webhook);
	seed.run('MASTER_KEY', 'legacy');

	const storage = createD1StorageContext(d1(db));
	const app = createAdminApp();
	const request = (path: '/admin/config' | '/admin/rest-services' | '/admin/maintenance', body?: object) =>
		app.request(path, body ? {
			method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
		} : {}, {
			STORAGE_CONTEXT: storage,
			ADMIN_IDENTITY: { type: 'employee', userId: 'staff', id: 'employee:staff', username: 'staff', sessionHash: 'test' },
			ADMIN_CSRF_SAME_ORIGIN: true,
		});
	const stored = (key: string) => db.prepare('SELECT value FROM system_config WHERE key = ?').get(key)?.value;
	return { request, stored, repositories: storage.repositories };
}

async function readConfig(response: Response) {
	assert.equal(response.status, 200);
	assert.equal(response.headers.get('Cache-Control'), 'no-store');
	const { data } = await response.json() as { data: { key: string; value: string }[] };
	return new Map(data.map(({ key, value }) => [key, value]));
}

test('a failed employee permission lookup returns 503 and a later request can recover', async t => {
	const { request, repositories } = fixture(t, ['config.read']);
	const lookup = t.mock.method(repositories.adminRbac, 'employeeById', async () => {
		throw new Error('Simulated permission store outage');
	}, { times: 1 });
	const failed = await request('/admin/config');
	assert.equal(failed.status, 503);
	assert.equal(failed.headers.get('Cache-Control'), 'no-store');
	assert.equal((await failed.json() as { code: string }).code, 'ADMIN_PERMISSION_UNAVAILABLE');
	assert.equal(lookup.mock.callCount(), 1);
	const rows = await readConfig(await request('/admin/config'));
	assert.equal(rows.get(webhookKey), MASKED_ADMIN_SECRET);
});

for (const secretPermission of ['config.secrets.read', 'rest.secrets.read'] as const) {
	test(`GET config and REST services apply ${secretPermission} only to its own module`, async t => {
		const { request } = fixture(t, ['config.read', 'rest.read', secretPermission]);
		const system = await readConfig(await request('/admin/config'));
		const rest = await readConfig(await request('/admin/rest-services'));
		assert.equal(system.has('MASTER_KEY'), false);
		assert.equal(rest.has(webhookKey), false);
		assert.equal(system.get(webhookKey), secretPermission === 'config.secrets.read' ? webhook : MASKED_ADMIN_SECRET);
		for (const rows of [system, rest]) {
			const entry = JSON.parse(rows.get(catalogKey)!).bocha;
			assert.equal(entry.apiKey, secretPermission === 'rest.secrets.read' ? 'test-bocha' : MASKED_ADMIN_SECRET);
			assert.deepEqual(entry.pricing, pricing);
		}
		assert.equal((await request('/admin/rest-services', { key: activeKey, value: 'tavily' })).status, 403);
		assert.equal((await request('/admin/config', { key: webhookKey, value: '' })).status, 403);
	});
}

test('maintenance freezes both configuration endpoints while allowing the authorized operator to resume writes', async t => {
	const { request, stored } = fixture(t, ['config.write', 'rest.write']);
	assert.equal((await request('/admin/maintenance', { enabled: true, block_admin_writes: true })).status, 200);
	for (const path of ['/admin/config', '/admin/rest-services'] as const) {
		assert.equal((await request(path)).status, 200);
		const response = await request(path, { key: activeKey, value: 'bocha' });
		assert.equal(response.status, 503);
		assert.equal(response.headers.get('X-OctaFuse-Error-Code'), 'gateway.maintenance');
	}
	assert.equal((await request('/admin/maintenance', { enabled: false })).status, 200);
	assert.equal((await request('/admin/config', { key: 'BILLING_CURRENCY', value: 'USD' })).status, 200);
	assert.equal(stored('BILLING_CURRENCY'), 'USD');
});

test('REST writers can edit pricing from a masked catalog without reading the secret', async t => {
	const { request, stored } = fixture(t, ['rest.write']);
	assert.equal((await request('/admin/config')).status, 403);
	const rows = await readConfig(await request('/admin/rest-services'));
	const edited = JSON.parse(rows.get(catalogKey)!);
	assert.equal(edited.bocha.apiKey, MASKED_ADMIN_SECRET);
	edited.bocha.pricing.standard = 0.02;
	const result = await request('/admin/rest-services', { changes: [
		{ key: catalogKey, value: JSON.stringify(edited) }, { key: activeKey },
	] });
	assert.equal(result.status, 200);
	const saved = JSON.parse(String(stored(catalogKey)));
	assert.equal(saved.bocha.apiKey, 'test-bocha');
	assert.equal(saved.bocha.pricing.standard, 0.02);
	assert.equal(stored(activeKey), 'bocha');
});

test('config writers can replace a masked webhook without gaining plaintext access', async t => {
	const { request, stored } = fixture(t, ['config.write']);
	const rows = await readConfig(await request('/admin/config'));
	assert.equal(rows.get(webhookKey), MASKED_ADMIN_SECRET);
	assert.equal((await request('/admin/config', { key: webhookKey, value: rows.get(webhookKey) })).status, 200);
	assert.equal(stored(webhookKey), webhook);
	const replacement = 'https://alerts.example.test/new';
	assert.equal((await request('/admin/config', { key: webhookKey, value: replacement })).status, 200);
	assert.equal(stored(webhookKey), replacement);
	assert.equal((await readConfig(await request('/admin/config'))).get(webhookKey), MASKED_ADMIN_SECRET);
});

test('omitted top-level values are skipped in REST changes but treated as empty by single-key config', async t => {
	const { request, stored } = fixture(t, ['config.write', 'rest.write']);
	assert.equal((await request('/admin/rest-services', { changes: [{ key: activeKey }] })).status, 200);
	assert.equal(stored(activeKey), 'bocha');
	assert.equal((await request('/admin/config', { key: webhookKey })).status, 200);
	assert.equal(stored(webhookKey), '');
});

for (const activeFirst of [true, false]) {
	test('validates the new REST provider and catalog together, active first = ' + activeFirst, async t => {
		const { request, stored } = fixture(t, ['rest.write']);
		const changes = [
			{ key: activeKey, value: 'tavily' },
			{ key: catalogKey, value: JSON.stringify({ tavily: { apiKey: 'test-tavily', pricing } }) },
		];
		const response = await request('/admin/rest-services', { changes: activeFirst ? changes : changes.reverse() });
		assert.equal(response.status, 200);
		assert.equal(stored(activeKey), 'tavily');
		assert.equal(JSON.parse(String(stored(catalogKey))).tavily.apiKey, 'test-tavily');
	});
}

test('invalid REST batches leave every setting unchanged', async t => {
	const { request, stored } = fixture(t, ['rest.write']);
	const change = { key: catalogKey, value: JSON.stringify({ bocha: { apiKey: 'replacement', pricing } }) };
	for (const invalid of [
		{ key: activeKey, value: 'tavily' },
		{ key: webhookKey, value: 'https://alerts.example.test/new' },
		{ key: catalogKey, value: catalog },
	]) {
		const response = await request('/admin/rest-services', { changes: [change, invalid] });
		assert.equal(response.status, 400);
		assert.equal(stored(activeKey), 'bocha');
		assert.equal(stored(catalogKey), catalog);
		assert.equal(stored(webhookKey), webhook);
	}
});
