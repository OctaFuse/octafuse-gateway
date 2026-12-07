import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { canOpenAdminPage, type AdminPageAccess } from './admin-page-permissions';
import { ADMIN_NAV_GROUPS, formatAdminDocumentTitle, matchAdminNavRoute } from './admin-nav';

describe('matchAdminNavRoute', () => {
	it('matches exact sidebar paths', () => {
		assert.equal(matchAdminNavRoute('/gateway/simulator')?.nameKey, 'simulator');
		assert.equal(matchAdminNavRoute('/dashboard')?.nameKey, 'dashboard');
	});

	it('matches the tools pages', () => {
		assert.equal(matchAdminNavRoute('/gateway/tools')?.nameKey, 'toolsConfig');
		assert.equal(matchAdminNavRoute('/gateway/mcp')?.nameKey, 'mcpServers');
		assert.equal(matchAdminNavRoute('/gateway/strategies')?.nameKey, 'strategies');
	});

	it('lists REST services, then MCP servers, then strategies', () => {
		const tools = ADMIN_NAV_GROUPS.find((group) => group.groupKey === 'tools');
		assert.deepEqual(
			tools?.items.map((item) => item.nameKey),
			['toolsConfig', 'mcpServers', 'strategies'],
		);
	});

	it('keeps request and audit logs in their own group, after users', () => {
		const keys = ADMIN_NAV_GROUPS.map((group) => group.groupKey);
		assert.equal(keys.indexOf('logs'), keys.indexOf('user') + 1);
		assert.deepEqual(
			ADMIN_NAV_GROUPS.find((group) => group.groupKey === 'logs')?.items.map((item) => item.nameKey),
			['requestLogs', 'auditLogs'],
		);
		assert.deepEqual(
			ADMIN_NAV_GROUPS.find((group) => group.groupKey === 'user')?.items.map((item) => item.nameKey),
			['users', 'apiKeys'],
		);
	});

	it('groups integration keys with Config and nests maintenance under Config', () => {
		const system = ADMIN_NAV_GROUPS.find((group) => group.groupKey === 'system');
		assert.deepEqual(
			system?.items.map((item) => item.nameKey),
			['config', 'adminApiKeys'],
		);
		assert.equal(matchAdminNavRoute('/gateway/maintenance')?.nameKey, 'config');
		assert.equal(matchAdminNavRoute('/gateway/config')?.nameKey, 'config');
		assert.equal(matchAdminNavRoute('/gateway/config#config-panel-maintenance')?.nameKey, 'config');
		assert.equal(ADMIN_NAV_GROUPS.some((group) => group.items.some((item) => item.nameKey === 'maintenance')), false);
		assert.equal(matchAdminNavRoute('/gateway/admin-api-keys')?.nameKey, 'adminApiKeys');
	});

	it('opens Config for maintenance-only accounts without granting other config access', () => {
		const employee: AdminPageAccess = {
			id: 'employee:fixture', type: 'employee', roleId: 'maintenance',
			permissions: ['maintenance.read'], canManageRbac: false,
		};
		assert.equal(canOpenAdminPage(employee, 'config'), true);
		assert.equal(canOpenAdminPage(employee, 'adminApiKeys'), false);
		assert.equal(canOpenAdminPage({ ...employee, permissions: ['config.read'] }, 'config'), true);
		assert.equal(canOpenAdminPage({ ...employee, permissions: ['providers.read'] }, 'config'), false);
		assert.equal(canOpenAdminPage(null, 'config'), false);
	});

	it('matches RBAC pages and requires management capability for staff and roles', () => {
		assert.deepEqual(
			ADMIN_NAV_GROUPS.find((group) => group.groupKey === 'permissions')?.items.map((item) => item.nameKey),
			['roles', 'permissionAudit'],
		);
		assert.equal(matchAdminNavRoute('/gateway/rbac/staff')?.nameKey, 'roles');
		assert.equal(matchAdminNavRoute('/gateway/rbac/roles')?.nameKey, 'roles');
		assert.equal(matchAdminNavRoute('/gateway/rbac/audit')?.nameKey, 'permissionAudit');
		const employee: AdminPageAccess = {
			id: 'employee:fixture', type: 'employee', roleId: 'test',
			permissions: ['rbac.staff.read', 'rbac.roles.read', 'rbac.audit.read'], canManageRbac: false,
		};
		assert.equal(canOpenAdminPage(employee, 'roles'), false);
		assert.equal(canOpenAdminPage(employee, 'permissionAudit'), true);
		assert.equal(canOpenAdminPage({ ...employee, canManageRbac: true, permissions: ['rbac.staff.read'] }, 'roles'), true);
		assert.equal(canOpenAdminPage({ ...employee, canManageRbac: true, permissions: ['rbac.roles.read'] }, 'roles'), true);
		assert.equal(canOpenAdminPage({ ...employee, canManageRbac: true, permissions: ['rbac.audit.read'] }, 'roles'), false);
	});

	it('treats user detail as Users', () => {
		assert.equal(matchAdminNavRoute('/gateway/users/abc-123')?.nameKey, 'users');
	});

	it('does not confuse analytics users with the Users page', () => {
		assert.equal(matchAdminNavRoute('/gateway/analytics/users')?.nameKey, 'userUsage');
	});

	it('returns null for unknown paths', () => {
		assert.equal(matchAdminNavRoute('/'), null);
		assert.equal(matchAdminNavRoute('/unknown'), null);
	});
});

describe('formatAdminDocumentTitle', () => {
	it('puts the page function before the product title', () => {
		assert.equal(
			formatAdminDocumentTitle('Simulator', 'Octafuse Gateway · Admin'),
			'Simulator · Octafuse Gateway · Admin',
		);
	});

	it('falls back to the product title when the page is unknown', () => {
		assert.equal(formatAdminDocumentTitle(null, 'Octafuse Gateway · Admin'), 'Octafuse Gateway · Admin');
		assert.equal(formatAdminDocumentTitle('  ', 'Octafuse Gateway · Admin'), 'Octafuse Gateway · Admin');
	});
});
