import type { AdminEmployeeSnapshot, AdminRole, GatewayRepositories } from '@octafuse/core';
import { ALL_ROLE_PERMISSIONS, SYSTEM_ADMINISTRATOR_ID, effectiveRolePermissions, type AdminPrincipal } from './admin-principal';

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

/** 内置管理员没有逐项授权记录，权限随 ALL_ROLE_PERMISSIONS 更新。 */
export function isSystemAdministrator(role: AdminRole) {
	return role.is_builtin && role.id === SYSTEM_ADMINISTRATOR_ID;
}

export function employeePrincipal(snapshot: AdminEmployeeSnapshot): EmployeePrincipal {
	const { employee, role } = snapshot;
	const fullAccess = role && isSystemAdministrator(role);
	const active = employee.status === 'active' && role !== null;
	const permissions = fullAccess ? [...ALL_ROLE_PERMISSIONS] : effectiveRolePermissions(role?.permissions ?? []);
	return {
		type: 'employee', id: `employee:${employee.id}`, userId: employee.id, username: employee.username,
		displayName: employee.display_name, roleId: employee.role_id, roleName: role?.name ?? null,
		userVersion: employee.version, roleVersion: role?.version ?? null,
		permissions: active ? permissions : [],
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

export async function resolveEmployeePermissions(repositories: GatewayRepositories, id: string): Promise<EmployeePrincipal | null> {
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
			// 查询期间角色可能已变更，不能把旧快照重新写回刚失效的缓存。
			if (cache.revision !== revision) continue;
			if (!snapshot || snapshot.employee.status !== 'active') return null;
			const principal = employeePrincipal(snapshot);
			if (cacheEmployeePermissions(repositories, principal, revision)) return principal;
		}
	} catch (cause) {
		throw new AdminAuthorizationUnavailable('Unable to load employee permissions', { cause });
	}
	throw new AdminAuthorizationUnavailable('Employee permissions changed during loading');
}
