import type { McpServersRepository } from '../db/mcp-servers.repository';
import type { McpServerRow } from '../db/mcp-types';
import { randomOAuthToken, timingSafeEqualString } from '../lib/oauth-server';
import {
	detectMcpOAuth, exchangeMcpOAuth, McpOAuthGrantError, mcpOAuthProbe, McpOAuthTransientError,
	parseMcpOAuthChallenge, prepareMcpOAuth, revokeMcpOAuth,
	type McpOAuthChallenge, type McpOAuthClient, type McpOAuthTokens, type PrepareMcpOAuthInput,
} from './oauth-protocol';
import { sha256Hex } from './hash';
import { parseMcpAuthHeaders } from './secrets';
import { clearMcpUpstreamSession, McpUpstreamError, syncMcpUpstream, type McpUpstreamTarget } from './upstream-client';

type Server = Pick<McpServerRow, 'id' | 'url' | 'authHeaders' | 'upstreamOAuth' | 'upstreamOAuthRevision' | 'timeoutMs' | 'maxResponseBytes'>;
type Store = Pick<McpServersRepository, 'compareAndSetUpstreamOAuth' | 'getServerById'>;
type Pending = { client: McpOAuthClient; principal: string; state: string; verifier: string; deadline: number; staticMode?: boolean };
type Grant = McpOAuthTokens & { id: string; client: McpOAuthClient; refreshAt: number | null; leaseUntil?: number; retryAt?: number };
type Connection = { required?: true; catalogChallenge?: McpOAuthChallenge; pending?: Pending; grant?: Grant; exchangingUntil?: number };
type Callback = { principal: string; redirectUri: string; state: string } & (
	{ code: string; iss?: string; cancelled?: false } | { cancelled: true; code?: never; iss?: never }
);
export type UpstreamOAuthSummary = {
	status: 'disconnected' | 'required' | 'pending' | 'connected' | 'reauthorize';
	/** A browser flow is pending and neither a grant nor the previous static connection is available. */
	needsAuthorization?: true;
	scopes: string[];
	expiresAt: number | null;
	refreshable: boolean;
	issuer?: string;
};

const authorizeAgain = 'MCP upstream requires authorization. Reconnect in the admin console.';
const changed = 'MCP authorization changed. Please try again.';
const busy = 'MCP upstream authorization is being refreshed. Please try again shortly.';
const LEASE_MS = 30_000;
const WAIT_MS = 16_000;
const RETRY_MS = 5_000;
const retryLater = 'MCP upstream token refresh failed. Try again later.';

function read(server: Server): Connection & { lostRefresh?: true } {
	if (server.upstreamOAuth == null) return {};
	try {
		const data = JSON.parse(server.upstreamOAuth);
		if (!server.upstreamOAuthRevision || data.revision !== server.upstreamOAuthRevision ||
			data.serverId !== server.id || data.url !== server.url) throw new Error();
		if (data.grant && (!data.grant.client || !data.grant.id || !data.grant.accessToken)) throw new Error();
		// After a lost refresh response the provider may already have rotated the credential.
		if (data.grant?.leaseUntil && data.grant.leaseUntil <= Date.now()) {
			return { pending: data.pending, catalogChallenge: data.catalogChallenge, lostRefresh: true };
		}
		return data;
	} catch {
		// JSON parser errors can include part of the stored credentials.
		throw new Error(authorizeAgain);
	}
}

async function save(store: Store, server: Server, data: Connection | null, expectedHeaders?: string): Promise<Server | null> {
	const revision = crypto.randomUUID();
	const upstreamOAuth = data && JSON.stringify({
		serverId: server.id, url: server.url, revision, catalogChallenge: read(server).catalogChallenge, ...data,
	});
	try {
		const saved = await store.compareAndSetUpstreamOAuth(server.id, server.url, server.upstreamOAuthRevision ?? null, revision, upstreamOAuth, expectedHeaders);
		return saved ? { ...server, upstreamOAuthRevision: revision, upstreamOAuth } : null;
	} catch {
		// Some database drivers include bound values in errors returned to callers.
		throw new Error('Could not save MCP upstream authorization.');
	}
}

export function upstreamOAuthSummary(server: Server): UpstreamOAuthSummary {
	const empty = { scopes: [], expiresAt: null, refreshable: false };
	if (server.upstreamOAuth == null) return { ...empty, status: 'disconnected' };
	try {
		const { pending, grant, required } = read(server);
		if (pending && pending.deadline > Date.now()) {
			return {
				...empty, status: 'pending', scopes: pending.client.scopes, issuer: pending.client.issuer,
				...(!grant && !pending.staticMode && { needsAuthorization: true as const }),
			};
		}
		if (required) return { ...empty, status: Object.keys(parseMcpAuthHeaders(server.authHeaders)).length ? 'disconnected' : 'required' };
		if (!grant && pending?.staticMode) return { ...empty, status: 'disconnected' };
		if (grant) {
			const expired = grant.expiresAt !== null && grant.expiresAt <= Date.now();
			return {
				status: expired && !grant.refreshToken ? 'reauthorize' : 'connected',
				scopes: grant.scopes ?? grant.client.scopes, expiresAt: grant.expiresAt,
				refreshable: !!grant.refreshToken, issuer: grant.client.issuer,
			};
		}
	} catch {
		// An unreadable connection must not break the rest of the catalog.
	}
	return { ...empty, status: 'reauthorize' };
}

/** A probe may suggest OAuth, but must never replace credentials or change a working proxy connection. */
export async function detectUpstreamOAuth(store: Store, server: Server, fetchImpl: typeof fetch = fetch, challenge?: string) {
	const status = upstreamOAuthSummary(server).status;
	if ((status !== 'disconnected' && status !== 'required') ||
		Object.keys(parseMcpAuthHeaders(server.authHeaders)).length || /[?#]/.test(server.url)) return 'skipped';
	let catalogAccessible = false;
	if (challenge === undefined && status === 'required' && read(server).catalogChallenge) {
		// Only a successful anonymous catalog read can clear a requirement observed during sync.
		const signal = AbortSignal.timeout(Math.min(server.timeoutMs, 10_000));
		try {
			await syncMcpUpstream({
				serverId: server.id, url: server.url, authHeaders: {},
				timeoutMs: server.timeoutMs, maxResponseBytes: server.maxResponseBytes,
			}, mcpOAuthProbe(fetchImpl, signal));
			catalogAccessible = true;
		} catch (error) {
			if (!(error instanceof McpUpstreamError)) return 'unknown';
			if (error.status === 403) return 'unauthorized';
			if (error.status !== 401) return 'unknown';
			challenge = error.challenge;
		}
	}
	const detected = catalogAccessible ? 'direct' : await detectMcpOAuth(server.url, fetchImpl, challenge);
	if (detected === 'required' && (status !== 'required' || challenge !== undefined)) {
		const catalogChallenge = challenge === undefined ? undefined : parseMcpOAuthChallenge(challenge);
		if (!await save(store, server, { required: true, catalogChallenge }, server.authHeaders)) return 'skipped';
	} else if (detected === 'direct' && status === 'required') {
		if (!await save(store, server, null, server.authHeaders)) return 'skipped';
	}
	return detected;
}

function assertNoBearer(server: Server) {
	if (Object.keys(parseMcpAuthHeaders(server.authHeaders)).some((key) => key.toLowerCase() === 'authorization')) {
		throw new Error('Remove the static Authorization header before using upstream OAuth.');
	}
}

async function reload(store: Store, server: Server, attempt: number) {
	await new Promise((resolve) => setTimeout(resolve, Math.min(50 * 2 ** attempt, 500)));
	const current = await store.getServerById(server.id);
	if (!current?.upstreamOAuth || current.url !== server.url) throw new Error(changed);
	return current;
}

// Only retry a consent write across a refresh of the same connection. A later admin action wins.
async function changeConsent(store: Store, server: Server, update: (current: Connection) => Connection | null) {
	const original = read(server);
	const deadline = Date.now() + WAIT_MS;
	for (let attempt = 0; Date.now() < deadline; attempt++) {
		assertNoBearer(server);
		const current = attempt ? read(server) : original;
		if (attempt && (current.pending?.state !== original.pending?.state ||
			(!original.pending && (!original.grant || current.grant?.id !== original.grant.id)))) throw new Error(changed);
		if (!current.grant?.leaseUntil) {
			const claimed = await save(store, server, update(current));
			if (claimed) return { claimed, grant: current.grant };
		}
		server = await reload(store, server, attempt);
	}
	throw new Error(busy);
}

export async function startUpstreamOAuth(
	store: Store, server: Server,
	input: Omit<PrepareMcpOAuthInput, 'url' | 'state' | 'verifier'> & { principal: string },
	fetchImpl: typeof fetch = fetch,
) {
	assertNoBearer(server);
	const state = randomOAuthToken();
	const verifier = randomOAuthToken();
	const { client, authorizationUrl } = await prepareMcpOAuth(
		{ ...input, url: server.url, state, verifier }, fetchImpl, read(server).catalogChallenge,
	);
	await changeConsent(store, server, ({ grant, pending, required }) => ({
		grant, required,
		pending: {
			client, state, verifier, principal: input.principal, deadline: Date.now() + 600_000,
			staticMode: server.upstreamOAuth == null || pending?.staticMode,
		},
	}));
	return { authorizationUrl };
}

function makeGrant(client: McpOAuthClient, tokens: McpOAuthTokens, previous?: Grant): Grant {
	const ttl = tokens.expiresAt === null ? null : Math.max(0, tokens.expiresAt - Date.now());
	return {
		id: previous?.id ?? crypto.randomUUID(), client, ...tokens,
		scopes: tokens.scopes ?? previous?.scopes,
		refreshToken: tokens.refreshToken ?? previous?.refreshToken,
		refreshAt: ttl === null ? null : Date.now() + ttl - Math.min(60_000, Math.floor(ttl / 5)),
	};
}

export async function completeUpstreamOAuth(
	store: Store, server: Server, input: Callback, fetchImpl: typeof fetch = fetch,
) {
	const { pending } = read(server);
	if (!pending || pending.deadline <= Date.now() || pending.principal !== input.principal ||
		!timingSafeEqualString(pending.state, input.state) || pending.client.redirectUri !== input.redirectUri ||
		(!input.cancelled && (pending.client.requireIssuer || input.iss !== undefined) && input.iss !== pending.client.issuer)) {
		throw new Error('Invalid or expired upstream OAuth callback. Start authorization again.');
	}
	// Consume state once. Ordinary requests may still use the old account while the code is exchanged.
	const { claimed, grant } = await changeConsent(store, server, (current) => {
		if (pending.deadline <= Date.now()) throw new Error(changed);
		if (!current.grant && pending.staticMode) return null;
		return {
			required: current.required, grant: current.grant,
			exchangingUntil: current.grant && !input.cancelled ? Date.now() + LEASE_MS : undefined,
		};
	});
	if (input.cancelled) return;
	let tokens: McpOAuthTokens;
	try {
		tokens = await exchangeMcpOAuth(pending.client, { code: input.code, verifier: pending.verifier }, fetchImpl);
	} catch (error) {
		if (grant) await save(store, claimed, { grant });
		throw error;
	}
	if (!await save(store, claimed, { grant: makeGrant(pending.client, tokens) })) {
		// A first exchange may finish after deletion, when DELETE had no token to revoke.
		if (!await store.getServerById(server.id)) await revokeMcpOAuth(pending.client, tokens, fetchImpl);
		throw new Error(changed);
	}
	clearMcpUpstreamSession(server.id);
}

export async function disconnectUpstreamOAuth(store: Store, server: Server, fetchImpl: typeof fetch = fetch) {
	if (!await store.compareAndSetUpstreamOAuth(server.id, server.url, server.upstreamOAuthRevision ?? null, crypto.randomUUID(), null)) {
		throw new Error(changed);
	}
	clearMcpUpstreamSession(server.id);
	return (await revokeStoredUpstreamOAuth(server, fetchImpl)) ?? false;
}

export function upstreamOAuthInFlight(server: Server): boolean {
	try {
		const { grant, exchangingUntil } = read(server);
		return !!grant?.leaseUntil || (exchangingUntil ?? 0) > Date.now();
	} catch {
		// Corrupt credentials must not prevent local deletion.
		return false;
	}
}

/** Called only after local removal. Null means there was no grant to revoke. */
export async function revokeStoredUpstreamOAuth(server: Server, fetchImpl: typeof fetch = fetch): Promise<boolean | null> {
	if (!server.upstreamOAuth) return null;
	try {
		const { grant, exchangingUntil, lostRefresh } = read(server);
		if (!grant) return lostRefresh ? false : null;
		// Revoking an old token can return 200 even if the issuer has already issued its replacement.
		const uncertain = !!grant.leaseUntil || (exchangingUntil ?? 0) > Date.now();
		return await revokeMcpOAuth(grant.client, grant, fetchImpl) && !uncertain;
	} catch {
		return false;
	}
}

function usable(grant: Grant, rejected?: string) {
	return grant.accessToken !== rejected && (grant.expiresAt === null || grant.expiresAt > Date.now());
}

async function refresh(store: Store, claimed: Server, grant: Grant, pending: Pending | undefined, fetchImpl: typeof fetch) {
	let tokens: McpOAuthTokens;
	try {
		tokens = await exchangeMcpOAuth(grant.client, { refreshToken: grant.refreshToken! }, fetchImpl);
	} catch (error) {
		const transient = error instanceof McpOAuthTransientError;
		// Only a definite temporary rejection permits another attempt with this refresh token.
		let retained: Grant | undefined;
		if (transient) retained = { ...grant, retryAt: Date.now() + RETRY_MS };
		else if (!(error instanceof McpOAuthGrantError) && usable(grant)) retained = { ...grant, refreshToken: undefined };
		const updated = await save(store, claimed, { pending, grant: retained });
		if (!updated) throw new Error(changed);
		if (retained && usable(retained)) return { server: updated, token: retained.accessToken };
		throw new Error(transient ? retryLater : authorizeAgain);
	}
	const updated = await save(store, claimed, { pending, grant: makeGrant(grant.client, tokens, grant) });
	if (!updated) throw new Error(changed);
	return { server: updated, token: tokens.accessToken };
}

async function accessToken(store: Store, server: Server, fetchImpl: typeof fetch, rejected?: string) {
	const deadline = Date.now() + WAIT_MS;
	let grantId: string | undefined;
	for (let attempt = 0; Date.now() < deadline; attempt++) {
		assertNoBearer(server);
		const { grant, pending, exchangingUntil } = read(server);
		if (!grant) throw new Error(authorizeAgain);
		if (grantId && grantId !== grant.id) throw new Error(changed);
		grantId = grant.id;
		const now = Date.now();
		const exchanging = (exchangingUntil ?? 0) > now;
		const coolingDown = (grant.retryAt ?? 0) > now;
		const due = grant.refreshToken && grant.refreshAt !== null && grant.refreshAt <= now;
		if (usable(grant, rejected) && (!due || exchanging || coolingDown)) return { server, token: grant.accessToken };
		if (coolingDown) {
			if (!exchanging && grant.accessToken === rejected) {
				await save(store, server, { pending, grant: { ...grant, expiresAt: now } });
			}
			throw new Error(retryLater);
		}
		if (!exchanging && !grant.leaseUntil) {
			if (!grant.refreshToken) {
				await save(store, server, { pending });
				throw new Error(authorizeAgain);
			}
			// A 401 also rules out using the old token during the shared retry delay.
			if (grant.accessToken === rejected) grant.expiresAt = now;
			const claimed = await save(store, server, { pending, grant: { ...grant, leaseUntil: now + LEASE_MS } });
			if (claimed) {
				if (Date.now() >= deadline) {
					await save(store, claimed, { pending, grant });
					throw new Error(busy);
				}
				return refresh(store, claimed, grant, pending, fetchImpl);
			}
		}
		server = await reload(store, server, attempt);
	}
	throw new Error(busy);
}

export async function withMcpUpstream<T>(
	store: Store | undefined, server: Server,
	run: (target: McpUpstreamTarget) => Promise<T>, fetchImpl: typeof fetch = fetch,
): Promise<T> {
	const target = {
		serverId: server.id, url: server.url, authHeaders: parseMcpAuthHeaders(server.authHeaders),
		timeoutMs: server.timeoutMs, maxResponseBytes: server.maxResponseBytes,
	};
	if (server.upstreamOAuth == null) return run(target);
	const { grant, pending, required } = read(server);
	if (!grant && (required || pending?.staticMode)) return run(target);
	if (!store) throw new Error(authorizeAgain);
	const current = await accessToken(store, server, fetchImpl);
	const invoke = async (token: string) => {
		const authHeaders = { ...target.authHeaders, Authorization: 'Bearer ' + token };
		return run({ ...target, authHeaders, oauthFingerprint: await sha256Hex(JSON.stringify(authHeaders)) });
	};
	try {
		return await invoke(current.token);
	} catch (error) {
		// Only a definitive HTTP 401 allows one replay. Never repeat a timeout, RPC error or ambiguous response.
		if (!(error instanceof McpUpstreamError) || error.status !== 401) throw error;
		const next = await accessToken(store, current.server, fetchImpl, current.token);
		try {
			return await invoke(next.token);
		} catch (second) {
			if (!(second instanceof McpUpstreamError) || second.status !== 401) throw second;
			const { pending } = read(next.server);
			await save(store, next.server, { pending });
			throw new Error(authorizeAgain);
		}
	}
}
