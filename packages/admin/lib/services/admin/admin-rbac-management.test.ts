import assert from 'node:assert/strict';
import test from 'node:test';
import { Hono } from 'hono';
import type { AdminEmployee, AdminEmployeeSnapshot, AdminRbacAudit, AdminRbacRepository, AdminRole, GatewayRepositories } from '@octafuse/core';
import type { AdminEnv } from '../../admin-env';
import type { AdminIdentity } from '../../auth';
import { authorizeAdminRequest } from '../../admin-authorize';
import { RBAC_MANAGEMENT_PERMISSIONS } from '../../admin-principal';
import { employeePrincipal, invalidateAdminPermissions, isFixedManagementRole, isGlobalManagementRole, resolveEmployeePermissions } from '../../admin-rbac';
import { adminRbacRoutes } from '../../routes/admin/rbac';

type Mutation = Parameters<Parameters<AdminRbacRepository['mutate']>[0]>[0];
type RoleView = AdminRole & { management_fixed: boolean; management_configurable: boolean; management_editable: boolean };

function role(id: string, patch: Partial<AdminRole> = {}): AdminRole {
	return { id, role_key: id, name: id, is_builtin: true, can_manage_rbac: false, status: 'active',
		version: 0, permissions: ['dashboard.read'], member_count: 0, ...patch };
}

function snapshot(role: AdminRole | null, id = 'manager'): AdminEmployeeSnapshot {
	return { employee: { id, username: id, display_name: null, role_id: role?.id ?? 'missing', status: 'active', version: 0 },
		role, passwordHash: 'unused-test-fixture' };
}

/** In-memory repository: queue writes and apply them only if the route transaction succeeds. */
function fixture(enabled = true) {
	const roles = new Map([
		role('administrator', { can_manage_rbac: enabled }), role('super_admin'), role('default'),
		role('operator', { is_builtin: false }), role('analyst', { is_builtin: false }),
	].map((item) => [item.id, item]));
	const employees = new Map(['manager', 'peer', 'elevated', 'operator'].map((id) => {
		const roleId = id === 'operator' ? 'operator' : id === 'elevated' ? 'super_admin' : 'administrator';
		return [id, snapshot(roles.get(roleId)!, id).employee] as const;
	}));
	for (const employee of employees.values()) roles.get(employee.role_id)!.member_count++;
	const audits: AdminRbacAudit[] = [];
	const writes: Array<{ kind: string; id: string; patch?: object }> = [];
	const employeeById = async (id: string): Promise<AdminEmployeeSnapshot | null> => {
		const employee = employees.get(id);
		return employee ? structuredClone({ employee, role: roles.get(employee.role_id) ?? null, passwordHash: 'unused-test-fixture' }) : null;
	};
	const readRoles = async () => structuredClone([...roles.values()]);
	const repository = {
		employeeById, roles: readRoles, employees: async () => structuredClone([...employees.values()]),
		recordDenial: async (entry: AdminRbacAudit) => { audits.push(entry); },
		async mutate<T>(build: (tx: Mutation) => Promise<T>): Promise<T> {
			const pending: Array<() => void> = [];
			const tx = {
				employeeById, roles: readRoles,
				updateRole(id: string, patch: Parameters<Mutation['updateRole']>[1]) {
					pending.push(() => {
						const before = roles.get(id)!;
						roles.set(id, { ...before, ...patch, version: before.version + 1 });
						writes.push({ kind: 'updateRole', id, patch });
					});
				},
				updateEmployee(id: string, patch: Parameters<Mutation['updateEmployee']>[1]) {
					pending.push(() => {
						const before = employees.get(id)!;
						employees.set(id, { ...before, ...patch, version: before.version + 1 });
						writes.push({ kind: 'updateEmployee', id, patch });
					});
				},
				deleteRole(id: string) { pending.push(() => { roles.delete(id); writes.push({ kind: 'deleteRole', id }); }); },
				replacePermissions(id: string, permissions: readonly string[]) {
					pending.push(() => { roles.get(id)!.permissions = [...permissions]; writes.push({ kind: 'replacePermissions', id }); });
				},
				audit(entry: AdminRbacAudit) { pending.push(() => { audits.push(entry); }); },
			} as unknown as Mutation;
			const result = await build(tx);
			for (const commit of pending) commit();
			return result;
		},
	};
	const repositories = { client: { driver: 'd1', raw: {} }, adminRbac: repository } as unknown as GatewayRepositories;
	const identities: Record<string, AdminIdentity> = {
		console: { type: 'console', id: 'console:admin', username: 'admin' },
		...Object.fromEntries([...employees.values()].map((employee) => [employee.id, {
			type: 'employee', id: `employee:${employee.id}`, userId: employee.id, username: employee.username, sessionHash: 'fixture',
		}])),
	};
	function app(authorize: boolean) {
		const app = new Hono<AdminEnv>();
		app.use('*', async (c, next) => {
			const identity = identities[c.req.header('x-test-actor') ?? 'manager'];
			const principal = authorize ? await authorizeAdminRequest(c.req.raw, identity, repositories) :
				identity.type === 'employee' ? employeePrincipal((await employeeById(identity.userId))!) : identity;
			if (principal instanceof Response) return principal;
			c.set('principal', principal);
			c.set('repositories', repositories);
			await next();
		});
		app.route('/admin/rbac', adminRbacRoutes);
		return app;
	}
	const authorized = app(true);
	const handler = app(false);
	const request = (path: string, options: { actor?: string; method?: string; body?: object; handlerOnly?: boolean } = {}) =>
		(options.handlerOnly ? handler : authorized).request('/admin/rbac' + path, {
			method: options.method ?? 'GET', headers: { 'x-test-actor': options.actor ?? 'manager', 'Content-Type': 'application/json' },
			...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
		}, {});
	return { roles, employees, repositories, audits, writes, request };
}

async function denied(response: Response) {
	assert.equal(response.status, 403);
	assert.deepEqual(await response.json(), { success: false, code: 'ADMIN_PERMISSION_DENIED', message: 'Contact an administrator' });
}

test('only the canonical built-in super_admin has fixed management capability', async (t) => {
	for (const [name, candidate, fixed, global] of [
		['super_admin', role('super_admin'), true, true],
		['administrator', role('administrator'), false, true],
		['default', role('default'), false, false],
		['custom', role('custom', { is_builtin: false, can_manage_rbac: true }), false, false],
		['non-builtin super_admin', role('super_admin', { is_builtin: false }), false, false],
		['super_admin key on another ID', role('custom', { role_key: 'super_admin' }), false, false],
		['super_admin ID with another key', role('super_admin', { role_key: 'custom' }), false, false],
	] as const) await t.test(name, () => {
		assert.equal(isFixedManagementRole(candidate), fixed);
		assert.equal(isGlobalManagementRole(candidate), global);
	});
});

test('employee management capability follows the administrator toggle and fixed super_admin status', async (t) => {
	for (const id of ['administrator', 'super_admin']) for (const enabled of [false, true]) for (const status of ['active', 'disabled'] as const) {
		await t.test(`${id}: enabled=${enabled}, status=${status}`, () => {
			const principal = employeePrincipal(snapshot(role(id, { can_manage_rbac: enabled, status })));
			assert.equal(principal.canManageRbac, status === 'active' && (id === 'super_admin' || enabled));
			if (status === 'disabled') assert.deepEqual(principal.permissions, []);
			else for (const permission of RBAC_MANAGEMENT_PERMISSIONS) assert.ok(principal.permissions.includes(permission));
		});
	}
	assert.equal(employeePrincipal(snapshot(null)).canManageRbac, false);
	assert.equal(employeePrincipal(snapshot(role('super_admin', { is_builtin: false, can_manage_rbac: true }))).canManageRbac, false);
});

test('console can repeatedly enable and disable administrator and invalidates every affected cached principal', async () => {
	const f = fixture(false);
	for (const enabled of [true, true, false, false, true]) {
		const before = structuredClone(f.roles.get('administrator')!);
		for (const id of ['manager', 'peer']) {
			assert.equal((await resolveEmployeePermissions(f.repositories, id))?.canManageRbac, before.can_manage_rbac);
		}
		const response = await f.request('/roles/administrator/management-capability', {
			actor: 'console', method: 'PUT', body: { enabled, expectedVersion: before.version },
		});
		assert.equal(response.status, 200);
		const { data } = await response.json() as { data: AdminRole };
		assert.equal(data.can_manage_rbac, enabled);
		assert.equal(data.version, before.version + 1);
		assert.equal(f.roles.get('administrator')?.can_manage_rbac, enabled);
		for (const id of ['manager', 'peer']) {
			const principal = await resolveEmployeePermissions(f.repositories, id);
			assert.equal(principal?.canManageRbac, enabled);
			assert.equal(principal?.roleVersion, data.version);
		}
		const audit = f.audits.at(-1)!;
		assert.equal(audit.actor_id, 'console:admin');
		assert.equal(audit.action, 'set_management_capability');
		assert.equal(audit.target_type, 'role');
		assert.equal(audit.target_id, 'administrator');
		assert.equal(audit.result, 'ok');
		const detail = JSON.parse(audit.detail) as { before: AdminRole; after: AdminRole };
		assert.equal(detail.before.can_manage_rbac, before.can_manage_rbac);
		assert.equal(detail.after.can_manage_rbac, enabled);
		assert.equal(detail.after.version, data.version);
		const viewResponse = await f.request('/roles/administrator', { actor: 'console' });
		assert.equal(viewResponse.status, 200);
		const { data: view } = await viewResponse.json() as { data: RoleView };
		assert.equal(view.can_manage_rbac, enabled);
		assert.equal(view.management_fixed, false);
		assert.equal(view.management_configurable, true);
		assert.equal(view.management_editable, true);
	}
	assert.equal(f.writes.length, 5);
	assert.equal(f.audits.length, 5);
});

test('revoking administrator capability denies management reads and writes until console restores it', async () => {
	const f = fixture();
	assert.equal((await f.request('/roles')).status, 200);
	assert.equal((await f.request('/users')).status, 200);
	assert.equal((await f.request('/roles/administrator/management-capability', {
		actor: 'console', method: 'PUT', body: { enabled: false, expectedVersion: 0 },
	})).status, 200);
	const reads = ['/roles', '/roles/super_admin', '/permission-catalog', '/users', '/users/operator', '/assignable-roles'];
	for (const path of reads) await denied(await f.request(path));
	const unchanged = structuredClone([...f.employees.values()]);
	const unchangedRoles = structuredClone([...f.roles.values()]);
	for (const operation of [
		{ path: '/users/operator', method: 'PATCH', body: { displayName: 'Should not save', expectedVersion: 0 } },
		{ path: '/users', method: 'POST', body: { username: 'new-staff', password: 'unused-test-fixture' } },
		{ path: '/users/operator/reset-password', method: 'POST', body: { password: 'unused-test-fixture', expectedVersion: 0 } },
		{ path: '/users/operator/role', method: 'PUT', body: { roleId: 'analyst', expectedVersion: 0 } },
		{ path: '/roles', method: 'POST', body: { roleKey: 'new_role', name: 'New role', permissions: ['dashboard.read'] } },
		{ path: '/roles/analyst', method: 'PATCH', body: { name: 'Changed', expectedVersion: 0 } },
		{ path: '/roles/analyst?expectedVersion=0', method: 'DELETE' },
	]) await denied(await f.request(operation.path, operation));
	assert.deepEqual([...f.employees.values()], unchanged);
	assert.deepEqual([...f.roles.values()], unchangedRoles);
	assert.equal(f.writes.length, 1);
	assert.equal(f.audits.length, 8);
	assert.ok(f.audits.slice(1).every(({ result }) => result === 'forbidden'));
	assert.equal((await f.request('/roles/administrator/management-capability', {
		actor: 'console', method: 'PUT', body: { enabled: true, expectedVersion: 1 },
	})).status, 200);
	for (const path of reads) assert.equal((await f.request(path)).status, 200, path);
	assert.equal((await f.request('/users/operator', { method: 'PATCH', body: { displayName: 'Saved', expectedVersion: 0 } })).status, 200);
	assert.equal(f.employees.get('operator')?.display_name, 'Saved');
});

test('administrator toggle rejects stale versions and invalid input without changing state or writing success audits', async (t) => {
	for (const [name, body, status] of [
		['version mismatch', { enabled: false, expectedVersion: 1 }, 409],
		['missing version', { enabled: false }, 400],
		['string version', { enabled: false, expectedVersion: '0' }, 400],
		['negative version', { enabled: false, expectedVersion: -1 }, 400],
		['non-boolean enabled', { enabled: 'false', expectedVersion: 0 }, 400],
		['missing enabled', { expectedVersion: 0 }, 400],
		['unsupported field', { enabled: false, expectedVersion: 0, can_manage_rbac: false }, 400],
	] as const) await t.test(name, async () => {
		const f = fixture();
		const before = structuredClone([...f.roles.values()]);
		const response = await f.request('/roles/administrator/management-capability', { actor: 'console', method: 'PUT', body });
		assert.equal(response.status, status);
		assert.deepEqual([...f.roles.values()], before);
		assert.deepEqual(f.writes, []);
		assert.deepEqual(f.audits, []);
	});
});

test('a stale console toggle cannot overwrite a newer change and can be retried with the current version', async () => {
	const f = fixture();
	const toggle = (enabled: boolean, expectedVersion: number) => f.request('/roles/administrator/management-capability', {
		actor: 'console', method: 'PUT', body: { enabled, expectedVersion },
	});
	assert.equal((await toggle(false, 0)).status, 200);
	assert.equal((await toggle(true, 0)).status, 409);
	assert.equal(f.roles.get('administrator')?.version, 1);
	assert.equal(f.roles.get('administrator')?.can_manage_rbac, false);
	assert.equal((await resolveEmployeePermissions(f.repositories, 'manager'))?.canManageRbac, false);
	assert.equal(f.writes.length, 1);
	assert.equal(f.audits.length, 1);
	assert.equal((await toggle(true, 1)).status, 200);
	assert.equal((await resolveEmployeePermissions(f.repositories, 'manager'))?.canManageRbac, true);
	assert.equal(f.roles.get('administrator')?.version, 2);
	assert.equal(f.writes.length, 2);
	assert.equal(f.audits.length, 2);
});

test('generic role updates cannot bypass the console-only management-capability endpoint', async (t) => {
	for (const actor of ['console', 'manager']) await t.test(actor, async () => {
		const f = fixture();
		const before = structuredClone(f.roles.get('administrator'));
		const response = await f.request('/roles/administrator', {
			actor, method: 'PATCH', body: { can_manage_rbac: false, expectedVersion: 0 },
		});
		assert.equal(response.status, 400);
		assert.deepEqual(f.roles.get('administrator'), before);
		assert.deepEqual(f.writes, []);
		assert.deepEqual(f.audits, []);
	});
});

test('administrator cannot change management capability at either the authorization layer or route handler', async (t) => {
	for (const handlerOnly of [false, true]) for (const target of ['administrator', 'super_admin']) for (const enabled of [false, true]) {
		await t.test(`handlerOnly=${handlerOnly}, target=${target}, enabled=${enabled}`, async () => {
			const f = fixture();
			const before = structuredClone([...f.roles.values()]);
			await denied(await f.request(`/roles/${target}/management-capability`, { handlerOnly, method: 'PUT', body: { enabled, expectedVersion: 0 } }));
			assert.deepEqual([...f.roles.values()], before);
			assert.deepEqual(f.writes, []);
			assert.equal(f.audits.length, 1);
			assert.equal(f.audits[0].result, 'forbidden');
		});
	}
});

test('administrator can read super_admin details and lists while management controls reflect console-only configuration', async () => {
	const f = fixture();
	const response = await f.request('/roles/super_admin');
	assert.equal(response.status, 200);
	const { data } = await response.json() as { data: RoleView };
	assert.equal(data.id, 'super_admin');
	assert.equal(data.can_manage_rbac, true);
	assert.equal(data.management_fixed, true);
	assert.equal(data.management_configurable, false);
	assert.equal(data.management_editable, false);
	for (const permission of RBAC_MANAGEMENT_PERMISSIONS) assert.ok(data.permissions.includes(permission));
	const listResponse = await f.request('/roles');
	assert.equal(listResponse.status, 200);
	const list = await listResponse.json() as { data: RoleView[] };
	assert.deepEqual(list.data.find(({ id }) => id === 'super_admin'), data);
	const administrator = list.data.find(({ id }) => id === 'administrator')!;
	assert.equal(administrator.management_fixed, false);
	assert.equal(administrator.management_configurable, true);
	assert.equal(administrator.management_editable, false);
	assert.deepEqual(f.writes, []);
	assert.deepEqual(f.audits, []);
});

test('super_admin rejects every role write from both console and administrator without side effects', async (t) => {
	const operations = [
		{ method: 'PATCH', path: '/roles/super_admin', body: { name: 'Changed', expectedVersion: 0 } },
		{ method: 'PATCH', path: '/roles/super_admin', body: { status: 'disabled', expectedVersion: 0 } },
		{ method: 'PATCH', path: '/roles/super_admin', body: { permissions: ['dashboard.read'], expectedVersion: 0 } },
		{ method: 'DELETE', path: '/roles/super_admin?expectedVersion=0' },
		{ method: 'PUT', path: '/roles/super_admin/management-capability', body: { enabled: false, expectedVersion: 0 } },
		{ method: 'PUT', path: '/roles/super_admin/management-capability', body: { enabled: true, expectedVersion: 0 } },
	];
	for (const actor of ['console', 'manager']) for (const handlerOnly of [false, true]) for (const operation of operations) {
		await t.test(`${actor}, handlerOnly=${handlerOnly}: ${operation.method} ${operation.path} ${JSON.stringify(operation.body ?? {})}`, async () => {
			const f = fixture();
			const before = structuredClone([...f.roles.values()]);
			await denied(await f.request(operation.path, { actor, handlerOnly, ...operation }));
			assert.deepEqual([...f.roles.values()], before);
			assert.deepEqual(f.writes, []);
			assert.equal(f.audits.length, 1);
			assert.equal(f.audits[0].target_id, 'super_admin');
			assert.equal(f.audits[0].result, 'forbidden');
		});
	}
});

test('administrator cannot reassign self or administrator peers, or grant either administrator role to staff', async (t) => {
	for (const enabled of [true, false]) for (const [target, destination] of [
		['manager', 'operator'], ['manager', 'administrator'], ['manager', 'super_admin'],
		['peer', 'operator'], ['peer', 'administrator'], ['peer', 'super_admin'],
		['elevated', 'operator'], ['operator', 'administrator'], ['operator', 'super_admin'],
	]) await t.test(`administrator enabled=${enabled}: ${target} -> ${destination}`, async () => {
		const f = fixture();
		// Both administrators share this role; disabling it also revokes the actor's management access.
		if (!enabled) f.roles.get('administrator')!.can_manage_rbac = false;
		const before = structuredClone([...f.employees.values()]);
		await denied(await f.request(`/users/${target}/role`, { method: 'PUT', body: { roleId: destination, expectedVersion: 0 } }));
		assert.deepEqual([...f.employees.values()], before);
		assert.deepEqual(f.writes, []);
		assert.equal(f.audits.length, 1);
		assert.equal(f.audits[0].action, 'assign_role');
		assert.equal(f.audits[0].target_id, target);
		assert.equal(f.audits[0].result, 'forbidden');
	});
});

test('account role-assignment flags and candidates agree with the server restrictions', async () => {
	const f = fixture();
	const response = await f.request('/users');
	assert.equal(response.status, 200);
	const { data } = await response.json() as { data: Array<AdminEmployee & { can_assign_role: boolean }> };
	for (const id of ['manager', 'peer', 'elevated']) assert.equal(data.find((employee) => employee.id === id)?.can_assign_role, false, id);
	assert.equal(data.find(({ id }) => id === 'operator')?.can_assign_role, true);
	const candidates = await f.request('/assignable-roles');
	assert.equal(candidates.status, 200);
	const { data: options } = await candidates.json() as { data: Array<{ id: string }> };
	assert.ok(options.length > 0);
	assert.ok(!options.some(({ id }) => id === 'administrator' || id === 'super_admin'));
	assert.equal((await f.request('/users/operator/role', { method: 'PUT', body: { roleId: 'analyst', expectedVersion: 0 } })).status, 200);
	assert.equal(f.employees.get('operator')?.role_id, 'analyst');
});

test('console can reassign administrator peers and grant administrator while super_admin remains unassignable', async () => {
	const f = fixture();
	assert.equal((await f.request('/users/peer/role', { actor: 'console', method: 'PUT', body: { roleId: 'operator', expectedVersion: 0 } })).status, 200);
	assert.equal(f.employees.get('peer')?.role_id, 'operator');
	assert.equal((await f.request('/users/operator/role', { actor: 'console', method: 'PUT', body: { roleId: 'administrator', expectedVersion: 0 } })).status, 200);
	assert.equal(f.employees.get('operator')?.role_id, 'administrator');
	await denied(await f.request('/users/peer/role', { actor: 'console', method: 'PUT', body: { roleId: 'super_admin', expectedVersion: 1 } }));
	assert.equal(f.employees.get('peer')?.role_id, 'operator');
	assert.equal(f.writes.length, 2);
	assert.deepEqual(f.audits.map(({ result }) => result), ['ok', 'ok', 'forbidden']);
});

test('TX-09: cached permissions expire after 30 idle minutes, activity extends the lifetime, and explicit revocation is immediate', async (t) => {
	let now = 1_000_000, reads = 0;
	t.mock.method(Date, 'now', () => now);
	const current = snapshot(role('operator', { is_builtin: false }));
	const repositories = { client: { driver: 'd1', raw: {} }, adminRbac: {
		employeeById: async () => { reads++; return structuredClone(current); },
	} } as unknown as GatewayRepositories;
	await resolveEmployeePermissions(repositories, 'manager');
	assert.equal(reads, 1);
	for (let index = 0; index < 2; index++) {
		now += 29 * 60_000;
		await resolveEmployeePermissions(repositories, 'manager');
		assert.equal(reads, 1);
	}
	current.role!.version = 1;
	current.role!.permissions = ['providers.read'];
	now += 30 * 60_000;
	assert.deepEqual((await resolveEmployeePermissions(repositories, 'manager'))?.permissions, ['providers.read']);
	assert.equal(reads, 2);
	current.role!.permissions = [];
	invalidateAdminPermissions(repositories, { roleId: 'operator' });
	assert.deepEqual((await resolveEmployeePermissions(repositories, 'manager'))?.permissions, []);
	assert.equal(reads, 3);
});

test('TX-09: the 5000-entry permissions cache evicts the least recently used employee and retains recently accessed entries', async () => {
	const reads = new Map<string, number>();
	const repositories = { client: { driver: 'd1', raw: {} }, adminRbac: {
		employeeById: async (id: string) => {
			reads.set(id, (reads.get(id) ?? 0) + 1);
			return snapshot(role('operator', { is_builtin: false }), id);
		},
	} } as unknown as GatewayRepositories;
	for (let index = 0; index < 5_000; index++) await resolveEmployeePermissions(repositories, 'cached-' + index);
	await resolveEmployeePermissions(repositories, 'cached-0');
	await resolveEmployeePermissions(repositories, 'cached-5000');
	await resolveEmployeePermissions(repositories, 'cached-0');
	assert.equal(reads.get('cached-0'), 1);
	await resolveEmployeePermissions(repositories, 'cached-1');
	assert.equal(reads.get('cached-1'), 2);
	assert.equal(reads.size, 5_001);
});
