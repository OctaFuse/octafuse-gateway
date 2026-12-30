import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { createD1StorageContext } from '@octafuse/core';
import { applyMigration, d1 } from '../../../../core/test-support/sqlite-d1';
import { createAdminApp } from '../../admin-app';
import type { AdminBindings } from '../../admin-env';
import { getAdminAuthorizationDecision } from '../../admin-permissions';

const origin = 'https://admin.example.com';
const issuer = 'https://upstream.example.com';
const redirectUri = origin + '/gateway/mcp/oauth/callback';
const base = '/admin/mcp-servers';
const input = { redirectUri, scopes: 'mcp:tools', clientId: 'example', clientSecret: 'secret-client' };

test('upstream OAuth changes require an MCP writer using an admin browser session', () => {
	for (const action of ['detect', 'start', 'complete', 'disconnect']) {
		assert.deepEqual(getAdminAuthorizationDecision('POST', base + '/id/oauth/' + action), {
			kind: 'permission', permission: 'mcp.write', browser: true,
		});
	}
});

async function fixture(t: TestContext, revokeStatus = 200) {
	const db = new DatabaseSync(':memory:');
	t.after(() => db.close());
	applyMigration(db, '0030_mcp_servers.sql');
	applyMigration(db, '0044_mcp_upstream_oauth.sql');
	const storage = createD1StorageContext(d1(db));
	const app = createAdminApp();
	const bindings: AdminBindings = {
		STORAGE_CONTEXT: { ...storage, repositories: { ...storage.repositories, systemConfig: {
			...storage.repositories.systemConfig, getConfig: async () => null,
		} } },
		ADMIN_IDENTITY: { type: 'console', id: 'console:admin', username: 'admin' },
	};
	async function request(path: string, body?: unknown, method = body ? 'POST' : 'GET', status = 200) {
		const response = await app.request(origin + base + path, {
			method, headers: { Origin: origin, 'Content-Type': 'application/json' },
			body: body ? JSON.stringify(body) : undefined,
		}, bindings);
		assert.equal(response.status, status);
		return (await response.json() as { data: any }).data;
	}
	const service = await request('', { name: 'Example', slug: 'example', url: issuer + '/mcp' });
	const path = '/' + service.id;
	const oauth = path + '/oauth';
	const upstream: string[] = [];
	const revocations: Array<{ token: string | null; hint: string | null; deleted: boolean }> = [];
	const issueTokens = t.mock.fn(async () => Response.json({
		access_token: 'secret-access', token_type: 'Bearer', refresh_token: 'secret-refresh',
	}));
	let verifier: string | null = null;
	const log = t.mock.method(console, 'info', () => {});
	t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
		const { pathname } = new URL(url);
		if (pathname === '/.well-known/oauth-protected-resource/mcp') {
			return Response.json({ resource: issuer + '/mcp', authorization_servers: [issuer] });
		}
		if (pathname === '/.well-known/oauth-authorization-server') {
			return Response.json({
				issuer, authorization_endpoint: issuer + '/authorize', token_endpoint: issuer + '/token',
				revocation_endpoint: issuer + '/revoke', code_challenge_methods_supported: ['S256'],
				token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'],
			});
		}
		if (pathname === '/token') {
			const form = new URLSearchParams(String(init.body));
			assert.equal(new Headers(init.headers).has('Authorization'), false);
			assert.equal(form.get('client_secret'), 'secret-client');
			verifier = form.get('code_verifier');
			return issueTokens();
		}
		if (pathname === '/revoke') {
			const form = new URLSearchParams(String(init.body));
			revocations.push({
				token: form.get('token'), hint: form.get('token_type_hint'),
				deleted: (await storage.repositories.mcpServers.getServerById(service.id)) === null,
			});
			return new Response(null, { status: revokeStatus });
		}
		assert.equal(pathname, '/mcp');
		const headers = new Headers(init.headers);
		if (!headers.has('Authorization')) return new Response(null, { status: 401 });
		assert.equal(headers.get('Authorization'), 'Bearer secret-access');
		const { id, method } = JSON.parse(String(init.body));
		upstream.push(method);
		return Response.json({ jsonrpc: '2.0', id, result: method === 'tools/list' ? { tools: [{ name: 'list' }] } : {} });
	});

	return { request, service, path, oauth, storage, upstream, log, revocations, issueTokens, get verifier() { return verifier; } };
}

test('browser authorization, sync and removal use the same server, with no secrets in any admin view', async (t) => {
	const f = await fixture(t);
	const { request, path, service, oauth, storage, upstream, log } = f;
	assert.deepEqual(await request(oauth + '/detect', {}), { status: 'required' });
	assert.equal((await request(path)).server.upstreamOAuth.status, 'required');
	assert.equal(f.verifier, null);
	await request(oauth + '/start', { redirectUri: 'https://other.example.com/' }, 'POST', 400);
	await request(oauth + '/start', { ...input, tokenEndpointAuthMethod: 'none' }, 'POST', 400);
	await request(oauth + '/start', { ...input, clientSecret: '', tokenEndpointAuthMethod: 'client_secret_basic' }, 'POST', 400);
	const first = await request(oauth + '/start', input);
	const cancelled = { state: new URL(first.authorizationUrl).searchParams.get('state'), cancelled: true };
	await request(oauth + '/complete', { ...cancelled, code: 'ambiguous' }, 'POST', 400);
	await request(oauth + '/complete', cancelled);
	assert.equal(f.verifier, null);
	assert.equal((await request(path)).server.upstreamOAuth.status, 'required');
	const { authorizationUrl } = await request(oauth + '/start', { ...input, tokenEndpointAuthMethod: 'client_secret_post' });
	const state = new URL(authorizationUrl).searchParams.get('state');
	assert.ok(state);
	const pending = await request(path);
	assert.equal(pending.server.upstreamOAuth.status, 'pending');
	const pendingViews = JSON.stringify([pending, await request(''), await request(path + '/reveal')]);
	assert.ok(!pendingViews.includes(state));
	await request(oauth + '/complete', { code: 'one-time', state });
	const { verifier } = f;
	assert.ok(verifier && !pendingViews.includes(verifier) && !authorizationUrl.includes(verifier));
	await request(oauth + '/complete', { code: 'one-time', state }, 'POST', 400);
	await request(path, { authHeaders: { authorization: 'static' } }, 'PATCH', 400);
	await request(path + '/test', {});
	await request(path + '/sync', {});
	assert.equal(upstream.filter((method) => method === 'tools/list').length, 2);
	const detail = await request(path);
	assert.equal(detail.server.upstreamOAuth.status, 'connected');
	assert.deepEqual(await request(oauth + '/detect', {}), { status: 'skipped' });
	assert.equal(detail.items[0].status, 'disabled');
	const exposed = JSON.stringify([
		authorizationUrl, pendingViews, detail, await request(''), await request(path + '/reveal'),
		...log.mock.calls.map((call) => call.arguments),
	]);
	assert.ok(!exposed.includes(verifier));
	assert.doesNotMatch(exposed, /secret-access|secret-refresh|secret-client|upstreamOAuthRevision/);
	const row = await storage.repositories.mcpServers.getServerById(service.id);
	assert.ok(row?.upstreamOAuth?.includes('secret-refresh'));
	assert.deepEqual(await request(oauth + '/disconnect', {}), { revoked: true });
	assert.equal((await request(path)).server.upstreamOAuth.status, 'disconnected');
	assert.deepEqual(f.revocations, [{ token: 'secret-refresh', hint: 'refresh_token', deleted: false }]);
});

for (const status of [200, 503]) {
	test(`DELETE removes the server and catalog before revoking once (upstream ${status})`, async (t) => {
		const { request, path, service, oauth, storage, revocations } = await fixture(t, status);
		const { authorizationUrl } = await request(oauth + '/start', { ...input, tokenEndpointAuthMethod: 'client_secret_post' });
		const state = new URL(authorizationUrl).searchParams.get('state');
		await request(oauth + '/complete', { code: 'one-time', state });
		await request(path + '/sync', {});
		const repo = storage.repositories.mcpServers;
		assert.equal((await repo.listItems(service.id)).length, 1);
		assert.deepEqual(await request(path, undefined, 'DELETE'), { revoked: status === 200 });
		assert.equal(await repo.getServerById(service.id), null);
		assert.deepEqual(await repo.listItems(service.id), []);
		await request(path, undefined, 'DELETE', 404);
		assert.deepEqual(revocations, [{ token: 'secret-refresh', hint: 'refresh_token', deleted: true }]);
	});
}

test('an initial exchange finishing after DELETE revokes its late token without restoring the service', async (t) => {
	const { request, path, service, oauth, storage, revocations, issueTokens } = await fixture(t);
	const { authorizationUrl } = await request(oauth + '/start', { ...input, tokenEndpointAuthMethod: 'client_secret_post' });
	const state = new URL(authorizationUrl).searchParams.get('state');
	issueTokens.mock.mockImplementationOnce(async () => {
		await request(path, undefined, 'DELETE');
		return Response.json({ access_token: 'late-access', token_type: 'Bearer' });
	});
	await request(oauth + '/complete', { code: 'one-time', state }, 'POST', 400);
	assert.equal(await storage.repositories.mcpServers.getServerById(service.id), null);
	assert.deepEqual(revocations, [{ token: 'late-access', hint: 'access_token', deleted: true }]);
});

test('DELETE skips revocation for a service with only static headers', async (t) => {
	const { request, path, revocations } = await fixture(t);
	await request(path, { authHeaders: { Authorization: 'Bearer static' } }, 'PATCH');
	assert.deepEqual(await request(path, undefined, 'DELETE'), { revoked: null });
	assert.deepEqual(revocations, []);
});
