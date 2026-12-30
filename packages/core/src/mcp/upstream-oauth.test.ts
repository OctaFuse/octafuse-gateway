import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { applyMigration, d1 } from '../../test-support/sqlite-d1';
import { createD1StorageContext } from '../storage/context';
import { McpUpstreamError, type McpUpstreamTarget } from './upstream-client';
import {
	completeUpstreamOAuth,
	disconnectUpstreamOAuth,
	detectUpstreamOAuth,
	revokeStoredUpstreamOAuth,
	startUpstreamOAuth,
	upstreamOAuthInFlight,
	upstreamOAuthSummary,
	withMcpUpstream,
} from './upstream-oauth';

const issuer = 'https://media.example.com';
const resource = issuer + '/mcp';
const admin = { principal: 'admin:1', redirectUri: 'https://gateway-admin.example.com/gateway/mcp/oauth/finish' };
const input = { ...admin, scopes: ['mcp:tools', 'assets:read'], clientId: 'web', clientSecret: 'fixture-client-secret' };
const token = { access_token: 'first-access', refresh_token: 'first-refresh', token_type: 'Bearer', expires_in: 100 };
const headers = async (target: McpUpstreamTarget) => target.authHeaders;
type Callback = Parameters<typeof completeUpstreamOAuth>[2];

function json(data: unknown, status = 200) {
	return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
}

async function fixture(t: TestContext) {
	const db = new DatabaseSync(':memory:');
	t.after(() => db.close());
	applyMigration(db, '0030_mcp_servers.sql');
	applyMigration(db, '0044_mcp_upstream_oauth.sql');
	const store = createD1StorageContext(d1(db)).repositories.mcpServers;
	await store.insertServer({
		id: 's', slug: 'example', name: 'Example', description: null, url: resource,
		authHeaders: '{"X-Workspace":"demo"}', pricing: '{}', timeoutMs: 30000, maxResponseBytes: 1048576,
	});
	let now = Date.now();
	t.mock.method(Date, 'now', () => now);
	const requests: URLSearchParams[] = [];
	const replies: Array<Response | (() => Promise<Response>)> = [];
	const fetchImpl: typeof fetch = async (url, init) => {
		switch (String(url)) {
			case resource:
				return new Response(null, { status: 401 });
			case issuer + '/.well-known/oauth-protected-resource/mcp':
				return json({ resource, authorization_servers: [issuer] });
			case issuer + '/.well-known/oauth-authorization-server':
				return json({
					issuer, authorization_endpoint: issuer + '/authorize', token_endpoint: issuer + '/token',
					revocation_endpoint: issuer + '/revoke',
					authorization_response_iss_parameter_supported: true, code_challenge_methods_supported: ['S256'],
				});
			case issuer + '/revoke':
				return new Response(null, { status: 200 });
			case issuer + '/token': {
				requests.push(new URLSearchParams(String(init?.body)));
				const reply = replies.shift();
				if (!reply) throw new Error('Unexpected token exchange');
				return typeof reply === 'function' ? reply() : reply;
			}
			default:
				throw new Error('Unexpected endpoint');
		}
	};
	const row = async () => {
		const server = await store.getServerById('s');
		assert.ok(server);
		return server;
	};
	async function start() {
		const { authorizationUrl } = await startUpstreamOAuth(store, await row(), input, fetchImpl);
		const state = new URL(authorizationUrl).searchParams.get('state');
		assert.ok(state);
		return { ...admin, state, iss: issuer, code: 'fixture-code' };
	}
	async function finish(callback: Callback) {
		await completeUpstreamOAuth(store, await row(), callback, fetchImpl);
	}
	async function connect(response: unknown = token) {
		replies.push(json(response));
		await finish(await start());
	}
	const call = async (run = headers) => withMcpUpstream(store, await row(), run, fetchImpl);
	const summary = async () => upstreamOAuthSummary(await row());
	return { db, store, row, start, finish, connect, call, summary, fetchImpl, requests, replies, advance(ms: number) { now += ms; } };
}

test('static configuration works without a store and cannot override OAuth Authorization', async (t) => {
	const f = await fixture(t);
	const server = { ...await f.row(), authHeaders: '{"aUThorization":"Bearer static"}' };
	assert.deepEqual(await withMcpUpstream(undefined, server, headers), { aUThorization: 'Bearer static' });
	await assert.rejects(startUpstreamOAuth(f.store, server, input, f.fetchImpl), /static Authorization/);
	assert.equal((await f.summary()).status, 'disconnected');
});

test('state is bound to the initiating administrator, callback and issuer, then consumed once before exchange', async (t) => {
	const f = await fixture(t);
	const callback = await f.start();
	assert.equal((await f.summary()).status, 'pending');
	const pending = JSON.parse((await f.row()).upstreamOAuth!).pending;
	assert.equal(pending.state, callback.state);
	for (const value of [pending.state, pending.verifier, input.clientSecret]) {
		assert.ok(!JSON.stringify(await f.summary()).includes(value));
	}
	for (const change of [
		{ principal: 'admin:2' }, { redirectUri: admin.redirectUri + '/other' },
		{ state: callback.state + 'x' }, { iss: 'https://else.example.com' }, { iss: undefined },
	]) {
		await assert.rejects(f.finish({ ...callback, ...change }), /Invalid or expired/);
	}
	assert.equal(f.requests.length, 0);
	f.replies.push(json(token));
	const results = await Promise.allSettled([f.finish(callback), f.finish(callback)]);
	assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
	await assert.rejects(f.finish(callback), /Invalid or expired/);
	assert.equal(f.requests.length, 1);
	assert.equal(f.requests[0].get('grant_type'), 'authorization_code');
	assert.equal(f.requests[0].get('code'), callback.code);
	assert.equal(f.requests[0].get('code_verifier'), pending.verifier);
	assert.equal(JSON.parse((await f.row()).upstreamOAuth!).pending, undefined);
});

test('a detected requirement survives cancellation, expiry and failed exchange without disabling existing calls', async (t) => {
	const f = await fixture(t);
	await f.store.updateServer('s', { authHeaders: '{}' });
	assert.equal(await detectUpstreamOAuth(f.store, await f.row(), f.fetchImpl), 'required');
	const expectRequired = async () => {
		assert.equal((await f.summary()).status, 'required');
		assert.deepEqual(await f.call(), {});
	};
	await expectRequired();
	const denied = await f.start();
	assert.equal((await f.summary()).status, 'pending');
	assert.equal((await f.summary()).needsAuthorization, true);
	assert.deepEqual(await f.call(), {});
	await f.finish({ ...admin, state: denied.state, cancelled: true });
	await expectRequired();
	const expired = await f.start();
	f.advance(600_001);
	await assert.rejects(f.finish(expired), /Invalid or expired/);
	await expectRequired();
	f.replies.push(json({ error: 'invalid_grant' }, 400));
	await assert.rejects(f.finish(await f.start()), /grant rejected/);
	await expectRequired();
	await f.connect();
	assert.equal((await f.summary()).status, 'connected');
	assert.deepEqual(await f.call(), { Authorization: 'Bearer first-access' });
	assert.equal(await detectUpstreamOAuth(f.store, await f.row(), f.fetchImpl), 'skipped');
	await f.start();
	assert.equal((await f.summary()).needsAuthorization, undefined);
	assert.equal((await f.call()).Authorization, 'Bearer first-access');
});

test('first consent keeps static access until a successful exchange, including cancellation, failure and timeout', async (t) => {
	const f = await fixture(t);
	const previous = { 'X-Workspace': 'demo' };
	const denied = await f.start();
	assert.equal((await f.summary()).needsAuthorization, undefined);
	assert.deepEqual(await f.call(), previous);
	await f.finish({ ...admin, state: denied.state, cancelled: true });
	assert.equal((await f.row()).upstreamOAuth, null);
	await assert.rejects(f.finish(denied), /Invalid or expired/);
	const callback = await f.start();
	f.advance(600_001);
	await assert.rejects(f.finish(callback), /Invalid or expired/);
	assert.equal(f.requests.length, 0);
	assert.equal((await f.summary()).status, 'disconnected');
	assert.deepEqual(await f.call(), previous);
	f.replies.push(async () => {
		assert.deepEqual(await f.call(), previous);
		return json({ error: 'invalid_grant' }, 400);
	});
	await assert.rejects(f.finish(await f.start()), /grant rejected/);
	assert.equal((await f.row()).upstreamOAuth, null);
	assert.deepEqual(await f.call(), previous);
	await f.connect();
	assert.equal((await f.call()).Authorization, 'Bearer first-access');
});

test('cancelling reauthorization keeps an existing grant and never downgrades an invalid one to static access', async (t) => {
	const f = await fixture(t);
	await f.connect({ ...token, refresh_token: undefined });
	const active = await f.start();
	await assert.rejects(f.finish({ ...admin, state: 'wrong', cancelled: true }), /Invalid or expired/);
	await f.finish({ ...admin, state: active.state, cancelled: true });
	assert.equal((await f.call()).Authorization, 'Bearer first-access');
	const expired = await f.start();
	f.advance(101_000);
	await assert.rejects(f.call(), /requires authorization/);
	await f.finish({ ...admin, state: expired.state, cancelled: true });
	assert.equal((await f.summary()).status, 'reauthorize');
	await assert.rejects(f.call(), /requires authorization/);
});

test('a stored grant works across repositories and its summary omits credentials', async (t) => {
	const f = await fixture(t);
	await f.connect();
	const server = await f.row();
	const { grant } = JSON.parse(server.upstreamOAuth!);
	assert.equal(grant.client.clientSecret, input.clientSecret);
	assert.equal(grant.accessToken, token.access_token);
	assert.equal(grant.refreshToken, token.refresh_token);
	const summary = upstreamOAuthSummary(server);
	assert.equal(summary.status, 'connected');
	for (const value of [input.clientSecret, token.access_token, token.refresh_token]) {
		assert.ok(!JSON.stringify(summary).includes(value));
	}
	const second = createD1StorageContext(d1(f.db)).repositories.mcpServers;
	const stored = await second.getServerById(server.id);
	assert.ok(stored);
	assert.deepEqual(await withMcpUpstream(second, stored, headers, f.fetchImpl), {
		'X-Workspace': 'demo', Authorization: 'Bearer first-access',
	});
});

test('invalid or misplaced credentials never reach the upstream or appear in errors', async (t) => {
	const f = await fixture(t);
	await f.connect();
	const server = await f.row();
	const run = t.mock.fn(headers);
	for (const patch of [
		{ id: 'other' }, { url: resource + '/changed' }, { upstreamOAuthRevision: 'different' },
		{ upstreamOAuth: 'invalid-secret-data' }, { upstreamOAuth: '' },
	]) {
		const invalid = { ...server, ...patch };
		assert.equal(upstreamOAuthSummary(invalid).status, 'reauthorize');
		await assert.rejects(withMcpUpstream(f.store, invalid, run, f.fetchImpl), (err: Error) => {
			assert.match(err.message, /requires authorization/);
			assert.doesNotMatch(err.message, /invalid-secret-data|first-access|first-refresh/);
			return true;
		});
	}
	assert.equal(run.mock.callCount(), 0);
});

test('database write failures never expose bound authorization data', async (t) => {
	const f = await fixture(t);
	t.mock.method(f.store, 'compareAndSetUpstreamOAuth', async (...args: unknown[]) => {
		throw new Error('Database write failed: ' + JSON.stringify(args));
	});
	await assert.rejects(f.start(), { message: 'Could not save MCP upstream authorization.' });
	assert.equal((await f.summary()).status, 'disconnected');
});

test('a delayed lease claim cannot reuse the refresh token after the lease expires', async (t) => {
	const f = await fixture(t);
	await f.connect();
	f.advance(85_000);
	const snapshot = await f.row();
	const slow = {
		...f.store,
		async compareAndSetUpstreamOAuth(...args: Parameters<typeof f.store.compareAndSetUpstreamOAuth>) {
			f.advance(31_000);
			return f.store.compareAndSetUpstreamOAuth(...args);
		},
	};
	await assert.rejects(withMcpUpstream(slow, snapshot, headers, f.fetchImpl), /being refreshed/);
	assert.equal(f.requests.length, 1);
	f.replies.push(json({ ...token, access_token: 'rotated' }));
	assert.equal((await f.call()).Authorization, 'Bearer rotated');
	assert.equal(f.requests.length, 2);
});

test('concurrent readers share one pre-expiry refresh and retain rotated credentials and narrowed scopes', async (t) => {
	const f = await fixture(t);
	await f.connect({ ...token, scope: 'mcp:tools' });
	f.advance(70_000);
	assert.equal((await f.call()).Authorization, 'Bearer first-access');
	f.advance(15_000);
	f.replies.push(json({ ...token, access_token: 'access-2', refresh_token: 'refresh-2' }));
	const sameSnapshot = await f.row();
	const calls = await Promise.all(Array.from({ length: 6 }, () =>
		withMcpUpstream(f.store, sameSnapshot, headers, f.fetchImpl)));
	assert.ok(calls.every((h) => h.Authorization === 'Bearer access-2'));
	assert.deepEqual((await f.summary()).scopes, ['mcp:tools']);
	for (const access_token of ['access-3', 'access-4']) {
		f.advance(101_000);
		f.replies.push(json({ token_type: 'Bearer', access_token, expires_in: 100 }));
		assert.equal((await f.call()).Authorization, 'Bearer ' + access_token);
	}
	assert.deepEqual(f.requests.slice(1).map((r) => r.get('refresh_token')), ['first-refresh', 'refresh-2', 'refresh-2']);
});

test('a token with no expiry remains valid until 401 and is refreshed and retried just once', async (t) => {
	const f = await fixture(t);
	await f.connect({ ...token, expires_in: undefined });
	assert.equal((await f.summary()).expiresAt, null);
	f.advance(7 * 86_400_000);
	const seen: string[] = [];
	f.replies.push(json({ ...token, access_token: 'replacement' }));
	await f.call(async (target) => {
		seen.push(target.authHeaders.Authorization);
		if (seen.length === 1) throw new McpUpstreamError('Unauthorized', 401);
		return target.authHeaders;
	});
	assert.deepEqual(seen, ['Bearer first-access', 'Bearer replacement']);
	assert.equal(f.requests.length, 2);
});

test('a second 401 requires reauthorization; ambiguous failures never replay the tool', async (t) => {
	const f = await fixture(t);
	await f.connect();
	for (const error of [new McpUpstreamError('Timeout'), new McpUpstreamError('RPC error', 200), new McpUpstreamError('Forbidden', 403)]) {
		const run = t.mock.fn(async () => { throw error; });
		await assert.rejects(f.call(run), error);
		assert.equal(run.mock.callCount(), 1);
	}
	assert.equal(f.requests.length, 1);
	f.replies.push(json({ ...token, access_token: 'replacement' }));
	const reject = t.mock.fn(async () => { throw new McpUpstreamError('Unauthorized', 401); });
	await assert.rejects(f.call(reject), /requires authorization/);
	assert.equal(reject.mock.callCount(), 2);
	assert.equal(f.requests.length, 2);
	assert.equal((await f.summary()).status, 'reauthorize');
});

test('without a refresh token only an unexpired token can be used', async (t) => {
	const f = await fixture(t);
	await f.connect({ ...token, refresh_token: undefined });
	f.advance(95_000);
	assert.equal((await f.call()).Authorization, 'Bearer first-access');
	f.advance(5_000);
	assert.equal((await f.summary()).status, 'reauthorize');
	const run = t.mock.fn(headers);
	await assert.rejects(f.call(run), /requires authorization/);
	assert.equal(run.mock.callCount(), 0);
	assert.equal(f.requests.length, 1);
});

test('temporary failures share a retry delay and only fall back to a still valid access token', async (t) => {
	const f = await fixture(t);
	await f.connect();
	f.advance(85_000);
	f.replies.push(json({ error: 'temporarily_unavailable' }, 503));
	const snapshot = await f.row();
	const calls = await Promise.all(Array.from({ length: 6 }, () => withMcpUpstream(f.store, snapshot, headers, f.fetchImpl)));
	assert.ok(calls.every((h) => h.Authorization === 'Bearer first-access'));
	assert.equal(f.requests.length, 2);
	f.advance(16_000);
	f.replies.push(json({ error: 'temporarily_unavailable' }, 503), json({ error: 'invalid_grant' }, 400));
	const run = t.mock.fn(headers);
	await assert.rejects(f.call(run), /Try again later/);
	await assert.rejects(f.call(run), /Try again later/);
	assert.equal(f.requests.length, 3);
	assert.equal((await f.summary()).refreshable, true);
	f.advance(5_001);
	await assert.rejects(f.call(run), /requires authorization/);
	await assert.rejects(f.call(run), /requires authorization/);
	assert.equal((await f.summary()).status, 'reauthorize');
	assert.equal(f.requests.length, 4);
	assert.equal(run.mock.callCount(), 0);
});

test('a rejected token is never used as fallback when the token service is unavailable', async (t) => {
	const f = await fixture(t);
	await f.connect();
	f.replies.push(json({}, 429));
	const run = t.mock.fn(async () => { throw new McpUpstreamError('Unauthorized', 401); });
	await assert.rejects(f.call(run), /Try again later/);
	await assert.rejects(f.call(run), /Try again later/);
	assert.equal(run.mock.callCount(), 1);
	assert.equal(f.requests.length, 2);
	f.advance(5_001);
	f.replies.push(json({ ...token, access_token: 'replacement' }));
	assert.equal((await f.call()).Authorization, 'Bearer replacement');
});

test('a 401 during the retry delay stops subsequent fallback without repeating the tool', async (t) => {
	const f = await fixture(t);
	await f.connect();
	f.advance(85_000);
	f.replies.push(json({}, 503));
	const run = t.mock.fn(async () => { throw new McpUpstreamError('Unauthorized', 401); });
	await assert.rejects(f.call(run), /Try again later/);
	await assert.rejects(f.call(run), /Try again later/);
	assert.equal(run.mock.callCount(), 1);
	assert.equal(f.requests.length, 2);
});

test('a lost refresh response cannot cause another use of a potentially rotated credential', async (t) => {
	const f = await fixture(t);
	await f.connect();
	f.advance(85_000);
	f.replies.push(async () => { throw new Error('lost response'); });
	assert.equal((await f.call()).Authorization, 'Bearer first-access');
	assert.equal((await f.summary()).refreshable, false);
	f.advance(20_000);
	await assert.rejects(f.call(), /requires authorization/);
	assert.equal(f.requests.length, 2);
});

test('reauthorization blocks an unnecessary early refresh but still serves the old account during the exchange', async (t) => {
	const f = await fixture(t);
	await f.connect();
	const callback = await f.start();
	f.advance(85_000);
	f.replies.push(async () => {
		assert.equal(upstreamOAuthInFlight(await f.row()), true);
		assert.equal((await f.call()).Authorization, 'Bearer first-access');
		return json({ ...token, access_token: 'replacement' });
	});
	await f.finish(callback);
	assert.equal(upstreamOAuthInFlight(await f.row()), false);
	assert.equal((await f.call()).Authorization, 'Bearer replacement');
	assert.deepEqual(f.requests.map((r) => r.get('grant_type')), ['authorization_code', 'authorization_code']);
});

test('a browser callback waits for a concurrent refresh and consumes its code once', async (t) => {
	const f = await fixture(t);
	await f.connect();
	const callback = await f.start();
	f.advance(85_000);
	let finish: Promise<void> | undefined;
	f.replies.push(async () => {
		finish = f.finish(callback);
		return json({ ...token, access_token: 'old-rotated' });
	}, json({ ...token, access_token: 'replacement' }));
	assert.equal((await f.call()).Authorization, 'Bearer old-rotated');
	assert.ok(finish);
	await finish;
	assert.equal((await f.call()).Authorization, 'Bearer replacement');
	assert.deepEqual(f.requests.map((r) => r.get('grant_type')), ['authorization_code', 'refresh_token', 'authorization_code']);
});

test('failed reauthorization leaves the old grant usable and a later authorization supersedes an in-flight callback', async (t) => {
	const f = await fixture(t);
	await f.connect();
	f.replies.push(json({ error: 'invalid_grant' }, 400));
	await assert.rejects(f.finish(await f.start()), /grant rejected/);
	assert.equal((await f.call()).Authorization, 'Bearer first-access');
	f.replies.push(async () => {
		await f.connect({ ...token, access_token: 'new-grant' });
		return json({ ...token, access_token: 'late-grant' });
	});
	await assert.rejects(f.finish(await f.start()), /authorization changed/);
	assert.equal((await f.call()).Authorization, 'Bearer new-grant');
});

test('revocation distinguishes a confirmed grant from no grant', async (t) => {
	const f = await fixture(t);
	assert.equal(await revokeStoredUpstreamOAuth(await f.row(), f.fetchImpl), null);
	await f.connect();
	assert.equal(await disconnectUpstreamOAuth(f.store, await f.row(), f.fetchImpl), true);
});

for (const operation of ['refresh', 'reauthorization']) {
	test(`disconnect during ${operation} clears local access without confirming revocation of a late token`, async (t) => {
		const f = await fixture(t);
		await f.connect();
		const callback = operation === 'reauthorization' ? await f.start() : undefined;
		if (!callback) f.advance(101_000);
		let revoked: boolean | undefined;
		let clearedBeforeReply = false;
		f.replies.push(async () => {
			const current = await f.row();
			assert.equal(upstreamOAuthInFlight(current), true);
			revoked = await disconnectUpstreamOAuth(f.store, current, f.fetchImpl);
			clearedBeforeReply = (await f.row()).upstreamOAuth === null;
			return json({ ...token, access_token: 'late-token' });
		});
		const run = t.mock.fn(headers);
		await assert.rejects(callback ? f.finish(callback) : f.call(run), /authorization changed/);
		assert.equal(clearedBeforeReply, true);
		assert.equal(revoked, false);
		assert.equal(run.mock.callCount(), 0);
		assert.equal((await f.summary()).status, 'disconnected');
		assert.deepEqual(await f.call(), { 'X-Workspace': 'demo' });
	});
}

test('deletion after a refresh lease expires reports unconfirmed revocation', async (t) => {
	const f = await fixture(t);
	await f.connect();
	f.advance(101_000);
	let revoked: boolean | null | undefined;
	f.replies.push(async () => {
		f.advance(31_000);
		const expired = await f.row();
		assert.equal(upstreamOAuthInFlight(expired), false);
		await f.store.deleteServer(expired.id, expired.upstreamOAuthRevision ?? null);
		revoked = await revokeStoredUpstreamOAuth(expired, f.fetchImpl);
		return json({ ...token, access_token: 'late-token' });
	});
	await assert.rejects(f.call(), /authorization changed/);
	assert.equal(revoked, false);
});

test('an old 401 cannot replay a tool against a replacement account at the same URL', async (t) => {
	const f = await fixture(t);
	await f.connect();
	const seen: string[] = [];
	await assert.rejects(f.call(async (target) => {
		seen.push(target.authHeaders.Authorization);
		if (seen.length === 1) {
			await f.connect({ ...token, access_token: 'new-account' });
			throw new McpUpstreamError('Unauthorized', 401);
		}
		return target.authHeaders;
	}), /authorization changed/);
	assert.deepEqual(seen, ['Bearer first-access']);
	assert.equal((await f.call()).Authorization, 'Bearer new-account');
});

test('concurrent 401s on the same grant can each replay once after a single token rotation', async (t) => {
	const f = await fixture(t);
	await f.connect();
	f.replies.push(json({ ...token, access_token: 'rotated' }));
	const snapshot = await f.row();
	const run = t.mock.fn(async (target: McpUpstreamTarget) => {
		if (target.authHeaders.Authorization === 'Bearer first-access') throw new McpUpstreamError('Unauthorized', 401);
		return target.authHeaders.Authorization;
	});
	const results = await Promise.all(Array.from({ length: 3 }, () => withMcpUpstream(f.store, snapshot, run, f.fetchImpl)));
	assert.deepEqual(results, Array(3).fill('Bearer rotated'));
	assert.equal(run.mock.callCount(), 6);
	assert.deepEqual(f.requests.map((r) => r.get('grant_type')), ['authorization_code', 'refresh_token']);
});
