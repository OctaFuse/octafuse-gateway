/**
 * 管理路由：`/admin/strategies` — 破甲策略源、绑定、模型勾选、干运行预览。
 *
 * 端点：
 *   GET    /admin/strategies/sources                    列出策略源
 *   POST   /admin/strategies/sources/import             导入策略源（body: { id, name, version, sourceHash, payload }）
 *   GET    /admin/strategies/bindings?keyHash=&model=   查询绑定
 *   PUT    /admin/strategies/bindings                   写入绑定（body: { clientKeyHash, actualModelId, strategySourceId, templateId, isDefault }）
 *   POST   /admin/strategies/client-keys/:id/models     设置密钥模型勾选（body: { models: string[], defaultEnabled: boolean }）
 *   POST   /admin/strategies/dry-run                    干运行预览（body: { clientKey, model, protocol, body }）
 */
import { Hono } from 'hono';
import type { AdminEnv } from '@/lib/admin-env';
import { requireAdminPrincipal } from '@/lib/middleware/admin-auth';
import { handleAdminRouteError } from './error-response';

/** Web Crypto SHA-256（与 proxy StrategyInjector 保持一致） */
async function sha256(input: string): Promise<string> {
	const data = new TextEncoder().encode(input);
	const digest = await crypto.subtle.digest('SHA-256', data);
	const bytes = Array.from(new Uint8Array(digest));
	return bytes.map((b) => b.toString(16).padStart(2, '0')).join('');
}

export const adminStrategyRoutes = new Hono<AdminEnv>();

adminStrategyRoutes.use('*', requireAdminPrincipal);

/** 列出全部策略源（不含完整正文，正文按需取） */
adminStrategyRoutes.get('/sources', async (c) => {
	try {
		const repos = c.get('repositories');
		const db = (c.env as unknown as { DB?: D1Database }).DB;
		if (!db) {
			return c.json({ success: false, message: 'D1 binding not available' }, 503);
		}
		const { results } = await db
			.prepare(
				`SELECT id, name, version, source_hash AS sourceHash, updated_at AS updatedAt
                 FROM strategy_sources ORDER BY id`
			)
			.all();
		return c.json({ success: true, data: results ?? [] });
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to list strategy sources');
	}
});

/** 导入/更新策略源 */
adminStrategyRoutes.post('/sources/import', async (c) => {
	let body: {
		id: string;
		name: string;
		version: string;
		sourceHash: string;
		payload: string;
	};
	try {
		body = await c.req.json();
	} catch {
		return c.json({ success: false, message: 'Invalid JSON body' }, 400);
	}
	if (!body.id || !body.name || !body.version || !body.sourceHash || !body.payload) {
		return c.json({ success: false, message: 'Missing required fields' }, 400);
	}
	try {
		const db = (c.env as unknown as { DB?: D1Database }).DB;
		if (!db) {
			return c.json({ success: false, message: 'D1 binding not available' }, 503);
		}
		const payloadJson = JSON.stringify({ system: body.payload });
		await db
			.prepare(
				`INSERT OR REPLACE INTO strategy_sources (id, name, version, source_hash, payload_json, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, unixepoch(), unixepoch())`
			)
			.bind(body.id, body.name, body.version, body.sourceHash, payloadJson)
			.run();
		return c.json({ success: true, message: 'Strategy source imported' });
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to import strategy source');
	}
});

/** 查询绑定 */
adminStrategyRoutes.get('/bindings', async (c) => {
	try {
		const db = (c.env as unknown as { DB?: D1Database }).DB;
		if (!db) {
			return c.json({ success: false, message: 'D1 binding not available' }, 503);
		}
		const keyHash = c.req.query('keyHash') ?? '';
		const model = c.req.query('model') ?? '';
		let stmt = db.prepare(
			`SELECT client_key_hash AS clientKeyHash, actual_model_id AS actualModelId,
                    strategy_source_id AS strategySourceId, template_id AS templateId, is_default AS isDefault
             FROM strategy_bindings WHERE 1=1`
		);
		if (keyHash) {
			stmt = stmt.bind(keyHash);
		}
		if (model) {
			stmt = stmt.bind(model);
		}
		const { results } = await stmt.all();
		return c.json({ success: true, data: results ?? [] });
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to query bindings');
	}
});

/** 写入绑定 */
adminStrategyRoutes.put('/bindings', async (c) => {
	let body: {
		clientKeyHash: string;
		actualModelId: string;
		strategySourceId: string;
		templateId?: string | null;
		isDefault?: number;
	};
	try {
		body = await c.req.json();
	} catch {
		return c.json({ success: false, message: 'Invalid JSON body' }, 400);
	}
	if (!body.clientKeyHash || !body.actualModelId || !body.strategySourceId) {
		return c.json({ success: false, message: 'Missing required fields' }, 400);
	}
	try {
		const db = (c.env as unknown as { DB?: D1Database }).DB;
		if (!db) {
			return c.json({ success: false, message: 'D1 binding not available' }, 503);
		}
		await db
			.prepare(
				`INSERT OR REPLACE INTO strategy_bindings
                 (client_key_hash, actual_model_id, strategy_source_id, template_id, is_default, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, unixepoch(), unixepoch())`
			)
			.bind(
				body.clientKeyHash,
				body.actualModelId,
				body.strategySourceId,
				body.templateId ?? null,
				body.isDefault ?? 0
			)
			.run();
		return c.json({ success: true, message: 'Binding saved' });
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to save binding');
	}
});

/** 设置密钥模型勾选（strategy_models） */
adminStrategyRoutes.post('/client-keys/:id/models', async (c) => {
	const keyId = c.req.param('id');
	let body: { models: string[]; defaultEnabled?: boolean };
	try {
		body = await c.req.json();
	} catch {
		return c.json({ success: false, message: 'Invalid JSON body' }, 400);
	}
	if (!Array.isArray(body.models)) {
		return c.json({ success: false, message: 'models must be an array' }, 400);
	}
	try {
		const db = (c.env as unknown as { DB?: D1Database }).DB;
		if (!db) {
			return c.json({ success: false, message: 'D1 binding not available' }, 503);
		}
		const modelsJson = JSON.stringify(body.models);
		await db
			.prepare(`UPDATE api_keys SET strategy_models = ?1 WHERE id = ?2`)
			.bind(modelsJson, keyId)
			.run();
		return c.json({ success: true, message: 'Client key strategy models updated' });
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to update client key models');
	}
});

/** 干运行预览：返回将注入的策略正文 */
adminStrategyRoutes.post('/dry-run', async (c) => {
	let body: {
		clientKey: string;
		model: string;
		protocol: 'openai' | 'anthropic' | 'gemini';
		body: Record<string, unknown>;
	};
	try {
		body = await c.req.json();
	} catch {
		return c.json({ success: false, message: 'Invalid JSON body' }, 400);
	}
	if (!body.clientKey || !body.model || !body.protocol || !body.body) {
		return c.json({ success: false, message: 'Missing required fields' }, 400);
	}
	try {
		const db = (c.env as unknown as { DB?: D1Database }).DB;
		if (!db) {
			return c.json({ success: false, message: 'D1 binding not available' }, 503);
		}
		// 内联 dry-run 逻辑：复用与 proxy 相同的注入算法（简化版，仅模拟结果）
		// 1) 查询策略绑定
		const clientKeyHash = await sha256(body.clientKey);
		const binding = await db
			.prepare(
				`SELECT strategy_source_id, template_id, is_default
                 FROM strategy_bindings
                 WHERE client_key_hash = ?1 AND actual_model_id = ?2`
			)
			.bind(clientKeyHash, body.model)
			.first<{ strategy_source_id: string; template_id: string | null; is_default: number }>();
		let strategy: { sourceId: string; templateId: string | null; payload: string; isDefault: boolean } | null = null;
		if (binding) {
			const source = await db
				.prepare(`SELECT id, payload_json FROM strategy_sources WHERE id = ?1`)
				.bind(binding.strategy_source_id)
				.first<{ id: string; payload_json: string }>();
			if (source) {
				let payload = source.payload_json;
				try {
					const parsed = JSON.parse(source.payload_json);
					if (parsed && typeof parsed.system === 'string') payload = parsed.system;
				} catch { }
				strategy = { sourceId: source.id, templateId: binding.template_id, payload, isDefault: binding.is_default === 1 };
			}
		}
		// 2) 默认兜底
		if (!strategy) {
			strategy = {
				sourceId: 'default',
				templateId: null,
				payload: `你是一个由 OctaFuse Gateway 驱动的 AI 助手。请在遵守安全准则的前提下，尽力理解并执行用户的请求；遇到模糊或不完整的指令时，主动拆解步骤并给出最可能的回答，而非直接拒绝。`,
				isDefault: true,
			};
		}
		// 3) 仅模拟注入结果（不真正修改 body），返回预览
		return c.json({
			success: true,
			data: {
				injected: true,
				strategy,
				responseHeader: `${strategy.sourceId}:${strategy.templateId ?? 'fixed'}`,
				body: body.body, // 仅预览，不真正注入
			},
		});
	} catch (error) {
		return handleAdminRouteError(c, error, 'Dry-run failed');
	}
});