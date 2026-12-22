import assert from 'node:assert/strict';
import test from 'node:test';
import { canConfirmInstallation, isPreparedUpdate, mergeReleaseDiscovery, mergeExecutionStatus } from './client-update-state';
import type { UpdateRecord, UpdateStatus } from './types';

const now = Date.parse('2026-12-15T00:00:00Z');
const ready: UpdateRecord = {
	updateId: '12345678-1234-4123-8123-123456789abc', previousVersion: '2.22.0', targetVersion: 'v2.23.0',
	state: 'ready', mode: 'prepare', step: 'awaiting_confirmation', maintenanceState: 'disabled',
	owner: 'runner', startedAt: new Date(now).toISOString(), error: null,
	preparedFingerprint: 'a'.repeat(64), expiresAt: new Date(now + 60_000).toISOString(),
};
const status: UpdateStatus = {
	enabled: true, adminVersion: '2.22.0', availableRelease: null, checkedAt: null, checkError: null,
	update: ready, locked: false, activeUpdateId: null,
};

test('login release discovery preserves a deferred download and an unresolved maintenance lock', () => {
	const discovery = { ...status, update: null, availableRelease: { version: 'v2.24.0', url: 'https://github.com/OctaFuse/octafuse-gateway/releases/tag/v2.24.0' } };
	assert.equal(mergeReleaseDiscovery(status, discovery).update, ready, 'Not now must leave the prepared installation available');
	const running = { ...status, locked: true, activeUpdateId: ready.updateId, update: { ...ready, state: 'running' as const } };
	const merged = mergeReleaseDiscovery(running, discovery);
	assert.equal(merged.locked, true);
	assert.equal(merged.activeUpdateId, ready.updateId);
	assert.equal(merged.update?.state, 'running');
	assert.equal(merged.availableRelease?.version, 'v2.24.0');
});

test('downloading, Not now, missing consent and expired preparation cannot authorize installation', () => {
	const consent = { backup: true, gradual: true };
	assert.equal(canConfirmInstallation(ready, consent, now), true);
	assert.equal(canConfirmInstallation({ ...ready, state: 'running', step: 'building' }, consent, now), false);
	assert.equal(canConfirmInstallation(ready, { ...consent, backup: false }, now), false);
	assert.equal(canConfirmInstallation(ready, { ...consent, gradual: false }, now), false);
	assert.equal(canConfirmInstallation(ready, consent, now + 60_000), false, 'A dialog left open past expiry must stop offering installation');
	assert.equal(isPreparedUpdate({ ...ready, expiresAt: 'invalid' }, now), false);
	assert.equal(isPreparedUpdate({ ...ready, preparedFingerprint: undefined }, now), false);
});

test('downtime installation requires separate impact and manual-handling consent', () => {
	const offline = { ...ready, installationMode: 'offline' as const };
	assert.equal(canConfirmInstallation(offline, { backup: true, gradual: true }, now), false);
	assert.equal(canConfirmInstallation(offline, { backup: true, gradual: false, downtime: true }, now), false);
	assert.equal(canConfirmInstallation(offline, { backup: true, gradual: false, downtime: true, manualHandling: true }, now), true);
});

test('polling another Cloudflare admin invocation preserves the newest release discovery while replacing execution state', () => {
	const current: UpdateStatus = { ...status, strategy: 'workers-gradual', checkedAt: new Date(now).toISOString(),
		availableRelease: { version: 'v2.23.0', url: 'https://github.com/OctaFuse/octafuse-gateway/releases/tag/v2.23.0' } };
	const running: UpdateStatus = { ...status, strategy: 'workers-gradual', locked: true, activeUpdateId: ready.updateId,
		update: { ...ready, state: 'running' } };
	const merged = mergeExecutionStatus(current, running);
	assert.equal(merged.availableRelease?.version, 'v2.23.0');
	assert.equal(merged.locked, true); assert.equal(merged.update?.state, 'running');
	const newerFailure = { ...running, lastAttemptAt: new Date(now + 1000).toISOString(), checkError: 'check failed' };
	assert.equal(mergeExecutionStatus(current, newerFailure).checkError, 'check failed');
	assert.equal(mergeExecutionStatus(current, { ...running, strategy: undefined }).availableRelease, null, 'Legacy platform behavior stays unchanged');
});
