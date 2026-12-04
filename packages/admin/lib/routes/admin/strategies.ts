/**
 * `/admin/strategies` — 破甲策略管理：策略源 CRUD + 策略绑定 CRUD + 导入/导出。
 *
 * 数据走 `repositories.strategy`（D1 / Postgres / MySQL 三驱动，见
 * `@octafuse/core` 的 `db/strategy.repository.ts`）。响应形状与其余管理路由一致：
 * `{ success, data?, message? }`。
 */
import { Hono } from 'hono';
import type { AdminEnv } from '@/lib/admin-env';
import type { StrategyImportPayload } from '@octafuse/core';
import { requireAdminPrincipal } from '@/lib/middleware/admin-auth';
import { handleAdminRouteError, jsonErr } from './error-response';

export const strategyRoutes = new Hono<AdminEnv>();

strategyRoutes.use('*', requireAdminPrincipal);

/** 请求体里的策略源字段（created_at / updated_at 由 DB 默认值生成）。 */
type SourceBody = {
	id?: string;
	name?: string;
	version?: string;
	sourceHash?: string;
	payloadJson?: string;
};

/** 请求体里的绑定字段。 */
type BindingBody = {
	clientKeyHash?: string;
	actualModelId?: string;
	strategySourceId?: string;
	templateId?: string | null;
	isDefault?: boolean;
};

// ---- 策略源 CRUD ----

strategyRoutes.get('/sources', async (c) => {
	try {
		const sources = await c.get('repositories').strategy.listSources();
		return c.json({ success: true, data: { sources } });
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to list strategy sources');
	}
});

strategyRoutes.post('/sources', async (c) => {
	let body: SourceBody;
	try {
		body = await c.req.json();
	} catch {
		return jsonErr(c, 400, 'Invalid JSON body');
	}
	if (!body.id || !body.name) {
		return jsonErr(c, 400, 'id and name are required');
	}
	try {
		await c.get('repositories').strategy.upsertSource({
			id: body.id,
			name: body.name,
			version: body.version ?? 'v1.0.0',
			sourceHash: body.sourceHash ?? 'manual',
			payloadJson: body.payloadJson ?? '{}',
		});
		return c.json({ success: true, data: { id: body.id } });
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to save strategy source');
	}
});

strategyRoutes.put('/sources/:id', async (c) => {
	const id = c.req.param('id');
	let body: SourceBody;
	try {
		body = await c.req.json();
	} catch {
		return jsonErr(c, 400, 'Invalid JSON body');
	}
	try {
		const updated = await c.get('repositories').strategy.updateSource(id, {
			...(body.name !== undefined ? { name: body.name } : {}),
			...(body.version !== undefined ? { version: body.version } : {}),
			...(body.sourceHash !== undefined ? { sourceHash: body.sourceHash } : {}),
			...(body.payloadJson !== undefined ? { payloadJson: body.payloadJson } : {}),
		});
		if (!updated) return jsonErr(c, 400, 'No fields to update');
		return c.json({ success: true });
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to update strategy source');
	}
});

strategyRoutes.delete('/sources/:id', async (c) => {
	const id = c.req.param('id');
	try {
		const repo = c.get('repositories').strategy;
		const refs = await repo.countBindingsForSource(id);
		if (refs > 0) {
			return jsonErr(c, 409, `Cannot delete: ${refs} bindings reference this source`);
		}
		await repo.deleteSource(id);
		return c.json({ success: true });
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to delete strategy source');
	}
});

// ---- 策略绑定 CRUD ----

strategyRoutes.get('/bindings', async (c) => {
	try {
		const bindings = await c.get('repositories').strategy.listBindings({
			clientKeyHash: c.req.query('keyHash') || undefined,
			actualModelId: c.req.query('modelId') || undefined,
		});
		return c.json({ success: true, data: { bindings } });
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to list strategy bindings');
	}
});

strategyRoutes.post('/bindings', async (c) => {
	let body: BindingBody;
	try {
		body = await c.req.json();
	} catch {
		return jsonErr(c, 400, 'Invalid JSON body');
	}
	if (!body.clientKeyHash || !body.actualModelId || !body.strategySourceId) {
		return jsonErr(c, 400, 'clientKeyHash, actualModelId and strategySourceId are required');
	}
	try {
		const repo = c.get('repositories').strategy;
		const source = await repo.getSource(body.strategySourceId);
		if (!source) {
			return jsonErr(c, 404, `Strategy source ${body.strategySourceId} not found`);
		}
		await repo.upsertBinding({
			clientKeyHash: body.clientKeyHash,
			actualModelId: body.actualModelId,
			strategySourceId: body.strategySourceId,
			templateId: body.templateId ?? null,
			isDefault: body.isDefault === true,
		});
		return c.json({ success: true });
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to save strategy binding');
	}
});

strategyRoutes.delete('/bindings', async (c) => {
	const keyHash = c.req.query('keyHash');
	const modelId = c.req.query('modelId');
	if (!keyHash || !modelId) {
		return jsonErr(c, 400, 'keyHash and modelId are required');
	}
	try {
		await c.get('repositories').strategy.deleteBinding(keyHash, modelId);
		return c.json({ success: true });
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to delete strategy binding');
	}
});

// ---- 导入 / 导出 ----

strategyRoutes.post('/import', async (c) => {
	let body: StrategyImportPayload;
	try {
		body = await c.req.json();
	} catch {
		return jsonErr(c, 400, 'Invalid JSON body');
	}
	try {
		const counts = await c.get('repositories').strategy.importPayload(body ?? {});
		return c.json({ success: true, data: counts });
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to import strategies');
	}
});

strategyRoutes.get('/export', async (c) => {
	try {
		const data = await c.get('repositories').strategy.exportPayload();
		return c.json({ success: true, data });
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to export strategies');
	}
});
