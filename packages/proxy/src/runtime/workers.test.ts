import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { applyMigration, d1, migrations } from '../../../core/test-support/sqlite-d1';
import { resetMaintenanceModeCacheForTests } from '@octafuse/core';
import { UPDATE_CONTROL_KEY, UPDATE_INTERNAL_PREFIX } from '@octafuse/core/lib/update-control';
import { workerApp } from './workers';

test('Worker update probe is isolated from ordinary health, authentication and maintenance admission', async t => {
	const sqlite = new DatabaseSync(':memory:');
	for (const name of migrations) applyMigration(sqlite, name);
	// Even a broken update integration must not participate in normal request admission.
	sqlite.prepare('INSERT INTO system_config(key,value) VALUES (?,?)').run(UPDATE_CONTROL_KEY, 'corrupt-update-state');
	const DB = d1(sqlite);
	const queries: string[] = [];
	const prepare = DB.prepare.bind(DB);
	t.mock.method(DB, 'prepare', (sql: string) => {
		queries.push(sql);
		const statement = prepare(sql);
		const bind = statement.bind.bind(statement);
		t.mock.method(statement, 'bind', (...values: unknown[]) => {
			queries.push(...values.map(String));
			return bind(...values);
		});
		return statement;
	});
	const outbound = t.mock.method(globalThis, 'fetch', async () => { throw Error('Unexpected outbound request'); });
	resetMaintenanceModeCacheForTests();
	t.after(() => { sqlite.close(); resetMaintenanceModeCacheForTests(); });
	const request = (path: string, method = 'GET') => workerApp.request(path, { method, ...(method === 'POST' ? { body: '{}' } : {}) }, { DB });
	assert.equal((await request('/health')).status, 200);
	assert.equal((await request('/v1/chat/completions', 'POST')).status, 401);
	assert.equal(queries.some(value => value.includes(UPDATE_INTERNAL_PREFIX)), false, 'normal traffic does not query update state');
	sqlite.prepare('INSERT OR REPLACE INTO system_config(key,value) VALUES (?,?)').run('MAINTENANCE_MODE', '{"enabled":true}');
	resetMaintenanceModeCacheForTests();
	const maintenance = await request('/v1/chat/completions', 'POST');
	assert.equal(maintenance.status, 503);
	assert.equal(maintenance.headers.get('X-OctaFuse-Maintenance'), '1');
	assert.equal((await request('/health')).status, 200);
	assert.equal(queries.some(value => value.includes(UPDATE_INTERNAL_PREFIX)), false);
	const beforeProbe = queries.length;
	assert.equal((await request('/internal/update-health', 'POST')).status, 403);
	assert.equal((await request('/internal/update-health')).status, 404);
	assert.equal(queries.length, beforeProbe, 'unsigned probes never read the database');
	assert.equal(outbound.mock.callCount(), 0);
});
