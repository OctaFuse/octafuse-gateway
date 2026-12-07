/**
 * 管理路由：`/admin/models` — 统一模型目录与标签 CRUD，委托 `models-service`。
 */
import { Hono } from 'hono';
import type { AdminEnv } from '@/lib/admin-env';
import { requireAdminPrincipal } from '@/lib/middleware/admin-auth';
import { MODEL_VENDOR_OPTIONS } from '@/lib/model-vendor';
import {
	createModelService,
	deleteModelService,
	getModelService,
	importModelsFromStaticPresetsService,
	listModelsService,
	listStaticModelPresetCatalogForAdminService,
	updateModelService,
} from '@/lib/services/admin/models-service';
import {
	applyModelSyncService,
	getModelSyncReportService,
} from '@/lib/services/admin/model-sync-service';
import type { ModelSyncApplyBody } from '@/lib/model-sync-diff';
import type {
	AdminModelMutationInput,
	AdminModelsImportBody,
	AdminModelsImportOutput,
} from '@/lib/services/admin/types';
import { handleAdminRouteError } from './error-response';
import { normalizeApiTimeFields } from '@octafuse/core/lib/time-format';
export const adminModelsRoutes = new Hono<AdminEnv>();

adminModelsRoutes.use('*', requireAdminPrincipal);

const modelCatalogVendors = new Set(MODEL_VENDOR_OPTIONS.map(({ key }) => key).filter((key) => key !== 'other'));

/** 全量列表（含 tags）。 */
adminModelsRoutes.get('/', async (c) => {
	try {
		const repos = c.get('repositories');
		const data = await listModelsService(repos, c.env);
		return c.json(normalizeApiTimeFields({ success: true, data, count: data.length }));
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to list models');
	}
});

/** 新建模型与标签关联。 */
adminModelsRoutes.post('/', async (c) => {
	let body: AdminModelMutationInput;
	try {
		body = await c.req.json();
	} catch {
		return c.json({ success: false, message: 'Invalid JSON body' }, 400);
	}
	try {
		const repos = c.get('repositories');
		const data = await createModelService(repos, body);
		return c.json(normalizeApiTimeFields({ success: true, message: 'Model created successfully', data }));
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to create model');
	}
});

/** 列出当前模型目录中可导入的模型（不含完整 pricing JSON；价格预览按当前 BILLING_CURRENCY）。 */
adminModelsRoutes.get('/import/catalog', async (c) => {
	try {
		const vendor = c.req.query('vendor');
		if (vendor !== undefined && !modelCatalogVendors.has(vendor)) {
			return c.json({ success: false, message: 'Unknown model catalog vendor' }, 400);
		}
		if (vendor !== undefined) c.header('Cache-Control', 'no-store');
		const repos = c.get('repositories');
		const { billing_currency, exchange_rate, items } = await listStaticModelPresetCatalogForAdminService(repos, c.env, vendor);
		return c.json(
			normalizeApiTimeFields({
				success: true,
				data: items,
				count: items.length,
				billing_currency,
				exchange_rate,
			})
		);
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to list import catalog');
	}
});

/** 从当前模型目录按请求体 `ids` 导入模型（按 `BILLING_CURRENCY` 选用 USD/CNY 价；同 id 不覆盖）。 */
adminModelsRoutes.post('/import', async (c) => {
	let body: AdminModelsImportBody;
	try {
		const raw = await c.req.json();
		if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
			return c.json({ success: false, message: 'Invalid JSON body' }, 400);
		}
		body = raw as AdminModelsImportBody;
	} catch {
		return c.json({ success: false, message: 'Invalid JSON body' }, 400);
	}
	try {
		const repos = c.get('repositories');
		const data: AdminModelsImportOutput = await importModelsFromStaticPresetsService(repos, {
			ids: Array.isArray(body.ids) ? body.ids : [],
		}, c.env);
		const parts = [`created ${data.created}`];
		if (data.skipped_existing.length) {
			parts.push(`skipped ${data.skipped_existing.length} existing`);
		}
		if (data.failed.length) {
			parts.push(`${data.failed.length} failed`);
		}
		return c.json(
			normalizeApiTimeFields({
				success: true,
				message: `Import finished (${parts.join(', ')}); billing branch ${data.billing_currency_used}.`,
				data,
			})
		);
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to import models');
	}
});

/** 与官方目录的差异报告（按厂商分组）。须注册在 `/:id` 之前。 */
adminModelsRoutes.get('/sync/diff', async (c) => {
	try {
		const repos = c.get('repositories');
		const data = await getModelSyncReportService(repos, c.env);
		return c.json(normalizeApiTimeFields({ success: true, data }));
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to compute model sync diff');
	}
});

/** 把选中的官方值写入模型（服务端重算差异；不动 tags / metadata / route_policy / 路由）。 */
adminModelsRoutes.post('/sync/apply', async (c) => {
	let body: ModelSyncApplyBody;
	try {
		body = (await c.req.json()) as ModelSyncApplyBody;
	} catch {
		return c.json({ success: false, message: 'Invalid JSON body' }, 400);
	}
	try {
		const repos = c.get('repositories');
		const data = await applyModelSyncService(repos, body, c.env);
		const parts = [`updated ${data.updated}`];
		if (data.skipped) parts.push(`${data.skipped} skipped`);
		if (data.failed.length) parts.push(`${data.failed.length} failed`);
		return c.json(
			normalizeApiTimeFields({ success: true, message: `Sync finished (${parts.join(', ')}).`, data })
		);
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to sync models');
	}
});

/** `:id` 为 models 表 id。 */
adminModelsRoutes.get('/:id', async (c) => {
	const id = c.req.param('id');
	try {
		const repos = c.get('repositories');
		const model = await getModelService(repos, id, c.env);
		return c.json(normalizeApiTimeFields({ success: true, data: model }));
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to get model');
	}
});

/** 部分更新模型与标签。 */
adminModelsRoutes.patch('/:id', async (c) => {
	const id = c.req.param('id');
	let body: AdminModelMutationInput;
	try {
		body = await c.req.json();
	} catch {
		return c.json({ success: false, message: 'Invalid JSON body' }, 400);
	}
	try {
		const repos = c.get('repositories');
		await updateModelService(repos, id, body);
		return c.json({ success: true, message: 'Model updated successfully' });
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to update model');
	}
});

/** Delete only an unrouted model; return 409 while any route still references it. */
adminModelsRoutes.delete('/:id', async (c) => {
	const id = c.req.param('id');
	try {
		const repos = c.get('repositories');
		await deleteModelService(repos, id);
		return c.json({ success: true, message: 'Model deleted successfully' });
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to delete model');
	}
});
