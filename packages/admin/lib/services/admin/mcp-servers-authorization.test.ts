import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { completeUpstreamOAuth, createD1StorageContext, detectUpstreamOAuth, startUpstreamOAuth, upstreamOAuthSummary } from '@octafuse/core';
import { applyMigration, d1 } from '../../../../core/test-support/sqlite-d1';
import { createMcpServer, deleteMcpServer, getMcpServer, listMcpServers, syncMcpServer, testMcpServer, updateMcpServer } from './mcp-servers-service';

const issuer = 'https://example.com';
const url = issuer + '/mcp';
const authHeaders = { aUthorization: 'Bearer static' };
const admin = { principal: 'console:admin', redirectUri: 'https://admin.example.com/callback' };
const authorizationServer = {
	issuer, authorization_endpoint: issuer + '/authorize', token_endpoint: issuer + '/token',
	code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'],
};

async function fixture(t: TestContext) {
	const db = new DatabaseSync(':memory:');
	t.after(() => db.close());
	applyMigration(db, '0030_mcp_servers.sql');
	applyMigration(db, '0044_mcp_upstream_oauth.sql');
	const repos = createD1StorageContext(d1(db)).repositories;
	const { id } = await createMcpServer(repos, { slug: 'sample', name: 'Sample', url });
	const row = async () => (await repos.mcpServers.getServerById(id))!;
	const start = async (duringDiscovery?: () => Promise<unknown>) => startUpstreamOAuth(repos.mcpServers, await row(), {
		...admin, clientId: 'web', scopes: [],
	}, async (target) => {
		switch (String(target)) {
			case url:
				await duringDiscovery?.();
				return new Response(null, { status: 401 });
			case issuer + '/.well-known/oauth-protected-resource/mcp':
				return Response.json({ resource: url, authorization_servers: [issuer] });
			case issuer + '/.well-known/oauth-authorization-server':
				return Response.json(authorizationServer);
			default:
				throw new Error('Unexpected endpoint');
		}
	});
	return { repos, id, row, start };
}

test('discovery is advisory and static credentials take precedence in both write orders', async (t) => {
	const { repos, id, row } = await fixture(t);
	const server = await row();
	const detect = (target: typeof server) => detectUpstreamOAuth(repos.mcpServers, target, async (uri) =>
		String(uri) === url ? new Response(null, { status: 401 }) : Response.json({ resource: url, authorization_servers: [issuer] }));
	assert.equal(await detect(server), 'required');
	assert.equal((await getMcpServer(repos, id)).server.upstreamOAuth.status, 'required');
	assert.equal((await listMcpServers(repos))[0].upstreamOAuth.status, 'required');
	await updateMcpServer(repos, id, { authHeaders });
	assert.equal(upstreamOAuthSummary(await row()).status, 'disconnected');
	assert.equal(await detect(await row()), 'skipped');
	await updateMcpServer(repos, id, { authHeaders: {} });
	const prior = await row();
	await updateMcpServer(repos, id, { authHeaders: { 'X-API-Key': 'fixture' } });
	assert.equal(await detect(prior), 'skipped');
	assert.equal(await detect(await row()), 'skipped');
	assert.equal((await row()).upstreamOAuth, null);
});

for (const check of [testMcpServer, syncMcpServer]) {
	test(`${check.name} carries the catalog challenge through recheck, authorization and cancellation`, async (t) => {
		const { repos, id, row } = await fixture(t);
		const methods: string[] = [];
		let protectedCatalog = true;
		const metadata = issuer + (check === testMcpServer ? '/metadata' : '/.well-known/oauth-protected-resource/mcp');
		t.mock.method(globalThis, 'fetch', async (target: string, init: RequestInit) => {
			if (target === issuer + '/.well-known/oauth-authorization-server') return Response.json(authorizationServer);
			if (target === metadata) {
				methods.push('metadata');
				return Response.json({ resource: url, authorization_servers: [issuer], scopes_supported: ['catalog:read', 'admin:write'] });
			}
			assert.equal(target, url);
			const rpc = JSON.parse(String(init.body));
			methods.push(rpc.method);
			if (protectedCatalog && rpc.method === 'tools/list') {
				const challenge = `Bearer resource_metadata="${metadata}", scope="catalog:read", error_description="private-details"`;
				return new Response(null, { status: 401, headers: { 'WWW-Authenticate': challenge } });
			}
			return Response.json({ jsonrpc: '2.0', id: rpc.id, result: {} });
		});
		await assert.rejects(check(repos, id), { status: 400 });
		assert.equal(upstreamOAuthSummary(await row()).status, 'required');
		assert.equal(methods.filter((m) => m === 'initialize').length, 1);
		assert.equal(methods.filter((m) => m === 'metadata').length, 1);
		assert.ok(!(await row()).upstreamOAuth!.includes('private-details'));
		assert.ok(!JSON.stringify(await getMcpServer(repos, id)).includes(metadata));
		assert.equal(await detectUpstreamOAuth(repos.mcpServers, await row()), 'required');
		for (const scopes of [[], ['admin:write'], []]) {
			const { authorizationUrl } = await startUpstreamOAuth(repos.mcpServers, await row(), { ...admin, scopes, clientId: 'web' });
			const params = new URL(authorizationUrl).searchParams;
			assert.equal(params.get('scope'), scopes[0] ?? 'catalog:read');
			await completeUpstreamOAuth(repos.mcpServers, await row(), { ...admin, state: params.get('state')!, cancelled: true });
		}
		protectedCatalog = false;
		assert.equal(await detectUpstreamOAuth(repos.mcpServers, await row()), 'direct');
		assert.equal((await row()).upstreamOAuth, null);
		assert.deepEqual(await repos.mcpServers.listItems(id), []);
		assert.equal(methods.includes('tools/call'), false);
	});
}

test('saving static Authorization during OAuth discovery rejects the late discovery result', async (t) => {
	const { repos, id, row, start } = await fixture(t);
	await assert.rejects(start(() => updateMcpServer(repos, id, { url, authHeaders })), /authorization changed|static Authorization/);
	const saved = await row();
	assert.deepEqual(JSON.parse(saved.authHeaders), authHeaders);
	assert.equal(saved.upstreamOAuth, null);
});

test('an OAuth start after the admin read rejects the entire static edit', async (t) => {
	const { repos, id, row, start } = await fixture(t);
	const update = repos.mcpServers.updateServer;
	t.mock.method(repos.mcpServers, 'updateServer', async (...args: Parameters<typeof update>) => {
		await start();
		return update(...args);
	});
	await assert.rejects(updateMcpServer(repos, id, { name: 'Stale', authHeaders }), { status: 409 });
	const saved = await row();
	assert.equal(saved.name, 'Sample');
	assert.equal(saved.authHeaders, '{}');
	assert.equal(upstreamOAuthSummary(saved).status, 'pending');
});

test('DELETE preserves a connection that changed after the admin read', async (t) => {
	const { repos, id, row, start } = await fixture(t);
	const remove = repos.mcpServers.deleteServer;
	t.mock.method(repos.mcpServers, 'deleteServer', async (...args: Parameters<typeof remove>) => {
		await start();
		return remove(...args);
	});
	await assert.rejects(deleteMcpServer(repos, id), { status: 409 });
	assert.equal(upstreamOAuthSummary(await row()).status, 'pending');
});

test('first consent blocks Authorization until expiry and allows unrelated headers', async (t) => {
	const { repos, id, row, start } = await fixture(t);
	await start();
	const pending = await row();
	await assert.rejects(updateMcpServer(repos, id, { authHeaders }), { status: 400 });
	await updateMcpServer(repos, id, { url, authHeaders: { 'X-Workspace': 'test' } });
	assert.equal((await row()).upstreamOAuthRevision, pending.upstreamOAuthRevision);
	const expired = Date.now() + 600_001;
	t.mock.method(Date, 'now', () => expired);
	await updateMcpServer(repos, id, { authHeaders });
	const saved = await row();
	assert.deepEqual(JSON.parse(saved.authHeaders), authHeaders);
	assert.equal(saved.upstreamOAuth, null);
	assert.notEqual(saved.upstreamOAuthRevision, pending.upstreamOAuthRevision);
});

test('changing the URL can replace an OAuth connection with static Authorization in one edit', async (t) => {
	const { repos, id, row, start } = await fixture(t);
	await start();
	const next = issuer + '/other';
	await updateMcpServer(repos, id, { url: next, authHeaders });
	const saved = await row();
	assert.equal(saved.url, next);
	assert.equal(saved.upstreamOAuth, null);
	assert.deepEqual(JSON.parse(saved.authHeaders), authHeaders);
});
