import assert from 'node:assert/strict';
import test from 'node:test';
import { Hono } from 'hono';
import {
	ALL_ROLE_PERMISSIONS,
	DELEGABLE_PERMISSIONS,
	hasAdminPermission,
	missingRolePermissionRequirements,
	normalizeAdminPermissions,
	parseAdminPermissions,
	resolveEffectiveApiKeyPermissions,
	type AdminPrincipal,
} from '../../admin-principal';
import { getAdminAuthorizationDecision } from '../../admin-permissions';
import { MASKED_ADMIN_SECRET, prepareAdminConfigRows, prepareConfigWrite } from '../../admin-config-secrets';
import { employeePrincipal, invalidateAdminPermissions, resolveEmployeePermissions } from '../../admin-rbac';
import { adminRbacRoutes } from '../../routes/admin/rbac';
import { adminAccessKeysRoutes } from '../../routes/admin/access-keys';
import { adminMeRoutes } from '../../routes/admin/me';
import type { AdminEnv } from '../../admin-env';
import { authorizeAdminRequest } from '../../admin-authorize';
import type { AdminEmployeeSnapshot, AdminRbacAudit, GatewayRepositories } from '@octafuse/core';
import { authenticateAdminRequest, generateAdminApiKey, hashSessionToken, timingSafeEqualSecret } from '../../auth';
import { getAdminUserByRouteId } from './users-service';
import { resolveAdminStorageContext } from '../../storage-context';

test('each module secret visibility requires only its own module read grant and legacy sub-permissions map cleanly', () => {
	assert.deepEqual(missingRolePermissionRequirements(['providers.secrets.read', 'providers.write']), []);
	assert.deepEqual(missingRolePermissionRequirements(['providers.secrets.read', 'mcp.write']), ['providers.read']);
	assert.deepEqual(missingRolePermissionRequirements(['rest.secrets.read', 'config.read']), ['rest.read']);
	assert.deepEqual(missingRolePermissionRequirements(['mcp.secrets.read', 'providers.read']), ['mcp.read']);
	assert.deepEqual(missingRolePermissionRequirements(['config.secrets.read', 'rest.read']), ['config.read']);
	assert.deepEqual(
		parseAdminPermissions('["user_keys.secrets.read","config.secrets.read","mcp.secrets.read","rest.secrets.read","oauth.consent","user_keys.read","oauth.write","maintenance.read","admin_keys.secrets.read","analytics.read"]'),
		['config.secrets.read', 'mcp.secrets.read', 'rest.secrets.read', 'user_keys.read', 'mcp.write', 'config.read', 'admin_keys.read', 'analytics.models.read', 'analytics.providers.read', 'analytics.users.read', 'analytics.reliability.read']
	);
});

test('creating and reusing D1 admin storage performs no startup repairs or data writes', async () => {
	let queries = 0;
	const db = { prepare() { queries++; throw new Error('Storage initialization must not query or rewrite existing data'); } };
	const bindings = { DB: db as unknown as NonNullable<Parameters<typeof resolveAdminStorageContext>[0]>['DB'] };
	const first = await resolveAdminStorageContext(bindings);
	assert.equal(first.client.driver, 'd1');
	assert.equal(await resolveAdminStorageContext(bindings), first);
	assert.equal(queries, 0);
	const original: AdminEmployeeSnapshot = {
		employee: { id: 'orphan', username: 'orphan', display_name: null, role_id: 'missing-role', status: 'active', version: 7 },
		role: null, passwordHash: 'unused-fixture',
	};
	const before = structuredClone(original);
	const principal = employeePrincipal(original);
	assert.deepEqual(principal.permissions, []);
	assert.deepEqual(original, before);
});

test('built-in administrators share console access to staff and role assignment', async () => {
	const manager: AdminEmployeeSnapshot = {
		employee: { id: 'manager', username: 'manager', display_name: null, status: 'active', role_id: 'administrator', version: 0 },
		role: { id: 'administrator', name: 'Administrator', is_builtin: true,
			version: 0, permissions: ['dashboard.read', 'providers.secrets.read'], member_count: 1 },
		passwordHash: 'fixture',
	};
	const restrictedRole = { ...manager.role!, id: 'external-role', is_builtin: false,
		permissions: ['admin_keys.read'], member_count: 2 };
	const staff: AdminEmployeeSnapshot = {
		...manager, employee: { ...manager.employee, id: 'another-employee', role_id: restrictedRole.id }, role: restrictedRole,
	};
	const secondStaff = { ...staff.employee, id: 'second-employee', status: 'disabled' };
	const peer = { ...manager, employee: { ...manager.employee, id: 'peer', username: 'peer' } };
	const customSubAdmin = { ...manager.role!, id: 'sub-admin', is_builtin: false, permissions: ['dashboard.read', 'rbac.write'] };
	const subAdminStaff = { ...staff, employee: { ...staff.employee, id: 'sub-admin-staff', role_id: customSubAdmin.id }, role: customSubAdmin };
	const snapshots = [manager, peer, staff, subAdminStaff];
	const env = {};
	const principal = employeePrincipal(manager);
	assert.equal(principal.displayName, null);
	assert.equal(principal.roleName, 'Administrator');
	assert.equal(hasAdminPermission(principal, 'providers.secrets.read'), true);
	assert.equal(hasAdminPermission(principal, 'rbac.write'), true);
	assert.equal(hasAdminPermission(principal, 'rbac.audit.read'), true);
	const edits: Array<{ id: string; patch: object }> = [];
	const tx = {
		roles: async () => [manager.role!, restrictedRole, customSubAdmin],
		employeeById: async (id: string) => snapshots.find(({ employee }) => employee.id === id),
		updateEmployee: (id: string, patch: object) => { edits.push({ id, patch }); },
		audit: () => {},
	};
	const repositories = {
		client: { driver: 'd1', raw: {} },
		adminRbac: { ...tx, employees: async () => [...snapshots.map(({ employee }) => employee), secondStaff],
			mutate: async (build: (transaction: typeof tx) => unknown) => build(tx) },
	} as unknown as GatewayRepositories;
	const consolePrincipal: AdminPrincipal = { type: 'console', id: 'console:admin', username: 'admin' };
	const scopedPrincipal: AdminPrincipal = { ...principal, id: 'employee:scoped', userId: 'scoped', roleId: 'preset',
		permissions: ['dashboard.read', 'providers.secrets.read', 'rbac.read'] };
	const app = new Hono<AdminEnv>();
	app.use('*', async (c, next) => {
		c.set('principal', c.req.header('x-test-console') ? consolePrincipal : c.req.header('x-test-scoped') ? scopedPrincipal : principal);
		c.set('repositories', repositories);
		await next();
	});
	app.route('/', adminRbacRoutes);
	for (const path of ['/users/another-employee', '/roles/external-role']) {
		const employeeResponse = await app.request(path, undefined, env);
		assert.equal(employeeResponse.status, 200);
		assert.deepEqual(await employeeResponse.json(), await (await app.request(path, { headers: { 'x-test-console': '1' } }, env)).json());
	}
	const scoped = await app.request('/roles/administrator', { headers: { 'x-test-scoped': '1' } }, env);
	assert.equal(scoped.status, 403);
	const assign = (id: string, roleId: string, headers?: Record<string, string>) => app.request(`/users/${id}/role`, {
		method: 'PUT', headers, body: JSON.stringify({ roleId, expectedVersion: 0 }),
	}, env);
	const consoleHeaders = { 'x-test-console': '1' };
	for (const headers of [undefined, consoleHeaders]) {
		assert.equal((await assign(peer.employee.id, restrictedRole.id, headers)).status, 200);
		assert.equal((await assign(staff.employee.id, 'administrator', headers)).status, 200);
	}
	assert.equal(edits.length, 4);
	const list = await app.request('/users', undefined, env);
	const { data: employees } = await list.json() as { data: Array<{ id: string; can_assign_role: boolean }> };
	assert.ok(employees.every((employee) => employee.can_assign_role));
	const consoleList = await app.request('/users', { headers: consoleHeaders }, env);
	const { data: consoleEmployees } = await consoleList.json() as { data: typeof employees };
	assert.deepEqual(consoleEmployees.map((e) => e.id), employees.map((e) => e.id));
	assert.ok(consoleEmployees.every((e) => e.can_assign_role));
	const candidates = async (headers?: Record<string, string>) => {
		const response = await app.request('/assignable-roles', { headers }, env);
		const { data } = await response.json() as { data: Array<{ id: string }> };
		return data.map((role) => role.id);
	};
	assert.deepEqual(await candidates(), await candidates(consoleHeaders));
	assert.deepEqual(await candidates(consoleHeaders), ['administrator', restrictedRole.id, 'sub-admin']);
	const deletion = await app.request('/roles/external-role?expectedVersion=0', { method: 'DELETE' }, {});
	assert.equal(deletion.status, 409);
	assert.equal((await deletion.json() as { code: string }).code, 'ADMIN_RBAC_ROLE_IN_USE');
	const invalid = await app.request('/roles', { method: 'POST', body: JSON.stringify({
		name: 'Invalid grants', permissions: ['providers.secrets.read', 'models.read'],
	}) }, {});
	assert.equal(invalid.status, 400);
	assert.equal((await invalid.json() as { code: string }).code, 'ADMIN_RBAC_PERMISSION_DEPENDENCY');
});

test('RBAC lists filter and paginate authorized accounts and roles without exposing out-of-scope totals', async () => {
	const roles = Array.from({ length: 36 }, (_, index) => ({
		id: `role-${index}`, name: `Role ${index}`, is_builtin: false,
		version: 0, permissions: ['dashboard.read'], member_count: 1,
	}));
	const hidden = { ...roles[0], id: 'hidden', permissions: ['config.read'] };
	const employees = [...roles, hidden].map((role, index) => ({
		id: `user-${index}`, username: `user_${index}`, display_name: null, role_id: role.id,
		status: index < 31 ? 'active' : 'disabled', version: 0,
	}));
	const principal: AdminPrincipal = { type: 'employee', id: 'employee:manager', userId: 'manager', roleId: 'manager-role',
		username: 'manager', userVersion: 0, roleVersion: 0,
		permissions: ['dashboard.read', 'rbac.read'] };
	const app = new Hono<AdminEnv>();
	app.use('*', async (c, next) => {
		c.set('principal', principal);
		c.set('repositories', { adminRbac: { roles: async () => [...roles, hidden], employees: async () => employees } } as unknown as GatewayRepositories);
		await next();
	});
	app.route('/', adminRbacRoutes);
	for (const resource of ['users', 'roles']) {
		const list = async (query: string) => {
			const response = await app.request(`/${resource}${query}`, undefined, {});
			assert.equal(response.status, 200);
			return response.json() as Promise<{ data: Array<{ id: string; status: string; permissions?: string[] }>; total: number; page?: number; page_size?: number }>;
		};
		const all = await list('');
		assert.equal(all.data.length, 36);
		assert.equal(all.total, 36);
		const first = await list('?page=1&page_size=15');
		const second = await list('?page=2&page_size=15');
		assert.equal(first.data.length, 15);
		assert.equal(second.data.length, 15);
		assert.equal(new Set([...first.data, ...second.data].map(({ id }) => id)).size, 30);
		assert.equal(first.total, 36);
		if (resource === 'users') {
			const active = await list('?page=2&page_size=30&status=active');
			assert.equal(active.total, 31);
			assert.equal(active.data.length, 1);
			assert.equal(active.page, 2);
			assert.ok(active.data.every(({ status }) => status === 'active'));
			const disabled = await list('?page=99&page_size=15&status=disabled');
			assert.equal(disabled.total, 5);
			assert.equal(disabled.page, 1);
			assert.ok(disabled.data.every(({ status }) => status === 'disabled'));
		} else {
			assert.ok(first.data.every((role) => !('status' in role)));
			assert.equal((await app.request('/roles?status=active', undefined, {})).status, 400);
		}
		const thirty = await list('?page_size=30');
		assert.equal(thirty.data.length, 30);
		if (resource === 'roles') assert.deepEqual(first.data[0].permissions, ['dashboard.read']);
		for (const invalid of ['status=other', 'page=0', 'page=1.5', 'page=1000001', 'page_size=20', 'page_size=0', 'page_size=NaN']) {
			assert.equal((await app.request(`/${resource}?${invalid}`, undefined, {})).status, 400);
		}
	}
});

test('empty RBAC lists return the first page and a zero total', async () => {
	const app = new Hono<AdminEnv>();
	app.use('*', async (c, next) => {
		c.set('principal', { type: 'console', id: 'console:admin', username: 'admin' });
		c.set('repositories', { adminRbac: { roles: async () => [], employees: async () => [] } } as unknown as GatewayRepositories);
		await next();
	});
	app.route('/', adminRbacRoutes);
	for (const resource of ['users', 'roles']) {
		const response = await app.request(`/${resource}?page=8&page_size=30`, undefined, {});
		assert.equal(response.status, 200);
		assert.deepEqual(await response.json(), { success: true, data: [], total: 0, page: 1, page_size: 30 });
	}
});

const routeWriter: AdminPrincipal = {
	type: 'api_key',
	id: 'admin_key:routes-bot',
	keyId: 'routes-bot',
	ownerAdminUserId: null,
	permissions: ['routes.write'],
};

test('write permission includes matching read but no unrelated permission', () => {
	assert.equal(hasAdminPermission(routeWriter, 'routes.read'), true);
	assert.equal(hasAdminPermission(routeWriter, 'routes.write'), true);
	assert.equal(hasAdminPermission(routeWriter, 'analytics.models.read'), false);
});

test('star normalizes to the only stored permission and grants delegable permissions', () => {
	assert.deepEqual(normalizeAdminPermissions(['routes.read', '*', 'logs.read']), ['*']);
	const principal: AdminPrincipal = {
		type: 'api_key', id: 'admin_key:full', keyId: 'full', ownerAdminUserId: null, permissions: ['*'],
	};
	assert.equal(hasAdminPermission(principal, 'providers.secrets.read'), true);
	assert.equal(hasAdminPermission(principal, 'rbac.write'), false);
	assert.equal(hasAdminPermission(principal, 'admin_keys.write'), false);
	assert.equal(hasAdminPermission(principal, 'routes.write'), true);
	assert.deepEqual(parseAdminPermissions('["*","unknown.permission"]'), ['*']);
});

test('mcp write does not reveal upstream secrets', () => {
	const writer: AdminPrincipal = {
		type: 'api_key',
		id: 'admin_key:mcp',
		keyId: 'mcp',
		ownerAdminUserId: null,
		permissions: ['mcp.write'],
	};
	assert.equal(hasAdminPermission(writer, 'mcp.read'), true);
	assert.equal(hasAdminPermission(writer, 'mcp.secrets.read'), false);
	assert.equal(hasAdminPermission(writer, 'providers.secrets.read'), false);
});

test('per-key secret predicate separates REST catalog secrets from system config secrets', () => {
	const rows = [
		{ key: 'WEB_SEARCH_CATALOG', value: JSON.stringify({ tavily: { apiKey: 'rest-secret' } }) },
		{ key: 'ALERT_WEBHOOK_FEISHU_URL', value: 'https://open.feishu.cn/open-apis/bot/v2/hook/secret' },
	] as never;
	const restOnly = prepareAdminConfigRows(rows, (key) => key === 'WEB_SEARCH_CATALOG');
	assert.equal(restOnly[0]?.value, JSON.stringify({ tavily: { apiKey: 'rest-secret' } }));
	assert.equal(restOnly[1]?.value, MASKED_ADMIN_SECRET);
	const configOnly = prepareAdminConfigRows(rows, (key) => key !== 'WEB_SEARCH_CATALOG');
	assert.equal(configOnly[0]?.value, JSON.stringify({ tavily: { apiKey: MASKED_ADMIN_SECRET } }));
	assert.equal(configOnly[1]?.value, 'https://open.feishu.cn/open-apis/bot/v2/hook/secret');
});

test('permission matrix protects console-only surfaces and defaults to deny', () => {
	assert.deepEqual(getAdminAuthorizationDecision('GET', '/admin/access-keys'), { kind: 'permission', permission: 'admin_keys.read', browser: true });
	// Access Audit 已移除：该路径必须落入兜底 deny，不得被重新注册为可访问面
	assert.deepEqual(getAdminAuthorizationDecision('GET', '/admin/admin-audit-logs'), { kind: 'deny' });
	assert.deepEqual(getAdminAuthorizationDecision('GET', '/admin/providers/p1/api-key'), {
		kind: 'permission', permission: 'providers.secrets.read', additional: ['providers.read'],
	});
	assert.deepEqual(getAdminAuthorizationDecision('GET', '/admin/providers/p1/quota'), {
		kind: 'permission', permission: 'providers.read',
	});
	assert.deepEqual(getAdminAuthorizationDecision('GET', '/admin/playground/realtime'), {
		kind: 'permission', permission: 'routes.write',
	});
	assert.deepEqual(getAdminAuthorizationDecision('GET', '/admin/playground/options'), {
		kind: 'permission', permission: 'routes.write',
	});
	assert.deepEqual(getAdminAuthorizationDecision('GET', '/admin/providers/import/catalog'), {
		kind: 'permission', permission: 'providers.read',
	});
	assert.deepEqual(getAdminAuthorizationDecision('GET', '/admin/models/import/catalog'), {
		kind: 'permission', permission: 'models.read',
	});
	assert.deepEqual(getAdminAuthorizationDecision('GET', '/admin/users/u1/display-discounts'), {
		kind: 'permission', permission: 'users.read',
	});
	assert.deepEqual(getAdminAuthorizationDecision('GET', '/admin/users/u1/audit-logs'), {
		kind: 'permission', permission: 'audit.read',
	});
	assert.deepEqual(getAdminAuthorizationDecision('GET', '/admin/keys/k1/logs'), {
		kind: 'permission', permission: 'logs.read',
	});
	assert.deepEqual(getAdminAuthorizationDecision('GET', '/admin/analytics/keys'), {
		kind: 'permission', permission: 'analytics.users.read',
	});
	assert.deepEqual(getAdminAuthorizationDecision('GET', '/admin/analytics/reliability'), {
		kind: 'permission', permission: 'analytics.reliability.read',
	});
	assert.deepEqual(getAdminAuthorizationDecision('GET', '/admin/oauth-access-tokens'), {
		kind: 'permission', permission: 'user_keys.read',
	});
	assert.deepEqual(getAdminAuthorizationDecision('POST', '/admin/oauth-access-tokens/t1/revoke'), {
		kind: 'permission', permission: 'user_keys.write',
	});
	assert.deepEqual(getAdminAuthorizationDecision('POST', '/admin/users/u1/oauth-access-tokens'), {
		kind: 'permission', permission: 'user_keys.write',
	});
	assert.deepEqual(getAdminAuthorizationDecision('GET', '/admin/users/u1/oauth-access-tokens'), {
		kind: 'permission', permission: 'user_keys.read',
	});
	assert.deepEqual(getAdminAuthorizationDecision('GET', '/admin/not-registered'), { kind: 'deny' });
	assert.deepEqual(getAdminAuthorizationDecision('GET', '/admin/rbac-extra/users'), { kind: 'deny' });
	assert.deepEqual(getAdminAuthorizationDecision('PUT', '/admin/models'), { kind: 'deny' });
	assert.deepEqual(getAdminAuthorizationDecision('GET', '/admin/keys/k1/secret'), { kind: 'deny' });
	assert.deepEqual(getAdminAuthorizationDecision('HEAD', '/admin/keys/k1'), { kind: 'permission', permission: 'user_keys.read' });
	assert.deepEqual(getAdminAuthorizationDecision('GET', '/admin/mcp-servers'), { kind: 'permission', permission: 'mcp.read' });
	assert.deepEqual(getAdminAuthorizationDecision('GET', '/admin/mcp-servers/import/catalog'), {
		kind: 'permission', permission: 'mcp.read',
	});
	assert.deepEqual(getAdminAuthorizationDecision('POST', '/admin/mcp-servers/server-1/sync'), { kind: 'permission', permission: 'mcp.write' });
	assert.deepEqual(getAdminAuthorizationDecision('GET', '/admin/mcp-servers/server-1/reveal'), {
		kind: 'permission', permission: 'mcp.secrets.read', additional: ['mcp.read'],
	});
});

test('maintenance uses the config read/write permission pair', () => {
	assert.deepEqual(getAdminAuthorizationDecision('GET', '/admin/maintenance'), {
		kind: 'permission', permission: 'config.read',
	});
	assert.deepEqual(getAdminAuthorizationDecision('PUT', '/admin/maintenance'), {
		kind: 'permission', permission: 'config.write',
	});
	const configWriter: AdminPrincipal = {
		type: 'api_key', id: 'admin_key:cfg', keyId: 'cfg', ownerAdminUserId: null, permissions: ['config.write'],
	};
	assert.equal(hasAdminPermission(configWriter, 'config.read'), true);
	assert.equal(hasAdminPermission(configWriter, 'config.write'), true);
});

test('oauth endpoints use the mcp read/write permission pair', () => {
	assert.deepEqual(getAdminAuthorizationDecision('GET', '/admin/oauth/authorization-requests/abc'), {
		kind: 'permission', permission: 'mcp.read',
	});
	assert.deepEqual(getAdminAuthorizationDecision('POST', '/admin/oauth/authorization-requests/abc/accept'), {
		kind: 'permission', permission: 'mcp.write',
	});
	assert.deepEqual(getAdminAuthorizationDecision('GET', '/admin/oauth/apps'), { kind: 'permission', permission: 'mcp.read' });
	assert.deepEqual(getAdminAuthorizationDecision('POST', '/admin/oauth/apps/x/revoke'), {
		kind: 'permission', permission: 'mcp.write',
	});
	// 旧的访问令牌接口仍归 user_keys
	assert.deepEqual(getAdminAuthorizationDecision('GET', '/admin/oauth-access-tokens'), {
		kind: 'permission', permission: 'user_keys.read',
	});
	const portal: AdminPrincipal = {
		type: 'api_key', id: 'admin_key:portal', keyId: 'portal', ownerAdminUserId: null, permissions: ['mcp.write', 'user_keys.write'],
	};
	assert.equal(hasAdminPermission(portal, 'mcp.read'), true);
	assert.equal(hasAdminPermission(portal, 'user_keys.read'), true);
	assert.equal(hasAdminPermission(portal, 'providers.secrets.read'), false);
});

test('config masking removes legacy MASTER_KEY and recursively masks catalog credentials', () => {
	const rows = prepareAdminConfigRows([
		{ key: 'MASTER_KEY', value: 'legacy', description: null },
		{ key: 'ALERT_WEBHOOK_WECOM_URL', value: 'https://example.test/hook/secret', description: null },
		{ key: 'WEB_SEARCH_CATALOG', value: JSON.stringify({ tavily: { apiKey: 'tvly-secret', metered: 1 } }), description: null },
	], false);
	assert.equal(rows.some((row) => row.key === 'MASTER_KEY'), false);
	assert.equal(rows[0]?.value, '••••••••');
	assert.equal(JSON.parse(rows[1]?.value ?? '{}').tavily.apiKey, '••••••••');
});

test('masked or omitted catalog credentials survive ordinary writes', () => {
	const previous = JSON.stringify({ tavily: { apiKey: 'stored-key', metered: 1 } });
	for (const next of [JSON.stringify({ tavily: { apiKey: MASKED_ADMIN_SECRET, metered: 2 } }), '{"tavily":{"metered":2}}']) {
		const result = prepareConfigWrite('WEB_SEARCH_CATALOG', previous, next);
		assert.equal(result.changesSecret, false);
		assert.deepEqual(JSON.parse(result.value!), { tavily: { apiKey: 'stored-key', metered: 2 } });
	}
	assert.equal(prepareConfigWrite('WEB_SEARCH_CATALOG', previous, '{}').changesSecret, true);
	assert.equal(prepareConfigWrite('WEB_SEARCH_CATALOG', previous, '{"tavily":{"apiKey":""}}').changesSecret, true);
	assert.equal(prepareConfigWrite('CATALOG_SOURCE_TOKEN', 'stored', MASKED_ADMIN_SECRET).value, 'stored');
});

test('admin secrets and session hashes use expected formats', async () => {
	const key = generateAdminApiKey();
	assert.match(key, /^sk-admin-[0-9a-f]{64}$/);
	assert.match(await hashSessionToken('session-token'), /^[0-9a-f]{64}$/);
	assert.notEqual(await hashSessionToken('session-token'), await hashSessionToken('other-token'));
	assert.equal(await timingSafeEqualSecret('admin-password', 'admin-password'), true);
	assert.equal(await timingSafeEqualSecret('admin-password', 'wrong-password'), false);
});

test('authentication resolves active named keys and persistent sessions', async () => {
	const sessionToken = 'valid-session';
	const expectedSessionHash = await hashSessionToken(sessionToken);
	let touchedKeyId: string | null = null;
	const repositories = {
		adminRbac: { employeeIdentity: async () => null },
		adminAccess: {
			getActiveApiKeyBySecret: async (secret: string) => secret === 'active-secret' ? {
				id: 'routes-bot', name: 'routes-bot', description: null, secretKey: secret,
				keyPrefix: 'active-secret', permissionsJson: '["routes.write"]', status: 'active' as const,
				ownerAdminUserId: null,
				lastUsedAt: null, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', revokedAt: null,
			} : null,
			touchApiKey: async (id: string) => { touchedKeyId = id; },
			getValidSession: async (tokenHash: string) => tokenHash === expectedSessionHash ? {
				tokenHash, username: 'admin', adminUserId: null, createdAt: '2026-01-01T00:00:00.000Z', expiresAt: '2027-01-01T00:00:00.000Z',
			} : null,
		},
	};

	assert.deepEqual(
		await authenticateAdminRequest(new Request('https://admin.test/api/admin/routes', {
			headers: { authorization: 'Bearer active-secret' },
		}), repositories, 'admin'),
		{ type: 'api_key', id: 'admin_key:routes-bot', keyId: 'routes-bot', ownerAdminUserId: null, permissions: ['routes.write'] }
	);
	assert.equal(touchedKeyId, 'routes-bot');
	assert.equal(await authenticateAdminRequest(new Request('https://admin.test/api/admin/routes', {
		headers: { cookie: `admin_session=${sessionToken}` },
	}), repositories, 'independent-super-admin'), null);
	assert.deepEqual(
		await authenticateAdminRequest(new Request('https://admin.test/api/admin/routes', {
			headers: { cookie: `admin_session=${sessionToken}` },
		}), repositories, 'admin'),
		{ type: 'console', id: 'console:admin', username: 'admin' }
	);
	assert.equal(await authenticateAdminRequest(new Request('https://admin.test/api/admin/routes', {
		headers: { authorization: 'Bearer revoked-or-unknown' },
	}), repositories, 'admin'), null);
});

test('a denied employee management write records an audit without logging request input', async () => {
	const audit: AdminRbacAudit[] = [];
	const repositories = { client: { driver: 'd1', raw: {} },
		adminRbac: { employeeById: async () => ({
			employee: { id: 'staff', username: 'staff', status: 'active', role_id: 'missing', version: 0 }, role: null,
		}), recordDenial: async (entry: AdminRbacAudit) => { audit.push(entry); } },
	} as unknown as GatewayRepositories;
	const employee = { type: 'employee' as const, id: 'employee:staff' as const,
		userId: 'staff', username: 'staff', sessionHash: 'fixture' };
	const result = await authorizeAdminRequest(new Request('https://admin.test/admin/rbac/users/administrator/role', {
		method: 'PUT', body: JSON.stringify({ privateInput: 'not-for-audit' }),
	}), employee, repositories);
	assert.ok(result instanceof Response);
	assert.equal(result.status, 403);
	assert.equal(audit.length, 1);
	assert.equal(audit[0]?.action, 'assign_role');
	assert.equal(audit[0]?.target_id, 'administrator');
	assert.equal(audit[0]?.result, 'forbidden');
	assert.ok(!audit[0]?.detail.includes('not-for-audit'));
});

test('an in-flight employee snapshot cannot refill permissions revoked in the same instance', async () => {
	const snapshot: AdminEmployeeSnapshot = {
		employee: { id: 'rbac-cache-test', username: 'staff', display_name: null, role_id: 'role', status: 'active', version: 0 },
		role: { id: 'role', name: 'Role', is_builtin: false,
			version: 0, permissions: ['routes.write'], member_count: 1 },
		passwordHash: 'fixture',
	};
	let release!: (value: AdminEmployeeSnapshot) => void;
	const pending = new Promise<AdminEmployeeSnapshot>((resolve) => { release = resolve; });
	let reads = 0;
	const repos = {
		client: { driver: 'd1', raw: {} },
		adminRbac: { employeeById: async () => ++reads === 1 ? pending : {
			...snapshot, role: { ...snapshot.role!, version: 1, permissions: ['dashboard.read'] },
		} },
	} as unknown as GatewayRepositories;
	const identity = { type: 'employee' as const, id: 'employee:rbac-cache-test' as const,
		userId: snapshot.employee.id, username: 'staff', sessionHash: 'fixture' };
	const inFlight = resolveEmployeePermissions(repos, identity.userId);
	invalidateAdminPermissions(repos, { roleId: 'role' });
	release(snapshot);
	assert.deepEqual((await inFlight)?.permissions, ['dashboard.read']);
	assert.equal(reads, 2);
	const denied = await authorizeAdminRequest(new Request('https://admin.test/admin/routes'), identity, repos);
	assert.ok(denied instanceof Response);
	assert.equal(denied.status, 403);
});

test('employee-owned integration keys follow owner status and intersect with current role permissions at runtime', async () => {
	let ownerStatus: 'active' | 'disabled' = 'active';
	let ownerRoleId = 'ops-role';
	let ownerRolePerms = ['routes.write', 'models.read'];
	let touched = 0;

	const keySecret = 'sk-admin-' + '1'.repeat(64);
	const keyRow = {
		id: 'emp-key-1',
		name: 'ops-bot',
		description: null,
		secretKey: keySecret,
		keyPrefix: keySecret.slice(0, 12),
		permissionsJson: '["routes.write","models.read"]',
		status: 'active' as const,
		ownerAdminUserId: 'emp-runtime-1',
		lastUsedAt: null,
		createdAt: '2026-01-01T00:00:00.000Z',
		updatedAt: '2026-01-01T00:00:00.000Z',
		revokedAt: null,
	};
	const repos = {
		client: { driver: 'd1', raw: {} },
		adminAccess: {
			getActiveApiKeyBySecret: async (secret: string) => (secret === keySecret ? keyRow : null),
			touchApiKey: async () => { touched++; },
			getValidSession: async () => null,
		},
		adminRbac: {
			employeeIdentity: async (id: string) =>
				id === 'emp-runtime-1' ? { id, username: 'alice', status: ownerStatus } : null,
			employeeById: async (id: string) =>
				id === 'emp-runtime-1'
					? {
						employee: {
							id, username: 'alice', display_name: 'Alice',
							role_id: ownerRoleId, status: ownerStatus, version: 0,
						},
						role: {
							id: ownerRoleId, name: ownerRoleId,
							is_builtin: ownerRoleId === 'administrator',
							version: 0, permissions: ownerRolePerms, member_count: 1,
						},
						passwordHash: 'fixture',
					}
					: null,
		},
	} as unknown as GatewayRepositories;

	const req = (path: string, method = 'GET') =>
		new Request(`https://admin.test${path}`, { method, headers: { authorization: `Bearer ${keySecret}` } });

	// Active owner with routes.write + models.read: both write and read succeed.
	const identity = await authenticateAdminRequest(req('/admin/routes', 'POST'), repos, 'root');
	assert.deepEqual(identity, {
		type: 'api_key', id: 'admin_key:emp-key-1', keyId: 'emp-key-1',
		ownerAdminUserId: 'emp-runtime-1', permissions: ['routes.write', 'models.read'],
	});
	assert.equal(touched, 1);
	const allowedWrite = await authorizeAdminRequest(req('/admin/routes', 'POST'), identity!, repos);
	assert.ok(!(allowedWrite instanceof Response));

	// Downgrade owner role from routes.write to routes.read only: read stays allowed, write and models.read become 403.
	ownerRolePerms = ['routes.read'];
	invalidateAdminPermissions(repos, { userId: 'emp-runtime-1' });
	const allowedRead = await authorizeAdminRequest(req('/admin/routes', 'GET'), identity!, repos);
	assert.ok(!(allowedRead instanceof Response));
	const deniedWrite = await authorizeAdminRequest(req('/admin/routes', 'POST'), identity!, repos);
	assert.ok(deniedWrite instanceof Response && deniedWrite.status === 403);
	const deniedModels = await authorizeAdminRequest(req('/admin/models', 'GET'), identity!, repos);
	assert.ok(deniedModels instanceof Response && deniedModels.status === 403);

	// Disable owner: authentication immediately returns null (401) and does not touch last_used_at.
	ownerStatus = 'disabled';
	invalidateAdminPermissions(repos, { userId: 'emp-runtime-1' });
	assert.equal(await authenticateAdminRequest(req('/admin/routes', 'GET'), repos, 'root'), null);
	assert.equal(touched, 1);
	const deniedAfterDisable = await authorizeAdminRequest(req('/admin/routes', 'GET'), identity!, repos);
	assert.ok(deniedAfterDisable instanceof Response && deniedAfterDisable.status === 401);

	// Re-enable owner: active key automatically resumes working under the owner's current role permissions.
	ownerStatus = 'active';
	invalidateAdminPermissions(repos, { userId: 'emp-runtime-1' });
	const resumedIdentity = await authenticateAdminRequest(req('/admin/routes', 'GET'), repos, 'root');
	assert.ok(resumedIdentity);
	assert.equal(touched, 2);
	const resumedRead = await authorizeAdminRequest(req('/admin/routes', 'GET'), resumedIdentity!, repos);
	assert.ok(!(resumedRead instanceof Response));
	const stillDeniedWrite = await authorizeAdminRequest(req('/admin/routes', 'POST'), resumedIdentity!, repos);
	assert.ok(stillDeniedWrite instanceof Response && stillDeniedWrite.status === 403);

	// Wildcard key owned by administrator resolves to all delegable permissions, shrinks on downgrade, and fails closed if role permissions are empty.
	assert.deepEqual(
		resolveEffectiveApiKeyPermissions(['*'], { permissions: [...ALL_ROLE_PERMISSIONS] }).sort(),
		[...DELEGABLE_PERMISSIONS].sort(),
	);
	assert.deepEqual(
		resolveEffectiveApiKeyPermissions(['*'], { permissions: ['models.read', 'admin_keys.read'] }),
		['models.read'],
	);
	assert.deepEqual(
		resolveEffectiveApiKeyPermissions(['*'], { permissions: [] }),
		[],
	);
});

test('access-keys routes enforce per-owner isolation and console-only read/status governance on others keys', async () => {
	type StoredKey = {
		id: string;
		name: string;
		description: string | null;
		secretKey: string;
		keyPrefix: string;
		permissionsJson: string;
		status: 'active' | 'revoked';
		ownerAdminUserId: string | null;
		lastUsedAt: string | null;
		createdAt: string;
		updatedAt: string;
		revokedAt: string | null;
	};
	const now = '2026-01-01T00:00:00.000Z';
	const keys = new Map<string, StoredKey>([
		['k-console', {
			id: 'k-console', name: 'legacy-master', description: 'Console key',
			secretKey: 'sk-admin-' + 'a'.repeat(64), keyPrefix: 'sk-admin-aaa',
			permissionsJson: '["*"]', status: 'active', ownerAdminUserId: null,
			lastUsedAt: null, createdAt: now, updatedAt: now, revokedAt: null,
		}],
		['k-alice', {
			id: 'k-alice', name: 'ci-bot', description: 'Alice key',
			secretKey: 'sk-admin-' + 'b'.repeat(64), keyPrefix: 'sk-admin-bbb',
			permissionsJson: '["routes.write","models.read"]', status: 'active', ownerAdminUserId: 'emp-alice',
			lastUsedAt: null, createdAt: now, updatedAt: now, revokedAt: null,
		}],
		['k-admin-emp', {
			id: 'k-admin-emp', name: 'ci-bot', description: 'Admin employee key',
			secretKey: 'sk-admin-' + 'c'.repeat(64), keyPrefix: 'sk-admin-ccc',
			permissionsJson: '["*"]', status: 'active', ownerAdminUserId: 'emp-admin',
			lastUsedAt: null, createdAt: now, updatedAt: now, revokedAt: null,
		}],
	]);

	let alicePerms = ['admin_keys.write', 'routes.write', 'models.read'];
	const snapshots = new Map<string, () => AdminEmployeeSnapshot>([
		['emp-alice', () => ({
			employee: { id: 'emp-alice', username: 'alice', display_name: 'Alice', role_id: 'ops', status: 'active', version: 0 },
			role: { id: 'ops', name: 'Ops', is_builtin: false, version: 0, permissions: alicePerms, member_count: 1 },
			passwordHash: 'fixture',
		})],
		['emp-admin', () => ({
			employee: { id: 'emp-admin', username: 'sysadmin', display_name: 'Sys Admin', role_id: 'administrator', status: 'active', version: 0 },
			role: { id: 'administrator', name: 'Administrator', is_builtin: true, version: 0, permissions: [], member_count: 1 },
			passwordHash: 'fixture',
		})],
		['emp-readonly', () => ({
			employee: { id: 'emp-readonly', username: 'viewer', display_name: 'Viewer', role_id: 'key-reader', status: 'active', version: 0 },
			role: { id: 'key-reader', name: 'Key Reader', is_builtin: false, version: 0, permissions: ['admin_keys.read', 'models.read'], member_count: 1 },
			passwordHash: 'fixture',
		})],
	]);
	keys.set('k-readonly', {
		id: 'k-readonly', name: 'viewer-key', description: null,
		secretKey: 'sk-admin-' + 'd'.repeat(64), keyPrefix: 'sk-admin-ddd',
		permissionsJson: '["models.read"]', status: 'active', ownerAdminUserId: 'emp-readonly',
		lastUsedAt: null, createdAt: now, updatedAt: now, revokedAt: null,
	});

	const tx = {
		employeeById: async (id: string) => snapshots.get(id)?.() ?? null,
		apiKeyScope: async (id: string) => {
			const row = keys.get(id);
			return row ? {
				permissions_json: row.permissionsJson,
				secret_key: row.secretKey,
				status: row.status,
				owner_admin_user_id: row.ownerAdminUserId,
			} : null;
		},
		createKey: (id: string, name: string, description: string | null, secret: string, permissions: string, ownerAdminUserId: string | null) => {
			for (const existing of keys.values()) {
				if (existing.ownerAdminUserId === ownerAdminUserId && existing.name === name) {
					throw new Error('UNIQUE constraint failed');
				}
			}
			keys.set(id, {
				id, name, description, secretKey: secret, keyPrefix: secret.slice(0, 12),
				permissionsJson: permissions, status: 'active', ownerAdminUserId,
				lastUsedAt: null, createdAt: now, updatedAt: now, revokedAt: null,
			});
		},
		updateKey: (id: string, patch: Record<string, unknown>) => {
			const row = keys.get(id)!;
			if (patch.name !== undefined) row.name = String(patch.name);
			if (patch.description !== undefined) row.description = patch.description as string | null;
			if (patch.permissions_json !== undefined) row.permissionsJson = String(patch.permissions_json);
			if (patch.secret_key !== undefined) row.secretKey = String(patch.secret_key);
			if (patch.key_prefix !== undefined) row.keyPrefix = String(patch.key_prefix);
			if (patch.status !== undefined) row.status = patch.status as 'active' | 'revoked';
		},
	};
	const repositories = {
		client: { driver: 'd1', raw: {} },
		adminAccess: {
			listApiKeys: async (ownerAdminUserId?: string) => {
				const all = [...keys.values()];
				if (ownerAdminUserId === undefined) return all;
				return all.filter((row) => row.ownerAdminUserId === ownerAdminUserId);
			},
			getApiKeyById: async (id: string) => keys.get(id) ?? null,
		},
		adminRbac: {
			employees: async () => [...snapshots.values()].map((fn) => fn().employee),
			employeeById: tx.employeeById,
			mutate: async (build: (transaction: typeof tx) => unknown) => build(tx),
		},
	} as unknown as GatewayRepositories;

	const consolePrincipal: AdminPrincipal = { type: 'console', id: 'console:root', username: 'root' };
	const alicePrincipal = () => employeePrincipal(snapshots.get('emp-alice')!());
	const adminEmpPrincipal = () => employeePrincipal(snapshots.get('emp-admin')!());
	const readonlyPrincipal = () => employeePrincipal(snapshots.get('emp-readonly')!());

	const app = new Hono<AdminEnv>();
	app.use('*', async (c, next) => {
		const who = c.req.header('x-actor');
		c.set(
			'principal',
			who === 'console' ? consolePrincipal
				: who === 'admin-emp' ? adminEmpPrincipal()
				: who === 'readonly' ? readonlyPrincipal()
				: alicePrincipal(),
		);
		c.set('repositories', repositories);
		await next();
	});
	app.route('/', adminAccessKeysRoutes);
	const env = { ADMIN_USERNAME: 'root' };
	const call = (actor: 'console' | 'alice' | 'admin-emp' | 'readonly', path: string, init?: RequestInit) =>
		app.request(path, { ...init, headers: { 'x-actor': actor, ...(init?.headers ?? {}) } }, env);

	// 1. Visibility: employees (including built-in administrator) only see their own keys; console sees all with owner metadata.
	const aliceList = await (await call('alice', '/')).json() as { data: Array<{ id: string; owner_type: string }> };
	assert.deepEqual(aliceList.data.map((item) => item.id), ['k-alice']);
	const adminEmpList = await (await call('admin-emp', '/')).json() as { data: Array<{ id: string }> };
	assert.deepEqual(adminEmpList.data.map((item) => item.id), ['k-admin-emp']);
	const consoleList = await (await call('console', '/')).json() as {
		data: Array<{ id: string; owner_type: string; owner_username: string | null }>;
	};
	assert.deepEqual(consoleList.data.map((item) => item.id).sort(), ['k-admin-emp', 'k-alice', 'k-console', 'k-readonly']);
	assert.equal(consoleList.data.find((item) => item.id === 'k-console')?.owner_type, 'console');
	assert.equal(consoleList.data.find((item) => item.id === 'k-console')?.owner_username, 'root');
	assert.equal(consoleList.data.find((item) => item.id === 'k-alice')?.owner_username, 'alice');

	// 2. Cross-owner isolation for employees (including built-in administrator): 404 on every endpoint.
	for (const actor of ['alice', 'admin-emp'] as const) {
		assert.equal((await call(actor, '/k-console')).status, 404);
		assert.equal((await call(actor, '/k-console/secret')).status, 404);
		assert.equal((await call(actor, '/k-console/rotate', { method: 'POST' })).status, 404);
		assert.equal((await call(actor, '/k-console/revoke', { method: 'POST' })).status, 404);
		assert.equal((await call(actor, '/k-console', { method: 'PATCH', body: JSON.stringify({ status: 'revoked' }) })).status, 404);
	}
	assert.equal((await call('admin-emp', '/k-alice')).status, 404);
	assert.equal((await call('admin-emp', '/k-alice/secret')).status, 404);

	// 3. Console super admin on other admin's key: can view, reveal secret, and toggle status; CANNOT edit or rotate.
	assert.equal((await call('console', '/k-alice')).status, 200);
	assert.equal((await call('console', '/k-alice/secret')).status, 200);
	assert.equal((await call('console', '/k-alice', { method: 'PATCH', body: JSON.stringify({ status: 'revoked' }) })).status, 200);
	assert.equal(keys.get('k-alice')?.status, 'revoked');
	assert.equal((await call('console', '/k-alice', { method: 'PATCH', body: JSON.stringify({ status: 'active' }) })).status, 200);
	assert.equal((await call('console', '/k-alice/revoke', { method: 'POST' })).status, 200);
	assert.equal((await call('console', '/k-alice', { method: 'PATCH', body: JSON.stringify({ status: 'active' }) })).status, 200);
	assert.equal((await call('console', '/k-alice/rotate', { method: 'POST' })).status, 403);
	assert.equal((await call('console', '/k-alice', { method: 'PATCH', body: JSON.stringify({ name: 'hijack' }) })).status, 403);
	assert.equal((await call('console', '/k-alice', { method: 'PATCH', body: JSON.stringify({ permissions: ['models.read'] }) })).status, 403);
	assert.equal((await call('console', '/k-alice', { method: 'PATCH', body: JSON.stringify({ status: 'revoked', name: 'both' }) })).status, 403);

	// 4. Console super admin on own key: full edit + rotate still works.
	assert.equal((await call('console', '/k-console', { method: 'PATCH', body: JSON.stringify({ description: 'Updated' }) })).status, 200);
	assert.equal((await call('console', '/k-console/rotate', { method: 'POST' })).status, 200);

	// 5. Creating keys assigns ownership to the creator and allows same name across different owners.
	const createdByAlice = await call('alice', '/', {
		method: 'POST',
		body: JSON.stringify({ name: 'legacy-master', permissions: ['models.read'] }),
	});
	assert.equal(createdByAlice.status, 201);
	const createdPayload = await createdByAlice.json() as { data: { id: string; owner_admin_user_id: string | null } };
	assert.equal(createdPayload.data.owner_admin_user_id, 'emp-alice');

	// Duplicate name for the same owner returns 409.
	assert.equal((await call('alice', '/', {
		method: 'POST',
		body: JSON.stringify({ name: 'legacy-master', permissions: ['models.read'] }),
	})).status, 409);

	// Creation enforces role permission ceilings: custom role cannot grant '*' or unowned permissions; built-in administrator can grant '*'.
	assert.equal((await call('alice', '/', {
		method: 'POST',
		body: JSON.stringify({ name: 'too-broad-star', permissions: ['*'] }),
	})).status, 403);
	assert.equal((await call('alice', '/', {
		method: 'POST',
		body: JSON.stringify({ name: 'too-broad-provider', permissions: ['providers.write'] }),
	})).status, 403);
	const createdByAdminEmp = await call('admin-emp', '/', {
		method: 'POST',
		body: JSON.stringify({ name: 'admin-star', permissions: ['*'] }),
	});
	assert.equal(createdByAdminEmp.status, 201);
	const adminEmpPayload = await createdByAdminEmp.json() as { data: { owner_admin_user_id: string | null } };
	assert.equal(adminEmpPayload.data.owner_admin_user_id, 'emp-admin');

	// Read-only employee (admin_keys.read without admin_keys.write) can list and reveal own key, but cannot create or toggle status.
	const readonlyList = await (await call('readonly', '/')).json() as { data: Array<{ id: string }> };
	assert.deepEqual(readonlyList.data.map((item) => item.id), ['k-readonly']);
	assert.equal((await call('readonly', '/k-readonly/secret')).status, 200);
	assert.equal((await call('readonly', '/', {
		method: 'POST',
		body: JSON.stringify({ name: 'blocked-create', permissions: ['models.read'] }),
	})).status, 403);
	assert.equal((await call('readonly', '/k-readonly', {
		method: 'PATCH',
		body: JSON.stringify({ status: 'revoked' }),
	})).status, 403);

	// 6. Downgraded employee can still reveal/rename/toggle/rotate own key, and can trim exceeded permissions.
	alicePerms = ['admin_keys.write', 'models.read'];
	assert.equal((await call('alice', '/k-alice/secret')).status, 200);
	assert.equal((await call('alice', '/k-alice', { method: 'PATCH', body: JSON.stringify({ name: 'ci-bot-v2' }) })).status, 200);
	assert.equal((await call('alice', '/k-alice/rotate', { method: 'POST' })).status, 200);
	assert.equal((await call('alice', '/k-alice', { method: 'PATCH', body: JSON.stringify({ status: 'revoked' }) })).status, 200);
	assert.equal((await call('alice', '/k-alice', { method: 'PATCH', body: JSON.stringify({ permissions: ['routes.write'] }) })).status, 403);
	assert.equal((await call('alice', '/k-alice', { method: 'PATCH', body: JSON.stringify({ permissions: ['models.read'] }) })).status, 200);
});

test('me/permissions returns account and role display metadata for console and employee sessions and rejects api keys', async () => {
	const consolePrincipal: AdminPrincipal = { type: 'console', id: 'console:root', username: 'root' };
	const employee: AdminPrincipal = employeePrincipal({
		employee: { id: 'emp-1', username: 'alice', display_name: 'Alice Chen', role_id: 'ops', status: 'active', version: 2 },
		role: { id: 'ops', name: 'Operations', is_builtin: false, version: 1, permissions: ['dashboard.read', 'routes.read'], member_count: 1 },
		passwordHash: 'fixture',
	});
	const apiKey: AdminPrincipal = { type: 'api_key', id: 'admin_key:k1', keyId: 'k1', ownerAdminUserId: null, permissions: ['*'] };

	const app = new Hono<AdminEnv>();
	app.use('*', async (c, next) => {
		const who = c.req.header('x-actor');
		c.set('principal', who === 'console' ? consolePrincipal : who === 'api-key' ? apiKey : employee);
		await next();
	});
	app.route('/', adminMeRoutes);

	const consoleRes = await app.request('/permissions', { headers: { 'x-actor': 'console' } });
	assert.equal(consoleRes.status, 200);
	assert.equal(consoleRes.headers.get('cache-control'), 'no-store');
	const consoleBody = await consoleRes.json() as { data: { type: string; username: string; displayName: string | null; roleName: string | null; permissions: string[] } };
	assert.equal(consoleBody.data.type, 'console');
	assert.equal(consoleBody.data.username, 'root');
	assert.equal(consoleBody.data.displayName, null);
	assert.equal(consoleBody.data.roleName, null);
	assert.ok(!consoleBody.data.permissions.includes('*'));

	const empRes = await app.request('/permissions', { headers: { 'x-actor': 'employee' } });
	assert.equal(empRes.status, 200);
	assert.equal(empRes.headers.get('cache-control'), 'no-store');
	const empBody = await empRes.json() as { data: { type: string; username: string; displayName: string | null; roleId: string; roleName: string | null; permissions: string[] } };
	assert.equal(empBody.data.type, 'employee');
	assert.equal(empBody.data.username, 'alice');
	assert.equal(empBody.data.displayName, 'Alice Chen');
	assert.equal(empBody.data.roleId, 'ops');
	assert.equal(empBody.data.roleName, 'Operations');
	assert.deepEqual(empBody.data.permissions, ['dashboard.read', 'routes.read']);

	const apiKeyRes = await app.request('/permissions', { headers: { 'x-actor': 'api-key' } });
	assert.equal(apiKeyRes.status, 403);
});

function integrationKeyAuthFixture(readLastUsedAt: () => string | Date | null, touchApiKey: () => Promise<void>) {
	const repos = {
		adminRbac: { employeeIdentity: async () => null },
		adminAccess: {
			getActiveApiKeyBySecret: async (secret: string) =>
				secret === 'throttled-secret'
					? {
						id: 'throttled-key', name: 'throttled-key', description: null, secretKey: secret,
						keyPrefix: 'throttled', permissionsJson: '["*"]', status: 'active' as const,
						ownerAdminUserId: null, lastUsedAt: readLastUsedAt() as string | null,
						createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', revokedAt: null,
					}
					: null,
			touchApiKey,
			getValidSession: async () => null,
		},
	};
	const makeReq = () =>
		new Request('https://admin.test/api/admin/users/u1', {
			headers: { authorization: 'Bearer throttled-secret' },
		});

	return { repos, makeReq };
}

test('integration key usage is recorded on first use and again after 60 seconds', async t => {
	const start = Date.UTC(2026, 0, 1);
	t.mock.timers.enable({ apis: ['Date'], now: start });
	let lastUsedAt: string | null = null;
	const touch = t.mock.fn(async () => { lastUsedAt = new Date().toISOString(); });
	const { repos, makeReq } = integrationKeyAuthFixture(() => lastUsedAt, touch);
	const authenticate = () => authenticateAdminRequest(makeReq(), repos, 'admin');

	const identity = await authenticate();
	assert.ok(identity);
	assert.equal(touch.mock.callCount(), 1);
	t.mock.timers.setTime(start + 59_999);
	assert.deepEqual(await authenticate(), identity);
	assert.equal(touch.mock.callCount(), 1);
	t.mock.timers.setTime(start + 60_000);
	assert.deepEqual(await authenticate(), identity);
	assert.equal(touch.mock.callCount(), 2);
});

test('authenticateAdminRequest throttles recent lastUsedAt and deduplicates concurrent touchApiKey writes', async () => {
	let lastUsedAt: string | Date;
	let touched = 0;
	const { repos, makeReq } = integrationKeyAuthFixture(() => lastUsedAt, async () => { touched += 1; });

	// Recent lastUsedAt (< 60s) across ISO, SQLite UTC string, Postgres timestamptz, and MySQL Date: skips touchApiKey.
	const nowIso = new Date().toISOString();
	for (const recentValue of [
		nowIso,
		nowIso.slice(0, 19).replace('T', ' '),
		`${nowIso.slice(0, 23).replace('T', ' ')}+00`,
		new Date(),
	]) {
		lastUsedAt = recentValue;
		assert.ok(await authenticateAdminRequest(makeReq(), repos, 'admin'));
	}
	assert.equal(touched, 0);

	// Stale lastUsedAt (> 60s) under concurrent requests: only one touchApiKey executes in flight.
	lastUsedAt = new Date(Date.now() - 120_000).toISOString().slice(0, 19).replace('T', ' ');
	let markStarted!: () => void;
	const touchStarted = new Promise<void>((resolve) => { markStarted = resolve; });
	let unlock!: () => void;
	const touchGate = new Promise<void>((resolve) => { unlock = resolve; });
	repos.adminAccess.touchApiKey = async () => {
		touched += 1;
		markStarted();
		await touchGate;
	};
	const p1 = authenticateAdminRequest(makeReq(), repos, 'admin');
	await touchStarted;
	const id2 = await authenticateAdminRequest(makeReq(), repos, 'admin');
	unlock();
	const id1 = await p1;
	assert.ok(id1);
	assert.deepEqual(id2, id1);
	assert.equal(touched, 1);
});

test('getAdminUserByRouteId reuses the external-pair user row without a redundant getById lookup', async () => {
	let externalCalls = 0;
	let byIdCalls = 0;
	const userRow = {
		id: 'gw-user-1',
		email: 'user@example.com',
		external_system: 'soloent',
		external_user_id: '11111111-1111-4111-8111-111111111111',
		budget_max: 20,
		budget_base: 20,
		budget_spent: 1.5,
		budget_period: 'monthly' as const,
		budget_reset_at: '2099-01-01T00:00:00.000Z',
		wallet_granted: 10,
		wallet_spent: 2,
		status: 'active' as const,
		metadata: '{"plan_id":"max"}',
		charged_cost_factors: null,
		rate_limit: null,
		created_at: '2026-01-01T00:00:00.000Z',
		updated_at: '2026-01-01T00:00:00.000Z',
	};
	const repos = {
		users: {
			getByExternalPair: async (system: string, extId: string) => {
				externalCalls += 1;
				return system === 'soloent' && extId === userRow.external_user_id ? userRow : null;
			},
			getById: async () => {
				byIdCalls += 1;
				return userRow;
			},
		},
	} as unknown as GatewayRepositories;

	const info = await getAdminUserByRouteId(repos, `ext:soloent\u001F${userRow.external_user_id}`);
	assert.equal(info.id, 'gw-user-1');
	assert.equal(info.wallet_balance, 8);
	assert.deepEqual(info.metadata, { plan_id: 'max' });
	assert.equal(externalCalls, 1);
	assert.equal(byIdCalls, 0);
});
