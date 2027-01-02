import type { PrepareMcpOAuthInput } from '@octafuse/core';
import type { ServerSummary } from './mcp-types';
import { mcpWorkspaceSearch } from './mcp-workspace-location';

export const UPSTREAM_OAUTH_CALLBACK = '/gateway/mcp/oauth/callback';
const PENDING_KEY = 'octafuse.mcp.upstream-oauth';

export function needsUpstreamAuthorization(auth: ServerSummary['upstreamOAuth']) {
	return auth?.status === 'required' || auth?.status === 'reauthorize' ||
		(auth?.status === 'pending' && auth.needsAuthorization === true);
}

export function hasStaticAuthorization(server: Pick<ServerSummary, 'authHeaderNames'>) {
	return server.authHeaderNames.some((key) => key.toLowerCase() === 'authorization');
}

export type UpstreamOAuthInput = Pick<PrepareMcpOAuthInput, 'clientId' | 'clientSecret' | 'redirectUri' | 'tokenEndpointAuthMethod'> & {
	scopes: string;
};

export function upstreamOAuthInput(form: FormData, redirectUri: string): UpstreamOAuthInput {
	const clientId = String(form.get('clientId') ?? '').trim();
	const clientSecret = String(form.get('clientSecret') ?? '');
	const method = form.get('tokenEndpointAuthMethod');
	const input: UpstreamOAuthInput = { scopes: String(form.get('scopes') ?? '').trim(), redirectUri };
	if (clientId) input.clientId = clientId;
	if (clientSecret) input.clientSecret = clientSecret;
	if (clientId && clientSecret && (method === 'client_secret_basic' || method === 'client_secret_post')) {
		input.tokenEndpointAuthMethod = method;
	}
	return input;
}

export function rememberUpstreamOAuth(
	storage: Pick<Storage, 'setItem'>,
	server: Pick<ServerSummary, 'id' | 'slug'>,
	authorizationUrl: string,
) {
	const url = new URL(authorizationUrl);
	const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
	const states = url.searchParams.getAll('state');
	if (
		(url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) ||
		url.username || url.password || !states[0] || states.length !== 1
	) throw new Error('Invalid authorization URL');

	// Only keep the tab binding. Credentials and the PKCE verifier stay out of browser storage.
	storage.setItem(PENDING_KEY, JSON.stringify({ id: server.id, slug: server.slug, state: states[0] }));
	return url.href;
}

export function consumeUpstreamOAuth(
	storage: Pick<Storage, 'getItem' | 'removeItem'>,
	params: URLSearchParams,
) {
	const pending = JSON.parse(storage.getItem(PENDING_KEY) ?? 'null');
	const state = params.get('state');
	if (!state || params.getAll('state').length !== 1 || pending?.state !== state ||
		typeof pending.id !== 'string' || !/^[\w-]+$/.test(pending.id) || typeof pending.slug !== 'string') {
		return null;
	}
	storage.removeItem(PENDING_KEY);
	const back = '/gateway/mcp' + mcpWorkspaceSearch('', pending.slug);
	const endpoint = `/api/admin/mcp-servers/${pending.id}/oauth/complete`;
	const code = params.get('code');
	const iss = params.get('iss');
	if (params.getAll('iss').length > 1 || params.getAll('error').length > 1) return { back, error: 'failed' } as const;
	if (params.get('error') === 'access_denied' && !params.has('code')) {
		return { back, endpoint, body: { state, cancelled: true } } as const;
	}
	if (params.has('error') || !code || params.getAll('code').length !== 1) return { back, error: 'failed' } as const;
	return { back, endpoint, body: { code, state, ...(iss !== null && { iss }) } } as const;
}
