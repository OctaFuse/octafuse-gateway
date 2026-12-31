import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createPostgresStorageContext } from '@octafuse/core/storage/context';
import { invalidateMaintenanceModeCache } from '@octafuse/core/lib/maintenance-mode';
import { resolveAdminRequestRuntime } from '@/lib/admin-request-runtime';
import { getAdminApp } from '@/lib/admin-app';
import { TEST_MODEL_PRESETS } from '@/lib/catalog/test-catalog-fixtures';
import { POST, GET, DELETE } from '@/app/api/admin/mcp/route';
import { callTool } from './router';
import type { McpContext } from './types';

export async function postgresFixture(url: string, moduleId: 'models' | 'providers' | 'routes' | 'mcp_servers') {
	assert.match(new URL(url).pathname.slice(1), /^mcp_test(?:_[a-z0-9]+)*$/, 'Use an explicitly configured disposable mcp_test database');
	const suffix = crypto.randomUUID();
	const keyId = 'mcp-routing-' + suffix, secret = 'fixture-' + keyId;
	const providerPreset = 'Routing Fixture ' + suffix;
	const modelPreset = 'mcp-routing-preset-' + suffix;
	Object.assign(process.env, { DATABASE_URL: url, DATABASE_DRIVER: 'postgres', CATALOG_BASE_URL: 'https://mcp-routing-integration.example' });
	const storage = await createPostgresStorageContext(url, { max: 4 });
	const permissions = [moduleId === 'mcp_servers' ? 'mcp.write' : moduleId+'.write'] as McpContext['identity']['permissions'];
	if (storage.client.driver !== 'postgres') throw new Error('Postgres required');
	const sql = storage.client.raw;
	const lock = await sql.reserve();
	try {
		// The maintenance flag is global, so fixtures sharing a database must not overlap.
		const [row] = await lock`SELECT pg_try_advisory_lock(298, 400) AS acquired`;
		assert.equal(row.acquired, true, 'Use a separate disposable database for each parallel MCP integration run');
		await sql`INSERT INTO admin_api_keys (id,name,secret_key,key_prefix,permissions_json,created_at,updated_at)
			VALUES (${keyId},${keyId},${secret},'test',${JSON.stringify(permissions)},NOW(),NOW())`;
	} catch (error) {
		lock.release();
		await sql.end();
		throw error;
	}
	const modelPresets = TEST_MODEL_PRESETS.map((row) => row.id === 'test-llm-dual' ? { ...row, id: modelPreset } : row);
	const originalFetch = globalThis.fetch;
	const mockFetch = mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
		if (!String(input).startsWith(process.env.CATALOG_BASE_URL! + '/')) return originalFetch(input, init);
		const path = new URL(String(input)).pathname;
		const vendor = path.includes('/models-by-vendor/') ? decodeURIComponent(path.split('/').at(-1)!) : undefined;
		return Response.json({ items: path.includes('/providers') ? [{ name: providerPreset, vendor_key: 'openai', endpoints: { openai: { base: 'https://official.example/v1' } } }] : vendor ? modelPresets.filter((row) => row.vendor === vendor) : modelPresets });
	});
	function context(): McpContext {
		return { requestId: crypto.randomUUID(), deadline: Date.now()+30_000, signal: new AbortController().signal,
			storage, bindings: { CATALOG_BASE_URL: process.env.CATALOG_BASE_URL }, identity: { type: 'api_key', id: `admin_key:${keyId}`, keyId, ownerAdminUserId: null, permissions } };
	}
	async function connect() {
		const client = new Client({ name: 'routing-integration', version: '2' });
		await client.connect(new StreamableHTTPClientTransport(new URL('http://admin.test/api/admin/mcp'), {
			requestInit: { headers: { Authorization: 'Bearer ' + secret } },
			fetch: async (input, init) => { const request = new Request(input, init); return request.method === 'POST' ? POST(request) : request.method === 'GET' ? GET() : DELETE(); },
		}));
		return client;
	}
	return { storage, sql, keyId, context, connect, modelPreset, providerPreset,
		async freezeAdminWrites() {
			const [previous] = await sql`SELECT value, updated_at FROM system_config WHERE key='MAINTENANCE_MODE'`;
			await sql`INSERT INTO system_config (key,value,updated_at) VALUES ('MAINTENANCE_MODE','{"enabled":true,"block_admin_writes":true}',NOW())
				ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`;
			invalidateMaintenanceModeCache();
			return async () => {
				try {
					if (previous) await sql`UPDATE system_config SET value=${previous.value}, updated_at=${previous.updated_at} WHERE key='MAINTENANCE_MODE'`;
					else await sql`DELETE FROM system_config WHERE key='MAINTENANCE_MODE'`;
				} finally { invalidateMaintenanceModeCache(); }
			};
		},
		async call(name: string, input: unknown = {}) { return (await callTool(name, input, context())).structuredContent; },
		async rest(path: string, init: RequestInit = {}) {
			const ctx = context();
			const response = await getAdminApp().fetch(new Request('http://admin.test'+path, init), { ...ctx.bindings, STORAGE_CONTEXT: storage, ADMIN_IDENTITY: ctx.identity });
			return { status: response.status, body: await response.json() as Record<string, unknown> };
		},
		async rpc(name: string) {
			return POST(new Request('http://admin.test/api/admin/mcp', { method: 'POST', headers: { Authorization: 'Bearer '+secret, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: {} } }) }));
		},
		async close() {
			mockFetch.mock.restore();
			try {
				await sql`DELETE FROM admin_api_keys WHERE id=${keyId}`;
			} finally {
				lock.release();
				await sql.end();
				const runtime = await resolveAdminRequestRuntime();
				if (runtime.storage.client.driver === 'postgres') await runtime.storage.client.raw.end();
			}
		},
	};
}
