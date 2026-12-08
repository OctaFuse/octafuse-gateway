/**
 * 管理路由：`/admin/request-logs` — 全站 `api_key_request_logs` 多维筛选分页（运维排障）。
 */
import { Hono } from 'hono';
import type { AdminEnv } from '@/lib/admin-env';
import { requireAdminPrincipal } from '@/lib/middleware/admin-auth';
import {
	getRequestLogSummaryService,
	listAdminGlobalRequestLogsService,
} from '@/lib/services/admin/dashboard-service';
import { listProviderKindLabelsByKindService, listProvidersService } from '@/lib/services/admin/providers-service';
import { handleAdminRouteError } from './error-response';
import { normalizeApiTimeFields } from '@octafuse/core/lib/time-format';
export const adminRequestLogsRoutes = new Hono<AdminEnv>();

adminRequestLogsRoutes.use('*', requireAdminPrincipal);

adminRequestLogsRoutes.get('/filter-options', async (c) => {
	try {
		const repos = c.get('repositories');
		const [models, providers, kind_labels_by_kind, routes, mcp] = await Promise.all([
			repos.models.listModelsWithRouteCounts(),
			listProvidersService(repos, c.env),
			listProviderKindLabelsByKindService(c.env),
			repos.routes.listModelRoutesWithJoins({}),
			repos.mcpServers.listServers(),
		]);
		const groups = [...new Set(routes.map(({ route_group }) => route_group))];
		return c.json({ success: true, data: {
			models: models.map(({ id, display_name }) => ({ id, name: display_name || id })),
			providers: providers.map(({ id, name, kind, kind_labels }) => ({ id, name, kind, kind_labels })),
			kind_labels_by_kind,
			routeGroups: groups.map((id) => ({ id, name: id })),
			mcp: mcp.map(({ slug, name }) => ({ id: slug, name })),
		} });
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to load request log filters');
	}
});

/**
 * 精确汇总：按维度聚合区间内的请求条数、Token 与各项金额（门户对账、成本监控等核对场景，不必分页拉明细）。
 * 查询参数：start / end（必填，带时区的 ISO 8601，半开区间 [start, end)）、group_by（逗号分隔：provider 默认 | model | user | provider_key | route_group | status，可任意组合）、
 * 筛选 provider_ids（逗号分隔，最多 10 个）、model_id、model_id_prefix、route_group、status；没有任何筛选条件时区间不得超过 31 天。
 * include_labels=1 附带名称快照；limit（≤5000）/ offset 显式分页，响应 has_more。
 */
adminRequestLogsRoutes.get('/summary', async (c) => {
	try {
		const repos = c.get('repositories');
		const result = await getRequestLogSummaryService(repos, {
			group_by: c.req.query('group_by') ?? undefined,
			provider_ids: c.req.query('provider_ids') ?? undefined,
			model_id: c.req.query('model_id') ?? undefined,
			model_id_prefix: c.req.query('model_id_prefix') ?? undefined,
			route_group: c.req.query('route_group') ?? undefined,
			status: c.req.query('status') ?? undefined,
			start: c.req.query('start') ?? undefined,
			end: c.req.query('end') ?? undefined,
			include_labels: c.req.query('include_labels') ?? undefined,
			limit: c.req.query('limit') ?? undefined,
			offset: c.req.query('offset') ?? undefined,
		});
		return c.json({
			success: true,
			data: result.groups,
			group_by: result.group_by,
			start: result.start,
			end: result.end,
			has_more: result.has_more,
		});
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to summarize request logs');
	}
});

/** 查询参数与 `listAdminGlobalRequestLogsService` 一致：page、page_size、id、api_key_id、user_email、model_id、model_ids、model_vendors、provider_id、provider_ids、provider_kinds、kinds、model_id_prefix、route_group、protocol、status、start_date、end_date。 */
adminRequestLogsRoutes.get('/', async (c) => {
	try {
		const repos = c.get('repositories');
		const result = await listAdminGlobalRequestLogsService(repos, {
			page: c.req.query('page') ?? undefined,
			page_size: c.req.query('page_size') ?? undefined,
			id: c.req.query('id') ?? undefined,
			api_key_id: c.req.query('api_key_id') ?? undefined,
			user_email: c.req.query('user_email') ?? undefined,
			model_id: c.req.query('model_id') ?? undefined,
			provider_id: c.req.query('provider_id') ?? undefined,
			service_name: c.req.query('service_name'),
			provider_ids: c.req.query('provider_ids') ?? undefined,
			provider_kinds: c.req.query('provider_kinds') ?? undefined,
			model_ids: c.req.query('model_ids') ?? undefined,
			model_vendors: c.req.query('model_vendors') ?? undefined,
			kinds: c.req.query('kinds') ?? undefined,
			model_id_prefix: c.req.query('model_id_prefix') ?? undefined,
			route_group: c.req.query('route_group') ?? undefined,
			protocol: c.req.query('protocol') ?? undefined,
			status: c.req.query('status') ?? undefined,
			start_date: c.req.query('start_date') ?? undefined,
			end_date: c.req.query('end_date') ?? undefined,
		});
		return c.json(normalizeApiTimeFields({ success: true, data: result.logs, total: result.total, page: result.page, page_size: result.page_size }));
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to get request logs');
	}
});
