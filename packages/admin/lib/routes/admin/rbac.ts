import { Hono, type Context } from 'hono';
import {
	RBAC_WRITE_CONFLICT, type AdminEmployee, type AdminRbacAudit, type AdminRbacRepository, type AdminRole,
} from '@octafuse/core';
import { normalizeApiTimeFields } from '@octafuse/core/lib/time-format';
import type { AdminEnv } from '@/lib/admin-env';
import {
	ADMIN_PERMISSIONS, RBAC_MANAGEMENT_PERMISSIONS, expandAdminPermissions, hasAdminPermission, hasGlobalAdminRbac, isAdminPermission,
	missingRolePermissionRequirements, rolePermissionRequirement,
	type AdminPermission, type AdminPrincipal,
} from '@/lib/admin-principal';
import {
	adminRbacPresets, employeePrincipal, invalidateAdminPermissions, isFixedManagementRole, isGlobalManagementRole, trustedAdminRole,
} from '@/lib/admin-rbac';
import { hashEmployeePassword } from '@/lib/admin-credentials';
import { AdminServiceError, badRequest, conflict, notFound } from '@/lib/services/admin/errors';
import { rbacListQuery } from '@/lib/rbac-list-query';

type Ctx = Context<AdminEnv>;
type Mutation = Parameters<Parameters<AdminRbacRepository['mutate']>[0]>[0];
const rbac = new Hono<AdminEnv>();
export { rbac as adminRbacRoutes };

class RbacValidationError extends AdminServiceError {
	constructor(status: 400 | 409, readonly code: string, message: string) { super(status, message); }
}

function forbid(): never { throw new AdminServiceError(403, 'Contact an administrator'); }
function expected(body: Record<string, unknown>, current: number) {
	if (typeof body.expectedVersion !== 'number' || !Number.isSafeInteger(body.expectedVersion) || body.expectedVersion < 0) {
		throw badRequest('Invalid expectedVersion');
	}
	if (body.expectedVersion !== current) throw conflict('The record has changed');
}
function string(value: unknown, label: string, limit = 255): string {
	if (typeof value !== 'string' || !value.trim() || value.trim().length > limit) throw badRequest('Invalid ' + label);
	return value.trim();
}
function username(c: Ctx, value: unknown) {
	const name = string(value, 'username', 128);
	if (name === c.env.ADMIN_USERNAME) throw badRequest('Username is reserved');
	return name;
}
function resourceId(c: Ctx): string {
	const id = c.req.param('id');
	if (!id || !/^[a-z0-9_-]{1,128}$/.test(id)) throw notFound('Record not found');
	return id;
}
function status(value: unknown): 'active' | 'disabled' {
	if (value !== 'active' && value !== 'disabled') throw badRequest('Invalid status');
	return value;
}
function listQuery(c: Ctx) {
	try { return rbacListQuery(c.req.query()); }
	catch { throw badRequest('Invalid list filters or pagination'); }
}
function password(value: unknown): string {
	if (typeof value !== 'string' || !value.trim() || new TextEncoder().encode(value).length > 1024) throw badRequest('Invalid password');
	return value;
}
function permissions(value: unknown): AdminPermission[] {
	if (!Array.isArray(value) || !value.every((item: unknown) => isAdminPermission(item) && item !== '*')) {
		throw badRequest('Invalid permissions');
	}
	const grants = [...new Set(value as AdminPermission[])];
	const missing = missingRolePermissionRequirements(grants);
	if (missing.length) {
		throw new RbacValidationError(400, 'ADMIN_RBAC_PERMISSION_DEPENDENCY', 'Missing required permissions: ' + missing.join(', '));
	}
	return grants;
}
async function body(c: Ctx, allowed: string[]) {
	const input: unknown = await c.req.json().catch(() => null);
	if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some((key) => !allowed.includes(key))) {
		throw badRequest('Invalid body or unsupported fields');
	}
	return input as Record<string, unknown>;
}
function covers(actor: AdminPrincipal, values: readonly string[]): boolean {
	return actor.type === 'console' || values.every((value) =>
		isAdminPermission(value) && value !== '*' && hasAdminPermission(actor, value));
}
function manageable(c: Ctx, actor: AdminPrincipal, role: AdminRole | null) {
	return hasGlobalAdminRbac(actor) || (role !== null &&
		canReassignRole(c, actor, role) &&
		covers(actor, role.permissions)
	);
}
function canReassignRole(c: Ctx, actor: AdminPrincipal, role: AdminRole | null) {
	return actor.type === 'console' || (role !== null && !isGlobalManagementRole(role) &&
		!(role.can_manage_rbac && trustedAdminRole(role, c.env.ADMIN_RBAC_PRESETS_JSON)));
}
function canReassignEmployee(c: Ctx, actor: AdminPrincipal, employee: AdminEmployee, role: AdminRole | null) {
	return hasAdminPermission(actor, 'rbac.assign') && canReassignRole(c, actor, role) &&
		(actor.type !== 'employee' || actor.userId !== employee.id);
}
function employeeView(c: Ctx, actor: AdminPrincipal, employee: AdminEmployee, role: AdminRole | null) {
	return { ...employee, role_name: role?.name ?? null, can_assign_role: canReassignEmployee(c, actor, employee, role) };
}
function roleView(c: Ctx, role: AdminRole) {
	const trusted = trustedAdminRole(role, c.env.ADMIN_RBAC_PRESETS_JSON);
	const fixed = isFixedManagementRole(role);
	const configurable = trusted && !fixed;
	// `administrator` 的管理资格由 can_manage_rbac 列决定，超管可自由开关；仅 super_admin 固定为真。
	return { ...role, permissions: fixed ? [...new Set([...role.permissions, ...RBAC_MANAGEMENT_PERMISSIONS])] : role.permissions,
		can_manage_rbac: fixed || (role.can_manage_rbac && trusted), management_fixed: fixed, management_configurable: configurable,
		management_editable: configurable && c.get('principal').type === 'console' };
}
function inspectRole(roles: AdminRole[], id: string) {
	const role = roles.find((item) => item.id === id);
	if (!role) throw notFound('Role not found');
	return role;
}
function onError(c: Ctx, error: unknown) {
	if (error instanceof AdminServiceError) {
		return c.json({ success: false, message: error.message,
			...(error instanceof RbacValidationError ? { code: error.code } : error.status === 403 ? { code: 'ADMIN_PERMISSION_DENIED' } : {}) },
			error.status as 400 | 403 | 404 | 409);
	}
	const cause = error instanceof Error ? String(error) + ' ' + String(error.cause ?? '') : String(error);
	if (/unique constraint|duplicate (?:key|entry)/i.test(cause)) {
		return c.json({ success: false, code: 'ADMIN_RBAC_DUPLICATE', message: 'The record already exists' }, 409);
	}
	if (cause.includes(RBAC_WRITE_CONFLICT)) {
		return c.json({ success: false, message: 'The record has changed' }, 409);
	}
	console.error('RBAC operation unavailable', { error: error instanceof Error ? error.name : typeof error });
	return c.json({ success: false, code: 'ADMIN_PERMISSION_UNAVAILABLE', message: 'Contact an administrator' }, 503);
}
function handler(run: (c: Ctx) => Promise<Response>) {
	return async (c: Ctx) => {
		try { return await run(c); }
		catch (error) { return onError(c, error); }
	};
}

async function change<T>(
	c: Ctx, targetType: 'user' | 'role', id: string, action: string, required: AdminPermission,
	build: (tx: Mutation, actor: AdminPrincipal) => Promise<{ data: T; before?: object; after?: object }>,
) {
	const repos = c.get('repositories');
	const actor = c.get('principal');
	const entry = {
		id: crypto.randomUUID(), actor_id: actor.id, target_type: targetType, target_id: id, action,
	};
	try {
		const data = await repos.adminRbac.mutate(async (tx) => {
			if (actor.type === 'api_key') return forbid();
			let current: AdminPrincipal = actor;
			if (actor.type === 'employee') {
				const snapshot = await tx.employeeById(actor.userId);
				if (!snapshot || snapshot.employee.status !== 'active') return forbid();
				current = employeePrincipal(snapshot, c.env.ADMIN_RBAC_PRESETS_JSON);
				if (!current.canManageRbac || !hasAdminPermission(current, required)) return forbid();
			}
			const result = await build(tx, current);
			tx.audit({
				...entry, result: 'ok',
				detail: JSON.stringify({ requestId: entry.id, before: result.before, after: result.after }),
			});
			return result.data;
		});
		invalidateAdminPermissions(repos, targetType === 'user' ? { userId: id } : { roleId: id });
		return data;
	} catch (error) {
		if (error instanceof AdminServiceError && error.status === 403) {
			const denial: AdminRbacAudit = { ...entry, result: 'forbidden', detail: JSON.stringify({ requestId: entry.id, reason: 'outside_management_scope' }) };
			try { await repos.adminRbac.recordDenial(denial); }
			catch { console.warn('RBAC operation denied', denial); }
		}
		throw error;
	}
}

rbac.get('/permission-catalog', handler(async (c) => {
	const actor = c.get('principal');
	return c.json({ success: true, data: ADMIN_PERMISSIONS.filter((item) => item !== '*').map((permission) => ({
		permission, available: hasAdminPermission(actor, permission),
		implies: expandAdminPermissions([permission]).filter((item) => item !== permission),
		requires: rolePermissionRequirement(permission) ?? null,
	})) });
}));

rbac.get('/roles', handler(async (c) => {
	const paginate = listQuery(c);
	const roles = await c.get('repositories').adminRbac.roles();
	const result = paginate(roles.filter((role) => manageable(c, c.get('principal'), role)));
	return c.json({ success: true, ...result, data: result.data.map((role) => roleView(c, role)) });
}));

rbac.get('/roles/:id', handler(async (c) => {
	const role = inspectRole(await c.get('repositories').adminRbac.roles(), resourceId(c));
	if (!manageable(c, c.get('principal'), role)) return forbid();
	return c.json({ success: true, data: roleView(c, role) });
}));

rbac.post('/roles', handler(async (c) => {
	const input = await body(c, ['roleKey', 'name', 'permissions']);
	const key = string(input.roleKey, 'roleKey', 128);
	if (!/^[a-z][a-z0-9_-]*$/.test(key)) throw badRequest('Invalid roleKey');
	const name = string(input.name, 'name');
	const grants = permissions(input.permissions);
	const id = crypto.randomUUID();
	const data = await change(c, 'role', id, 'create_role', 'rbac.roles.write', async (tx, actor) => {
		if (!covers(actor, grants)) return forbid();
		if (adminRbacPresets(c.env.ADMIN_RBAC_PRESETS_JSON).some((preset) => preset.role_key === key)) {
			throw conflict('Role key is reserved for a trusted preset');
		}
		tx.createRole(id, key, name);
		tx.replacePermissions(id, grants, actor.id);
		const after = { id, role_key: key, name, permissions: grants, status: 'active', version: 0 };
		return { data: after, after };
	});
	return c.json({ success: true, data }, 201);
}));

rbac.patch('/roles/:id', handler(async (c) => {
	const input = await body(c, ['name', 'status', 'permissions', 'expectedVersion']);
	const id = resourceId(c);
	const data = await change(c, 'role', id, 'update_role', 'rbac.roles.write', async (tx, actor) => {
		const role = inspectRole(await tx.roles(), id);
		if (!manageable(c, actor, role) || id === 'super_admin' || id === 'default') return forbid();
		expected(input, role.version);
		const patch = {
			...(input.name === undefined ? {} : { name: string(input.name, 'name') }),
			...(input.status === undefined ? {} : { status: status(input.status) }),
		};
		const grants = input.permissions === undefined ? undefined : permissions(input.permissions);
		if (!Object.keys(patch).length && grants === undefined) throw badRequest('No changes supplied');
		if ((grants !== undefined || patch.status !== undefined) && role.member_count && !hasAdminPermission(actor, 'rbac.assign')) return forbid();
		if (grants && !covers(actor, grants.filter((grant) => !role.permissions.includes(grant)))) return forbid();
		tx.updateRole(id, patch);
		if (grants) tx.replacePermissions(id, grants, actor.id);
		const after = { ...role, ...patch, permissions: grants ?? role.permissions, version: role.version + 1 };
		return { data: after, before: role, after };
	});
	return c.json({ success: true, data: roleView(c, data) });
}));

rbac.delete('/roles/:id', handler(async (c) => {
	const version = Number(c.req.query('expectedVersion'));
	const input = { expectedVersion: c.req.query('expectedVersion') ? version : undefined };
	const id = resourceId(c);
	await change(c, 'role', id, 'delete_role', 'rbac.roles.write', async (tx, actor) => {
		const role = inspectRole(await tx.roles(), id);
		if (!manageable(c, actor, role) || role.is_builtin) return forbid();
		expected(input, role.version);
		if (role.member_count) {
			throw new RbacValidationError(409, 'ADMIN_RBAC_ROLE_IN_USE', 'Unassign this role from all employees before deleting it.');
		}
		tx.deleteRole(id);
		return { data: null, before: role };
	});
	return c.json({ success: true });
}));

rbac.put('/roles/:id/management-capability', handler(async (c) => {
	const input = await body(c, ['enabled', 'expectedVersion']);
	if (typeof input.enabled !== 'boolean') throw badRequest('Invalid enabled value');
	const enabled = input.enabled;
	const id = resourceId(c);
	const data = await change(c, 'role', id, 'set_management_capability', 'rbac.roles.write', async (tx, actor) => {
		const role = inspectRole(await tx.roles(), id);
		if (actor.type !== 'console' || isFixedManagementRole(role) || !trustedAdminRole(role, c.env.ADMIN_RBAC_PRESETS_JSON)) return forbid();
		expected(input, role.version);
		tx.updateRole(id, { can_manage_rbac: enabled });
		const after = { ...role, can_manage_rbac: enabled, version: role.version + 1 };
		return { data: after, before: role, after };
	});
	return c.json({ success: true, data });
}));

rbac.get('/assignable-roles', handler(async (c) => {
	const roles = await c.get('repositories').adminRbac.roles();
	const actor = c.get('principal');
	const data = roles.filter((role) => role.id !== 'super_admin' && role.status === 'active' &&
		manageable(c, actor, role) && canReassignRole(c, actor, role))
		.map(({ id, name }) => ({ id, name }));
	return c.json({ success: true, data });
}));

rbac.get('/users', handler(async (c) => {
	const paginate = listQuery(c);
	const repository = c.get('repositories').adminRbac;
	const users = await repository.employees();
	const roles = new Map((await repository.roles()).map((role) => [role.id, role]));
	const actor = c.get('principal');
	const data = users.filter((user) => manageable(c, actor, roles.get(user.role_id) ?? null));
	const result = paginate(data);
	return c.json({ success: true, ...result, data: result.data.map((user) => employeeView(c, actor, user, roles.get(user.role_id) ?? null)) });
}));

rbac.get('/users/:id', handler(async (c) => {
	const snapshot = await c.get('repositories').adminRbac.employeeById(resourceId(c));
	if (!snapshot) throw notFound('Employee not found');
	const actor = c.get('principal');
	if (!manageable(c, actor, snapshot.role)) return forbid();
	return c.json({ success: true, data: employeeView(c, actor, snapshot.employee, snapshot.role) });
}));

rbac.post('/users', handler(async (c) => {
	const input = await body(c, ['username', 'displayName', 'password']);
	const name = username(c, input.username);
	const display = input.displayName == null ? null : string(input.displayName, 'displayName');
	const hash = await hashEmployeePassword(password(input.password));
	const id = crypto.randomUUID();
	const data = await change(c, 'user', id, 'create_user', 'rbac.staff.write', async (tx, actor) => {
		if (!hasGlobalAdminRbac(actor) && !covers(actor, ['dashboard.read'])) return forbid();
		tx.createEmployee(id, name, display, hash);
		const after: AdminEmployee = { id, username: name, display_name: display, role_id: 'default', status: 'active', version: 0 };
		return { data: after, after };
	});
	return c.json({ success: true, data }, 201);
}));

async function editableEmployee(c: Ctx, tx: Mutation, actor: AdminPrincipal, id: string, input: Record<string, unknown>) {
	const snapshot = await tx.employeeById(id);
	if (!snapshot) throw notFound('Employee not found');
	if (!manageable(c, actor, snapshot.role)) return forbid();
	expected(input, snapshot.employee.version);
	return snapshot;
}

rbac.patch('/users/:id', handler(async (c) => {
	const input = await body(c, ['username', 'displayName', 'status', 'expectedVersion']);
	const id = resourceId(c);
	const data = await change(c, 'user', id, input.status === undefined ? 'update_user' : 'set_user_status', 'rbac.staff.write', async (tx, actor) => {
		const { employee: before } = await editableEmployee(c, tx, actor, id, input);
		const patch = {
			...(input.username === undefined ? {} : { username: username(c, input.username) }),
			...(input.displayName === undefined ? {} : { display_name: input.displayName === null ? null : string(input.displayName, 'displayName') }),
			...(input.status === undefined ? {} : { status: status(input.status) }),
		};
		if (!Object.keys(patch).length) throw badRequest('No changes supplied');
		tx.updateEmployee(id, patch);
		if (patch.status === 'disabled') tx.revokeEmployeeSessions(id);
		const after = { ...before, ...patch, version: before.version + 1 };
		return { data: after, before, after };
	});
	return c.json({ success: true, data });
}));

rbac.put('/users/:id/role', handler(async (c) => {
	const input = await body(c, ['roleId', 'expectedVersion']);
	const roleId = string(input.roleId, 'roleId', 128);
	const id = resourceId(c);
	const data = await change(c, 'user', id, 'assign_role', 'rbac.assign', async (tx, actor) => {
		const { employee: before, role: previousRole } = await editableEmployee(c, tx, actor, id, input);
		if (!canReassignEmployee(c, actor, before, previousRole)) return forbid();
		const role = inspectRole(await tx.roles(), roleId);
		if (role.id === 'super_admin' || role.status !== 'active' || !manageable(c, actor, role) ||
			!canReassignRole(c, actor, role)) return forbid();
		tx.updateEmployee(id, { role_id: roleId });
		const after = { ...before, role_id: roleId, version: before.version + 1 };
		return { data: after, before, after };
	});
	return c.json({ success: true, data });
}));

rbac.post('/users/:id/reset-password', handler(async (c) => {
	const input = await body(c, ['password', 'expectedVersion']);
	const hash = await hashEmployeePassword(password(input.password));
	const id = resourceId(c);
	const data = await change(c, 'user', id, 'reset_password', 'rbac.staff.write', async (tx, actor) => {
		const { employee: before } = await editableEmployee(c, tx, actor, id, input);
		tx.updateEmployee(id, { password_hash: hash });
		tx.revokeEmployeeSessions(id);
		const after = { ...before, version: before.version + 1 };
		return { data: after, before, after };
	});
	return c.json({ success: true, data });
}));

rbac.get('/audit', handler(async (c) => {
	const query = c.req.query();
	const page = Number(query.page ?? 1);
	const limit = Number(query.page_size ?? 50);
	if (!Number.isInteger(page) || page < 1 || page > 1_000_000 || !Number.isInteger(limit) || limit < 1 || limit > 100 ||
		(query.result !== undefined && query.result !== 'ok' && query.result !== 'forbidden')) throw badRequest('Invalid audit filters');
	const parseTime = (value?: string) => {
		if (!value) return undefined;
		const time = new Date(value);
		if (Number.isNaN(time.getTime())) throw badRequest('Invalid time filter');
		return time.toISOString();
	};
	const { items, total } = await c.get('repositories').adminRbac.audits({
		actor_id: query.actor_id, target_id: query.target_id, result: query.result,
		start: parseTime(query.start_date), end: parseTime(query.end_date), limit, offset: (page - 1) * limit,
	});
	return c.json(normalizeApiTimeFields({ success: true, data: items, total, page, page_size: limit }));
}));
