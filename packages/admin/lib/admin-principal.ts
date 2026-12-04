export const ADMIN_PERMISSIONS = [
	'dashboard.read',
	'users.read',
	'users.write',
	'user_keys.read',
	'user_keys.write',
	'user_keys.secrets.read',
	'user_keys.secrets.write',
	'providers.read',
	'providers.write',
	'providers.secrets.read',
	'providers.secrets.write',
	'models.read',
	'models.write',
	'routes.read',
	'routes.write',
	'config.read',
	'config.write',
	'config.secrets.read',
	'config.secrets.write',
	'catalog.read',
	'catalog.write',
	'analytics.read',
	'logs.read',
	'audit.read',
	'playground.execute',
	'simulator.execute',
	'rest.read',
	'rest.write',
	'mcp.read',
	'mcp.write',
	'mcp.secrets.read',
	'maintenance.read',
	'maintenance.write',
	'oauth.read',
	'oauth.write',
	'oauth.consent',
	'oauth.consent.read',
	'rbac.roles.read',
	'rbac.roles.write',
	'rbac.staff.read',
	'rbac.staff.write',
	'rbac.assign',
	'rbac.audit.read',
	'admin_keys.read',
	'admin_keys.write',
	'admin_keys.secrets.read',
	'*',
] as const;

export const SYSTEM_ADMINISTRATOR_ID = 'administrator';
export const ALL_ROLE_PERMISSIONS = ADMIN_PERMISSIONS.filter((code) => code !== '*');

export type AdminPermission = (typeof ADMIN_PERMISSIONS)[number];
export type AdminPrincipal =
	| { type: 'console'; id: `console:${string}`; username: string }
	| {
		type: 'employee'; id: `employee:${string}`; userId: string; username: string; roleId: string;
		userVersion: number; roleVersion: number | null;
		canManageRbac: boolean; permissions: AdminPermission[];
	}
	| { type: 'api_key'; id: `admin_key:${string}`; keyId: string; permissions: AdminPermission[] };

const PERMISSION_SET = new Set<string>(ADMIN_PERMISSIONS);
export const CONSOLE_ONLY_PERMISSIONS = new Set(ADMIN_PERMISSIONS.filter((permission) =>
	permission.startsWith('rbac.') || permission.startsWith('admin_keys.') || permission === 'simulator.execute'));
export const DELEGABLE_PERMISSIONS = ADMIN_PERMISSIONS.filter((permission) =>
	permission !== '*' && !CONSOLE_ONLY_PERMISSIONS.has(permission));

const WRITE_IMPLIES_READ = new Map<AdminPermission, AdminPermission>([
	['users.write', 'users.read'], ['user_keys.write', 'user_keys.read'],
	['providers.write', 'providers.read'], ['models.write', 'models.read'], ['routes.write', 'routes.read'],
	['config.write', 'config.read'], ['rest.write', 'rest.read'], ['mcp.write', 'mcp.read'],
	['maintenance.write', 'maintenance.read'], ['oauth.write', 'oauth.read'],
	['rbac.roles.write', 'rbac.roles.read'], ['rbac.staff.write', 'rbac.staff.read'],
	['admin_keys.write', 'admin_keys.read'],
	['providers.secrets.write', 'providers.secrets.read'], ['user_keys.secrets.write', 'user_keys.secrets.read'],
	['catalog.write', 'catalog.read'], ['oauth.consent', 'oauth.consent.read'],
]);

const ROLE_PERMISSION_REQUIREMENTS = new Map<AdminPermission, AdminPermission>([
	['user_keys.secrets.read', 'user_keys.read'],
	['user_keys.secrets.write', 'user_keys.write'],
	['providers.secrets.write', 'providers.write'],
	['catalog.write', 'providers.write'],
	['providers.secrets.read', 'providers.read'],
	['config.secrets.read', 'config.read'],
	['config.secrets.write', 'config.write'],
	['mcp.secrets.read', 'mcp.read'],
	['rbac.assign', 'rbac.staff.read'],
	['admin_keys.secrets.read', 'admin_keys.read'],
]);

export function rolePermissionRequirement(permission: string): AdminPermission | undefined {
	return isAdminPermission(permission) ? ROLE_PERMISSION_REQUIREMENTS.get(permission) : undefined;
}

export function missingRolePermissionRequirements(permissions: readonly string[]): AdminPermission[] {
	const effective = new Set(expandAdminPermissions(permissions.filter(isAdminPermission)));
	return [...new Set(permissions.flatMap((permission) => {
		const required = rolePermissionRequirement(permission);
		return required && !effective.has(required) ? [required] : [];
	}))];
}

export function effectiveRolePermissions(permissions: readonly string[]): AdminPermission[] {
	const effective = expandAdminPermissions(permissions.filter(isAdminPermission).filter((permission) => permission !== '*'));
	return effective.filter((permission) => {
		const required = rolePermissionRequirement(permission);
		return !required || effective.includes(required);
	});
}

export function hasFullConsoleAccess(principal: Pick<AdminPrincipal, 'type'> & { roleId?: string | null; canManageRbac?: boolean }) {
	return principal.type === 'console' || (principal.type === 'employee' && principal.roleId === SYSTEM_ADMINISTRATOR_ID && principal.canManageRbac === true);
}

export function isAdminPermission(value: unknown): value is AdminPermission {
	return typeof value === 'string' && PERMISSION_SET.has(value);
}

export function parseAdminPermissions(value: string): AdminPermission[] {
	try {
		const parsed: unknown = JSON.parse(value);
		return Array.isArray(parsed) ? [...new Set(parsed.filter(isAdminPermission))] : [];
	} catch {
		return [];
	}
}

export function normalizeAdminPermissions(value: readonly string[]): AdminPermission[] {
	const valid = value.filter(isAdminPermission);
	return valid.includes('*') ? ['*'] : [...new Set(valid)];
}

export function expandAdminPermissions(permissions: readonly AdminPermission[]): AdminPermission[] {
	const expanded = new Set(permissions);
	for (const permission of permissions) {
		const read = WRITE_IMPLIES_READ.get(permission);
		if (read) expanded.add(read);
	}
	return [...expanded];
}

export function hasAdminPermission(principal: AdminPrincipal, required: AdminPermission): boolean {
	if (principal.type === 'console') return true;
	if (principal.type === 'api_key') {
		if (CONSOLE_ONLY_PERMISSIONS.has(required)) return false;
		if (principal.permissions.includes('*')) return true;
	}
	return principal.permissions.includes(required) ||
		principal.permissions.some((permission) => WRITE_IMPLIES_READ.get(permission) === required);
}
