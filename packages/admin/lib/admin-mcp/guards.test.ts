import assert from 'node:assert/strict';
import { test } from 'node:test';
import { acquireSlot, authenticateMcpRequest, checkDepth, readBoundedBody } from './guards';
import { listVisibleTools, callTool, toolRoutes } from './router';
import { LIMITS } from './config';
import { fixture, pricing } from './test-fixture';
import type { AdminEmployeeSnapshot, GatewayRepositories } from '@octafuse/core';
import { invalidateAdminPermissions } from '@/lib/admin-rbac';
import { providerUpdateTool } from './modules/providers/tools';

test('discovery uses REST permissions: nine model and six provider tools; detail needs no routes.read', async (t) => {
	const f = fixture(t);
	assert.equal(Object.keys(toolRoutes).length, 36);
	assert.equal((await listVisibleTools(f.context([]))).tools.length, 0);
	assert.equal((await listVisibleTools(f.context(['models.read']))).tools.length, 4);
	assert.equal((await listVisibleTools(f.context(['models.write']))).tools.length, 9);
	assert.equal((await listVisibleTools(f.context(['providers.read']))).tools.length, 4);
	assert.equal((await listVisibleTools(f.context(['providers.write']))).tools.length, 6);
});

test('direct writes, obsolete arguments and arbitrary request fields are rejected; D1 model writes use REST', async (t) => {
	const f = fixture(t);
	assert.equal((await f.call('model_create', { id: 'a', pricing_profile: pricing }, f.context(['models.read']))).error?.code, 'MCP_PERMISSION_DENIED');
	for (const [name, args] of [
		['model_list', { limit: 1 }], ['model_get', { name: 'Friendly' }], ['model_sync_diff', { model_id: 'one' }],
		['provider_import', { catalog_revision: 'a', items: [] }], ['provider_list', { path: '/admin/keys', method: 'DELETE' }],
		['model_update', { id: 'one', patch: { metadata: '{}' } }], ['provider_update', { provider_id: 'one', patch: { api_key: 'raw' } }],
	] as const) assert.equal((await f.call(name, args)).error?.code, 'MCP_INVALID_ARGUMENTS');
	for (const name of ['constructor', '__proto__', 'toString', 'provider_set_status']) await assert.rejects(f.call(name), /Unknown tool/);
	assert.equal((await f.call('model_create', { id: 'a', pricing_profile: pricing })).ok, true);
});

test('request/write slots release once and body bounds count streamed bytes', async () => {
	const releases = Array.from({ length: 4 }, () => acquireSlot('request'));
	try { assert.throws(() => acquireSlot('request'), /MCP_BUSY/); } finally { releases.forEach((release) => { release(); release(); }); }
	const release = acquireSlot('write');
	try { assert.throws(() => acquireSlot('write'), /MCP_BUSY/); } finally { release(); release(); }
	const body = '界'.repeat(Math.ceil(LIMITS.requestBytes / 3));
	await assert.rejects(readBoundedBody(new Request('http://admin/mcp', { method: 'POST', body }), Date.now() + 1000), /MCP_BODY_TOO_LARGE/);
	assert.equal(new TextDecoder().decode(await readBoundedBody(new Request('http://admin/mcp', { method: 'POST', body: '{}' }), Date.now()+1000)), '{}');
	let deep: unknown = {};
	for (let i = 0; i < 34; i++) deep = { child: deep };
	assert.throws(() => checkDepth(deep), /MCP_INPUT_TOO_DEEP/);
});

test('cancellation settles a pending body read without waiting for stream cleanup', { timeout: 1000 }, async () => {
	const controller = new AbortController();
	let cancelled = false;
	const body = new ReadableStream({
		cancel() { cancelled = true; return new Promise<void>(() => {}); },
	});
	const request = new Request('http://admin/mcp', {
		method: 'POST', body, signal: controller.signal, duplex: 'half',
	} as RequestInit);
	const read = readBoundedBody(request, Date.now() + LIMITS.durationMs);
	controller.abort();
	await assert.rejects(read, /MCP_REQUEST_CANCELLED/);
	assert.equal(cancelled, true);
	assert.equal(body.locked, false);
});

test('authentication requires real Bearer api_key identity and fails closed on unavailable auth storage', async (t) => {
	const f = fixture(t);
	const runtime = { storage: f.storage, bindings: {} };
	await assert.rejects(authenticateMcpRequest(new Request('http://admin/mcp', { headers: { Cookie: 'admin_session=anything' } }), runtime), /MCP_UNAUTHORIZED/);
	await assert.rejects(authenticateMcpRequest(new Request('http://admin/mcp', { headers: { Authorization: 'Bearer value' } }), runtime), /MCP_AUTH_UNAVAILABLE/);
});

test('MCP inherits develop key-owner permission intersection and owner disable rules', async (t) => {
	const f = fixture(t); f.seedProvider();
	const snapshot: AdminEmployeeSnapshot = {
		employee: { id: 'owner', username: 'owner', display_name: null, status: 'active', role_id: 'reader', version: 0 },
		role: { id: 'reader', name: 'Reader', is_builtin: false, version: 0, permissions: ['providers.read'], member_count: 1 },
		passwordHash: 'unused-fixture',
	};
	Object.assign(f.storage.repositories, { adminRbac: {
		employeeById: async () => snapshot,
		employeeIdentity: async () => snapshot.employee,
	} as unknown as GatewayRepositories['adminRbac'], adminAccess: {
		getActiveApiKeyBySecret: async () => ({ id: 'owned', ownerAdminUserId: 'owner', permissionsJson: '["providers.write"]', lastUsedAt: new Date().toISOString() }),
		touchApiKey: async () => {},
	} as unknown as GatewayRepositories['adminAccess'] });
	const request = new Request('http://admin/mcp', { headers: { Authorization: 'Bearer owned-test-key' } });
	const runtime = { storage: f.storage, bindings: {} };
	const ctx = f.context();
	ctx.identity = await authenticateMcpRequest(request, runtime);
	assert.equal(ctx.identity.ownerAdminUserId, 'owner');
	assert.equal((await listVisibleTools(ctx)).tools.length, 4);
	assert.equal((await f.call('provider_update', { provider_id: 'one', patch: { status: 'active' } }, ctx)).error?.code, 'MCP_PERMISSION_DENIED');
	assert.equal((await providerUpdateTool.execute({ provider_id: 'one', patch: { status: 'active' } }, ctx)).httpStatus, 403);
	assert.equal(f.db.prepare('SELECT status FROM providers WHERE id=?').get('one').status, 'disabled');
	snapshot.role!.permissions = ['providers.write'];
	invalidateAdminPermissions(f.storage.repositories, { userId: 'owner' });
	assert.equal((await listVisibleTools(ctx)).tools.length, 6);
	ctx.identity = { ...ctx.identity, permissions: ['providers.read'] };
	assert.equal((await listVisibleTools(ctx)).tools.length, 4);
	snapshot.employee.status = 'disabled';
	invalidateAdminPermissions(f.storage.repositories, { userId: 'owner' });
	await assert.rejects(authenticateMcpRequest(request, runtime), /MCP_UNAUTHORIZED/);
});
