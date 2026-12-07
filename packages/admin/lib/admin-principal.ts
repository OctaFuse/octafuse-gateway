export const ADMIN_PERMISSIONS = [
	'dashboard.read',
	'users.read',
	'users.write',
	'user_keys.read',
	'user_keys.write',
	'providers.read',
	'providers.write',
	'providers.secrets.read',
	'models.read',
	'models.write',
	'routes.read',
	'routes.write',
	'config.read',
	'config.write',
	'analytics.models.read',
	'analytics.providers.read',
	'analytics.users.read',
	'analytics.reliability.read',
	'logs.read',
	'audit.read',
	'rest.read',
	'rest.write',
	'mcp.read',
	'mcp.write',
	'rbac.read',
	'rbac.write',
	'admin_keys.read',
	'admin_keys.write',
	'*',
] as const;

export const SYSTEM_ADMINISTRATOR_ID = 'administrator';
export const ANALYTICS_READ_PERMISSIONS = [
	'analytics.models.read',
	'analytics.providers.read',
	'analytics.users.read',
	'analytics.reliability.read',
] as const;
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
/** 兼容历史库中已保存的旧权限码，自动归并或展开到当前权限清单，避免存量角色或集成密钥失效。 */
const LEGACY_PERMISSION_ALIASES = new Map<string, readonly AdminPermission[]>([
	['maintenance.read', ['config.read']],
	['maintenance.write', ['config.write']],
	['oauth.read', ['mcp.read']],
	['oauth.write', ['mcp.write']],
	['admin_keys.secrets.read', ['admin_keys.read']],
	['analytics.read', ANALYTICS_READ_PERMISSIONS],
]);

function coerceAdminPermissions(value: unknown): readonly AdminPermission[] {
	if (typeof value !== 'string') return [];
	if (PERMISSION_SET.has(value)) return [value as AdminPermission];
	return LEGACY_PERMISSION_ALIASES.get(value) ?? [];
}

export const CONSOLE_ONLY_PERMISSIONS = new Set(ADMIN_PERMISSIONS.filter((permission) =>
	permission.startsWith('rbac.') || permission.startsWith('admin_keys.')));
export const DELEGABLE_PERMISSIONS = ADMIN_PERMISSIONS.filter((permission) =>
	permission !== '*' && !CONSOLE_ONLY_PERMISSIONS.has(permission));

const WRITE_IMPLIES_READ = new Map<AdminPermission, AdminPermission>([
	['users.write', 'users.read'], ['user_keys.write', 'user_keys.read'],
	['providers.write', 'providers.read'], ['models.write', 'models.read'], ['routes.write', 'routes.read'],
	['config.write', 'config.read'], ['rest.write', 'rest.read'], ['mcp.write', 'mcp.read'],
	['rbac.write', 'rbac.read'], ['admin_keys.write', 'admin_keys.read'],
]);

/** 上游凭据（供应商 Key、MCP 上游鉴权头、敏感系统配置）只认 `providers.secrets.read`。 */
const ROLE_PERMISSION_REQUIREMENTS = new Map<AdminPermission, AdminPermission>([
	['providers.secrets.read', 'providers.read'],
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
	const coerced = permissions.flatMap(coerceAdminPermissions).filter((p) => p !== '*');
	const effective = expandAdminPermissions(coerced);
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
		return Array.isArray(parsed)
			? [...new Set(parsed.flatMap(coerceAdminPermissions))]
			: [];
	} catch {
		return [];
	}
}

export function normalizeAdminPermissions(value: readonly string[]): AdminPermission[] {
	const valid = value.flatMap(coerceAdminPermissions);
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
