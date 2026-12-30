import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { GET } from './oauth/callback/route';
import { consumeUpstreamOAuth, rememberUpstreamOAuth, upstreamOAuthInput } from './mcp-upstream-oauth';

function tab() {
	const values = new Map<string, string>();
	return {
		getItem: (key: string) => values.get(key) ?? null,
		setItem: (key: string, value: string) => { values.set(key, value); },
		removeItem: (key: string) => { values.delete(key); },
		values,
	};
}

const server = { id: 'mcp-123', slug: 'team-a' };
const authorization = 'https://accounts.example/authorize?state=random&client_id=client&scope=mcp';
const params = new URLSearchParams({ state: 'random', code: 'one-use', iss: 'https://accounts.example' });

describe('MCP upstream authorization', () => {
	it('only sends an explicit authentication method for a registered client with a secret', () => {
		const form = new FormData();
		const redirectUri = 'https://gateway.example/gateway/mcp/oauth/callback';
		assert.deepEqual(upstreamOAuthInput(form, redirectUri), { scopes: '', redirectUri });
		form.set('clientId', 'web');
		form.set('clientSecret', 'secret');
		form.set('tokenEndpointAuthMethod', '');
		assert.deepEqual(upstreamOAuthInput(form, redirectUri), { scopes: '', redirectUri, clientId: 'web', clientSecret: 'secret' });
		for (const method of ['client_secret_basic', 'client_secret_post']) {
			form.set('tokenEndpointAuthMethod', method);
			assert.equal(upstreamOAuthInput(form, redirectUri).tokenEndpointAuthMethod, method);
		}
		form.delete('clientSecret');
		assert.deepEqual(upstreamOAuthInput(form, redirectUri), { scopes: '', redirectUri, clientId: 'web' });
	});
	it('binds to the initiating tab and server, consumes the state once and restores the correct service', () => {
		const storage = tab();
		assert.equal(rememberUpstreamOAuth(storage, server, authorization), authorization);
		assert.deepEqual(JSON.parse([...storage.values.values()][0]), { ...server, state: 'random' });
		assert.equal(consumeUpstreamOAuth(tab(), params), null);
		assert.equal(consumeUpstreamOAuth(storage, new URLSearchParams('state=other&code=x')), null);
		assert.equal(consumeUpstreamOAuth(storage, new URLSearchParams('state=random&state=x&code=x')), null);
		assert.deepEqual(consumeUpstreamOAuth(storage, params), {
			back: '/gateway/mcp?server=team-a',
			endpoint: '/api/admin/mcp-servers/mcp-123/oauth/complete',
			body: { code: 'one-use', state: 'random', iss: 'https://accounts.example' },
		});
		assert.equal(consumeUpstreamOAuth(storage, params), null);
	});
	it('sends only the bound state and cancellation flag when the user denies authorization', () => {
		const storage = tab();
		rememberUpstreamOAuth(storage, server, authorization);
		const denied = new URLSearchParams('state=random&error=access_denied&iss=https://accounts.example&error_description=private');
		assert.equal(consumeUpstreamOAuth(tab(), denied), null);
		assert.deepEqual(consumeUpstreamOAuth(storage, denied), {
			back: '/gateway/mcp?server=team-a',
			endpoint: '/api/admin/mcp-servers/mcp-123/oauth/complete',
			body: { state: 'random', cancelled: true },
		});
		assert.equal(consumeUpstreamOAuth(storage, denied), null);
	});
	it('does not submit ambiguous or incomplete responses', () => {
		for (const suffix of [
			'&error=access_denied&code=x', '&error=access_denied&code=', '&error=access_denied&error=access_denied',
			'&error=server_error', '&code=x&code=y', '&code=x&iss=a&iss=b', '',
		]) {
			const storage = tab();
			rememberUpstreamOAuth(storage, server, authorization);
			const flow = consumeUpstreamOAuth(storage, new URLSearchParams('state=random' + suffix));
			assert.deepEqual(flow, { back: '/gateway/mcp?server=team-a', error: 'failed' });
			assert.equal(consumeUpstreamOAuth(storage, params), null);
		}
	});
	it('only navigates to HTTPS or local authorization endpoints with a single state', () => {
		for (const url of ['https://accounts.example', 'javascript:alert(1)?state=x', 'http://accounts.example/?state=x',
			'https://user@accounts.example/?state=x', authorization + '&state=two']) {
			assert.throws(() => rememberUpstreamOAuth(tab(), server, url));
		}
		const local = 'http://127.0.0.1:9090/authorize?state=random';
		assert.equal(rememberUpstreamOAuth(tab(), server, local), local);
	});
	it('keeps codes out of subsequent network requests and drops unrelated callback fields', () => {
		const response = GET(new Request(`https://admin.example/gateway/mcp/oauth/callback?${params}&next=https://other&token=no`));
		assert.equal(response.status, 303);
		assert.equal(response.headers.get('cache-control'), 'no-store');
		assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
		assert.equal(response.headers.get('location'), '/gateway/mcp/oauth/finish#' + params.toString());
	});
});
