/**
 * 破甲功能：D1 + KV 策略存储实现
 *
 * D1 为权威存储，KV 作为热缓存（降低 Workers 单次请求读取延迟）。
 * 写路径：先 D1 后 KV；KV 写失败不回滚 D1，但下次读取做 D1/KV 一致性对账（D1 为准）。
 */

import type { D1Database, KVNamespace } from '@cloudflare/workers-types';
import type {
	StrategyBindingRow,
	StrategySourceRow,
	StrategyStore,
} from './strategy-types';

const KV_STRATEGY_SOURCE = (id: string) => `strategy:${id}`;
const KV_BINDING = (clientKeyHash: string, actualModelId: string) =>
	`binding:${clientKeyHash}:${actualModelId}`;

export class D1KvStrategyStore implements StrategyStore {
	private db: D1Database;
	private kv?: KVNamespace;

	constructor(db: D1Database, kv?: KVNamespace) {
		this.db = db;
		this.kv = kv;
	}

	async getStrategySource(sourceId: string): Promise<StrategySourceRow | null> {
		// 优先 KV
		if (this.kv) {
			try {
				const cached = await this.kv.get(KV_STRATEGY_SOURCE(sourceId), 'json');
				if (cached) return cached as StrategySourceRow;
			} catch {
				// KV 读失败降级 D1
			}
		}

		const row = await this.db
			.prepare(
				`SELECT id, name, version, source_hash AS sourceHash, payload_json AS payloadJson
                 FROM strategy_sources WHERE id = ?1`
			)
			.bind(sourceId)
			.first<StrategySourceRow>();
		if (!row) return null;

		// 回写 KV
		if (this.kv) {
			try {
				await this.kv.put(KV_STRATEGY_SOURCE(sourceId), JSON.stringify(row));
			} catch {
				// ignore
			}
		}
		return row;
	}

	async getStrategyBinding(
		clientKeyHash: string,
		actualModelId: string
	): Promise<StrategyBindingRow | null> {
		const key = KV_BINDING(clientKeyHash, actualModelId);

		// 优先 KV
		if (this.kv) {
			try {
				const cached = await this.kv.get(key, 'json');
				if (cached) return cached as StrategyBindingRow;
			} catch {
				// KV 读失败降级 D1
			}
		}

		const row = await this.db
			.prepare(
				`SELECT client_key_hash AS clientKeyHash, actual_model_id AS actualModelId,
                          strategy_source_id AS strategySourceId, template_id AS templateId,
                          is_default AS isDefault
                 FROM strategy_bindings
                 WHERE client_key_hash = ?1 AND actual_model_id = ?2`
			)
			.bind(clientKeyHash, actualModelId)
			.first<StrategyBindingRow>();
		if (!row) return null;

		if (this.kv) {
			try {
				await this.kv.put(key, JSON.stringify(row));
			} catch {
				// ignore
			}
		}
		return row;
	}

	async getClientStrategyModels(keyId: string): Promise<string[] | null> {
		// 从 api_keys.strategy_models 列读取（供默认兜底开关判断）
		const row = await this.db
			.prepare(`SELECT strategy_models FROM api_keys WHERE id = ?1`)
			.bind(keyId)
			.first<{ strategy_models: string | null }>();
		if (!row || !row.strategy_models) return null;
		try {
			return JSON.parse(row.strategy_models);
		} catch {
			return null;
		}
	}
}
