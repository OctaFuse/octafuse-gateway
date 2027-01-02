import { clientIdMetadataUrlProblem } from '../lib/oauth-client-metadata';
import { MCP_OAUTH_PROTECTED_RESOURCE_PATH } from '../lib/mcp-oauth-system-config';
import { isTokenEndpointAuthMethod, isValidCodeVerifier, s256Challenge, type OAuthTokenEndpointAuthMethod } from '../lib/oauth-server';
import { assertMcpUpstreamUrl } from './url-guard';

export type McpOAuthClient = {
	resource: string;
	issuer: string;
	requireIssuer: boolean;
	redirectUri: string;
	scopes: string[];
	tokenEndpoint: string;
	revocationEndpoint?: string;
	clientId: string;
	clientSecret?: string;
	authMethod: OAuthTokenEndpointAuthMethod;
};

export type McpOAuthTokens = {
	accessToken: string;
	refreshToken?: string;
	expiresAt: number | null;
	scopes?: string[];
};

export type PrepareMcpOAuthInput = {
	url: string;
	redirectUri: string;
	scopes: string[];
	clientId?: string;
	clientSecret?: string;
	tokenEndpointAuthMethod?: 'client_secret_basic' | 'client_secret_post';
	state: string;
	verifier: string;
};

export class McpOAuthGrantError extends Error {}
/** The token endpoint reported a temporary error. A lost response has an unknown outcome. */
export class McpOAuthTransientError extends Error {}

class MetadataUnavailable extends Error {}

type Document = Record<string, unknown>;
const MAX_BYTES = 64 * 1024;

function requiredString(value: unknown, name: string): string {
	if (typeof value !== 'string' || !value.trim() || /[\u0000-\u001f\u007f]/.test(value)) {
		throw new Error('Missing or invalid OAuth ' + name);
	}
	return value;
}

function scopeList(value: unknown): string[] {
	if (!Array.isArray(value) || value.some((v) => typeof v !== 'string' || !/^[\x21\x23-\x5b\x5d-\x7e]+$/.test(v))) {
		throw new Error('Invalid OAuth scopes');
	}
	return [...new Set<string>(value)];
}

function oauthUrl(raw: unknown): URL {
	const value = requiredString(raw, 'URL');
	if (value.includes('#') || /[\s\\]/.test(value)) throw new Error('Invalid OAuth URL');
	return assertMcpUpstreamUrl(value);
}

function checkOrigin(url: URL, configured: URL): void {
	// A remote discovery document cannot opt the gateway into a local development origin.
	if (url.origin === configured.origin && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return;
	if (url.hostname.endsWith('.') || clientIdMetadataUrlProblem(url.origin + '/oauth')) {
		throw new Error('OAuth discovery requires a public HTTPS domain on the default port');
	}
}

function sameOrigin(raw: unknown, expected: URL): URL {
	const url = oauthUrl(raw);
	if (url.origin !== expected.origin) throw new Error('Unexpected OAuth endpoint origin');
	return url;
}

async function request(fetchImpl: typeof fetch, url: string, init: RequestInit = {}): Promise<Response> {
	let response: Response;
	try {
		response = await fetchImpl(url, {
			headers: { Accept: 'application/json' },
			...init,
			redirect: 'manual',
			signal: AbortSignal.timeout(10_000),
		});
	} catch {
		throw new Error('OAuth request failed or timed out');
	}
	if (response.status >= 300 && response.status < 400) {
		void response.body?.cancel().catch(() => undefined);
		throw new Error('OAuth redirects are not allowed');
	}
	return response;
}

async function readDocument(response: Response, parse: (text: string) => unknown = JSON.parse): Promise<Document> {
	const reader = response.body?.getReader();
	if (!reader) throw new Error('Empty OAuth response');
	// Do not include provider responses, URLs or exception text in errors returned to the admin or proxy.
	try {
		const decoder = new TextDecoder();
		let text = '';
		let size = 0;
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			size += value.byteLength;
			if (size > MAX_BYTES) break;
			text += decoder.decode(value, { stream: true });
		}
		if (size <= MAX_BYTES) {
			const data = parse(text + decoder.decode());
			if (data && typeof data === 'object' && !Array.isArray(data)) return data as Document;
		}
	} catch {
		// An invalid JSON response can contain credentials.
	}
	void reader.cancel().catch(() => undefined);
	throw new Error('Invalid or oversized OAuth response');
}

async function discovery(fetchImpl: typeof fetch, urls: string[]): Promise<{ doc: Document; url: string }> {
	for (const url of new Set(urls)) {
		const response = await request(fetchImpl, url).catch((error: Error) => {
			throw new MetadataUnavailable(error.message);
		});
		if (response.ok) {
			// A catch-all web route can serve HTML at an unused well-known path.
			const doc = await readDocument(response).catch((error) => {
				if (response.headers.get('content-type')?.toLowerCase().includes('json')) throw error;
				return null;
			});
			if (doc && ('issuer' in doc || 'resource' in doc)) return { doc, url };
			continue;
		}
		void response.body?.cancel().catch(() => undefined);
		if (![401, 403, 404, 405].includes(response.status)) {
			throw new MetadataUnavailable('OAuth metadata request failed (HTTP ' + response.status + ')');
		}
	}
	throw new Error('OAuth metadata not found');
}

function resourceUrl(raw: string): URL {
	const resource = oauthUrl(raw);
	checkOrigin(resource, resource);
	if (raw.includes('?')) throw new Error('Remove query parameters from the OAuth MCP URL');
	return resource;
}

function initialize(resource: URL, fetchImpl: typeof fetch) {
	return request(fetchImpl, resource.href, {
		method: 'POST',
		headers: { Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json' },
		body: JSON.stringify({
			jsonrpc: '2.0', id: 1, method: 'initialize',
			params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'octafuse-gateway', version: '1' } },
		}),
	});
}

function takeChallenge(response: Response): string {
	void response.body?.cancel().catch(() => undefined);
	return response.status === 401 ? response.headers.get('www-authenticate') ?? '' : '';
}

export type McpOAuthChallenge = { metadata?: string; scope?: string };

export function parseMcpOAuthChallenge(challenge: string): McpOAuthChallenge {
	return {
		metadata: /\bresource_metadata\s*=\s*"([^"]+)"/i.exec(challenge)?.[1],
		scope: /\bscope\s*=\s*"([^"]+)"/i.exec(challenge)?.[1],
	};
}

async function resourceMetadata(resource: URL, { metadata, scope }: McpOAuthChallenge, fetchImpl: typeof fetch) {
	const root = resource.origin + MCP_OAUTH_PROTECTED_RESOURCE_PATH;
	const path = resource.pathname.replace(/\/$/, '');
	const { doc, url } = await discovery(fetchImpl, metadata ? [sameOrigin(metadata, resource).href] : [root + path, root]);
	// RFC 9728 §3.3: only root-discovered metadata may identify the origin instead of this endpoint.
	const identifier = oauthUrl(doc.resource);
	if (identifier.href !== resource.href && (metadata || url !== root || identifier.href !== resource.origin + '/')) {
		throw new Error('OAuth protected resource mismatch');
	}
	if (!Array.isArray(doc.authorization_servers) || !doc.authorization_servers.length) {
		throw new Error('Missing OAuth authorization server');
	}
	return {
		issuer: requiredString(doc.authorization_servers[0], 'issuer'),
		scopes: scope ? scope.split(/ +/) : doc.scopes_supported ?? [],
		resource: requiredString(doc.resource, 'resource'),
	};
}

function issuerUrl(issuer: string, resource: URL) {
	const url = oauthUrl(issuer);
	checkOrigin(url, resource);
	if (issuer.includes('?')) throw new Error('Invalid OAuth issuer');
	return url;
}

async function issuerMetadata(issuer: string, resource: URL, fetchImpl: typeof fetch) {
	const url = issuerUrl(issuer, resource);
	const path = url.pathname.replace(/\/$/, '');
	const { doc } = await discovery(fetchImpl, [
		url.origin + '/.well-known/oauth-authorization-server' + path,
		url.origin + '/.well-known/openid-configuration' + path,
		url.origin + path + '/.well-known/openid-configuration',
	]);
	if (doc.issuer !== issuer) throw new Error('OAuth authorization server issuer mismatch');
	const methods = doc.code_challenge_methods_supported;
	if (!Array.isArray(methods) || !methods.includes('S256')) throw new Error('OAuth server must support PKCE S256');
	return { url, doc };
}

async function credentials(
	input: PrepareMcpOAuthInput,
	issuer: URL,
	doc: Document,
	scopes: string[],
	fetchImpl: typeof fetch,
): Promise<Pick<McpOAuthClient, 'clientId' | 'clientSecret' | 'authMethod'>> {
	// RFC 8414 §2 defines defaults for omitted capabilities.
	const grants = doc.grant_types_supported ?? ['authorization_code', 'implicit'];
	if (!Array.isArray(grants) || !grants.includes('authorization_code')) throw new Error('OAuth authorization code flow not supported');
	const methods = doc.token_endpoint_auth_methods_supported ?? ['client_secret_basic'];
	const supports = (method: string) => Array.isArray(methods) && methods.includes(method);
	const confidential = supports('client_secret_basic') ? 'client_secret_basic' : 'client_secret_post';
	if (input.tokenEndpointAuthMethod && (!input.clientId || !input.clientSecret)) {
		throw new Error('OAuth client authentication method requires a client ID and secret');
	}
	if (input.clientId) {
		const authMethod = input.tokenEndpointAuthMethod ?? (input.clientSecret ? confidential : 'none');
		if (!supports(authMethod)) throw new Error('OAuth client authentication method not supported');
		return { clientId: requiredString(input.clientId, 'client ID'), clientSecret: input.clientSecret, authMethod };
	}
	if (input.clientSecret) throw new Error('OAuth client ID required with client secret');
	if (!doc.registration_endpoint) throw new Error('Pre-registered OAuth client ID required');
	const method = supports('none') ? 'none' : confidential;
	if (!supports(method)) throw new Error('OAuth client authentication method not supported');
	const response = await request(fetchImpl, sameOrigin(doc.registration_endpoint, issuer).href, {
		method: 'POST',
		headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
		body: JSON.stringify({
			client_name: 'OctaFuse Gateway',
			redirect_uris: [input.redirectUri],
			token_endpoint_auth_method: method,
			grant_types: grants.includes('refresh_token') ? ['authorization_code', 'refresh_token'] : ['authorization_code'],
			response_types: ['code'],
			scope: scopes.join(' ') || undefined,
		}),
	});
	if (!response.ok) {
		void response.body?.cancel().catch(() => undefined);
		throw new Error('OAuth client registration failed (HTTP ' + response.status + ')');
	}
	const registration = await readDocument(response);
	const authMethod = registration.token_endpoint_auth_method ?? method;
	if (!isTokenEndpointAuthMethod(authMethod) || !supports(authMethod)) {
		throw new Error('Unsupported OAuth registration method');
	}
	const clientId = requiredString(registration.client_id, 'client ID');
	const clientSecret = authMethod === 'none' ? undefined : requiredString(registration.client_secret, 'client secret');
	return { clientId, clientSecret, authMethod };
}

function parseInitializeEvent(text: string): unknown {
	for (const line of text.split('\n')) {
		if (!line.startsWith('data:')) continue;
		const event = JSON.parse(line.slice(5));
		if (event?.id === 1) return event;
	}
}

export function mcpOAuthProbe(fetchImpl: typeof fetch, signal: AbortSignal): typeof fetch {
	return async (target, init) => {
		if (String(target).includes('?')) throw new Error('OAuth detection does not send query parameters');
		const options = { ...init, credentials: 'omit', signal } as const;
		return fetchImpl(target, options);
	};
}

/** Probe anonymously. Do not contact the issuer or register a client until the admin chooses to authorize. */
export async function detectMcpOAuth(
	url: string, fetchImpl: typeof fetch = fetch, challenge?: string,
): Promise<'required' | 'direct' | 'unauthorized' | 'unknown'> {
	try {
		const resource = resourceUrl(url);
		const signal = AbortSignal.timeout(10_000);
		const probe = mcpOAuthProbe(fetchImpl, signal);
		// A catalog request can be the first protected method even when initialize is public.
		if (challenge === undefined) {
			const response = await initialize(resource, probe);
			if (response.ok) {
				const events = response.headers.get('content-type')?.includes('text/event-stream');
				const reply = await readDocument(response, events ? parseInitializeEvent : JSON.parse);
				return reply.jsonrpc === '2.0' && reply.id === 1 && !reply.error &&
					reply.result && typeof reply.result === 'object' && !Array.isArray(reply.result) ? 'direct' : 'unknown';
			}
			challenge = takeChallenge(response);
			if (response.status === 403) return 'unauthorized';
			if (response.status !== 401) return 'unknown';
		}
		if (challenge && !/(?:^|,)\s*Bearer\b/i.test(challenge)) return 'unauthorized';
		try {
			const metadata = await resourceMetadata(resource, parseMcpOAuthChallenge(challenge), probe);
			issuerUrl(metadata.issuer, resource);
			scopeList(metadata.scopes);
			return 'required';
		} catch (error) {
			return signal.aborted || error instanceof MetadataUnavailable ? 'unknown' : 'unauthorized';
		}
	} catch {
		return 'unknown';
	}
}

export async function prepareMcpOAuth(
	input: PrepareMcpOAuthInput,
	fetchImpl: typeof fetch = fetch,
	catalogChallenge?: McpOAuthChallenge,
): Promise<{ authorizationUrl: string; client: McpOAuthClient }> {
	const resource = resourceUrl(input.url);
	oauthUrl(input.redirectUri);
	if (!input.state || !isValidCodeVerifier(input.verifier)) throw new Error('Invalid OAuth state or verifier');
	const challenge = takeChallenge(await initialize(resource, fetchImpl));
	// A public initialize may not advertise the metadata URL or scope required by tools/list.
	const hint = !challenge && catalogChallenge ? catalogChallenge : parseMcpOAuthChallenge(challenge);
	const metadata = await resourceMetadata(resource, hint, fetchImpl);
	const scopes = scopeList(input.scopes.length ? input.scopes : metadata.scopes);
	const { url, doc } = await issuerMetadata(metadata.issuer, resource, fetchImpl);
	const authorization = sameOrigin(doc.authorization_endpoint, url);
	const tokenEndpoint = sameOrigin(doc.token_endpoint, url).href;
	const client: McpOAuthClient = {
		resource: metadata.resource,
		issuer: metadata.issuer,
		requireIssuer: doc.authorization_response_iss_parameter_supported === true,
		redirectUri: input.redirectUri,
		scopes,
		tokenEndpoint,
		...await credentials(input, url, doc, scopes, fetchImpl),
	};
	if (doc.revocation_endpoint) {
		try {
			client.revocationEndpoint = sameOrigin(doc.revocation_endpoint, url).href;
		} catch {
			// An unusable optional revocation endpoint must not prevent authorization.
		}
	}
	const params = authorization.searchParams;
	params.set('response_type', 'code');
	params.set('client_id', client.clientId);
	params.set('redirect_uri', client.redirectUri);
	params.set('resource', client.resource);
	params.set('state', input.state);
	params.set('code_challenge', await s256Challenge(input.verifier));
	params.set('code_challenge_method', 'S256');
	params.delete('scope');
	if (scopes.length) params.set('scope', scopes.join(' '));
	return { authorizationUrl: authorization.href, client };
}

function formEncode(value: string) {
	return new URLSearchParams({ v: value }).toString().slice(2);
}

function clientForm(client: McpOAuthClient, body: URLSearchParams): RequestInit {
	const headers = new Headers({ Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' });
	if (client.authMethod === 'client_secret_basic') {
		const secret = requiredString(client.clientSecret, 'client secret');
		headers.set('Authorization', 'Basic ' + btoa(formEncode(client.clientId) + ':' + formEncode(secret)));
	} else {
		body.set('client_id', client.clientId);
		if (client.authMethod === 'client_secret_post') body.set('client_secret', requiredString(client.clientSecret, 'client secret'));
	}
	return { method: 'POST', headers, body: body.toString() };
}

export async function revokeMcpOAuth(
	client: McpOAuthClient,
	tokens: McpOAuthTokens,
	fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
	if (!client.revocationEndpoint) return false;
	try {
		const issuer = oauthUrl(client.issuer);
		checkOrigin(issuer, oauthUrl(client.resource));
		const endpoint = sameOrigin(client.revocationEndpoint, issuer);
		const body = new URLSearchParams({
			token: requiredString(tokens.refreshToken || tokens.accessToken, 'token'),
			token_type_hint: tokens.refreshToken ? 'refresh_token' : 'access_token',
		});
		const response = await request(fetchImpl, endpoint.href, clientForm(client, body));
		// RFC 7009 §2.2: the status alone confirms revocation, including already-invalid tokens.
		void response.body?.cancel().catch(() => undefined);
		return response.status === 200;
	} catch {
		return false;
	}
}

export async function exchangeMcpOAuth(
	client: McpOAuthClient,
	grant: { code: string; verifier: string } | { refreshToken: string },
	fetchImpl: typeof fetch = fetch,
): Promise<McpOAuthTokens> {
	const issuer = oauthUrl(client.issuer);
	checkOrigin(issuer, oauthUrl(client.resource));
	const endpoint = sameOrigin(client.tokenEndpoint, issuer);
	const body = new URLSearchParams({ resource: client.resource });
	if ('code' in grant) {
		if (!isValidCodeVerifier(grant.verifier)) throw new Error('Invalid OAuth code verifier');
		body.set('grant_type', 'authorization_code');
		body.set('redirect_uri', client.redirectUri);
		body.set('code', requiredString(grant.code, 'code'));
		body.set('code_verifier', grant.verifier);
	} else {
		body.set('grant_type', 'refresh_token');
		body.set('refresh_token', requiredString(grant.refreshToken, 'refresh token'));
	}
	const started = Date.now();
	const response = await request(fetchImpl, endpoint.href, clientForm(client, body));
	const failure = 'OAuth token exchange failed (HTTP ' + response.status + ')';
	// A gateway timeout may have happened after the issuer already rotated the token.
	if (response.status === 429 || response.status === 503) {
		void response.body?.cancel().catch(() => undefined);
		throw new McpOAuthTransientError(failure);
	}
	const doc = await readDocument(response);
	if (!response.ok || doc.error) {
		if (doc.error === 'temporarily_unavailable' || doc.error === 'server_error') throw new McpOAuthTransientError(failure);
		if ([400, 401, 403].includes(response.status) &&
			['invalid_grant', 'invalid_client', 'unauthorized_client', 'unsupported_grant_type', 'invalid_scope'].includes(String(doc.error))) {
			throw new McpOAuthGrantError('Upstream OAuth grant rejected. Reauthorize this MCP service.');
		}
		throw new Error(failure);
	}
	const accessToken = requiredString(doc.access_token, 'access token');
	if (String(doc.token_type).toLowerCase() !== 'bearer' || !/^[A-Za-z0-9._~+/-]+=*$/.test(accessToken)) {
		throw new Error('Expected a Bearer access token');
	}
	const lifetime = doc.expires_in;
	let expiresAt: number | null = null;
	if (lifetime !== undefined) {
		expiresAt = started + Number(lifetime) * 1000;
		if (!/^\d+$/.test(String(lifetime)) || !Number.isSafeInteger(expiresAt) || expiresAt <= started) {
			throw new Error('Invalid OAuth token lifetime');
		}
	}
	const tokens: McpOAuthTokens = { accessToken, expiresAt };
	if (doc.refresh_token !== undefined) tokens.refreshToken = requiredString(doc.refresh_token, 'refresh token');
	if (doc.scope !== undefined) tokens.scopes = scopeList(requiredString(doc.scope, 'scope').split(/ +/));
	return tokens;
}
