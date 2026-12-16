/**
 * 管理路由：`/admin/maintenance` — 维护模式开关。
 * GET 需要 `config.read`，PUT 需要 `config.write`（见 `admin-permissions.ts`）。
 */
import { Hono } from 'hono';
import type { AdminEnv } from '@/lib/admin-env';
import { requireAdminPrincipal } from '@/lib/middleware/admin-auth';
import { getMaintenanceStatusService, setMaintenanceService } from '@/lib/services/admin/maintenance-service';
import { handleAdminRouteError, jsonErr } from './error-response';
import { maintenanceUpdateGuard, maintenanceUpdateOwned } from '@/lib/services/admin/update-service';
import { UpdateError } from '@/lib/updates/types';
import { updateErrorResponse } from '@/lib/updates/error-response';
import { setCloudflareMaintenance } from '@/lib/updates/cloudflare-provider';

export const adminMaintenanceRoutes = new Hono<AdminEnv>();

adminMaintenanceRoutes.use('*', requireAdminPrincipal);

adminMaintenanceRoutes.get('/', async (c) => {
	try {
		const data = await getMaintenanceStatusService(c.get('repositories'));
		return c.json({ success: true, data: { ...data, update_owned: await maintenanceUpdateOwned(c.env) } }, 200, { 'Cache-Control': 'no-store' });
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to get maintenance status');
	}
});

/**
 * body：`{ enabled, message?, messages?, duration_minutes? | expected_end_at?, block_admin_writes? }`。
 * 关闭时只需 `{ enabled: false }`。
 */
adminMaintenanceRoutes.put('/', async (c) => {
	let body: unknown;
	try {
		body = await c.req.json();
	} catch {
		return jsonErr(c, 400, 'Invalid JSON body');
	}
	try {
		if (c.env.DB) {
			const data = await setCloudflareMaintenance(c.env, c.get('repositories'), body);
			return c.json({ success: true, data });
		}
		await maintenanceUpdateGuard(c.get('repositories'), c.env, c.get('principal'), c.req.header('X-OctaFuse-Update-Id'), body);
		const data = await setMaintenanceService(c.get('repositories'), body as Record<string, unknown>);
		return c.json({ success: true, data });
	} catch (error) {
		if (error instanceof UpdateError) return updateErrorResponse(error);
		return handleAdminRouteError(c, error, 'Failed to update maintenance status');
	}
});
