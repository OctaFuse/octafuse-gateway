import type { AdminEmployeeSnapshot, AdminRole, GatewayRepositories } from '@octafuse/core';
import { RBAC_MANAGEMENT_PERMISSIONS, effectiveRolePermissions, isAdminPermission, type AdminPrincipal } from './admin-principal';

type EmployeePrincipal = Extract<AdminPrincipal, { type: 'employee' }>;
type Entry = { principal: EmployeePrincipal; accessed: number };
type Cache = { revision: number; entries: Map<string, Entry> };
const MAX_ENTRIES = 5_000;
const IDLE_MS = 30 * 60 * 1_000;
const cacheKey = Symbol.for('octafuse.admin.rbac.cache');
const shared = globalThis as typeof globalThis & { [cacheKey]?: Map<unknown, Cache> };

export class AdminAuthorizationUnavailable extends Error {}

export function authorizationUnavailable(): Response {
	return Response.json({ success: false, code: 'ADMIN_PERMISSION_UNAVAILABLE', message: 'Contact an administrator' }, {
		status: 503, headers: { 'Cache-Control': 'no-store' },
	});
}

function permissionCache(repositories: GatewayRepositories): Cache {
	const client = repositories.client;
	// The Node API and its WebSocket server can load different bundles in the same process.
	const identity = client.driver === 'd1' ? client.raw : client.driver + ':' + process.env.DATABASE_URL?.trim();
	const caches = shared[cacheKey] ??= new Map();
	let cache = caches.get(identity);
	if (!cache) {
		cache = { revision: 0, entries: new Map() };
		caches.set(identity, cache);
	}
	return cache;
}

export function adminRbacRevision(repositories: GatewayRepositories): number {
	return permissionCache(repositories).revision;
}

export function invalidateAdminPermissions(repositories: GatewayRepositories, target: { userId: string } | { roleId: string }) {
	const cache = permissionCache(repositories);
	cache.revision++;
	if ('userId' in target) cache.entries.delete(target.userId);
	else for (const [id, entry] of cache.entries) {
		if (entry.principal.roleId === target.roleId) cache.entries.delete(id);
	}
}

type Preset = { role_key: string; name: string; permissions: string[]; can_manage_rbac?: boolean };

export function adminRbacPresets(raw: string | undefined): Preset[] {
	if (!raw) return [];
	const data: unknown = JSON.parse(raw);
	if (!Array.isArray(data)) throw new Error('Invalid ADMIN_RBAC_PRESETS_JSON');
	const keys = new Set(['super_admin', 'administrator', 'default']);
	for (const preset of data) {
		if (!preset || typeof preset.role_key !== 'string' || !/^[a-z][a-z0-9_-]{0,127}$/.test(preset.role_key)
			|| typeof preset.name !== 'string' || !preset.name.trim() || preset.name.length > 255
			|| !Array.isArray(preset.permissions) || !preset.permissions.every((item: unknown) => isAdminPermission(item) && item !== '*')
			|| (preset.can_manage_rbac !== undefined && typeof preset.can_manage_rbac !== 'boolean')
			|| keys.has(preset.role_key)) throw new Error('Invalid ADMIN_RBAC_PRESETS_JSON');
		keys.add(preset.role_key);
	}
	return data as Preset[];
}

export async function initializeAdminRbacPresets(repositories: GatewayRepositories, raw: string | undefined) {
	const presets = adminRbacPresets(raw);
	for (const preset of presets) {
		await repositories.adminRbac.mutate(async (tx) => {
			const existing = (await tx.roles()).find((role) => role.role_key === preset.role_key);
			if (existing) {
				if (!existing.is_builtin) throw new Error('Trusted preset conflicts with a custom role');
				return;
			}
			const id = crypto.randomUUID();
			tx.createRole(id, preset.role_key, preset.name.trim(), true, preset.can_manage_rbac ?? false);
			tx.replacePermissions(id, [...new Set(preset.permissions)], 'system');
		});
	}
}

export function trustedAdminRole(role: AdminRole, raw: string | undefined): boolean {
	return role.is_builtin && (isGlobalManagementRole(role) ||
		adminRbacPresets(raw).some((preset) => preset.role_key === role.role_key));
}

export function isGlobalManagementRole(role: AdminRole): boolean {
	return role.is_builtin && role.id === role.role_key && (role.id === 'administrator' || role.id === 'super_admin');
}

/** `super_admin` 绑定环境超管身份，管理资格永远固定为真，不可被关闭。 */
export function isFixedManagementRole(role: AdminRole): boolean {
	return role.is_builtin && role.id === role.role_key && role.id === 'super_admin';
}

export function employeePrincipal(snapshot: AdminEmployeeSnapshot, presets?: string): EmployeePrincipal {
	const { employee, role } = snapshot;
	const fixedManager = role && isFixedManagementRole(role);
	const globalManager = role && isGlobalManagementRole(role);
	const active = role?.status === 'active';
	const canManageRbac = Boolean(active && (fixedManager || (role.can_manage_rbac && trustedAdminRole(role, presets))));
	return {
		type: 'employee', id: `employee:${employee.id}`, userId: employee.id, username: employee.username,
		roleId: employee.role_id, userVersion: employee.version, roleVersion: role?.version ?? null,
		roleStatus: role?.status ?? 'missing',
		canManageRbac,
		permissions: active
			? effectiveRolePermissions(globalManager ? [...role.permissions, ...RBAC_MANAGEMENT_PERMISSIONS] : role.permissions)
			: [],
	};
}

export function cacheEmployeePermissions(repositories: GatewayRepositories, principal: EmployeePrincipal, revision: number): boolean {
	const cache = permissionCache(repositories);
	if (cache.revision !== revision) return false;
	cache.entries.delete(principal.userId);
	cache.entries.set(principal.userId, { principal, accessed: Date.now() });
	if (cache.entries.size > MAX_ENTRIES) {
		const oldest = cache.entries.keys().next();
		if (!oldest.done) cache.entries.delete(oldest.value);
	}
	return true;
}

export async function resolveEmployeePermissions(repositories: GatewayRepositories, id: string, presets?: string): Promise<EmployeePrincipal | null> {
	const cache = permissionCache(repositories);
	const entry = cache.entries.get(id);
	if (entry && Date.now() - entry.accessed < IDLE_MS) {
		cacheEmployeePermissions(repositories, entry.principal, cache.revision);
		return entry.principal;
	}
	cache.entries.delete(id);
	try {
		for (let attempt = 0; attempt < 3; attempt++) {
			const revision = cache.revision;
			const snapshot = await repositories.adminRbac.employeeById(id);
			if (cache.revision !== revision) continue;
			if (!snapshot || snapshot.employee.status !== 'active') return null;
			const principal = employeePrincipal(snapshot, presets);
			if (cacheEmployeePermissions(repositories, principal, revision)) return principal;
		}
	} catch (cause) {
		throw new AdminAuthorizationUnavailable('Unable to load employee permissions', { cause });
	}
	throw new AdminAuthorizationUnavailable('Employee permissions changed during loading');
}
