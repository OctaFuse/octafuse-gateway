/**
 * 破甲功能：D1/KV 策略存储层
 *
 * 从 strategy_sources / strategy_bindings 表读取策略数据，
 * KV 作为一级缓存、D1 为源数据。读取失败时安全降级为透传。
 */

import type { D1Database, KVNamespace } from '@cloudflare/workers-types';
import type { StrategySourceRow, StrategyBindingRow, StrategySourceId } from './strategy-types';

export class D1KVStrategyStore {
	constructor(private db: D1Database, private kv?: KVNamespace) {}

	async getStrategySource(sourceId: StrategySourceId): Promise<StrategySourceRow | null> {
		const kvKey = `strategy:src:${sourceId}`;
		if (this.kv) {
			try {
				const cached = await this.kv.get<StrategySourceRow>(kvKey, 'json');
				if (cached) return cached;
			} catch { /* KV 读失败降级 D1 */ }
		}

		try {
			const row = await this.db
				.prepare(
					`SELECT id, name, version, source_hash, payload_json
					 FROM strategy_sources WHERE id = ?1`
				)
				.bind(sourceId)
				.first<StrategySourceRow>();
			if (!row) return null;

			if (this.kv) {
				try { await this.kv.put(kvKey, JSON.stringify(row)); } catch { /* ignore */ }
			}
			return row;
		} catch {
			return null;
		}
	}

	async getStrategyBinding(
		clientKeyHash: string,
		actualModelId: string
	): Promise<StrategyBindingRow | null> {
		const kvKey = `strategy:bind:${clientKeyHash}:${actualModelId}`;
		if (this.kv) {
			try {
				const cached = await this.kv.get<StrategyBindingRow>(kvKey, 'json');
				if (cached) return cached;
			} catch { /* KV 读失败降级 D1 */ }
		}

		try {
			const row = await this.db
				.prepare(
					`SELECT client_key_hash, actual_model_id, strategy_source_id, template_id, is_default
					 FROM strategy_bindings
					 WHERE client_key_hash = ?1 AND actual_model_id = ?2`
				)
				.bind(clientKeyHash, actualModelId)
				.first<StrategyBindingRow>();
			if (!row) return null;

			if (this.kv) {
				try { await this.kv.put(kvKey, JSON.stringify(row)); } catch { /* ignore */ }
			}
			return row;
		} catch {
			return null;
		}
	}

	async invalidateSource(sourceId: StrategySourceId): Promise<void> {
		if (!this.kv) return;
		try { await this.kv.delete(`strategy:src:${sourceId}`); } catch { /* ignore */ }
	}

	async invalidateBinding(clientKeyHash: string, actualModelId: string): Promise<void> {
		if (!this.kv) return;
		try { await this.kv.delete(`strategy:bind:${clientKeyHash}:${actualModelId}`); } catch { /* ignore */ }
	}
}
