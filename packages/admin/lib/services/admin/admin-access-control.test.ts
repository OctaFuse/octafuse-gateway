import assert from 'node:assert/strict';
import test from 'node:test';
import { Hono } from 'hono';
import {
	hasAdminPermission,
	missingRolePermissionRequirements,
	normalizeAdminPermissions,
	parseAdminPermissions,
	type AdminPrincipal,
} from '../../admin-principal';
import { getAdminAuthorizationDecision } from '../../admin-permissions';
import { ADVANCED_PERMISSION_READS, BASIC_PERMISSION_GRANTS, changeBasicGrants, expandedGrants } from '../../../app/gateway/rbac/roles/role-permission-levels';
import { MASKED_ADMIN_SECRET, prepareAdminConfigRows, prepareConfigWrite } from '../../admin-config-secrets';
import { employeePrincipal, invalidateAdminPermissions, resolveEmployeePermissions } from '../../admin-rbac';
import { adminRbacRoutes } from '../../routes/admin/rbac';
import type { AdminEnv } from '../../admin-env';
import { authorizeAdminRequest } from '../../admin-authorize';
import type { AdminEmployeeSnapshot, AdminRbacAudit, GatewayRepositories } from '@octafuse/core';
import { authenticateAdminRequest, generateAdminApiKey, hashSessionToken, timingSafeEqualSecret } from '../../auth';
import { resolveAdminStorageContext } from '../../storage-context';

test('role dependencies accept implied reads and require basic write for configuration secrets', () => {
	assert.deepEqual(missingRolePermissionRequirements(['user_keys.secrets.read', 'user_keys.write', 'oauth.consent']), []);
	assert.deepEqual(missingRolePermissionRequirements(['config.secrets.write', 'config.read']), ['config.write']);
	assert.deepEqual(missingRolePermissionRequirements(['providers.secrets.read', 'mcp.secrets.read']), ['providers.read', 'mcp.read']);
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
	assert.equal(principal.canManageRbac, false);
	assert.deepEqual(principal.permissions, []);
	assert.deepEqual(original, before);
});

test('built-in administrators share console access to staff and role assignment', async () => {
	const manager: AdminEmployeeSnapshot = {
		employee: { id: 'manager', username: 'manager', display_name: null, status: 'active', role_id: 'administrator', version: 0 },
		role: { id: 'administrator', name: 'Administrator', is_builtin: true, can_manage_rbac: true,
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
	const trusted = { ...manager.role!, id: 'trusted', can_manage_rbac: true };
	const trustedStaff = { ...staff, employee: { ...staff.employee, id: 'trusted-staff', role_id: trusted.id }, role: trusted };
	const snapshots = [manager, peer, staff, trustedStaff];
	const env = { ADMIN_RBAC_PRESETS_JSON: JSON.stringify([{ id: 'trusted', name: 'Trusted', permissions: [] }]) };
	const principal = employeePrincipal(manager);
	assert.equal(hasAdminPermission(principal, 'providers.secrets.read'), true);
	assert.equal(hasAdminPermission(principal, 'rbac.roles.write'), true);
	assert.equal(hasAdminPermission(principal, 'rbac.assign'), true);
	const edits: Array<{ id: string; patch: object }> = [];
	const tx = {
		roles: async () => [manager.role!, restrictedRole, trusted],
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
		permissions: ['dashboard.read', 'providers.secrets.read', 'rbac.roles.read'] };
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
	assert.deepEqual(await candidates(consoleHeaders), ['administrator', restrictedRole.id, 'trusted']);
	const deletion = await app.request('/roles/external-role?expectedVersion=0', { method: 'DELETE' }, {});
	assert.equal(deletion.status, 409);
	assert.equal((await deletion.json() as { code: string }).code, 'ADMIN_RBAC_ROLE_IN_USE');
	const invalid = await app.request('/roles', { method: 'POST', body: JSON.stringify({
		name: 'Invalid grants', permissions: ['config.secrets.write', 'config.read'],
	}) }, {});
	assert.equal(invalid.status, 400);
	assert.equal((await invalid.json() as { code: string }).code, 'ADMIN_RBAC_PERMISSION_DEPENDENCY');
});

test('RBAC lists filter and paginate authorized accounts and roles without exposing out-of-scope totals', async () => {
	const roles = Array.from({ length: 36 }, (_, index) => ({
		id: `role-${index}`, name: `Role ${index}`, is_builtin: false, can_manage_rbac: false,
		version: 0, permissions: ['dashboard.read'], member_count: 1,
	}));
	const hidden = { ...roles[0], id: 'hidden', permissions: ['config.read'] };
	const employees = [...roles, hidden].map((role, index) => ({
		id: `user-${index}`, username: `user_${index}`, display_name: null, role_id: role.id,
		status: index < 31 ? 'active' : 'disabled', version: 0,
	}));
	const principal: AdminPrincipal = { type: 'employee', id: 'employee:manager', userId: 'manager', roleId: 'manager-role',
		username: 'manager', userVersion: 0, roleVersion: 0,
		canManageRbac: true, permissions: ['dashboard.read', 'rbac.staff.read', 'rbac.roles.read'] };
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
	permissions: ['routes.write'],
};

test('write permission includes matching read but no unrelated permission', () => {
	assert.equal(hasAdminPermission(routeWriter, 'routes.read'), true);
	assert.equal(hasAdminPermission(routeWriter, 'routes.write'), true);
	assert.equal(hasAdminPermission(routeWriter, 'analytics.read'), false);
});

test('star normalizes to the only stored permission and grants delegable permissions', () => {
	assert.deepEqual(normalizeAdminPermissions(['routes.read', '*', 'logs.read']), ['*']);
	const principal: AdminPrincipal = {
		type: 'api_key', id: 'admin_key:full', keyId: 'full', permissions: ['*'],
	};
	assert.equal(hasAdminPermission(principal, 'providers.secrets.read'), true);
	assert.equal(hasAdminPermission(principal, 'rbac.assign'), false);
	assert.equal(hasAdminPermission(principal, 'admin_keys.write'), false);
	assert.equal(hasAdminPermission(principal, 'simulator.execute'), false);
	assert.deepEqual(parseAdminPermissions('["*","unknown.permission"]'), ['*']);
});

test('mcp write does not reveal upstream secrets', () => {
	const writer: AdminPrincipal = {
		type: 'api_key',
		id: 'admin_key:mcp',
		keyId: 'mcp',
		permissions: ['mcp.write'],
	};
	assert.equal(hasAdminPermission(writer, 'mcp.read'), true);
	assert.equal(hasAdminPermission(writer, 'mcp.secrets.read'), false);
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
		kind: 'permission', permission: 'playground.execute',
	});
	assert.deepEqual(getAdminAuthorizationDecision('GET', '/admin/playground/options'), {
		kind: 'permission', permission: 'playground.execute',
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
		kind: 'permission', permission: 'analytics.read',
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
	assert.deepEqual(getAdminAuthorizationDecision('HEAD', '/admin/keys/k1/secret'), { kind: 'permission', permission: 'user_keys.secrets.read', additional: ['user_keys.read'] });
	assert.deepEqual(getAdminAuthorizationDecision('GET', '/admin/mcp-servers'), { kind: 'permission', permission: 'mcp.read' });
	assert.deepEqual(getAdminAuthorizationDecision('POST', '/admin/mcp-servers/server-1/sync'), { kind: 'permission', permission: 'mcp.write' });
	assert.deepEqual(getAdminAuthorizationDecision('GET', '/admin/mcp-servers/server-1/reveal'), {
		kind: 'permission', permission: 'mcp.secrets.read',
	});
});

test('maintenance has its own read/write permission pair', () => {
	assert.deepEqual(getAdminAuthorizationDecision('GET', '/admin/maintenance'), {
		kind: 'permission', permission: 'maintenance.read',
	});
	assert.deepEqual(getAdminAuthorizationDecision('PUT', '/admin/maintenance'), {
		kind: 'permission', permission: 'maintenance.write',
	});
	const configWriter: AdminPrincipal = {
		type: 'api_key', id: 'admin_key:cfg', keyId: 'cfg', permissions: ['config.write'],
	};
	assert.equal(hasAdminPermission(configWriter, 'maintenance.write'), false);
	assert.equal(hasAdminPermission({ ...configWriter, permissions: ['config.secrets.write'] }, 'config.secrets.read'), false);
	const operator: AdminPrincipal = {
		type: 'api_key', id: 'admin_key:ops', keyId: 'ops', permissions: ['maintenance.write'],
	};
	assert.equal(hasAdminPermission(operator, 'maintenance.read'), true);
	assert.equal(hasAdminPermission(operator, 'config.write'), false);
});

test('oauth consent is separate from oauth management', () => {
	assert.deepEqual(getAdminAuthorizationDecision('GET', '/admin/oauth/authorization-requests/abc'), {
		kind: 'permission', permission: 'oauth.consent.read',
	});
	assert.deepEqual(getAdminAuthorizationDecision('POST', '/admin/oauth/authorization-requests/abc/accept'), {
		kind: 'permission', permission: 'oauth.consent',
	});
	assert.deepEqual(getAdminAuthorizationDecision('GET', '/admin/oauth/apps'), { kind: 'permission', permission: 'oauth.read' });
	assert.deepEqual(getAdminAuthorizationDecision('POST', '/admin/oauth/apps/x/revoke'), {
		kind: 'permission', permission: 'oauth.write',
	});
	// 旧的访问令牌接口仍归 user_keys
	assert.deepEqual(getAdminAuthorizationDecision('GET', '/admin/oauth-access-tokens'), {
		kind: 'permission', permission: 'user_keys.read',
	});
	const portal: AdminPrincipal = {
		type: 'api_key', id: 'admin_key:portal', keyId: 'portal', permissions: ['oauth.consent', 'user_keys.write'],
	};
	assert.equal(hasAdminPermission(portal, 'oauth.consent'), true);
	assert.equal(hasAdminPermission(portal, 'oauth.read'), false);
	assert.equal(hasAdminPermission(portal, 'oauth.write'), false);
});

test('credential and shared catalog writes require their advanced grant and imply its read', () => {
	const operations = [
		['/admin/providers', 'providers.secrets.write', 'providers.write', 'providers.secrets.read'],
		['/admin/keys', 'user_keys.secrets.write', 'user_keys.write', 'user_keys.secrets.read'],
		['/admin/users/u1/keys', 'user_keys.secrets.write', 'user_keys.write', 'user_keys.secrets.read'],
		['/admin/providers/import', 'catalog.write', 'providers.write', 'catalog.read'],
		['/admin/models/import', 'catalog.write', 'providers.write', 'catalog.read'],
	] as const;
	for (const [path, write, base, read] of operations) {
		assert.deepEqual(missingRolePermissionRequirements([write]), [base]);
		assert.ok(expandedGrants([write, base]).has(read));
		assert.ok(!expandedGrants([read, base]).has(write));
		const decision = getAdminAuthorizationDecision('POST', path);
		assert.equal(decision.kind, 'permission');
		if (decision.kind !== 'permission') continue;
		assert.ok(decision.additional?.includes(write));
	}
	assert.deepEqual(getAdminAuthorizationDecision('POST', '/admin/models/import'), {
		kind: 'permission', permission: 'models.write', additional: ['catalog.write', 'providers.write'],
	});
	assert.deepEqual(getAdminAuthorizationDecision('POST', '/admin/access-keys/k1/rotate'), {
		kind: 'permission', permission: 'admin_keys.write', browser: true, additional: ['admin_keys.secrets.read'],
	});
});

test('lowering provider access downgrades both advanced items and preserves legacy partial grants elsewhere', () => {
	assert.deepEqual(Object.values(ADVANCED_PERMISSION_READS).flat(), [
		'providers.secrets.read', 'catalog.read', 'user_keys.secrets.read', 'admin_keys.secrets.read',
	]);
	assert.ok(BASIC_PERMISSION_GRANTS['config.read']?.read.includes('config.secrets.read'));
	const initial = new Set(['providers.write', 'providers.secrets.write', 'catalog.write', 'maintenance.read']);
	const advanced = [
		{ read: 'providers.secrets.read', write: 'providers.secrets.write' },
		{ read: 'catalog.read', write: 'catalog.write' },
	] as const;
	const downgraded = changeBasicGrants(initial, ['providers.read'], ['providers.write'], ['providers.read'], [...advanced]);
	assert.deepEqual([...downgraded].sort(), ['catalog.read', 'maintenance.read', 'providers.read', 'providers.secrets.read']);
	assert.deepEqual([...changeBasicGrants(downgraded, ['providers.read'], ['providers.write'], [], [...advanced])], ['maintenance.read']);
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

test('masked or omitted catalog credentials survive ordinary writes and replacements require permission', () => {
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
		{ type: 'api_key', id: 'admin_key:routes-bot', keyId: 'routes-bot', permissions: ['routes.write'] }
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
	const result = await authorizeAdminRequest(new Request('https://admin.test/admin/rbac/roles/administrator/management-capability', {
		method: 'PUT', body: JSON.stringify({ privateInput: 'not-for-audit' }),
	}), employee, repositories);
	assert.ok(result instanceof Response);
	assert.equal(result.status, 403);
	assert.equal(audit.length, 1);
	assert.equal(audit[0]?.action, 'set_management_capability');
	assert.equal(audit[0]?.target_id, 'administrator');
	assert.equal(audit[0]?.result, 'forbidden');
	assert.ok(!audit[0]?.detail.includes('not-for-audit'));
});

test('an in-flight employee snapshot cannot refill permissions revoked in the same instance', async () => {
	const snapshot: AdminEmployeeSnapshot = {
		employee: { id: 'rbac-cache-test', username: 'staff', display_name: null, role_id: 'role', status: 'active', version: 0 },
		role: { id: 'role', name: 'Role', is_builtin: false, can_manage_rbac: false,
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
