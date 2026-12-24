import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Hono } from 'hono';
import type { GatewayRepositories } from '@octafuse/core';
import { PROVIDER_IMPORT_PENDING_API_KEY } from '@octafuse/core/db/provider-key-utils';
import type { AdminEnv } from '@/lib/admin-env';
import { listProvidersService } from '@/lib/services/admin/providers-service';
import { adminModelRoutes } from './model-routes';

test('route options report stored key presence without returning credentials or their masks', async t => {
	t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }));
	const keys = ['', 'test-provider-key', PROVIDER_IMPORT_PENDING_API_KEY];
	const repos = {
		providers: {
			listProviders: async () => keys.map((api_key, index) => ({
				id: String(index), name: 'Provider ' + index, api_key, status: 'active', endpoints: null,
			})),
		},
		models: { listModelsWithRouteCounts: async () => [] },
		systemConfig: { getConfig: async () => null },
	} as unknown as GatewayRepositories;
	const app = new Hono<AdminEnv>();
	app.use('*', async (c, next) => {
		c.set('repositories', repos);
		c.set('principal', {
			type: 'api_key', id: 'admin_key:test', keyId: 'test', ownerAdminUserId: null, permissions: ['routes.read'],
		});
		await next();
	});
	app.route('/routes', adminModelRoutes);
	const env = { CATALOG_BASE_URL: 'https://route-options.example' };
	const response = await app.request('/routes/options', {}, env);
	assert.equal(response.status, 200);
	const { data } = await response.json() as { data: { providers: Record<string, unknown>[] } };
	assert.deepEqual(data.providers.map(row => row.has_api_key), [false, true, true]);
	for (const provider of data.providers) {
		assert.equal(Object.hasOwn(provider, 'api_key'), false);
		assert.equal(Object.hasOwn(provider, 'has_pending_key'), false);
	}
	const standard = await listProvidersService(repos, env);
	assert.ok(standard.every(provider => !Object.hasOwn(provider, 'has_api_key')));
});
