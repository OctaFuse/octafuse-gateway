import assert from 'node:assert/strict';
import test from 'node:test';
import { Hono } from 'hono';
import type { AdminEmployee, AdminEmployeeSnapshot, AdminRbacAudit, AdminRbacRepository, AdminRole, GatewayRepositories } from '@octafuse/core';
import type { AdminEnv } from '../../admin-env';
import type { AdminIdentity } from '../../auth';
import { authorizeAdminRequest } from '../../admin-authorize';
import { ALL_ROLE_PERMISSIONS, SYSTEM_ADMINISTRATOR_ID } from '../../admin-principal';
import { employeePrincipal, invalidateAdminPermissions, isSystemAdministrator, resolveEmployeePermissions } from '../../admin-rbac';
import { adminRbacRoutes } from '../../routes/admin/rbac';

type Mutation = Parameters<Parameters<AdminRbacRepository['mutate']>[0]>[0];
type RoleView = AdminRole & { protected: boolean };

function role(id: string, patch: Partial<AdminRole> = {}): AdminRole {
	return { id, name: id, is_builtin: true,
		version: 0, permissions: ['dashboard.read'], member_count: 0, ...patch };
}

function snapshot(role: AdminRole | null, id = 'manager'): AdminEmployeeSnapshot {
	return { employee: { id, username: id, display_name: null, role_id: role?.id ?? 'missing', status: 'active', version: 0 },
		role, passwordHash: 'unused-test-fixture' };
}

/** In-memory repository: queue writes and apply them only if the route transaction succeeds. */
function fixture() {
	const roles = new Map([
		role('administrator'), role('super_admin'), role('default'),
		role('operator', { is_builtin: false }), role('analyst', { is_builtin: false }),
		role('sub-admin', { is_builtin: false, permissions: ['dashboard.read', 'rbac.write'] }),
	].map((item) => [item.id, item]));
	const employees = new Map(['manager', 'peer', 'elevated', 'operator', 'full-admin', 'sub-admin'].map((id) => {
		const roleId = id === 'full-admin' ? SYSTEM_ADMINISTRATOR_ID : id === 'operator' ? 'operator' : id === 'elevated' ? 'super_admin' : id === 'sub-admin' ? 'sub-admin' : 'administrator';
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
				createRole(id: string, name: string) {
					pending.push(() => {
						roles.set(id, { id, name, is_builtin: false, version: 0, permissions: [], member_count: 0 });
						writes.push({ kind: 'createRole', id });
					});
				},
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

test('staff search combines status and case-insensitive names before pagination within the management scope', async () => {
	const f = fixture();
	f.employees.get('operator')!.display_name = 'Night Shift';
	f.employees.get('peer')!.display_name = 'Night Shift';
	f.employees.get('peer')!.status = 'disabled';
	const search = async (query: string, actor = 'console') => {
		const res = await f.request('/users?page=1&page_size=15&' + query, { actor, handlerOnly: actor === 'operator' });
		assert.equal(res.status, 200);
		const { data, total } = await res.json() as { data: AdminEmployee[]; total: number };
		return [total, data.map(user => user.id)];
	};
	assert.deepEqual(await search('q=NIGHT&status=disabled'), [1, ['peer']]);
	assert.deepEqual(await search('q=ERAto'), [1, ['operator']]);
	assert.deepEqual(await search('role_id=operator&q=night'), [1, ['operator']]);
	assert.deepEqual(await search('role_id=administrator&q=night', 'operator'), [0, []]);
	assert.deepEqual(await search('q=night', 'operator'), [1, ['operator']]);
});

test('full administrator has console permissions as an employee and cannot modify the built-in role', async () => {
	const f = fixture();
	const principal = employeePrincipal(snapshot(f.roles.get(SYSTEM_ADMINISTRATOR_ID)!));
	assert.equal(principal.type, 'employee');
	assert.deepEqual(principal.permissions, ALL_ROLE_PERMISSIONS);
	await denied(await f.request('/users/full-admin', { actor: 'operator', method: 'PATCH',
		body: { expectedVersion: 0, username: 'renamed-admin' } }));
	const options = await f.request('/assignable-roles', { actor: 'full-admin' });
	assert.ok((await options.json() as { data: AdminRole[] }).data.some((item) => item.id === SYSTEM_ADMINISTRATOR_ID));
	assert.equal((await f.request('/users/operator/role', { actor: 'full-admin', method: 'PUT',
		body: { roleId: SYSTEM_ADMINISTRATOR_ID, expectedVersion: 0 } })).status, 200);
	for (const actor of ['console', 'full-admin']) {
		await denied(await f.request('/roles/' + SYSTEM_ADMINISTRATOR_ID, { actor, method: 'PATCH',
			body: { name: 'changed', expectedVersion: 0 } }));
		await denied(await f.request('/roles/' + SYSTEM_ADMINISTRATOR_ID + '?expectedVersion=0', { actor, method: 'DELETE' }));
	}
});

test('custom sub-admin with rbac.write can manage roles within its permission subset but cannot escalate or reassign itself', async () => {
	const f = fixture();
	const created = await f.request('/roles', { actor: 'sub-admin', method: 'POST', body: { name: 'Dashboard viewer', permissions: ['dashboard.read'] } });
	assert.equal(created.status, 201);
	await denied(await f.request('/roles', { actor: 'sub-admin', method: 'POST', body: { name: 'Escalate', permissions: ['providers.read'] } }));
	await denied(await f.request('/users/sub-admin/role', { actor: 'sub-admin', method: 'PUT', body: { roleId: 'operator', expectedVersion: 0 } }));
	await denied(await f.request('/users/operator/role', { actor: 'sub-admin', method: 'PUT', body: { roleId: SYSTEM_ADMINISTRATOR_ID, expectedVersion: 0 } }));
	assert.equal((await f.request('/users/operator/role', { actor: 'sub-admin', method: 'PUT', body: { roleId: 'analyst', expectedVersion: 0 } })).status, 200);
	assert.equal((await f.request('/audit', { actor: 'sub-admin' })).status, 403);
});

test('system administrator always receives ALL_ROLE_PERMISSIONS and non-builtin roles cannot impersonate it', () => {
	const f = fixture();
	const admin = f.roles.get('administrator')!;
	assert.deepEqual(employeePrincipal(snapshot(admin)).permissions, ALL_ROLE_PERMISSIONS);
	for (const invalid of [role('super_admin'), role('default'), role('operator'), { ...admin, is_builtin: false }]) {
		assert.equal(isSystemAdministrator(invalid), false);
	}
	const disabled = snapshot(admin);
	disabled.employee.status = 'disabled';
	assert.deepEqual(employeePrincipal(disabled).permissions, []);
	assert.deepEqual(employeePrincipal(snapshot(null)).permissions, []);
});

test('ordinary accounts cannot assign an administrator, including at the transactional write boundary', async () => {
	for (const handlerOnly of [true, false]) {
		const f = fixture();
		await denied(await f.request('/users/peer/role', { handlerOnly, actor: 'operator', method: 'PUT',
			body: { roleId: 'administrator', expectedVersion: 0 } }));
		assert.deepEqual(f.writes, []);
		assert.equal(f.audits.at(-1)?.result, 'forbidden');
	}
});

test('stale role assignment does not overwrite another administrator’s change', async () => {
	const f = fixture();
	const assign = (roleId: string) => f.request('/users/operator/role', { method: 'PUT', body: { roleId, expectedVersion: 0 } });
	assert.equal((await assign('administrator')).status, 200);
	assert.equal((await assign('analyst')).status, 409);
	assert.equal(f.employees.get('operator')?.role_id, 'administrator');
	assert.equal(f.writes.length, 1);
});

test('generic role updates reject unsupported fields', async (t) => {
	for (const actor of ['console', 'manager']) await t.test(actor, async () => {
		const f = fixture();
		const before = structuredClone(f.roles.get('administrator'));
		const response = await f.request('/roles/administrator', {
			actor, method: 'PATCH', body: { is_builtin: false, expectedVersion: 0 },
		});
		assert.equal(response.status, 400);
		assert.deepEqual(f.roles.get('administrator'), before);
		assert.deepEqual(f.writes, []);
		assert.deepEqual(f.audits, []);
	});
});

test('employee and console administrator role views return the same grants, protection, and assignable roles', async () => {
	const f = fixture();
	for (const path of ['/roles/administrator', '/assignable-roles', '/users']) {
		const employee = await f.request(path);
		const console = await f.request(path, { actor: 'console' });
		assert.equal(employee.status, 200);
		assert.deepEqual(await employee.json(), await console.json());
	}
	const { data } = await (await f.request('/roles/administrator')).json() as { data: RoleView };
	assert.equal(data.is_builtin, true);
	assert.equal(data.protected, true);
	assert.deepEqual(data.permissions, ALL_ROLE_PERMISSIONS);
});

test('console can reassign administrator peers and grant administrator', async () => {
	const f = fixture();
	assert.equal((await f.request('/users/peer/role', { actor: 'console', method: 'PUT', body: { roleId: 'operator', expectedVersion: 0 } })).status, 200);
	assert.equal(f.employees.get('peer')?.role_id, 'operator');
	assert.equal((await f.request('/users/operator/role', { actor: 'console', method: 'PUT', body: { roleId: 'administrator', expectedVersion: 0 } })).status, 200);
	assert.equal(f.employees.get('operator')?.role_id, 'administrator');
	assert.equal(f.writes.length, 2);
	assert.deepEqual(f.audits.map(({ result }) => result), ['ok', 'ok']);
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
