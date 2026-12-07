'use client';

import { createContext, useContext } from 'react';
import type { AdminPermission } from './admin-principal';
import type { AdminNavNameKey } from './admin-nav';

export const ADMIN_PAGE_PERMISSIONS: Record<AdminNavNameKey, AdminPermission> = {
	dashboard: 'dashboard.read', providers: 'providers.read', models: 'models.read', routes: 'routes.read',
	playground: 'routes.write', simulator: 'routes.write',
	users: 'users.read', apiKeys: 'user_keys.read', requestLogs: 'logs.read', auditLogs: 'audit.read',
	toolsConfig: 'rest.read', mcpServers: 'mcp.read', modelUsage: 'analytics.models.read',
	providerUsage: 'analytics.providers.read', userUsage: 'analytics.users.read', reliability: 'analytics.reliability.read',
	adminApiKeys: 'admin_keys.read', config: 'config.read', maintenance: 'config.read',
	roles: 'rbac.read', permissionAudit: 'rbac.read',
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
	if (page === 'roles') return access.canManageRbac && access.permissions.includes('rbac.read');
	return access.permissions.includes(ADMIN_PAGE_PERMISSIONS[page]);
}

export const AdminPageAccessContext = createContext<AdminPageAccess | null>(null);
export function useAdminPageAccess() { return useContext(AdminPageAccessContext); }

const noPermissions: readonly AdminPermission[] = [];
export function useAdminPagePermissions() { return useAdminPageAccess()?.permissions ?? noPermissions; }
