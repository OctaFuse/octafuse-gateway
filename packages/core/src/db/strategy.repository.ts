/**
 * 破甲功能：策略源 / 策略绑定仓储（SqlExec 跨驱动工厂）。
 *
 * 与 `mcp-servers.repository.ts` 同构：SQL 全部用 `?` 占位符，由驱动 impl 注入
 * `exec`（D1 原生 `?` 顺序绑定，Postgres 在驱动层转 `$n`，MySQL mysql2 原生 `?`）。
 *
 * 方言差异收敛在 `SqlDialect`：
 * - updated_at 表达式：sqlite `unixepoch()` / postgres `extract(epoch from now())::bigint` / mysql `UNIX_TIMESTAMP()`
 * - upsert：sqlite+postgres `ON CONFLICT ... excluded`，mysql `ON DUPLICATE KEY UPDATE ... VALUES(...)`
 *
 * `created_at` 一律走列默认值，不随插入语句更新。
 */
import type {
	StrategyBindingFilter,
	StrategyBindingRow,
	StrategyImportPayload,
	StrategySourceRow,
} from './strategy-types';

export type SqlExec = (query: string, params: unknown[]) => Promise<Array<Record<string, unknown>>>;

export type SqlDialect = 'sqlite' | 'postgres' | 'mysql';

const SOURCE_COLUMNS =
	'id, name, version, source_hash, payload_json, inject_mode, slim_enabled, slim_max_chars, created_at, updated_at';
const BINDING_COLUMNS =
	'client_key_hash, actual_model_id, strategy_source_id, template_id, is_default, mode, created_at, updated_at';

function nowExpr(dialect: SqlDialect): string {
	if (dialect === 'mysql') return 'UNIX_TIMESTAMP()';
	if (dialect === 'postgres') return '(extract(epoch from now())::bigint)';
	return 'unixepoch()';
}

/** D1/Postgres 的 upsert。 */
function conflictUpsert(
	table: 'strategy_sources' | 'strategy_bindings',
	uniqueCols: string[],
	updateCols: string[],
	now: string
): string {
	const set = updateCols.map((c) => `${c} = excluded.${c}`).join(', ');
	return `ON CONFLICT (${uniqueCols.join(', ')}) DO UPDATE SET ${set}, updated_at = ${now}`;
}

/** MySQL 的 upsert（主键冲突触发，`VALUES(col)` 取新值）。 */
function mysqlUpsert(updateCols: string[], now: string): string {
	const set = updateCols.map((c) => `${c} = VALUES(${c})`).join(', ');
	return `ON DUPLICATE KEY UPDATE ${set}, updated_at = ${now}`;
}

function mapSource(row: Record<string, unknown>): StrategySourceRow {
	const injectMode = row.inject_mode == null ? 'always' : String(row.inject_mode);
	return {
		id: String(row.id),
		name: String(row.name),
		version: String(row.version),
		sourceHash: String(row.source_hash),
		payloadJson: String(row.payload_json ?? '{}'),
		injectMode: injectMode === 'on_demand' ? 'on_demand' : 'always',
		slimEnabled: Number(row.slim_enabled ?? 0) === 1,
		slimMaxChars: Number(row.slim_max_chars ?? 8000),
		createdAt: Number(row.created_at ?? 0),
		updatedAt: Number(row.updated_at ?? 0),
	};
}

function mapBinding(row: Record<string, unknown>): StrategyBindingRow {
	const mode = row.mode == null ? 'replace' : String(row.mode);
	return {
		clientKeyHash: String(row.client_key_hash),
		actualModelId: String(row.actual_model_id),
		strategySourceId: String(row.strategy_source_id),
		templateId: row.template_id == null ? null : String(row.template_id),
		isDefault: Number(row.is_default ?? 0) === 1,
		mode: mode === 'prepend' ? 'prepend' : 'replace',
		createdAt: Number(row.created_at ?? 0),
		updatedAt: Number(row.updated_at ?? 0),
	};
}

function createStrategySqlRepository(exec: SqlExec, dialect: SqlDialect) {
	const now = nowExpr(dialect);

	return {
		// ---- 策略源 ----
		async listSources(): Promise<StrategySourceRow[]> {
			const rows = await exec(`SELECT ${SOURCE_COLUMNS} FROM strategy_sources ORDER BY id`, []);
			return rows.map(mapSource);
		},

		async getSource(id: string): Promise<StrategySourceRow | null> {
			const rows = await exec(`SELECT ${SOURCE_COLUMNS} FROM strategy_sources WHERE id = ?`, [id]);
			return rows[0] ? mapSource(rows[0]) : null;
		},

		/** upsert：id 冲突时更新非主键列与 updated_at。 */
		async upsertSource(input: {
			id: string;
			name: string;
			version: string;
			sourceHash: string;
			payloadJson: string;
			injectMode?: 'always' | 'on_demand';
			slimEnabled?: boolean;
			slimMaxChars?: number;
		}): Promise<void> {
			const cols = ['name', 'version', 'source_hash', 'payload_json', 'inject_mode', 'slim_enabled', 'slim_max_chars'];
			const clause =
				dialect === 'mysql'
					? mysqlUpsert(cols, now)
					: conflictUpsert('strategy_sources', ['id'], cols, now);
			const slimEnabledValue = dialect === 'mysql' || dialect === 'sqlite' ? (input.slimEnabled === true ? 1 : 0) : input.slimEnabled === true;
			await exec(
				`INSERT INTO strategy_sources (id, name, version, source_hash, payload_json, inject_mode, slim_enabled, slim_max_chars, updated_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ${now})
				 ${clause}`,
				[
					input.id,
					input.name,
					input.version,
					input.sourceHash,
					input.payloadJson,
					input.injectMode === 'on_demand' ? 'on_demand' : 'always',
					slimEnabledValue,
					input.slimMaxChars ?? 8000,
				]
			);
		},

		/** 批量更新（空 patch 返回 0）。返回是否更新了任意行。 */
		async updateSource(
			id: string,
			patch: Partial<Pick<StrategySourceRow, 'name' | 'version' | 'sourceHash' | 'payloadJson' | 'injectMode' | 'slimEnabled' | 'slimMaxChars'>>
		): Promise<boolean> {
			const sets: string[] = [];
			const params: unknown[] = [];
			if (patch.name !== undefined) {
				sets.push('name = ?');
				params.push(patch.name);
			}
			if (patch.version !== undefined) {
				sets.push('version = ?');
				params.push(patch.version);
			}
			if (patch.sourceHash !== undefined) {
				sets.push('source_hash = ?');
				params.push(patch.sourceHash);
			}
			if (patch.payloadJson !== undefined) {
				sets.push('payload_json = ?');
				params.push(patch.payloadJson);
			}
			if (patch.injectMode !== undefined) {
				sets.push('inject_mode = ?');
				params.push(patch.injectMode === 'on_demand' ? 'on_demand' : 'always');
			}
			if (patch.slimEnabled !== undefined) {
				sets.push('slim_enabled = ?');
				params.push(dialect === 'postgres' ? patch.slimEnabled : patch.slimEnabled ? 1 : 0);
			}
			if (patch.slimMaxChars !== undefined) {
				sets.push('slim_max_chars = ?');
				params.push(patch.slimMaxChars);
			}
			if (sets.length === 0) return false;
			sets.push(`updated_at = ${now}`);
			params.push(id);
			await exec(`UPDATE strategy_sources SET ${sets.join(', ')} WHERE id = ?`, params);
			return true;
		},

		async countBindingsForSource(id: string): Promise<number> {
			const rows = await exec('SELECT COUNT(*) AS cnt FROM strategy_bindings WHERE strategy_source_id = ?', [id]);
			return Number(rows[0]?.cnt ?? 0);
		},

		async deleteSource(id: string): Promise<void> {
			await exec('DELETE FROM strategy_sources WHERE id = ?', [id]);
		},

		// ---- 策略绑定 ----
		async listBindings(filter: StrategyBindingFilter = {}): Promise<StrategyBindingRow[]> {
			let sql = `SELECT ${BINDING_COLUMNS} FROM strategy_bindings`;
			const where: string[] = [];
			const params: unknown[] = [];
			if (filter.clientKeyHash) {
				where.push('client_key_hash = ?');
				params.push(filter.clientKeyHash);
			}
			if (filter.actualModelId) {
				where.push('actual_model_id = ?');
				params.push(filter.actualModelId);
			}
			if (where.length > 0) sql += ` WHERE ${where.join(' AND ')}`;
			sql += ' ORDER BY client_key_hash, actual_model_id';
			const rows = await exec(sql, params);
			return rows.map(mapBinding);
		},

		async getBinding(clientKeyHash: string, actualModelId: string): Promise<StrategyBindingRow | null> {
			const rows = await exec(
				`SELECT ${BINDING_COLUMNS} FROM strategy_bindings WHERE client_key_hash = ? AND actual_model_id = ?`,
				[clientKeyHash, actualModelId]
			);
			return rows[0] ? mapBinding(rows[0]) : null;
		},

		async upsertBinding(input: {
			clientKeyHash: string;
			actualModelId: string;
			strategySourceId: string;
			templateId: string | null;
			isDefault: boolean;
			mode?: 'replace' | 'prepend';
		}): Promise<void> {
			const cols = ['strategy_source_id', 'template_id', 'is_default', 'mode'];
			const clause =
				dialect === 'mysql'
					? mysqlUpsert(cols, now)
					: conflictUpsert('strategy_bindings', ['client_key_hash', 'actual_model_id'], cols, now);
			await exec(
				`INSERT INTO strategy_bindings (client_key_hash, actual_model_id, strategy_source_id, template_id, is_default, mode, updated_at)
				 VALUES (?, ?, ?, ?, ?, ?, ${now})
				 ${clause}`,
				[
					input.clientKeyHash,
					input.actualModelId,
					input.strategySourceId,
					input.templateId,
					input.isDefault ? 1 : 0,
					input.mode === 'prepend' ? 'prepend' : 'replace',
				]
			);
		},

		async deleteBinding(clientKeyHash: string, actualModelId: string): Promise<void> {
			await exec(
				'DELETE FROM strategy_bindings WHERE client_key_hash = ? AND actual_model_id = ?',
				[clientKeyHash, actualModelId]
			);
		},

		// ---- 导入 / 导出 ----
		async importPayload(payload: StrategyImportPayload): Promise<{
			importedSources: number;
			importedBindings: number;
		}> {
			let importedSources = 0;
			for (const source of payload.sources ?? []) {
				await this.upsertSource({
					id: source.id,
					name: source.name,
					version: source.version,
					sourceHash: source.sourceHash,
					payloadJson: source.payloadJson,
					...(source.injectMode !== undefined ? { injectMode: source.injectMode } : {}),
					...(source.slimEnabled !== undefined ? { slimEnabled: source.slimEnabled } : {}),
					...(source.slimMaxChars !== undefined ? { slimMaxChars: source.slimMaxChars } : {}),
				});
				importedSources += 1;
			}
			let importedBindings = 0;
			for (const binding of payload.bindings ?? []) {
				await this.upsertBinding(binding);
				importedBindings += 1;
			}
			return { importedSources, importedBindings };
		},

		async exportPayload(): Promise<{
			exportedAt: string;
			sources: StrategySourceRow[];
			bindings: StrategyBindingRow[];
		}> {
			return {
				exportedAt: new Date().toISOString(),
				sources: await this.listSources(),
				bindings: await this.listBindings(),
			};
		},
	};
}

export type StrategyRepository = ReturnType<typeof createStrategySqlRepository>;
export { createStrategySqlRepository };
