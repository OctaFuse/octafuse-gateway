import assert from 'node:assert/strict';
import test from 'node:test';
import type { GatewayRepositories } from '@octafuse/core';
import type { AdminPrincipal } from '../admin-principal';
import { compareVersions } from './release-source';
import { UpdateError, validatePrepareRequest } from './types';
import { getUpdateStatus, startUpdate, prepareUpdate, installUpdate, maintenanceUpdateOwned } from '../services/admin/update-service';

const id = '12345678-1234-4123-8123-123456789abc';
const repos = {} as GatewayRepositories;
const operator: AdminPrincipal = { type: 'console', id: 'console:admin', username: 'admin' };

test('catalog versions use integer comparison', () => {
	assert.ok(compareVersions('v2.10.0', '2.9.9') > 0);
	assert.equal(compareVersions('v2.23.0', '2.23.0'), 0);
});

test('prepare validation rejects paths and non-stable targets', () => {
	const valid = { updateId: id, targetVersion: 'v2.23.0' };
	assert.deepEqual(validatePrepareRequest(valid), valid);
	for (const patch of [{ updateId: '../escape' }, { targetVersion: 'latest' }, { targetVersion: 'v02.23.0' }, { targetVersion: 'ghcr.io/custom:tag' }])
		assert.throws(() => validatePrepareRequest({ ...valid, ...patch }), UpdateError);
});

test('Node keeps discovery disabled for installation regardless of stale Docker update environment', async (t) => {
	const keys = ['OCTAFUSE_UPDATE_HOME', 'OCTAFUSE_UPDATE_STRATEGY', 'OCTAFUSE_UPDATE_EXECUTOR_URL'] as const;
	const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
	t.after(() => { for (const key of keys) if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key]; });
	process.env.OCTAFUSE_UPDATE_HOME = 'does-not-load-a-docker-executor';
	process.env.OCTAFUSE_UPDATE_STRATEGY = 'compose-nginx-v1';
	process.env.OCTAFUSE_UPDATE_EXECUTOR_URL = 'http://127.0.0.1:8792';
	let calls = 0;
	t.mock.method(globalThis, 'fetch', async () => { calls++; throw Error('Node must not contact an update executor'); });
	const status = await getUpdateStatus(repos, {}, operator);
	assert.equal(status.deploymentMode, 'docker');
	assert.equal(status.enabled, false);
	assert.equal(status.locked, false);
	assert.equal(status.update, null);
	assert.equal(status.executionProvider, null);
	assert.deepEqual(status.capabilities, { prepare: false, install: false, observeLock: false });
	assert.equal(await maintenanceUpdateOwned({}), false);
	for (const start of [
		() => prepareUpdate(repos, {}, operator, { updateId: id, targetVersion: 'v2.23.0' }),
		() => installUpdate(repos, {}, operator, id, { installationConfirmed: true }),
	]) await assert.rejects(start(), (e: unknown) => e instanceof UpdateError && e.code === 'UPDATE_NOT_AVAILABLE');
	assert.equal(calls, 0);
});

test('integration keys cannot inspect or start updates, and unconfigured Workers stay disabled', async () => {
	const key: AdminPrincipal = { type: 'api_key', id: 'admin_key:x', keyId: 'x', permissions: ['config.write'] };
	await assert.rejects(getUpdateStatus(repos, { ASSETS: {} }, key), (e: unknown) => e instanceof UpdateError && e.status === 403);
	await assert.rejects(startUpdate(repos, {}, key, {}), (e: unknown) => e instanceof UpdateError && e.status === 403);
	assert.equal((await getUpdateStatus(repos, { ASSETS: {} }, operator)).enabled, false);
	await assert.rejects(prepareUpdate(repos, { ASSETS: {} }, operator, {}), (e: unknown) => e instanceof UpdateError && e.code === 'UPDATE_NOT_AVAILABLE');
});
