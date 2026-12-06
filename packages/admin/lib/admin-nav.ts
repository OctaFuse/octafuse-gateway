/**
 * 管理后台侧栏路由（不含图标）。DocumentTitle 与 Sidebar 共用，保证标签页标题与导航文案一致。
 */

export type AdminNavNameKey =
	| 'dashboard'
	| 'providers'
	| 'models'
	| 'routes'
	| 'playground'
	| 'simulator'
	| 'users'
	| 'apiKeys'
	| 'requestLogs'
	| 'auditLogs'
	| 'toolsConfig'
	| 'mcpServers'
	| 'strategies'
	| 'modelUsage'
	| 'providerUsage'
	| 'userUsage'
	| 'reliability'
	| 'adminApiKeys'
	| 'roles'
	| 'permissionAudit'
	| 'config'
	| 'maintenance';

export type AdminNavGroupKey = 'overview' | 'models' | 'testing' | 'user' | 'tools' | 'logs' | 'analytics' | 'permissions' | 'system';

export interface AdminNavRoute {
	nameKey: AdminNavNameKey;
	href: string;
}

export interface AdminNavGroup {
	groupKey: AdminNavGroupKey;
	items: AdminNavRoute[];
}

export const ADMIN_NAV_GROUPS: AdminNavGroup[] = [
	{
		groupKey: 'overview',
		items: [{ nameKey: 'dashboard', href: '/dashboard' }],
	},
	{
		groupKey: 'models',
		items: [
			{ nameKey: 'providers', href: '/gateway/providers' },
			{ nameKey: 'models', href: '/gateway/models' },
			{ nameKey: 'routes', href: '/gateway/routes' },
		],
	},
	{
		groupKey: 'tools',
		items: [
			{ nameKey: 'toolsConfig', href: '/gateway/tools' },
			{ nameKey: 'mcpServers', href: '/gateway/mcp' },
			{ nameKey: 'strategies', href: '/gateway/strategies' },
		],
	},
	{
		groupKey: 'testing',
		items: [
			{ nameKey: 'playground', href: '/gateway/playground' },
			{ nameKey: 'simulator', href: '/gateway/simulator' },
		],
	},
	{
		groupKey: 'user',
		items: [
			{ nameKey: 'users', href: '/gateway/users' },
			{ nameKey: 'apiKeys', href: '/gateway/keys' },
		],
	},
	{
		// 请求日志覆盖模型、REST 工具与 MCP 调用，审计日志记账户与额度变更；两者都不只属于「用户」。
		groupKey: 'logs',
		items: [
			{ nameKey: 'requestLogs', href: '/gateway/request-logs' },
			{ nameKey: 'auditLogs', href: '/gateway/audit-logs' },
		],
	},
	{
		groupKey: 'analytics',
		items: [
			{ nameKey: 'modelUsage', href: '/gateway/analytics/models' },
			{ nameKey: 'providerUsage', href: '/gateway/analytics/providers' },
			{ nameKey: 'userUsage', href: '/gateway/analytics/users' },
			{ nameKey: 'reliability', href: '/gateway/analytics/reliability' },
		],
	},
	{
		groupKey: 'permissions',
		items: [
			{ nameKey: 'roles', href: '/gateway/rbac/roles' },
			{ nameKey: 'permissionAudit', href: '/gateway/rbac/audit' },
		],
	},
	{
		groupKey: 'system',
		items: [
			{ nameKey: 'config', href: '/gateway/config' },
			{ nameKey: 'adminApiKeys', href: '/gateway/admin-api-keys' },
		],
	},
];

export const ADMIN_NAV_ROUTES: AdminNavRoute[] = ADMIN_NAV_GROUPS.flatMap((group) => group.items);

/** 最长前缀匹配，避免 `/gateway/analytics/users` 之类的嵌套路径落到更短的条目上。 */
export function matchAdminNavRoute(pathname: string): AdminNavRoute | null {
	const rawPath = pathname.split(/[?#]/)[0] || '/';
	// Resolve bookmarks from before these workspaces were consolidated.
	const aliases: Record<string, string> = { '/gateway/maintenance': '/gateway/config', '/gateway/rbac/staff': '/gateway/rbac/roles' };
	const path = aliases[rawPath] ?? rawPath;
	let best: AdminNavRoute | null = null;
	for (const item of ADMIN_NAV_ROUTES) {
		if (path === item.href || path.startsWith(`${item.href}/`)) {
			if (!best || item.href.length > best.href.length) {
				best = item;
			}
		}
	}
	return best;
}

export function formatAdminDocumentTitle(page: string | null | undefined, app: string): string {
	const trimmed = page?.trim() ?? '';
	return trimmed ? `${trimmed} · ${app}` : app;
}
