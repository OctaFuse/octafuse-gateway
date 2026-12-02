/**
 * 管理路由：`/admin/stats` — 仪表盘 KPI（活跃密钥、今日请求/费用、近期日志与错误等）。
 */
import { Hono, type Context } from 'hono';
import { hasAdminPermission } from '@/lib/admin-principal';
import type { AdminEnv } from '@/lib/admin-env';
import { requireAdminPrincipal } from '@/lib/middleware/admin-auth';
import { getAdminStatsService } from '@/lib/services/admin/dashboard-service';
import { handleAdminRouteError } from './error-response';
import { normalizeApiTimeFields } from '@octafuse/core/lib/time-format';
export const adminStatsRoutes = new Hono<AdminEnv>();
export const adminDashboardRoutes = new Hono<AdminEnv>();

adminStatsRoutes.use('*', requireAdminPrincipal);

/** 查询参数：`start_date` + `end_date`（UTC，与 Request Logs / Analytics 一致）优先；否则 `range` 预设，默认 `1d`。 */
async function stats(c: Context<AdminEnv>, dashboard: boolean) {
	try {
		const repos = c.get('repositories');
		const data = await getAdminStatsService(repos, {
			range: c.req.query('range') ?? undefined,
			preset: c.req.query('preset') ?? undefined,
			startDate: c.req.query('start_date') ?? undefined,
			endDate: c.req.query('end_date') ?? undefined,
		});
		const { recentLogs, recentErrors, ...analytics } = data;
		const detailed = hasAdminPermission(c.get('principal'), 'logs.read');
		const result = dashboard ? {
			kpi: data.kpi, operations: data.operations, timeseries: data.timeseries, granularity: data.granularity,
			modelDistribution: data.modelDistribution, topUsers: [], recentLogs: [], recentErrors: [],
		} : { ...analytics, recentLogs: detailed ? recentLogs : [], recentErrors: detailed ? recentErrors : [] };
		return c.json(normalizeApiTimeFields({ success: true, data: result }));
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to get stats');
	}
}

adminStatsRoutes.get('/', (c) => stats(c, false));
adminDashboardRoutes.get('/', (c) => stats(c, true));
