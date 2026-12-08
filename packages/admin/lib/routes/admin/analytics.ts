/**
 * 管理路由：`/admin/analytics/*` — 按模型、用户、供应商/模型维度的用量与可靠性统计。
 */
import { Hono } from 'hono';
import { hasAdminPermission } from '@/lib/admin-principal';
import type { AdminEnv } from '@/lib/admin-env';
import { requireAdminPrincipal } from '@/lib/middleware/admin-auth';
import {
	getKeyAnalyticsService,
	getModelAnalyticsService,
	getProviderAnalyticsService,
	getReliabilityAnalyticsService,
	getUserAnalyticsService,
} from '@/lib/services/admin/dashboard-service';
import { handleAdminRouteError } from './error-response';
import { normalizeApiTimeFields } from '@octafuse/core/lib/time-format';
import { listProviderKindLabelsByKindService, listProvidersService } from '@/lib/services/admin/providers-service';
export const adminAnalyticsRoutes = new Hono<AdminEnv>();

adminAnalyticsRoutes.use('*', requireAdminPrincipal);

adminAnalyticsRoutes.get('/provider-options', async (c) => {
	try {
		const [rows, kind_labels_by_kind] = await Promise.all([
			listProvidersService(c.get('repositories'), c.env),
			listProviderKindLabelsByKindService(c.env),
		]);
		return c.json({
			success: true,
			data: rows.map(({ id, name, kind, kind_labels }) => ({ id, name, kind, kind_labels })),
			kind_labels_by_kind,
		});
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to load analytics provider options');
	}
});

/** 查询参数：start_date、end_date、tag（模型标签筛选）、provider_id（供应商筛选）、user_email（用户邮箱精确匹配）、user_id、api_key_id。 */
adminAnalyticsRoutes.get('/models', async (c) => {
	try {
		const repos = c.get('repositories');
		const result = await getModelAnalyticsService(repos, {
			start_date: c.req.query('start_date') ?? undefined,
			end_date: c.req.query('end_date') ?? undefined,
			tag: c.req.query('tag') ?? undefined,
			provider_id: c.req.query('provider_id') ?? undefined,
			service_name: c.req.query('service_name'),
			user_email: c.req.query('user_email') ?? undefined,
			user_id: c.req.query('user_id') ?? undefined,
			api_key_id: c.req.query('api_key_id') ?? undefined,
		});
		return c.json(normalizeApiTimeFields({ success: true, data: result.data, tags: result.tags }));
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to get model analytics');
	}
});

/** 查询参数：start_date、end_date、tag（模型标签筛选）、model_id、route_group。 */
adminAnalyticsRoutes.get('/providers', async (c) => {
	try {
		const repos = c.get('repositories');
		const result = await getProviderAnalyticsService(repos, {
			start_date: c.req.query('start_date') ?? undefined,
			end_date: c.req.query('end_date') ?? undefined,
			tag: c.req.query('tag') ?? undefined,
			model_id: c.req.query('model_id') ?? undefined,
			route_group: c.req.query('route_group') ?? undefined,
		});
		return c.json(normalizeApiTimeFields({ success: true, data: result.data, tags: result.tags }));
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to get provider analytics');
	}
});

/** 查询参数：start_date、end_date、email（模糊）。 */
adminAnalyticsRoutes.get('/users', async (c) => {
	try {
		const repos = c.get('repositories');
		const data = await getUserAnalyticsService(repos, {
			start_date: c.req.query('start_date') ?? undefined,
			end_date: c.req.query('end_date') ?? undefined,
			email: c.req.query('email') ?? undefined,
		});
		return c.json(normalizeApiTimeFields({ success: true, data }));
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to get user analytics');
	}
});

/** 查询参数：start_date、end_date、user_id（必填，UUID 或 ext: 路由）。 */
adminAnalyticsRoutes.get('/keys', async (c) => {
	try {
		const repos = c.get('repositories');
		const data = await getKeyAnalyticsService(repos, {
			start_date: c.req.query('start_date') ?? undefined,
			end_date: c.req.query('end_date') ?? undefined,
			user_id: c.req.query('user_id') ?? undefined,
		});
		return c.json(normalizeApiTimeFields({ success: true, data }));
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to get key analytics');
	}
});

/** 查询参数：start_date、end_date。 */
adminAnalyticsRoutes.get('/reliability', async (c) => {
	try {
		const repos = c.get('repositories');
		const data = await getReliabilityAnalyticsService(repos, {
			start_date: c.req.query('start_date') ?? undefined,
			end_date: c.req.query('end_date') ?? undefined,
		});
		const result = hasAdminPermission(c.get('principal'), 'logs.read') ? data : { ...data, recentErrors: [] };
		return c.json(normalizeApiTimeFields({ success: true, data: result }));
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to get reliability analytics');
	}
});
