import { createRequire } from 'node:module';
import type { TestContext } from 'node:test';
import type { StorageContext } from '@octafuse/core';
import { getAdminApp } from '@/lib/admin-app';
import type { AdminPermission } from '@/lib/admin-principal';
import type { McpContext } from './types';
import { callTool } from './router';
import { TEST_MODEL_PRESETS } from '@/lib/catalog/test-catalog-fixtures';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
export const pricing = { tiers: [{ upto: null, input_price: 1, output_price: 2 }] };
export const endpoints = { openai: { base: 'https://official.example/v1' } };
export const providerCatalog = [{ name: 'Sample', vendor_key: 'openai', endpoints }];

// SQLite repository fixture exercises real, unchanged Hono handlers/services.
// A postgres label opens model protocol admission; real Postgres has separate tests.
export function fixture(t: TestContext, driver: 'd1' | 'postgres' = 'd1') {
	const db = new DatabaseSync(':memory:');
	db.exec(`CREATE TABLE providers (id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT, endpoints TEXT, custom_params TEXT, note TEXT, api_key TEXT, status TEXT, created_at TEXT DEFAULT '2026-12-22T00:00:00Z', UNIQUE(name,kind));
	CREATE TABLE models (id TEXT PRIMARY KEY, display_name TEXT, vendor TEXT, context_window INTEGER, max_tokens INTEGER, pricing_profile TEXT, input_modalities TEXT, output_modalities TEXT, released_at TEXT, note TEXT, metadata TEXT, route_policy TEXT, tags TEXT, created_at TEXT DEFAULT '2026-12-22T00:00:00Z');
	CREATE TABLE model_routes (id TEXT, model_id TEXT, provider_id TEXT, status TEXT);`);
	t.after(() => db.close());
	const get = (table: string, id: string) => db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(id) ?? null;
	const patch = (table: string, id: string, body: Record<string, unknown>) => {
		const entries = Object.entries(body).filter(([k, v]) => k !== 'id' && v !== undefined);
		if (!entries.length) return 0;
		return Number(db.prepare(`UPDATE ${table} SET ${entries.map(([k]) => k + '=?').join(',')} WHERE id=?`).run(...entries.map(([, v]) => v), id).changes);
	};
	let maintenance: string | null = null;
	const repositories = {
		systemConfig: { getConfig: async (key: string) => key === 'MAINTENANCE_MODE' ? maintenance : null },
		providers: {
			listProviders: async () => db.prepare('SELECT * FROM providers ORDER BY id').all(),
			getProviderRowById: async (id: string) => get('providers', id),
			getProviderById: async (id: string) => get('providers', id),
			providerIdExists: async (id: string) => Boolean(get('providers', id)),
			insertProvider: async (p: Record<string, unknown>) => { db.prepare('INSERT INTO providers (id,name,kind,endpoints,custom_params,note,api_key,status) VALUES (?,?,?,?,?,?,?,?)').run(p.id,p.name,p.kind,p.endpoints,p.customParams ?? null,p.note ?? null,p.apiKey,p.status); },
			updateProviderByPatch: async (id: string, body: Record<string, unknown>) => patch('providers', id, body),
		},
		models: {
			listModelsWithRouteCounts: async () => db.prepare('SELECT * FROM models ORDER BY id').all(),
			getModelDetailWithRouteCounts: async (id: string) => get('models', id),
			modelExists: async (id: string) => Boolean(get('models', id)),
			insertModel: async (p: Record<string, unknown>) => { db.prepare('INSERT INTO models (id,display_name,vendor,context_window,max_tokens,pricing_profile,note,metadata,input_modalities,output_modalities,released_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)').run(p.id,p.displayName ?? null,p.vendor,p.contextWindow ?? null,p.maxTokens ?? null,p.pricingProfile,p.note ?? null,p.metadata ?? null,p.inputModalities ?? null,p.outputModalities ?? null,p.releasedAt ?? null); },
			replaceModelTags: async (id: string, tags: unknown[]) => patch('models', id, { tags: JSON.stringify(tags) }),
			updateModelByPatch: async (id: string, body: Record<string, unknown>) => patch('models', id, body),
			deleteModelIfUnrouted: async (id: string) => Number(db.prepare('DELETE FROM models WHERE id=? AND NOT EXISTS (SELECT 1 FROM model_routes WHERE model_id=?)').run(id,id).changes),
		},
		modelRouting: { getModelById: async (id: string) => get('models', id) },
		routes: { listModelRoutesWithJoins: async ({ modelId }: { modelId: string }) => db.prepare('SELECT * FROM model_routes WHERE model_id=?').all() },
	};
	const client = { driver, raw: { begin: async () => { throw new Error('No Postgres logging in SQLite fixture'); } } };
	const storage = { repositories: { ...repositories, client }, client } as unknown as StorageContext;
	const bindings = { CATALOG_BASE_URL: `https://mcp-routing-${crypto.randomUUID()}.example` };
	const requests: string[] = [];
	t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
		const url = String(input); requests.push(url);
		if (!url.startsWith(bindings.CATALOG_BASE_URL + '/')) throw new Error('Unexpected network request: ' + url);
		const vendor = url.includes('/models-by-vendor/') ? decodeURIComponent(url.split('/').at(-1)!) : undefined;
		return Response.json({ items: url.includes('/providers') ? providerCatalog : vendor ? TEST_MODEL_PRESETS.filter((row) => row.vendor === vendor) : TEST_MODEL_PRESETS });
	});
	function context(permissions: AdminPermission[] = ['*']): McpContext {
		return { requestId: crypto.randomUUID(), startedAt: Date.now(), deadline: Date.now()+30_000, signal: new AbortController().signal,
			storage, bindings, identity: { type: 'api_key', id: 'admin_key:fixture', keyId: 'fixture', ownerAdminUserId: null, permissions }, modules: ['models','providers'], logged: false,
			resolveProviderCredential: (ref) => ref === 'account' ? 'resolved-test-credential' : undefined };
	}
	return { db, repositories, storage, bindings, requests, context,
		setMaintenance(value: string | null) { maintenance = value; },
		seedProvider(id = 'one') { db.prepare('INSERT INTO providers (id,name,kind,endpoints,api_key,status) VALUES (?,?,?,?,?,?)').run(id,id,'Sample',JSON.stringify(endpoints),'private-test-value','disabled'); },
		seedModel(id = 'one') { db.prepare('INSERT INTO models (id,display_name,vendor,pricing_profile,tags) VALUES (?,?,?,?,?)').run(id,'Friendly','openai',JSON.stringify(pricing),'[]'); },
		async call(name: string, input: unknown = {}, ctx = context()) { return (await callTool(name,input,ctx)).structuredContent; },
		async rest(path: string, init: RequestInit = {}, ctx = context()) {
			const response = await getAdminApp().fetch(new Request('http://admin.test' + path, init), { ...bindings, STORAGE_CONTEXT: storage, ADMIN_IDENTITY: ctx.identity });
			return { status: response.status, body: await response.json() as Record<string, unknown> };
		},
	};
}
