'use client';

import { createContext, useContext } from 'react';
import type { AdminPermission } from './admin-principal';
import type { AdminNavNameKey } from './admin-nav';

export const ADMIN_PAGE_PERMISSIONS: Record<AdminNavNameKey, AdminPermission> = {
	dashboard: 'dashboard.read', providers: 'providers.read', models: 'models.read', routes: 'routes.read',
	playground: 'playground.execute', simulator: 'simulator.execute',
	users: 'users.read', apiKeys: 'user_keys.read', requestLogs: 'logs.read', auditLogs: 'audit.read',
	toolsConfig: 'rest.read', mcpServers: 'mcp.read', modelUsage: 'analytics.read',
	providerUsage: 'analytics.read', userUsage: 'analytics.read', reliability: 'analytics.read',
	strategies: 'strategies.read',
	adminApiKeys: 'admin_keys.read', config: 'config.read', maintenance: 'maintenance.read',
	roles: 'rbac.roles.read', permissionAudit: 'rbac.audit.read',
};

export type AdminPageAccess = {
	type: 'console' | 'employee';
	id: string;
	roleId: string | null;
	canManageRbac: boolean;
	permissions: AdminPermission[];
};

export function canOpenAdminPage(access: AdminPageAccess | null, page: AdminNavNameKey) {
	if (!access) return false;
	// 维护模式是「配置」页的页签，只有维护权限的账号也要能进入「配置」。
	if (page === 'config' && access.permissions.includes('maintenance.read')) return true;
	if (page === 'roles') return access.canManageRbac &&
		(access.permissions.includes('rbac.roles.read') || access.permissions.includes('rbac.staff.read'));
	return access.permissions.includes(ADMIN_PAGE_PERMISSIONS[page]);
}

export const AdminPageAccessContext = createContext<AdminPageAccess | null>(null);
export function useAdminPageAccess() { return useContext(AdminPageAccessContext); }

const noPermissions: readonly AdminPermission[] = [];
export function useAdminPagePermissions() { return useAdminPageAccess()?.permissions ?? noPermissions; }
