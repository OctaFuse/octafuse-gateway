import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseBasicClientCredentials } from '../lib/oauth-server';
import {
	McpOAuthGrantError,
	McpOAuthTransientError,
	detectMcpOAuth,
	exchangeMcpOAuth,
	prepareMcpOAuth,
	revokeMcpOAuth,
	type McpOAuthClient,
	type PrepareMcpOAuthInput,
} from './oauth-protocol';

const issuer = 'https://media.example.com';
const resource = issuer + '/mcp';
const protectedUrl = issuer + '/.well-known/oauth-protected-resource/mcp';
const metadataUrl = issuer + '/.well-known/oauth-authorization-server';
const input: PrepareMcpOAuthInput = {
	url: resource,
	redirectUri: 'http://127.0.0.1:8789/gateway/mcp/oauth/callback',
	state: 'one-time-state',
	verifier: 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk', // RFC 7636 Appendix B
	scopes: ['mcp:tools', 'assets:read'],
};
const resourceMetadata = {
	resource,
	authorization_servers: [issuer],
	scopes_supported: ['mcp:tools', 'assets:read', 'assets:write'],
};
const serverMetadata = {
	issuer,
	authorization_endpoint: issuer + '/oauth/authorize',
	token_endpoint: issuer + '/oauth/token',
	registration_endpoint: issuer + '/oauth/register',
	code_challenge_methods_supported: ['S256'],
	grant_types_supported: ['authorization_code', 'refresh_token'],
	authorization_response_iss_parameter_supported: true,
	token_endpoint_auth_methods_supported: ['none', 'client_secret_post'],
};
const client: McpOAuthClient = {
	issuer, requireIssuer: true, resource, redirectUri: input.redirectUri, scopes: input.scopes,
	tokenEndpoint: serverMetadata.token_endpoint, authMethod: 'none', clientId: 'registered',
};

function mock(responses: Response[]) {
	const calls: { url: string; init: RequestInit; headers: Headers }[] = [];
	const fetchImpl: typeof fetch = async (url, init = {}) => {
		calls.push({ url: String(url), init, headers: new Headers(init.headers) });
		const next = responses.shift();
		if (!next) throw new Error('Unexpected fetch');
		return next;
	};
	return { calls, fetchImpl };
}

function unauthorized(challenge = '') {
	return new Response(null, { status: 401, headers: { 'WWW-Authenticate': challenge } });
}

function json(body: unknown, status = 200) {
	return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

describe('MCP upstream OAuth detection', () => {
	it('only probes initialize and matching resource metadata, anonymously and within one timeout', async () => {
		const metadata = issuer + '/metadata';
		const { calls, fetchImpl } = mock([
			unauthorized('Bearer resource_metadata="' + metadata + '"'),
			json({ ...resourceMetadata, authorization_servers: ['https://auth.example.com/tenant'] }),
		]);
		assert.equal(await detectMcpOAuth(resource, fetchImpl), 'required');
		assert.deepEqual(calls.map(({ url, init }) => [url, init.method ?? 'GET']), [[resource, 'POST'], [metadata, 'GET']]);
		assert.equal(JSON.parse(String(calls[0].init.body)).method, 'initialize');
		assert.ok(calls[0].init.signal && calls[0].init.signal === calls[1].init.signal);
		for (const { init, headers } of calls) {
			assert.equal('credentials' in init && init.credentials, 'omit');
			assert.equal(init.redirect, 'manual');
			assert.deepEqual([...headers.keys()].filter((key) => !['accept', 'content-type'].includes(key)), []);
		}
	});

	it('recognizes the well-known resource paths when a 401 omits the challenge', async () => {
		const { calls, fetchImpl } = mock([unauthorized(), json({}, 404), json({ ...resourceMetadata, resource: issuer })]);
		assert.equal(await detectMcpOAuth(resource, fetchImpl), 'required');
		assert.deepEqual(calls.map(({ url }) => url), [resource, protectedUrl, issuer + '/.well-known/oauth-protected-resource']);
	});

	it('confirms direct access only after an initialize success, without fetching a catalog', async () => {
		const reply = { jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-06-18' } };
		const sse = new Response('data: ' + JSON.stringify(reply) + '\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
		for (const response of [json(reply), sse]) {
			const { calls, fetchImpl } = mock([response]);
			assert.equal(await detectMcpOAuth(resource, fetchImpl), 'direct');
			assert.equal(calls.length, 1);
		}
		for (const response of [
			json({ ...reply, id: 2 }), json({ ...reply, error: { code: -32601 } }),
			json({}), new Response('<html/>'), new Response(null, { status: 204 }),
		]) {
			assert.equal(await detectMcpOAuth(resource, mock([response]).fetchImpl), 'unknown');
		}
	});

	it('does not mistake a denial, Basic, an unrelated resource or an invalid issuer for OAuth', async () => {
		for (const responses of [
			[unauthorized('Basic realm="API"')], [json({}, 403)], [unauthorized(), json({}, 404), json({}, 404)],
			[unauthorized('Bearer resource_metadata="https://else.example.com/doc"')],
			[unauthorized(), json({ ...resourceMetadata, resource: issuer + '/different' })],
			[unauthorized(), json({ ...resourceMetadata, authorization_servers: ['https://127.0.0.1'] })],
			[unauthorized(), json({ ...resourceMetadata, authorization_servers: [issuer + '?q=1'] })],
			[unauthorized(), json({ ...resourceMetadata, authorization_servers: [] })],
		]) {
			const count = responses.length;
			const { calls, fetchImpl } = mock(responses);
			assert.equal(await detectMcpOAuth(resource, fetchImpl), 'unauthorized');
			assert.equal(calls.length, count);
		}
	});

	it('skips unsupported URLs and never forwards query parameters or follows redirects', async () => {
		const { calls, fetchImpl } = mock([]);
		for (const url of [resource + '?key=value', resource + '#fragment', 'https://name:secret@example.com/mcp', 'http://example.com']) {
			assert.equal(await detectMcpOAuth(url, fetchImpl), 'unknown');
		}
		assert.equal(calls.length, 0);
		const redirect = () => new Response(null, { status: 302, headers: { Location: issuer + '/login' } });
		for (const responses of [
			[redirect()], [json({}, 500)], [unauthorized(), redirect()], [unauthorized(), json({}, 503)],
			[unauthorized('Bearer resource_metadata="' + issuer + '/metadata?key=value"')],
		]) {
			const count = responses.length;
			const probe = mock(responses);
			assert.equal(await detectMcpOAuth(resource, probe.fetchImpl), 'unknown');
			assert.equal(probe.calls.length, count);
		}
		assert.equal(await detectMcpOAuth(resource, async () => { throw new Error('timeout'); }), 'unknown');
	});
});

describe('MCP upstream OAuth discovery and registration', () => {
	it('revalidates catalog metadata and uses the requested scope for registration and consent', async () => {
		const hint = { metadata: issuer + '/catalog-metadata', scope: 'mcp:tools' };
		const initialize = () => json({ jsonrpc: '2.0', id: 1, result: {} });
		const params = { ...input, scopes: [] };
		const { calls, fetchImpl } = mock([
			initialize(), json(resourceMetadata), json(serverMetadata), json({ client_id: 'web' }, 201),
		]);
		const { authorizationUrl } = await prepareMcpOAuth(params, fetchImpl, hint);
		assert.equal(calls[1].url, hint.metadata);
		assert.equal(JSON.parse(String(calls[3].init.body)).scope, hint.scope);
		assert.equal(new URL(authorizationUrl).searchParams.get('scope'), hint.scope);

		const changed = mock([initialize(), json({ ...resourceMetadata, resource: issuer + '/different' })]);
		await assert.rejects(prepareMcpOAuth(params, changed.fetchImpl, hint), /protected resource mismatch/);
		assert.equal(changed.calls.length, 2);
	});

	it('uses a challenge, DCR and S256 and keeps an explicit scope narrower than advertised scopes', async () => {
		const metadata = issuer + '/metadata';
		const { calls, fetchImpl } = mock([
			unauthorized('Bearer resource_metadata="' + metadata + '", scope="mcp:tools assets:read assets:write"'),
			json(resourceMetadata),
			json(serverMetadata),
			json({ client_id: client.clientId, token_endpoint_auth_method: 'none' }, 201),
		]);
		const prepared = await prepareMcpOAuth(input, fetchImpl);
		assert.deepEqual(calls.map((call) => call.url), [resource, metadata, metadataUrl, serverMetadata.registration_endpoint]);
		assert.equal(JSON.parse(String(calls[0].init.body)).method, 'initialize');
		assert.ok(calls.every(({ init, headers }) => init.redirect === 'manual' && init.signal && !headers.has('authorization')));
		const registration = JSON.parse(String(calls[3].init.body));
		assert.deepEqual(registration.redirect_uris, [input.redirectUri]);
		assert.deepEqual(registration.grant_types, ['authorization_code', 'refresh_token']);
		assert.equal(registration.token_endpoint_auth_method, 'none');
		assert.equal(registration.scope, 'mcp:tools assets:read');
		assert.deepEqual(prepared.client, { ...client, clientSecret: undefined });
		const params = new URL(prepared.authorizationUrl).searchParams;
		assert.equal(params.get('resource'), resource);
		assert.equal(params.get('state'), input.state);
		assert.equal(params.get('client_id'), client.clientId);
		assert.equal(params.get('response_type'), 'code');
		assert.equal(params.get('scope'), 'mcp:tools assets:read');
		assert.equal(params.get('code_challenge_method'), 'S256');
		assert.equal(params.get('code_challenge'), 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
		assert.equal(params.has('code_verifier'), false);
	});

	it('uses confidential Basic and requests only the code grant when optional capabilities are omitted', async () => {
		const defaults = { ...serverMetadata, token_endpoint_auth_methods_supported: undefined, grant_types_supported: undefined };
		const { calls, fetchImpl } = mock([
			unauthorized(), json(resourceMetadata), json(defaults), json({ client_id: 'web', client_secret: 'private' }, 201),
		]);
		const prepared = await prepareMcpOAuth(input, fetchImpl);
		const registration = JSON.parse(String(calls[3].init.body));
		assert.equal(registration.token_endpoint_auth_method, 'client_secret_basic');
		assert.deepEqual(registration.grant_types, ['authorization_code']);
		assert.equal(prepared.client.authMethod, 'client_secret_basic');
		assert.equal(prepared.client.clientSecret, 'private');
	});

	it('honors a registered client authentication method only with credentials and server support', async () => {
		const metadata = { ...serverMetadata, token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'] };
		const registered = { ...input, clientId: 'app', clientSecret: 'secret' };
		const prepare = (params: PrepareMcpOAuthInput, server = metadata) =>
			prepareMcpOAuth(params, mock([unauthorized(), json(resourceMetadata), json(server)]).fetchImpl);
		assert.equal((await prepare(registered)).client.authMethod, 'client_secret_basic');
		const post = { ...registered, tokenEndpointAuthMethod: 'client_secret_post' } as const;
		assert.equal((await prepare(post)).client.authMethod, 'client_secret_post');
		await assert.rejects(prepare({ ...post, clientSecret: undefined }), /requires a client ID and secret/);
		await assert.rejects(prepare(post, { ...metadata, token_endpoint_auth_methods_supported: ['client_secret_basic'] }), /not supported/);
	});

	it('falls back to OpenID discovery for blocked or missing metadata, without bypassing issuer or PKCE checks', async () => {
		const oidc = issuer + '/.well-known/openid-configuration';
		for (const response of [json({}, 403), new Response('<html/>', { headers: { 'Content-Type': 'text/html' } }), json({})]) {
			const { calls, fetchImpl } = mock([unauthorized(), json(resourceMetadata), response, json(serverMetadata)]);
			await prepareMcpOAuth({ ...input, clientId: 'public' }, fetchImpl);
			assert.deepEqual(calls.map((call) => call.url), [resource, protectedUrl, metadataUrl, oidc]);
		}
		for (const response of [
			json({ ...serverMetadata, issuer: issuer + '/different' }),
			json({ ...serverMetadata, code_challenge_methods_supported: [] }),
			new Response(null, { status: 302, headers: { Location: oidc } }),
		]) {
			const { calls, fetchImpl } = mock([unauthorized(), json(resourceMetadata), response, json(serverMetadata)]);
			await assert.rejects(prepareMcpOAuth({ ...input, clientId: 'public' }, fetchImpl));
			assert.equal(calls.length, 3);
		}
	});

	it('supports a separate issuer with tenant path and OpenID discovery, skipping DCR for pre-registration', async () => {
		const origin = 'https://auth.example.com';
		const tenant = origin + '/tenant';
		const { calls, fetchImpl } = mock([
			unauthorized('Bearer scope="minimal"'),
			json({ ...resourceMetadata, authorization_servers: [tenant] }),
			json({}, 404), json({}, 404),
			json({
				...serverMetadata,
				issuer: tenant,
				authorization_endpoint: tenant + '/authorize?ui=login',
				token_endpoint: tenant + '/token',
				registration_endpoint: undefined,
			}),
		]);
		const prepared = await prepareMcpOAuth({ ...input, scopes: [], clientId: 'web', clientSecret: 'private' }, fetchImpl);
		assert.deepEqual(calls.map((call) => call.url), [
			resource, protectedUrl,
			origin + '/.well-known/oauth-authorization-server/tenant',
			origin + '/.well-known/openid-configuration/tenant',
			tenant + '/.well-known/openid-configuration',
		]);
		assert.equal(prepared.client.authMethod, 'client_secret_post');
		assert.deepEqual(prepared.client.scopes, ['minimal']);
		assert.equal(new URL(prepared.authorizationUrl).searchParams.get('ui'), 'login');
		assert.ok(!prepared.authorizationUrl.includes('private'));
	});

	it('tries root metadata after the path and falls back to advertised scopes', async () => {
		const { calls, fetchImpl } = mock([
			unauthorized(), json({}, 404), json({ ...resourceMetadata, resource: issuer }), json(serverMetadata),
		]);
		const prepared = await prepareMcpOAuth({ ...input, clientId: 'public', scopes: [] }, fetchImpl);
		assert.equal(calls[2].url, issuer + '/.well-known/oauth-protected-resource');
		assert.deepEqual(prepared.client.scopes, resourceMetadata.scopes_supported);
		assert.equal(prepared.client.resource, issuer);
	});

	it('refuses mismatched resources, issuer substitution, unsafe discovery destinations and PKCE downgrade', async () => {
		for (const responses of [
			[unauthorized('Bearer resource_metadata="https://other.example.com/doc"')],
			[unauthorized(), json({ ...resourceMetadata, resource: issuer + '/different' })],
			[unauthorized(), json({ ...resourceMetadata, authorization_servers: ['https://127.0.0.1'] })],
			[unauthorized(), json({ ...resourceMetadata, authorization_servers: ['https://service.internal.'] })],
			[unauthorized(), json(resourceMetadata), json({ ...serverMetadata, issuer: issuer + '/other' })],
			[unauthorized(), json(resourceMetadata), json({ ...serverMetadata, token_endpoint: 'https://other.example.com/token' })],
			[unauthorized(), json(resourceMetadata), json({ ...serverMetadata, registration_endpoint: 'https://169.254.169.254' })],
			[unauthorized(), json(resourceMetadata), json({ ...serverMetadata, code_challenge_methods_supported: ['plain'] })],
			[unauthorized(), json(resourceMetadata), json({ ...serverMetadata, code_challenge_methods_supported: undefined })],
			[unauthorized(), new Response(null, { status: 302, headers: { Location: 'https://other.example.com' } })],
			[unauthorized(), json({ ...resourceMetadata, name: 'x'.repeat(65536) })],
		]) {
			const count = responses.length;
			const { calls, fetchImpl } = mock(responses);
			await assert.rejects(prepareMcpOAuth(input, fetchImpl));
			assert.equal(calls.length, count);
		}
	});
});

describe('MCP upstream OAuth token endpoint', () => {
	it('passes the resource and verifier, calculates expiration, and preserves negotiated scopes and refresh token', async () => {
		const { calls, fetchImpl } = mock([json({
			token_type: 'Bearer', access_token: 'issued', refresh_token: 'rotate', scope: 'mcp:tools', expires_in: 60,
		})]);
		const start = Date.now();
		const tokens = await exchangeMcpOAuth(client, { code: 'grant', verifier: input.verifier }, fetchImpl);
		assert.ok(tokens.expiresAt && tokens.expiresAt >= start + 60000 && tokens.expiresAt <= Date.now() + 60000);
		assert.equal(tokens.accessToken, 'issued');
		assert.equal(tokens.refreshToken, 'rotate');
		assert.deepEqual(tokens.scopes, ['mcp:tools']);
		assert.equal(calls[0].url, client.tokenEndpoint);
		assert.equal(calls[0].init.redirect, 'manual');
		assert.deepEqual(Object.fromEntries(new URLSearchParams(String(calls[0].init.body))), {
			resource, grant_type: 'authorization_code', client_id: client.clientId,
			code: 'grant', code_verifier: input.verifier, redirect_uri: input.redirectUri,
		});
	});

	it('authenticates client_secret_basic and client_secret_post refreshes without resending the code or verifier', async () => {
		for (const authMethod of ['client_secret_basic', 'client_secret_post'] as const) {
			const { calls, fetchImpl } = mock([json({ token_type: 'bearer', access_token: 'fresh' })]);
			const credentials = { clientId: 'client:id', clientSecret: 'secret value +&' };
			const tokens = await exchangeMcpOAuth({ ...client, authMethod, ...credentials }, { refreshToken: 'old' }, fetchImpl);
			assert.deepEqual(tokens, { accessToken: 'fresh', expiresAt: null });
			const form = new URLSearchParams(String(calls[0].init.body));
			assert.equal(form.get('grant_type'), 'refresh_token');
			assert.equal(form.get('refresh_token'), 'old');
			assert.equal(form.get('resource'), client.resource);
			assert.equal(form.has('code_verifier'), false);
			assert.equal(form.has('code'), false);
			if (authMethod === 'client_secret_basic') {
				assert.deepEqual(parseBasicClientCredentials(calls[0].headers.get('authorization')), credentials);
				assert.equal(form.has('client_secret'), false);
			} else {
				assert.equal(form.get('client_secret'), credentials.clientSecret);
				assert.equal(calls[0].headers.has('authorization'), false);
			}
		}
	});

	it('distinguishes rejected, temporary and unknown token outcomes and masks provider details', async () => {
		const grant = { refreshToken: 'sensitive' };
		for (const [response, kind] of [
			[json({ error: 'invalid_grant' }, 400), McpOAuthGrantError],
			[json({ error: 'invalid_client' }, 401), McpOAuthGrantError],
			[json({ error: 'invalid_grant' }, 503), McpOAuthTransientError],
			[new Response('sensitive', { status: 502 }), Error],
			[new Response(null, { status: 504 }), Error],
			[json({ error: 'server_error' }, 500), McpOAuthTransientError],
			[new Response(null, { status: 429 }), McpOAuthTransientError],
			[json({ error: 'temporarily_unavailable' }, 400), McpOAuthTransientError],
			[json({ error: 'sensitive' }, 400), Error],
			[new Response('sensitive'), Error],
		] as const) {
			const { fetchImpl } = mock([response]);
			await assert.rejects(exchangeMcpOAuth(client, grant, fetchImpl), (e: Error) =>
				e.constructor === kind && !e.message.includes('sensitive'));
		}
		await assert.rejects(exchangeMcpOAuth(client, grant, async () => { throw new Error('sensitive'); }),
			(e: Error) => e.constructor === Error && !e.message.includes('sensitive'));
	});

	it('rejects unsafe token types, invalid expiration and token redirects', async () => {
		for (const response of [
			json({ token_type: 'DPoP', access_token: 'invalid' }),
			json({ token_type: 'Bearer', access_token: 'token\r\nx: bad' }),
			json({ token_type: 'Bearer', access_token: 'token', expires_in: -5 }),
			new Response(null, { status: 307, headers: { Location: 'https://other.example.com/token' } }),
		]) {
			const { calls, fetchImpl } = mock([response]);
			await assert.rejects(exchangeMcpOAuth(client, { refreshToken: 'old' }, fetchImpl));
			assert.equal(calls.length, 1);
		}
	});
});

describe('MCP upstream OAuth revocation', () => {
	const revocationEndpoint = issuer + '/oauth/revoke';
	const tokens = { accessToken: 'access', refreshToken: 'refresh', expiresAt: null };

	it('discovers the optional endpoint and revokes only the refresh token with client authentication', async () => {
		const { calls, fetchImpl } = mock([
			unauthorized(), json(resourceMetadata), json({ ...serverMetadata, revocation_endpoint: revocationEndpoint }),
			new Response(null, { status: 200 }),
		]);
		const prepared = await prepareMcpOAuth({ ...input, clientId: 'web', clientSecret: 'private' }, fetchImpl);
		assert.equal(prepared.client.revocationEndpoint, revocationEndpoint);
		assert.equal(await revokeMcpOAuth(prepared.client, tokens, fetchImpl), true);
		assert.equal(calls.length, 4);
		assert.equal(calls[3].url, revocationEndpoint);
		assert.equal(calls[3].init.method, 'POST');
		assert.equal(calls[3].headers.get('content-type'), 'application/x-www-form-urlencoded');
		assert.deepEqual(Object.fromEntries(new URLSearchParams(String(calls[3].init.body))), {
			token: 'refresh', token_type_hint: 'refresh_token', client_id: 'web', client_secret: 'private',
		});
	});

	it('falls back to an access token when there is no refresh token and ignores the response body', async () => {
		const { calls, fetchImpl } = mock([new Response('ignored')]);
		const revoked = await revokeMcpOAuth({ ...client, revocationEndpoint }, { ...tokens, refreshToken: undefined }, fetchImpl);
		assert.equal(revoked, true);
		assert.deepEqual(Object.fromEntries(new URLSearchParams(String(calls[0].init.body))), {
			token: 'access', token_type_hint: 'access_token', client_id: client.clientId,
		});
	});

	it('ignores untrusted revocation metadata and does not send tokens to missing or untrusted endpoints', async () => {
		const untrusted = 'https://other.example.com/oauth/revoke';
		const { calls, fetchImpl } = mock([
			unauthorized(), json(resourceMetadata), json({ ...serverMetadata, revocation_endpoint: untrusted }),
		]);
		const prepared = await prepareMcpOAuth({ ...input, clientId: 'web' }, fetchImpl);
		assert.equal(prepared.client.revocationEndpoint, undefined);
		assert.equal(await revokeMcpOAuth(prepared.client, tokens, fetchImpl), false);
		assert.equal(await revokeMcpOAuth({ ...client, revocationEndpoint: untrusted }, tokens, fetchImpl), false);
		assert.equal(calls.length, 3);
	});

	it('does not follow redirects, throw or expose errors when revocation fails', async () => {
		const { calls, fetchImpl } = mock([new Response(null, { status: 307 }), json({ error: 'sensitive' }, 503)]);
		const configured = { ...client, revocationEndpoint };
		assert.equal(await revokeMcpOAuth(configured, tokens, fetchImpl), false);
		assert.equal(await revokeMcpOAuth(configured, tokens, fetchImpl), false);
		assert.equal(await revokeMcpOAuth(configured, tokens, async () => { throw new Error('sensitive'); }), false);
		assert.equal(calls.length, 2);
		assert.ok(calls.every(({ init }) => init.redirect === 'manual'));
	});
});
