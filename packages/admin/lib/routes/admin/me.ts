import { Hono } from 'hono';
import { getBusinessTimezone } from '@octafuse/core/lib/business-timezone';
import { BILLING_CURRENCY_KEY, normalizeBillingCurrencyCode } from '@octafuse/core/lib/billing-currency';
import type { AdminEnv } from '@/lib/admin-env';
import { ADMIN_PERMISSIONS } from '@/lib/admin-principal';

export const adminMeRoutes = new Hono<AdminEnv>();
adminMeRoutes.use('*', async (c, next) => {
	await next();
	c.header('Cache-Control', 'no-store');
});
adminMeRoutes.get('/permissions', (c) => {
	const principal = c.get('principal');
	if (principal.type === 'api_key') return c.json({ success: false, code: 'ADMIN_PERMISSION_DENIED' }, 403);
	const data = principal.type === 'console'
		? { type: 'console', id: principal.id, username: principal.username, roleId: 'super_admin', roleStatus: 'active',
			permissions: ADMIN_PERMISSIONS.filter((permission) => permission !== '*'), canManageRbac: true }
		: principal;
	return c.json({ success: true, data });
});
adminMeRoutes.get('/ui-context', async (c) => {
	const repositories = c.get('repositories');
	const [currency, business_timezone] = await Promise.all([
		repositories.systemConfig.getConfig(BILLING_CURRENCY_KEY), getBusinessTimezone(repositories),
	]);
	return c.json({
		success: true, data: { billing_currency: normalizeBillingCurrencyCode(currency), business_timezone },
	});
});
