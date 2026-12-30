/**
 * Admin MCP server lifecycle: validate operator input, sync upstream catalogs, mask secrets.
 */
import {
	assertMcpSlug,
	assertMcpUpstreamUrl,
	clearMcpUpstreamSession,
	detectUpstreamOAuth,
	McpUpstreamError,
	McpPricingRuleError,
	maskMcpUrl,
	parseMcpAuthHeaders,
	parseMcpPricingRule,
	parseStoredMcpPricingRule,
	perCallMcpPricingRule,
	planMcpSync,
	revokeStoredUpstreamOAuth,
	serializeMcpPricingRule,
	syncMcpUpstream,
	upstreamOAuthInFlight,
	upstreamOAuthSummary,
	withMcpUpstream,
	type UpstreamOAuthSummary,
	type GatewayRepositories,
	type McpItemStatus,
	type McpPricingRule,
	type McpServerListRow,
	type McpServerRow,
	type McpSyncSummary,
} from '@octafuse/core';
import { badRequest, conflict, notFound } from './errors';

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_BYTES = 1_048_576;
const HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

export type McpServerPublic = Omit<McpServerListRow, 'url' | 'authHeaders' | 'pricing' | 'upstreamOAuth' | 'upstreamOAuthRevision'> & {
	upstreamOAuth: UpstreamOAuthSummary;
	urlMasked: string;
	authHeaderNames: string[];
	/** null when the stored rule no longer parses; calls fail closed until it is saved again. */
	pricing: McpPricingRule | null;
};

export type CreateMcpServerInput = {
	slug?: unknown;
	name?: unknown;
	description?: unknown;
	url?: unknown;
	authHeaders?: unknown;
	status?: unknown;
	pricing?: unknown;
	timeoutMs?: unknown;
	maxResponseBytes?: unknown;
};

function asTrimmed(value: unknown, field: string, max: number): string {
	if (typeof value !== 'string' || !value.trim()) {
		throw badRequest(`${field} is required`);
	}
	const trimmed = value.trim();
	if (trimmed.length > max) {
		throw badRequest(`${field} is too long`);
	}
	return trimmed;
}

function asOptionalText(value: unknown, field: string, max: number): string | null | undefined {
	if (value === undefined) return undefined;
	if (value === null || value === '') return null;
	return asTrimmed(value, field, max);
}

function asPricing(value: unknown): McpPricingRule {
	try {
		return parseMcpPricingRule(value);
	} catch (error) {
		if (error instanceof McpPricingRuleError) throw badRequest(error.message);
		throw error;
	}
}

function storedPricing(raw: string): McpPricingRule | null {
	try {
		return parseStoredMcpPricingRule(raw);
	} catch {
		return null;
	}
}

function asPositiveInt(value: unknown, field: string, fallback: number, max: number): number {
	if (value === undefined || value === null || value === '') return fallback;
	const parsed = typeof value === 'number' ? value : Number(value);
	if (!Number.isInteger(parsed) || parsed < 1000 || parsed > max) {
		throw badRequest(`${field} is out of range`);
	}
	return parsed;
}

function asHeaders(value: unknown): Record<string, string> {
	if (value === undefined || value === null) return {};
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		throw badRequest('authHeaders must be an object');
	}
	const entries = Object.entries(value);
	if (entries.length > 20) {
		throw badRequest('authHeaders has too many entries');
	}
	const headers: Record<string, string> = {};
	for (const [key, headerValue] of entries) {
		if (!HEADER_NAME.test(key) || /^(host|content-length|connection|transfer-encoding)$/i.test(key)) {
			throw badRequest(`Invalid auth header name: ${key}`);
		}
		if (typeof headerValue !== 'string' || headerValue.length > 4096) {
			throw badRequest(`Invalid auth header value: ${key}`);
		}
		headers[key] = headerValue;
	}
	return headers;
}

function asStatus(value: unknown): 'active' | 'disabled' | undefined {
	if (value === undefined) return undefined;
	if (value === 'active' || value === 'disabled') return value;
	throw badRequest('status must be active or disabled');
}

function publicServer(row: McpServerListRow): McpServerPublic {
	return {
		...stripSecrets(row),
		enabledCount: row.enabledCount ?? 0,
		pendingCount: row.pendingCount ?? 0,
	};
}

function stripSecrets<T extends McpServerRow>(
	row: T
): Omit<T, 'url' | 'authHeaders' | 'pricing' | 'upstreamOAuth' | 'upstreamOAuthRevision'> & {
	upstreamOAuth: UpstreamOAuthSummary;
	urlMasked: string;
	authHeaderNames: string[];
	pricing: McpPricingRule | null;
} {
	const { url, authHeaders, pricing, upstreamOAuth: _oauth, upstreamOAuthRevision: _revision, ...rest } = row;
	return {
		...rest,
		upstreamOAuth: upstreamOAuthSummary(row),
		urlMasked: maskMcpUrl(url),
		authHeaderNames: Object.keys(parseMcpAuthHeaders(authHeaders)),
		pricing: storedPricing(pricing),
	};
}

export async function listMcpServers(repos: GatewayRepositories): Promise<McpServerPublic[]> {
	const rows = await repos.mcpServers.listServers();
	return rows.map(publicServer);
}

export async function getMcpServer(repos: GatewayRepositories, id: string) {
	const server = await repos.mcpServers.getServerById(id);
	if (!server) throw notFound('MCP server not found');
	const items = await repos.mcpServers.listItems(id);
	return {
		server: stripSecrets(server),
		items: items.map((item) => ({
			...item,
			pricing: item.pricing ? storedPricing(item.pricing) : null,
			definition: safeJson(item.definition),
			pendingDefinition: item.pendingDefinition ? safeJson(item.pendingDefinition) : null,
		})),
	};
}

function safeJson(raw: string): unknown {
	try {
		return JSON.parse(raw) as unknown;
	} catch {
		return raw;
	}
}

export async function createMcpServer(repos: GatewayRepositories, input: CreateMcpServerInput) {
	let slug: string;
	try {
		slug = assertMcpSlug(asTrimmed(input.slug, 'slug', 40));
	} catch (error) {
		throw badRequest(error instanceof Error ? error.message : 'Invalid slug');
	}
	const name = asTrimmed(input.name, 'name', 120);
	const description = asOptionalText(input.description, 'description', 2000) ?? null;
	let url: string;
	try {
		url = assertMcpUpstreamUrl(asTrimmed(input.url, 'url', 2048)).toString();
	} catch (error) {
		throw badRequest(error instanceof Error ? error.message : 'Invalid URL');
	}
	const existing = await repos.mcpServers.getServerBySlug(slug);
	if (existing) throw conflict('MCP slug already exists');
	const id = crypto.randomUUID();
	await repos.mcpServers.insertServer({
		id,
		slug,
		name,
		description,
		url,
		authHeaders: JSON.stringify(asHeaders(input.authHeaders)),
		status: asStatus(input.status) ?? 'active',
		pricing: serializeMcpPricingRule(
			input.pricing === undefined ? perCallMcpPricingRule(0, 0) : asPricing(input.pricing)
		),
		timeoutMs: asPositiveInt(input.timeoutMs, 'timeoutMs', DEFAULT_TIMEOUT_MS, 120_000),
		maxResponseBytes: asPositiveInt(input.maxResponseBytes, 'maxResponseBytes', DEFAULT_MAX_BYTES, 8_000_000),
	});
	return { id, slug };
}

export async function updateMcpServer(repos: GatewayRepositories, id: string, input: CreateMcpServerInput) {
	const current = await repos.mcpServers.getServerById(id);
	if (!current) throw notFound('MCP server not found');
	const patch: Parameters<GatewayRepositories['mcpServers']['updateServer']>[1] = {};
	if (input.name !== undefined) patch.name = asTrimmed(input.name, 'name', 120);
	if (input.description !== undefined)
		patch.description = asOptionalText(input.description, 'description', 2000) ?? null;
	if (input.url !== undefined) {
		try {
			patch.url = assertMcpUpstreamUrl(asTrimmed(input.url, 'url', 2048)).toString();
		} catch (error) {
			throw badRequest(error instanceof Error ? error.message : 'Invalid URL');
		}
	}
	if (input.authHeaders !== undefined) {
		const incoming = asHeaders(input.authHeaders);
		const currentHeaders = parseMcpAuthHeaders(current.authHeaders);
		const merged: Record<string, string> = {};
		for (const [key, value] of Object.entries(incoming)) {
			if (value === '') {
				const kept = currentHeaders[key];
				if (kept === undefined) throw badRequest(`auth header ${key} needs a value`);
				merged[key] = kept;
			} else {
				merged[key] = value;
			}
		}
		const names = Object.keys(merged);
		const oauth = upstreamOAuthSummary(current).status;
		if (current.upstreamOAuth && (names.some((name) => name.toLowerCase() === 'authorization') ||
			(oauth === 'required' && names.length > 0))) {
			if ((!patch.url || patch.url === current.url) && oauth !== 'disconnected' && oauth !== 'required') {
				throw badRequest('Disconnect upstream OAuth before adding an Authorization header.');
			}
			patch.replaceOAuthRevision = current.upstreamOAuthRevision ?? undefined;
		}
		patch.authHeaders = JSON.stringify(merged);
	}
	if (input.status !== undefined) {
		const status = asStatus(input.status);
		if (!status) throw badRequest('status is required');
		patch.status = status;
	}
	if (input.pricing !== undefined) patch.pricing = serializeMcpPricingRule(asPricing(input.pricing));
	if (input.timeoutMs !== undefined)
		patch.timeoutMs = asPositiveInt(input.timeoutMs, 'timeoutMs', DEFAULT_TIMEOUT_MS, 120_000);
	if (input.maxResponseBytes !== undefined) {
		patch.maxResponseBytes = asPositiveInt(
			input.maxResponseBytes,
			'maxResponseBytes',
			DEFAULT_MAX_BYTES,
			8_000_000
		);
	}
	const updated = await repos.mcpServers.updateServer(id, patch);
	if (!updated && patch.authHeaders !== undefined) {
		throw conflict('MCP authorization changed. Reload this service and try again.');
	}
	if (patch.url || patch.authHeaders) clearMcpUpstreamSession(id);
	return { id };
}

export async function deleteMcpServer(repos: GatewayRepositories, id: string) {
	const server = await repos.mcpServers.getServerById(id);
	if (!server) throw notFound('MCP server not found');
	if (upstreamOAuthInFlight(server)) throw conflict('MCP authorization is being updated. Try again shortly.');
	const deleted = await repos.mcpServers.deleteServer(id, server.upstreamOAuthRevision ?? null);
	if (!deleted) throw conflict('MCP authorization changed. Reload this service and try again.');
	clearMcpUpstreamSession(id);
	return { revoked: await revokeStoredUpstreamOAuth(server) };
}

export async function revealMcpServer(repos: GatewayRepositories, id: string) {
	const server = await repos.mcpServers.getServerById(id);
	if (!server) throw notFound('MCP server not found');
	return { url: server.url, authHeaders: parseMcpAuthHeaders(server.authHeaders) };
}

async function checkAuthorizationFailure(repos: GatewayRepositories, server: McpServerRow, error: unknown) {
	if (error instanceof McpUpstreamError && error.status === 401 && !server.upstreamOAuth) {
		// Keep the original test/sync failure if the optional follow-up check cannot complete.
		await detectUpstreamOAuth(repos.mcpServers, server, fetch, error.challenge).catch(() => undefined);
	}
}

export async function testMcpServer(repos: GatewayRepositories, id: string) {
	const server = await repos.mcpServers.getServerById(id);
	if (!server) throw notFound('MCP server not found');
	try {
		const catalog = await withMcpUpstream(repos.mcpServers, server, syncMcpUpstream);
		return {
			ok: true as const,
			protocolVersion: catalog.protocolVersion,
			serverInfo: catalog.serverInfo,
			counts: {
				tools: catalog.entries.filter((entry) => entry.kind === 'tool').length,
				prompts: catalog.entries.filter((entry) => entry.kind === 'prompt').length,
				resources: catalog.entries.filter((entry) => entry.kind === 'resource').length,
			},
		};
	} catch (error) {
		await checkAuthorizationFailure(repos, server, error);
		throw badRequest(error instanceof Error ? error.message : 'MCP connection failed');
	}
}

export async function syncMcpServer(repos: GatewayRepositories, id: string): Promise<McpSyncSummary> {
	const server = await repos.mcpServers.getServerById(id);
	if (!server) throw notFound('MCP server not found');
	const now = new Date().toISOString();
	try {
		const catalog = await withMcpUpstream(repos.mcpServers, server, syncMcpUpstream);
		const existing = await repos.mcpServers.listItems(id);
		const used = new Set(await repos.mcpServers.listExposedNames());
		for (const item of existing) {
			used.delete(item.exposedName);
		}
		const plan = await planMcpSync({
			slug: server.slug,
			existing,
			incoming: catalog.entries,
			usedExposedNames: used,
		});
		for (const insert of plan.inserts) {
			await repos.mcpServers.insertItem({
				id: crypto.randomUUID(),
				serverId: id,
				...insert,
				syncedAt: now,
			});
		}
		for (const update of plan.updates) {
			await repos.mcpServers.updateItem(update.id, { ...update, syncedAt: now });
		}
		const summary = plan.summary;
		await repos.mcpServers.updateServer(id, {
			serverInfo: JSON.stringify(catalog.serverInfo ?? null),
			lastSyncedAt: now,
			lastSyncError: null,
			lastSyncSummary: JSON.stringify(summary),
		});
		console.info('[mcp-sync]', { slug: server.slug, ...summaryCounts(summary) });
		return summary;
	} catch (error) {
		await checkAuthorizationFailure(repos, server, error);
		const message = error instanceof Error ? error.message : 'MCP sync failed';
		await repos.mcpServers.updateServer(id, { lastSyncError: message, lastSyncedAt: now });
		console.info('[mcp-sync]', { slug: server.slug, error: message });
		throw badRequest(message);
	}
}

function summaryCounts(summary: McpSyncSummary) {
	return {
		added: summary.added.length,
		changed: summary.changed.length,
		removed: summary.removed.length,
		unchanged: summary.unchanged,
	};
}

export async function setMcpItemStatus(
	repos: GatewayRepositories,
	serverId: string,
	ids: unknown,
	status: unknown
) {
	if (status !== 'enabled' && status !== 'disabled') {
		throw badRequest('status must be enabled or disabled');
	}
	if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string')) {
		throw badRequest('ids must be a string array');
	}
	const server = await repos.mcpServers.getServerById(serverId);
	if (!server) throw notFound('MCP server not found');
	const items = await repos.mcpServers.listItems(serverId);
	const allowed = new Set(items.map((item) => item.id));
	let updated = 0;
	for (const id of ids as string[]) {
		if (!allowed.has(id)) continue;
		const item = items.find((row) => row.id === id);
		if (!item || item.status === 'removed') continue;
		const reviewState = status === 'enabled' && item.reviewState === 'new' ? 'none' : item.reviewState;
		await repos.mcpServers.updateItem(id, { status: status as McpItemStatus, reviewState });
		updated += 1;
	}
	return { updated };
}

/** `pricing: null` restores the server default; an object replaces it entirely. */
export async function setMcpItemPricing(
	repos: GatewayRepositories,
	serverId: string,
	itemId: string,
	input: { pricing?: unknown }
) {
	if (input.pricing === undefined) throw badRequest('pricing is required');
	const items = await repos.mcpServers.listItems(serverId);
	const item = items.find((row) => row.id === itemId);
	if (!item) throw notFound('MCP item not found');
	if (item.kind !== 'tool') throw badRequest('Only tools have a price');
	await repos.mcpServers.updateItem(itemId, {
		pricing: input.pricing === null ? null : serializeMcpPricingRule(asPricing(input.pricing)),
	});
	return { id: itemId };
}

type McpItemRow = Awaited<ReturnType<GatewayRepositories['mcpServers']['listItems']>>[number];

async function applyMcpItemChange(repos: GatewayRepositories, item: McpItemRow) {
	await repos.mcpServers.updateItem(item.id, {
		definition: item.pendingDefinition!,
		contentHash: item.pendingHash!,
		pendingDefinition: null,
		pendingHash: null,
		reviewState: 'none',
	});
}

export async function acceptMcpItemChange(repos: GatewayRepositories, serverId: string, itemId: string) {
	const items = await repos.mcpServers.listItems(serverId);
	const item = items.find((row) => row.id === itemId);
	if (!item) throw notFound('MCP item not found');
	if (item.reviewState !== 'changed' || !item.pendingDefinition || !item.pendingHash) {
		throw badRequest('MCP item has no pending change');
	}
	await applyMcpItemChange(repos, item);
	return { id: itemId };
}

/**
 * Accepts several pending definition changes at once. Unlike the single-item call this is tolerant:
 * ids that vanished, were removed upstream or were already accepted (e.g. by another operator) are
 * skipped, so a batch started from a stale page still applies everything that is still pending.
 */
export async function acceptMcpItemChanges(repos: GatewayRepositories, serverId: string, ids: unknown) {
	if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string')) {
		throw badRequest('ids must be a string array');
	}
	const server = await repos.mcpServers.getServerById(serverId);
	if (!server) throw notFound('MCP server not found');
	const wanted = new Set(ids as string[]);
	const items = await repos.mcpServers.listItems(serverId);
	let accepted = 0;
	for (const item of items) {
		if (!wanted.has(item.id) || item.status === 'removed') continue;
		if (item.reviewState !== 'changed' || !item.pendingDefinition || !item.pendingHash) continue;
		await applyMcpItemChange(repos, item);
		accepted += 1;
	}
	return { accepted, skipped: wanted.size - accepted };
}
