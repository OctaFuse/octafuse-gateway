import { Hono } from 'hono';
import { completeUpstreamOAuth, detectUpstreamOAuth, disconnectUpstreamOAuth, startUpstreamOAuth } from '@octafuse/core';
import type { AdminEnv } from '@/lib/admin-env';
import { publicOriginOf } from '@/lib/admin-request-rewrite';
import { jsonErr } from './error-response';

export const upstreamOAuthRoutes = new Hono<AdminEnv>();

function field(value: unknown, max: number, required = false) {
	if (!required && (value === undefined || value === '')) return undefined;
	if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Error('Invalid OAuth parameters');
	return value;
}

upstreamOAuthRoutes.post('/:id/oauth/detect', async (c) => {
	const store = c.get('repositories').mcpServers;
	const server = await store.getServerById(c.req.param('id'));
	if (!server) return jsonErr(c, 404, 'MCP server not found');
	const status = await detectUpstreamOAuth(store, server).catch(() => 'unknown');
	return c.json({ success: true, data: { status } });
});

upstreamOAuthRoutes.post('/:id/oauth/start', async (c) => {
	const store = c.get('repositories').mcpServers;
	const server = await store.getServerById(c.req.param('id'));
	if (!server) return jsonErr(c, 404, 'MCP server not found');
	const body = await c.req.json().catch(() => null);
	const redirectUri = publicOriginOf(c.req.raw) + '/gateway/mcp/oauth/callback';
	if (body?.redirectUri !== redirectUri) return jsonErr(c, 400, 'Invalid OAuth redirect URI');
	try {
		const clientId = field(body.clientId, 2048)?.trim();
		const clientSecret = field(body.clientSecret, 4096);
		const tokenEndpointAuthMethod: unknown = body.tokenEndpointAuthMethod;
		if (tokenEndpointAuthMethod !== undefined && (!clientId || !clientSecret ||
			(tokenEndpointAuthMethod !== 'client_secret_basic' && tokenEndpointAuthMethod !== 'client_secret_post'))) {
			throw new Error('Invalid OAuth client authentication method');
		}
		const data = await startUpstreamOAuth(store, server, {
			principal: c.get('principal').id, redirectUri,
			scopes: field(body.scopes, 2048)?.trim().split(/\s+/) ?? [],
			clientId, clientSecret, tokenEndpointAuthMethod,
		});
		c.header('Cache-Control', 'no-store');
		return c.json({ success: true, data });
	} catch (error) {
		return jsonErr(c, 400, error instanceof Error ? error.message : 'Could not start upstream OAuth');
	}
});

upstreamOAuthRoutes.post('/:id/oauth/complete', async (c) => {
	const store = c.get('repositories').mcpServers;
	const server = await store.getServerById(c.req.param('id'));
	if (!server) return jsonErr(c, 404, 'MCP server not found');
	const body = await c.req.json().catch(() => null);
	try {
		if (body?.cancelled !== undefined && (body.cancelled !== true || body.code !== undefined || body.iss !== undefined)) {
			throw new Error('Invalid OAuth callback');
		}
		await completeUpstreamOAuth(store, server, {
			principal: c.get('principal').id,
			redirectUri: publicOriginOf(c.req.raw) + '/gateway/mcp/oauth/callback',
			state: field(body?.state, 256, true)!,
			...(body.cancelled ? { cancelled: true as const } : { code: field(body.code, 8192, true)!, iss: field(body.iss, 2048) }),
		});
		return c.json({ success: true });
	} catch (error) {
		return jsonErr(c, 400, error instanceof Error ? error.message : 'Could not complete upstream OAuth');
	}
});

upstreamOAuthRoutes.post('/:id/oauth/disconnect', async (c) => {
	const store = c.get('repositories').mcpServers;
	const server = await store.getServerById(c.req.param('id'));
	if (!server) return jsonErr(c, 404, 'MCP server not found');
	try {
		const revoked = await disconnectUpstreamOAuth(store, server);
		return c.json({ success: true, data: { revoked } });
	} catch {
		return jsonErr(c, 409, 'Could not disconnect upstream OAuth. Reload this service and try again.');
	}
});
