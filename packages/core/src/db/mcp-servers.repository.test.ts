import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { applyMigration, d1 } from '../../test-support/sqlite-d1';
import { createD1StorageContext } from '../storage/context';

const url = 'https://example.test/mcp';
const authHeaders = JSON.stringify({ 'X-Workspace': 'example' });

async function fixture(t: TestContext) {
	const db = new DatabaseSync(':memory:');
	t.after(() => db.close());
	applyMigration(db, '0030_mcp_servers.sql');
	// Seed the legacy schema before upgrading to the current repository.
	db.prepare(`INSERT INTO mcp_servers (id, slug, name, url, auth_headers, pricing, created_at, updated_at)
		VALUES ('s', 'example', 'Example', ?, ?, '{}', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`).run(url, authHeaders);
	applyMigration(db, '0044_mcp_upstream_oauth.sql');
	const repo = createD1StorageContext(d1(db)).repositories.mcpServers;
	await repo.insertItem({
		id: 'i', serverId: 's', kind: 'tool', upstreamKey: 'list', upstreamKeyHash: 'a',
		exposedName: 'example__list', exposedNameHash: 'b', definition: '{}', contentHash: 'c',
		reviewState: 'none', status: 'enabled', syncedAt: new Date().toISOString(),
	});
	return repo;
}

test('upstream OAuth migration preserves headers and supplies sync and tool calls with the same authorization', async (t) => {
	const repo = await fixture(t);
	const initial = await repo.getServerById('s');
	assert.equal(initial?.authHeaders, authHeaders);
	assert.equal(initial?.upstreamOAuth, null);
	assert.equal(initial?.upstreamOAuthRevision, null);
	assert.equal(await repo.compareAndSetUpstreamOAuth('s', url, null, 'rev-1', 'stored'), true);
	await repo.updateServer('s', { url, name: 'Renamed' });
	for (const row of [await repo.getServerBySlug('example'), ...(await repo.listServers()), ...(await repo.listCallable('example'))]) {
		assert.equal(row?.upstreamOAuth, 'stored');
		assert.equal(row?.upstreamOAuthRevision, 'rev-1');
		assert.equal(row?.authHeaders, authHeaders);
	}
});

test('only a DELETE for the current OAuth revision removes the catalog', async (t) => {
	const repo = await fixture(t);
	assert.equal(await repo.compareAndSetUpstreamOAuth('s', url, null, 'new', 'stored'), true);
	assert.equal(await repo.deleteServer('s', null), false);
	assert.equal(await repo.deleteServer('s', 'old'), false);
	assert.equal((await repo.listItems('s')).length, 1);
	assert.equal(await repo.deleteServer('s', 'new'), true);
	assert.equal(await repo.deleteServer('s', 'new'), false);
	assert.deepEqual(await repo.listItems('s'), []);
});

test('only one concurrent refresh claims a revision and disconnect prevents stale writes', async (t) => {
	const repo = await fixture(t);
	const cas = repo.compareAndSetUpstreamOAuth;
	assert.equal(await cas('s', url, null, 'initial', 'stored'), true);
	const claims = await Promise.all(['a', 'b'].map((claim) => cas('s', url, 'initial', claim, 'refresh-' + claim)));
	assert.equal(claims.filter(Boolean).length, 1);
	const winner = claims[0] ? 'a' : 'b';
	assert.equal((await repo.getServerById('s'))?.upstreamOAuth, 'refresh-' + winner);
	assert.equal(await cas('s', url, winner, 'disconnected', null), true);
	assert.equal(await cas('s', url, winner, 'late', 'stale'), false);
	assert.equal(await cas('s', url, null, 'late-initial', 'stale'), false);
	const row = await repo.getServerById('s');
	assert.equal(row?.upstreamOAuth, null);
	assert.equal(row?.upstreamOAuthRevision, 'disconnected');
});

test('URL changes invalidate in-flight grants even after restoring the original URL', async (t) => {
	const repo = await fixture(t);
	const second = 'https://example.test/other';
	assert.equal(await repo.compareAndSetUpstreamOAuth('s', second, null, 'wrong', 'stored'), false);
	assert.equal(await repo.compareAndSetUpstreamOAuth('s', url, null, 'old', 'stored'), true);
	await repo.updateServer('s', { url: second });
	const changed = await repo.getServerById('s');
	assert.equal(changed?.upstreamOAuth, null);
	assert.ok(changed?.upstreamOAuthRevision);
	assert.notEqual(changed.upstreamOAuthRevision, 'old');
	await repo.updateServer('s', { url });
	assert.equal(await repo.compareAndSetUpstreamOAuth('s', url, 'old', 'late', 'stale'), false);
	const restored = await repo.getServerById('s');
	assert.notEqual(restored?.upstreamOAuthRevision, changed.upstreamOAuthRevision);
	assert.equal(restored?.upstreamOAuth, null);
	assert.equal(restored?.authHeaders, authHeaders);
});

test('a delayed static replacement cannot clear a newer OAuth request', async (t) => {
	const repo = await fixture(t);
	const cas = repo.compareAndSetUpstreamOAuth;
	assert.equal(await cas('s', url, null, 'expired', 'first'), true);
	assert.equal(await cas('s', url, 'expired', 'pending', 'second'), true);
	assert.equal(await repo.updateServer('s', {
		authHeaders: JSON.stringify({ Authorization: 'Bearer static' }),
		replaceOAuthRevision: 'expired',
	}), false);
	const row = await repo.getServerById('s');
	assert.equal(row?.authHeaders, authHeaders);
	assert.equal(row?.upstreamOAuthRevision, 'pending');
	assert.equal(row?.upstreamOAuth, 'second');
});
