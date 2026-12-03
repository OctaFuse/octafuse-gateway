import { Hono } from 'hono';
import type { Env } from '../../env';
import { requireAdminAuth } from '../../middleware/admin-auth';
import { generateId } from '../../utils/id';

/**
 * 破甲策略管理路由：策略源 CRUD + 绑定 CRUD + 导入/导出。
 */
export const strategyRoutes = new Hono<Env>();

strategyRoutes.use('*', requireAdminAuth);

// ---- 策略源 CRUD ----

strategyRoutes.get('/sources', async (c) => {
	const db = c.env.DB;
	const rows = await db
		.prepare('SELECT id, name, version, source_hash, payload_json, created_at, updated_at FROM strategy_sources ORDER BY id')
		.all();
	return c.json({ sources: rows.results ?? [] });
});

strategyRoutes.post('/sources', async (c) => {
	const body = await c.req.json<{
		id: string;
		name: string;
		version?: string;
		sourceHash?: string;
		payloadJson?: string;
	}>();
	if (!body.id || !body.name) {
		return c.json({ error: 'id and name are required' }, 400);
	}
	const db = c.env.DB;
	await db
		.prepare(
			`INSERT INTO strategy_sources (id, name, version, source_hash, payload_json)
			 VALUES (?1, ?2, ?3, ?4, ?5)
			 ON CONFLICT(id) DO UPDATE SET name = excluded.name, version = excluded.version,
			 source_hash = excluded.source_hash, payload_json = excluded.payload_json, updated_at = unixepoch()`
		)
		.bind(
			body.id,
			body.name,
			body.version ?? 'v1.0.0',
			body.sourceHash ?? 'manual',
			body.payloadJson ?? '{}'
		)
		.run();
	return c.json({ ok: true, id: body.id });
});

strategyRoutes.put('/sources/:id', async (c) => {
	const id = c.req.param('id');
	const body = await c.req.json<{
		name?: string;
		version?: string;
		sourceHash?: string;
		payloadJson?: string;
	}>();
	const db = c.env.DB;
	const sets: string[] = [];
	const params: unknown[] = []
	if (body.name) { sets.push('name = ?'); params.push(body.name); }
	if (body.version) { sets.push('version = ?'); params.push(body.version); }
	if (body.sourceHash) { sets.push('source_hash = ?'); params.push(body.sourceHash); }
	if (body.payloadJson) { sets.push('payload_json = ?'); params.push(body.payloadJson); }
	if (sets.length === 0) return c.json({ error: 'No fields to update' }, 400);
	sets.push('updated_at = unixepoch()');
	params.push(id);
	await db.prepare(`UPDATE strategy_sources SET ${sets.join(', ')} WHERE id = ?`).bind(...params).run();
	return c.json({ ok: true });
});

strategyRoutes.delete('/sources/:id', async (c) => {
	const id = c.req.param('id');
	const db = c.env.DB;
	// 检查是否有绑定引用
	const bindings = await db.prepare('SELECT COUNT(*) as cnt FROM strategy_bindings WHERE strategy_source_id = ?').bind(id).first<{ cnt: number }>();
	if (bindings && bindings.cnt > 0) {
		return c.json({ error: `Cannot delete: ${bindings.cnt} bindings reference this source` }, 409);
	}
	await db.prepare('DELETE FROM strategy_sources WHERE id = ?').bind(id).run();
	return c.json({ ok: true });
});

// ---- 策略绑定 CRUD ----

strategyRoutes.get('/bindings', async (c) => {
	const db = c.env.DB;
	const keyHash = c.req.query('keyHash');
	const modelId = c.req.query('modelId');
	let sql = `SELECT b.client_key_hash, b.actual_model_id, b.strategy_source_id, b.template_id, b.is_default, s.name as source_name
			   FROM strategy_bindings b LEFT JOIN strategy_sources s ON b.strategy_source_id = s.id`;
	const conditions: string[] = [];
	const params: unknown[] = [];
	if (keyHash) { conditions.push('b.client_key_hash = ?'); params.push(keyHash); }
	if (modelId) { conditions.push('b.actual_model_id = ?'); params.push(modelId); }
	if (conditions.length > 0) {
		sql += ' WHERE ' + conditions.join(' AND ');
	}
	sql += ' ORDER BY b.client_key_hash, b.actual_model_id';
	const stmt = db.prepare(sql);
	const bound = params.length > 0 ? stmt.bind(...params) : stmt;
	const rows = await bound.all();
	return c.json({ bindings: rows.results ?? [] });
});

strategyRoutes.post('/bindings', async (c) => {
	const body = await c.req.json<{
		clientKeyHash: string;
		actualModelId: string;
		strategySourceId: string;
		templateId?: string | null;
		isDefault?: boolean;
	}>();
	if (!body.clientKeyHash || !body.actualModelId || !body.strategySourceId) {
		return c.json({ error: 'clientKeyHash, actualModelId, and strategySourceId are required' }, 400);
	}
	const db = c.env.DB;
	// 验证策略源存在
	const source = await db.prepare('SELECT id FROM strategy_sources WHERE id = ?').bind(body.strategySourceId).first();
	if (!source) {
		return c.json({ error: `Strategy source ${body.strategySourceId} not found` }, 404);
	}
	await db
		.prepare(
			`INSERT INTO strategy_bindings (client_key_hash, actual_model_id, strategy_source_id, template_id, is_default)
			 VALUES (?1, ?2, ?3, ?4, ?5)
			 ON CONFLICT(client_key_hash, actual_model_id) DO UPDATE SET
			 strategy_source_id = excluded.strategy_source_id,
			 template_id = excluded.template_id,
			 is_default = excluded.is_default, updated_at = unixepoch()`
		)
		.bind(
			body.clientKeyHash,
			body.actualModelId,
			body.strategySourceId,
			body.templateId ?? null,
			body.isDefault ? 1 : 0
		)
		.run();
	return c.json({ ok: true });
});

strategyRoutes.delete('/bindings', async (c) => {
	const keyHash = c.req.query('keyHash');
	const modelId = c.req.query('modelId');
	if (!keyHash || !modelId) {
		return c.json({ error: 'keyHash and modelId are required' }, 400);
	}
	const db = c.env.DB;
	await db
		.prepare('DELETE FROM strategy_bindings WHERE client_key_hash = ?1 AND actual_model_id = ?2')
		.bind(keyHash, modelId)
		.run();
	return c.json({ ok: true });
});

// ---- 导入/导出 ----

strategyRoutes.post('/import', async (c) => {
	const body = await c.req.json<{
		sources?: Array<{ id: string; name: string; version?: string; sourceHash?: string; payloadJson?: string }>;
		bindings?: Array<{ clientKeyHash: string; actualModelId: string; strategySourceId: string; templateId?: string | null; isDefault?: boolean }>;
	}>();
	const db = c.env.DB;
	let importedSources = 0;
	let importedBindings = 0;
	for (const src of body.sources ?? []) {
		await db
			.prepare(
				`INSERT INTO strategy_sources (id, name, version, source_hash, payload_json)
				 VALUES (?1, ?2, ?3, ?4, ?5)
				 ON CONFLICT(id) DO UPDATE SET name = excluded.name, version = excluded.version,
				 source_hash = excluded.source_hash, payload_json = excluded.payload_json, updated_at = unixepoch()`
			)
			.bind(src.id, src.name, src.version ?? 'v1.0.0', src.sourceHash ?? 'import', src.payloadJson ?? '{}')
			.run();
		importedSources++;
	}
	for (const b of body.bindings ?? []) {
		await db
			.prepare(
				`INSERT INTO strategy_bindings (client_key_hash, actual_model_id, strategy_source_id, template_id, is_default)
				 VALUES (?1, ?2, ?3, ?4, ?5)
				 ON CONFLICT(client_key_hash, actual_model_id) DO UPDATE SET
				 strategy_source_id = excluded.strategy_source_id,
				 template_id = excluded.template_id,
				 is_default = excluded.is_default, updated_at = unixepoch()`
			)
			.bind(b.clientKeyHash, b.actualModelId, b.strategySourceId, b.templateId ?? null, b.isDefault ? 1 : 0)
			.run();
		importedBindings++;
	}
	return c.json({ ok: true, importedSources, importedBindings });
});

strategyRoutes.get('/export', async (c) => {
	const db = c.env.DB;
	const sources = await db.prepare('SELECT * FROM strategy_sources ORDER BY id').all();
	const bindings = await db.prepare('SELECT * FROM strategy_bindings ORDER BY client_key_hash, actual_model_id').all();
	return c.json({
		exportedAt: new Date().toISOString(),
		sources: sources.results ?? [],
		bindings: bindings.results ?? [],
	});
});
