import { ANALYTICS_READ_PERMISSIONS, type AdminPermission } from '@/lib/admin-principal';

export type AdminAuthorizationDecision =
	| { kind: 'permission'; permission: AdminPermission; anyOf?: readonly AdminPermission[]; additional?: readonly AdminPermission[];
		browser?: true }
	| { kind: 'authenticated'; browser?: true }
	| { kind: 'deny' };

const rules = new Map<string, Array<{ segments: string[]; decision: AdminAuthorizationDecision }>>();

function register(method: string, paths: string, decision: AdminAuthorizationDecision) {
	const entries = rules.get(method) ?? [];
	for (const path of paths.split(' ')) entries.push({ segments: path.split('/'), decision });
	rules.set(method, entries);
}

function allow(method: string, paths: string, permission: AdminPermission,
	options: Omit<Extract<AdminAuthorizationDecision, { kind: 'permission' }>, 'kind' | 'permission'> = {}) {
	register(method, paths, { kind: 'permission', permission, ...options });
}

register('GET', '/admin', { kind: 'authenticated' });
register('GET', '/admin/me/permissions /admin/me/ui-context', { kind: 'authenticated', browser: true });

allow('GET', '/admin/dashboard', 'dashboard.read');
allow('GET', '/admin/stats', 'analytics.models.read', { anyOf: ANALYTICS_READ_PERMISSIONS });
allow('GET', '/admin/analytics/provider-options', 'analytics.models.read', {
	anyOf: ['analytics.models.read', 'analytics.providers.read', 'analytics.reliability.read'],
});
allow('GET', '/admin/analytics/models', 'analytics.models.read', {
	anyOf: ['analytics.models.read', 'analytics.providers.read', 'analytics.users.read'],
});
allow('GET', '/admin/analytics/providers', 'analytics.providers.read', {
	anyOf: ['analytics.providers.read', 'analytics.models.read'],
});
allow('GET', '/admin/analytics/users /admin/analytics/keys', 'analytics.users.read');
allow('GET', '/admin/analytics/reliability', 'analytics.reliability.read');
allow('GET', '/admin/request-logs /admin/request-logs/summary /admin/request-logs/filter-options /admin/users/:id/logs /admin/keys/:id/logs', 'logs.read');
allow('GET', '/admin/budget-audit-logs /admin/budget-audit-logs/filters /admin/users/:id/audit-logs', 'audit.read');

allow('GET', '/admin/users /admin/users/:id /admin/users/:id/models /admin/users/:id/display-discounts', 'users.read');
allow('POST', '/admin/users /admin/users/:id/budget/transition/preview /admin/users/:id/budget/transition /admin/users/:id/wallet/credit', 'users.write');
allow('PATCH', '/admin/users/:id', 'users.write');
allow('DELETE', '/admin/users/:id', 'users.write');

allow('GET', '/admin/keys /admin/keys/:id /admin/users/:id/keys /admin/users/:id/oauth-access-tokens /admin/oauth-access-tokens /admin/oauth-access-tokens/stats', 'user_keys.read');
allow('POST', '/admin/keys /admin/users/:id/keys /admin/users/:id/oauth-access-tokens /admin/users/:id/oauth-access-tokens/revoke /admin/oauth-access-tokens/cleanup /admin/oauth-access-tokens/revoke /admin/oauth-access-tokens/:id/rotate /admin/oauth-access-tokens/:id/revoke', 'user_keys.write');
allow('PATCH', '/admin/keys/:id /admin/users/:id/keys/:keyId', 'user_keys.write');
allow('DELETE', '/admin/keys/:id /admin/users/:id/keys/:keyId', 'user_keys.write');

allow('GET', '/admin/providers/import/catalog', 'providers.read');
allow('GET', '/admin/models/import/catalog', 'models.read');
allow('GET', '/admin/providers/:id/api-key', 'providers.secrets.read', { additional: ['providers.read'] });
allow('GET', '/admin/providers /admin/providers/sync/diff /admin/providers/:id /admin/providers/:id/quota', 'providers.read');
allow('POST', '/admin/providers /admin/providers/import /admin/providers/sync/apply /admin/providers/:id/dashscope/:resource', 'providers.write');
allow('PATCH', '/admin/providers/:id', 'providers.write');
allow('DELETE', '/admin/providers/:id', 'providers.write');
allow('GET', '/admin/models /admin/models/sync/diff /admin/models/:id', 'models.read');
allow('POST', '/admin/models /admin/models/import /admin/models/sync/apply', 'models.write');
allow('PATCH', '/admin/models/:id', 'models.write');
allow('DELETE', '/admin/models/:id', 'models.write');
allow('GET', '/admin/routes /admin/routes/options /admin/routes/:id /admin/routes/pools/:id/sticky/bindings /admin/routes/pools/:id/sticky/bindings/summary /admin/routes/pools/:id/sticky/bindings/lookup', 'routes.read');
allow('POST', '/admin/routes /admin/routes/pools/:id/sticky/reset', 'routes.write');
allow('PATCH', '/admin/routes/:id /admin/routes/pools/:id', 'routes.write');
allow('DELETE', '/admin/routes/:id /admin/routes/pools/:id/sticky/bindings/:hash', 'routes.write');

allow('GET', '/admin/config /admin/business-timezone', 'config.read');
allow('GET', '/admin/rest-services', 'rest.read');
allow('PUT', '/admin/rest-services', 'rest.write');
allow('PUT', '/admin/config', 'config.write');
allow('POST', '/admin/config/exchange-rate/fetch', 'config.write');
allow('GET', '/admin/maintenance', 'config.read');
allow('PUT', '/admin/maintenance', 'config.write');
allow('GET', '/admin/playground/realtime /admin/playground/options', 'routes.write');
allow('POST', '/admin/playground', 'routes.write');

allow('GET', '/admin/mcp-servers/:id/reveal', 'mcp.secrets.read', { additional: ['mcp.read'] });
allow('GET', '/admin/mcp-servers /admin/mcp-servers/:id', 'mcp.read');
allow('POST', '/admin/mcp-servers /admin/mcp-servers/:id/test /admin/mcp-servers/:id/sync /admin/mcp-servers/:id/items/status /admin/mcp-servers/:id/items/accept /admin/mcp-servers/:id/items/:item/accept', 'mcp.write');
allow('PATCH', '/admin/mcp-servers/:id /admin/mcp-servers/:id/items/:item', 'mcp.write');
allow('DELETE', '/admin/mcp-servers/:id', 'mcp.write');

allow('GET', '/admin/strategies /admin/strategies/sources /admin/strategies/bindings /admin/strategies/export', 'strategies.read');
allow('POST', '/admin/strategies/sources /admin/strategies/bindings /admin/strategies/bindings/global /admin/strategies/import /admin/strategies/sources/restore-defaults', 'strategies.write');
allow('PUT', '/admin/strategies/sources/:id', 'strategies.write');
allow('DELETE', '/admin/strategies/sources/:id /admin/strategies/bindings /admin/strategies/bindings/global', 'strategies.write');

allow('GET', '/admin/oauth/authorization-requests/:id /admin/oauth/apps /admin/oauth/clients', 'mcp.read');
allow('POST', '/admin/oauth/authorization-requests/:id/accept /admin/oauth/authorization-requests/:id/reject /admin/oauth/apps /admin/oauth/apps/:id/revoke /admin/oauth/apps/:id/clients /admin/oauth/clients/:id/secret', 'mcp.write');
allow('PATCH', '/admin/oauth/apps/:id /admin/oauth/clients/:id', 'mcp.write');
allow('DELETE', '/admin/oauth/apps/:id /admin/oauth/clients/:id', 'mcp.write');

allow('GET', '/admin/access-keys /admin/access-keys/:id /admin/access-keys/:id/secret', 'admin_keys.read', { browser: true });
allow('POST', '/admin/access-keys /admin/access-keys/:id/rotate /admin/access-keys/:id/revoke', 'admin_keys.write', { browser: true });
allow('PATCH', '/admin/access-keys/:id', 'admin_keys.write', { browser: true });

const browser = { browser: true } as const;
allow('GET', '/admin/rbac/permission-catalog /admin/rbac/roles /admin/rbac/roles/:id /admin/rbac/users /admin/rbac/users/:id', 'rbac.read', browser);
allow('GET', '/admin/rbac/assignable-roles', 'rbac.write', browser);
allow('POST', '/admin/rbac/roles /admin/rbac/users /admin/rbac/users/:id/reset-password', 'rbac.write', browser);
allow('PATCH', '/admin/rbac/roles/:id /admin/rbac/users/:id', 'rbac.write', browser);
allow('PUT', '/admin/rbac/users/:id/role', 'rbac.write', browser);
allow('DELETE', '/admin/rbac/roles/:id', 'rbac.write', browser);
allow('GET', '/admin/rbac/audit', 'rbac.audit.read', browser);

export function getAdminAuthorizationDecision(method: string, pathname: string): AdminAuthorizationDecision {
	const normalizedMethod = method.toUpperCase();
	if (normalizedMethod === 'OPTIONS') return { kind: 'authenticated' };
	const path = pathname.replace(/\/$/, '').split('/');
	const candidates = rules.get(normalizedMethod === 'HEAD' ? 'GET' : normalizedMethod);
	for (const { segments, decision } of candidates ?? []) {
		if (segments.length === path.length && segments.every((segment, i) => segment === path[i] ||
			(segment.startsWith(':') && path[i] && !/%(?:2f|5c)/i.test(path[i])))) return decision;
	}
	return { kind: 'deny' };
}
