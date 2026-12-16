import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { GatewayRepositories } from '@octafuse/core';
import { compareVersions, selectStableRelease } from './release-source';
import { acquireLock, activeLock, atomicJson, currentImages, readStatus, releaseLock, taskDir, type UpdateConfig } from './update-files-node';
import { UpdateError, validatePrepareRequest, validateInstallRequest } from './types';
import { getUpdateStatus, startUpdate, prepareUpdate, maintenanceUpdateGuard } from '../services/admin/update-service';
import { getAdminAuthorizationDecision } from '../admin-permissions';

const id = '12345678-1234-4123-8123-123456789abc';
test('stable releases use integer comparison and exclude drafts/prereleases', () => {
	assert.ok(compareVersions('v2.10.0', '2.9.9') > 0);
	assert.ok(compareVersions('v2.23.0', '2.23.0') === 0);
	const rows = [['v2.9.0', false, false], ['v2.10.0', false, false], ['v3.0.0', true, false], ['v4.0.0', false, true], ['v5.0.0-rc.1', false, false]];
	assert.equal(selectStableRelease(rows.map(([tag_name, draft, prerelease]) => ({ tag_name, draft, prerelease })))?.version, 'v2.10.0');
});
test('prepare validation rejects paths and non-stable version tags', () => {
	const valid = { updateId: id, targetVersion: 'v2.23.0' };
	assert.deepEqual(validatePrepareRequest(valid), valid);
	for (const patch of [{ updateId: '../escape' }, { targetVersion: 'latest' }, { targetVersion: 'v02.23.0' }, { targetVersion: 'ghcr.io/custom:tag' }]) assert.throws(() => validatePrepareRequest({ ...valid, ...patch }), UpdateError);
});
test('atomic lock allows exactly one concurrent update, requires ownership to release, preserves unknown locks', async (t) => {
	const home = await mkdtemp(path.join(os.tmpdir(), 'octafuse-update-lock-')); t.after(() => rm(home, { recursive: true, force: true }));
	const config: UpdateConfig = { home, project: 'test', network: 'test_default', helperImage: 'test:1' };
	const results = await Promise.allSettled([acquireLock(config, id), acquireLock(config, '22345678-1234-4123-8123-123456789abc')]);
	assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
	const owner = (await activeLock(config))!.updateId!;
	await releaseLock(config, 'different'); assert.equal((await activeLock(config))!.updateId, owner);
	await releaseLock(config, owner); assert.equal(await activeLock(config), null);
	await mkdir(path.join(home, 'updates/active.lock')); assert.deepEqual(await activeLock(config), { updateId: null });
	assert.throws(() => taskDir(config, '../escape'), UpdateError);
});
test('status does not invent success for missing/corrupt state or a different UUID', async (t) => {
	const home = await mkdtemp(path.join(os.tmpdir(), 'octafuse-update-state-')); t.after(() => rm(home, { recursive: true, force: true }));
	const config: UpdateConfig = { home, project: 'test', network: 'test', helperImage: 'test' };
	await assert.rejects(() => readStatus(config, id), (e: unknown) => e instanceof UpdateError && e.status === 404);
	const dir = taskDir(config, id); await mkdir(dir, { recursive: true }); await atomicJson(path.join(dir, 'request.json'), { updateId: id });
	await assert.rejects(() => readStatus(config, id), UpdateError);
	await writeFile(path.join(dir, 'status.json'), '{broken'); await assert.rejects(() => readStatus(config, id), UpdateError);
	await atomicJson(path.join(dir, 'status.json'), { updateId: id, state: 'succeeded', maintenanceState: 'unknown' }); await assert.rejects(() => readStatus(config, id), UpdateError);
});
test('current override accepts minimal YAML and JSON with official tags or digests only', async (t) => {
	const home = await mkdtemp(path.join(os.tmpdir(), 'octafuse-update-images-')); t.after(() => rm(home, { recursive: true, force: true }));
	const config: UpdateConfig = { home, project: 'test', network: 'test', helperImage: 'test' };
	const names = ['gateway-proxy', 'gateway-admin', 'migrate'];
	const images = Object.fromEntries(names.map((s) => [s, { image: `ghcr.io/octafuse/octafuse-gateway-${s.replace('gateway-', '')}:v2.22.0` }]));
	const file = path.join(home, 'images.current.yml');
	await writeFile(file, `services:\n${names.map((s) => `  ${s}:\n    image: ${images[s].image}`).join('\n')}\n`);
	assert.equal((await currentImages(config)).migrate, images.migrate.image);
	images.migrate.image = `ghcr.io/octafuse/octafuse-gateway-migrate@sha256:${'a'.repeat(64)}`;
	await atomicJson(file, { services: images }); assert.equal((await currentImages(config)).migrate, images.migrate.image);
	images.migrate.image = 'ghcr.io/other/migrate:latest'; await atomicJson(file, { services: images }); await assert.rejects(() => currentImages(config));
	await writeFile(file, 'services:\n  migrate:\n    image: ${GATEWAY_MIGRATE_IMAGE}\n'); await assert.rejects(() => currentImages(config));
});
test('employees and integration keys cannot start Docker updates; Workers do not load Node execution', async () => {
	const repos = {} as GatewayRepositories;
	const employee = { type: 'employee' as const, id: 'employee:x' as const, userId: 'x', username: 'x', roleId: 'administrator', userVersion: 1, roleVersion: 1, permissions: ['config.write' as const] };
	for (const principal of [employee, { type: 'api_key' as const, id: 'admin_key:x' as const, keyId: 'x', permissions: ['config.write' as const] }]) {
		await assert.rejects(() => startUpdate(repos, {}, principal, {}), (e: unknown) => e instanceof UpdateError && e.status === 403);
		await assert.rejects(() => getUpdateStatus(repos, { ASSETS: {} }, principal), (e: unknown) => e instanceof UpdateError && e.status === 403);
	}
	const consolePrincipal = { type: 'console' as const, id: 'console:admin' as const, username: 'admin' };
	assert.equal((await getUpdateStatus(repos, { ASSETS: {} }, consolePrincipal)).enabled, false);
	await assert.rejects(() => prepareUpdate(repos, { ASSETS: {} }, consolePrincipal, { updateId: id, targetVersion: 'v2.23.0' }), (e: unknown) => e instanceof UpdateError && e.code === 'UPDATE_NOT_AVAILABLE');
	assert.deepEqual(getAdminAuthorizationDecision('POST', '/admin/updates'), { kind: 'permission', permission: 'config.write', browser: true });
	assert.deepEqual(getAdminAuthorizationDecision('GET', '/admin/updates/status'), { kind: 'permission', permission: 'config.read' });
});
test('preparation needs no downtime consent; install needs explicit consent and matching fingerprint shape', () => {
	assert.equal(validatePrepareRequest({ updateId: id, targetVersion: 'v2.23.0' }).updateId, id);
	const body = { installationConfirmed: true, backupConfirmed: true, downtimeConfirmed: true, preparedFingerprint: 'a'.repeat(64) };
	assert.equal(validateInstallRequest(body).installationConfirmed, true);
	for (const patch of [{ installationConfirmed: false }, { backupConfirmed: false }, { downtimeConfirmed: false }, { preparedFingerprint: 'tag' }]) assert.throws(() => validateInstallRequest({ ...body, ...patch }), UpdateError);
});
test('a disabled or incomplete integration cannot bypass an existing maintenance lock', async (t) => {
	const home = await mkdtemp(path.join(os.tmpdir(), 'octafuse-update-guard-')); t.after(() => rm(home, { recursive: true, force: true }));
	const oldHome = process.env.OCTAFUSE_UPDATE_HOME;
	process.env.OCTAFUSE_UPDATE_HOME = home;
	t.after(() => { if (oldHome === undefined) delete process.env.OCTAFUSE_UPDATE_HOME; else process.env.OCTAFUSE_UPDATE_HOME = oldHome; });
	await mkdir(path.join(home, 'updates/active.lock'), { recursive: true });
	await assert.rejects(() => maintenanceUpdateGuard({} as GatewayRepositories, {}, { type: 'console', id: 'console:admin', username: 'admin' }, id, { enabled: false }), (e: unknown) => e instanceof UpdateError && e.code === 'UPDATE_OWNS_MAINTENANCE');
});
