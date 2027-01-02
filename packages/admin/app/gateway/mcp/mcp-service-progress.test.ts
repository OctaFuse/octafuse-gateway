import assert from 'node:assert/strict';
import test from 'node:test';
import { mcpServiceStep } from './mcp-service-progress';

const empty = {
	status: 'active' as const,
	pendingCount: 0,
	enabledCount: 0,
	lastSyncError: null,
	lastSyncedAt: null,
};
const synced = { ...empty, lastSyncedAt: '2026-12-01T00:00:00Z' };
const published = { ...synced, enabledCount: 2 };
const auth = { scopes: [], expiresAt: null, refreshable: false };

test('a service being active is not enough for client access', () => {
	assert.equal(mcpServiceStep(empty), 'sync');
	assert.equal(mcpServiceStep(synced), 'enable');
	assert.equal(mcpServiceStep({ ...synced, pendingCount: 3 }), 'review');
	assert.equal(mcpServiceStep({ ...published, pendingCount: 1 }), 'review');
	assert.equal(mcpServiceStep({ ...published, status: 'disabled' }), 'resume');
	assert.equal(mcpServiceStep(published), 'connect');
});

test('upstream authorization takes priority over old sync errors and catalog work', () => {
	const stale = { ...published, pendingCount: 1, lastSyncError: 'initialize failed' };
	assert.equal(mcpServiceStep(stale), 'repair');
	for (const status of ['required', 'reauthorize'] as const) {
		assert.equal(mcpServiceStep({ ...stale, upstreamOAuth: { ...auth, status } }), 'authorize');
	}
	const pending = { ...auth, status: 'pending' as const };
	assert.equal(mcpServiceStep({ ...empty, upstreamOAuth: { ...pending, needsAuthorization: true } }), 'authorize');
	assert.equal(mcpServiceStep({ ...published, upstreamOAuth: pending }), 'connect');
	assert.equal(mcpServiceStep({ ...empty, upstreamOAuth: { ...auth, status: 'connected' } }), 'sync');
});
