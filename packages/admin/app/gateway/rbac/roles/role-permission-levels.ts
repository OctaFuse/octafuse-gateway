import { expandAdminPermissions, isAdminPermission, rolePermissionRequirement, type AdminPermission } from '@/lib/admin-principal';

export const BASIC_PERMISSION_GRANTS: Partial<Record<AdminPermission, {
	read: AdminPermission[];
	write: AdminPermission[];
}>> = {
	'mcp.read': { read: ['mcp.secrets.read', 'oauth.read', 'oauth.consent.read'], write: ['oauth.write', 'oauth.consent'] },
	'rbac.roles.read': { read: ['rbac.staff.read'], write: ['rbac.staff.write', 'rbac.assign'] },
	'config.read': { read: ['config.secrets.read', 'maintenance.read'], write: ['config.secrets.write', 'maintenance.write'] },
};

export const ADVANCED_PERMISSION_READS: Partial<Record<AdminPermission, readonly AdminPermission[]>> = {
	'providers.read': ['providers.secrets.read', 'catalog.read'],
	'user_keys.read': ['user_keys.secrets.read'],
	'admin_keys.read': ['admin_keys.secrets.read'],
};

export function expandedGrants(grants: Iterable<string>) {
	return new Set(expandAdminPermissions([...grants].filter(isAdminPermission)));
}

export function advancedRequirement(code: AdminPermission) {
	// The legacy shared directory read grant remains usable by existing model-only roles.
	return code === 'catalog.read' ? 'providers.read' : rolePermissionRequirement(code);
}

export function changeBasicGrants(
	grants: Set<string>, read: AdminPermission[], write: AdminPermission[], selected: AdminPermission[],
	advanced: Array<{ read: AdminPermission; write?: AdminPermission }>,
) {
	const next = new Set(grants);
	for (const code of [...read, ...write]) next.delete(code);
	const implied = new Set(selected.flatMap((code) => expandAdminPermissions([code]).filter((grant) => grant !== code)));
	for (const code of selected) {
		if (!implied.has(code)) next.add(code);
	}
	const base = expandedGrants(next);
	for (const permission of advanced) {
		const required = advancedRequirement(permission.read);
		const canRead = !required || base.has(required);
		if (!canRead) next.delete(permission.read);
		if (!permission.write || !next.has(permission.write)) continue;
		const requiresWrite = advancedRequirement(permission.write);
		if (requiresWrite && !base.has(requiresWrite)) {
			next.delete(permission.write);
			if (canRead) next.add(permission.read);
		}
	}
	return next;
}
