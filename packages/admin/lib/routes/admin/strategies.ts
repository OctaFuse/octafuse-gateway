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
import { seedPojiaPersonas } from '@/lib/services/admin/pojia-personas-seed';
import { handleAdminRouteError, jsonErr } from './error-response';

export const strategyRoutes = new Hono<AdminEnv>();

strategyRoutes.use('*', requireAdminPrincipal);

// 默认人格库自动 seed：strategy_sources 为空时写入 sub2api-armor-break 的 13 个人格。
// 每个请求最多尝试一次（模块级标记），失败不阻塞路由（下次请求再试）。
let personasSeeded = false;
strategyRoutes.use('*', async (c, next) => {
	if (!personasSeeded) {
		try {
			const seeded = await seedPojiaPersonas(c.get('repositories').strategy);
			if (seeded > 0) personasSeeded = true;
		} catch {
			// seed 失败（如表未迁移）不阻塞请求
		}
	}
	await next();
});

/** 请求体里的策略源字段（created_at / updated_at 由 DB 默认值生成）。 */
type SourceBody = {
	id?: string;
	name?: string;
	version?: string;
	sourceHash?: string;
	payloadJson?: string;
	/** always=每次注入；on_demand=仅敏感请求注入（降智缓解）。 */
	injectMode?: 'always' | 'on_demand';
	/** 启用超长正文压缩（降智缓解）。 */
	slimEnabled?: boolean;
	/** 瘦身后正文上限字符数。 */
	slimMaxChars?: number;
};

/** 请求体里的绑定字段。 */
type BindingBody = {
	clientKeyHash?: string;
	actualModelId?: string;
	strategySourceId?: string;
	templateId?: string | null;
	isDefault?: boolean;
	/** replace=整段替换上游 system（默认）；prepend=前置保留原 system。 */
	mode?: 'replace' | 'prepend';
};

/** 全局兜底绑定的哨兵键（对标 sub2api-armor-break 全局破甲开关）。 */
const GLOBAL_BINDING_KEY = '__global__';

// ---- 策略源 CRUD ----

strategyRoutes.get('/sources', async (c) => {
	try {
		const sources = await c.get('repositories').strategy.listSources();
		return c.json({ success: true, data: { sources } });
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to list strategy sources');
	}
});

/**
 * 恢复默认人格库：强制重建 sub2api-armor-break 的 13 个内置人格源
 * （upsert，不删除用户自建源；已存在的同 id 人格会被覆盖回默认正文）。
 */
strategyRoutes.post('/sources/restore-defaults', async (c) => {
	try {
		const seeded = await seedPojiaPersonas(c.get('repositories').strategy, { force: true });
		return c.json({ success: true, data: { seeded } });
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to restore default personas');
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
			...(body.injectMode !== undefined ? { injectMode: body.injectMode } : {}),
			...(body.slimEnabled !== undefined ? { slimEnabled: body.slimEnabled } : {}),
			...(body.slimMaxChars !== undefined ? { slimMaxChars: body.slimMaxChars } : {}),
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
			...(body.injectMode !== undefined ? { injectMode: body.injectMode } : {}),
			...(body.slimEnabled !== undefined ? { slimEnabled: body.slimEnabled } : {}),
			...(body.slimMaxChars !== undefined ? { slimMaxChars: body.slimMaxChars } : {}),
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
	const mode = body.mode === 'prepend' ? 'prepend' : 'replace';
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
			mode,
		});
		return c.json({ success: true });
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to save strategy binding');
	}
});

/**
 * 全局兜底绑定（对标 sub2api-armor-break 的全局破甲开关）：
 * client_key_hash='__global__'，对所有客户端密钥生效，任意模型 ID 命中
 * （key 级/模型级专用绑定优先于全局）。actualModelId 传 '__all__' 表示全模型。
 */
strategyRoutes.post('/bindings/global', async (c) => {
	let body: BindingBody;
	try {
		body = await c.req.json();
	} catch {
		return jsonErr(c, 400, 'Invalid JSON body');
	}
	if (!body.strategySourceId) {
		return jsonErr(c, 400, 'strategySourceId is required');
	}
	const mode = body.mode === 'prepend' ? 'prepend' : 'replace';
	try {
		const repo = c.get('repositories').strategy;
		const source = await repo.getSource(body.strategySourceId);
		if (!source) {
			return jsonErr(c, 404, `Strategy source ${body.strategySourceId} not found`);
		}
		await repo.upsertBinding({
			clientKeyHash: GLOBAL_BINDING_KEY,
			actualModelId: body.actualModelId?.trim() || '__all__',
			strategySourceId: body.strategySourceId,
			templateId: body.templateId ?? null,
			isDefault: true,
			mode,
		});
		return c.json({ success: true });
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to save global strategy binding');
	}
});

/** 删除全局兜底绑定（关闭全局破甲）。 */
strategyRoutes.delete('/bindings/global', async (c) => {
	try {
		const repo = c.get('repositories').strategy;
		const bindings = await repo.listBindings({ clientKeyHash: GLOBAL_BINDING_KEY });
		for (const b of bindings) {
			await repo.deleteBinding(GLOBAL_BINDING_KEY, b.actualModelId);
		}
		return c.json({ success: true });
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to delete global strategy binding');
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
