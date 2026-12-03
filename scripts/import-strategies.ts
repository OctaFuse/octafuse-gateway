/**
 * 破甲策略源导入脚本（本地 Node 运行，产物为 D1 SQL）
 *
 * 用法：
 *   npx tsx scripts/import-strategies.ts            # 打印 SQL 到 stdout
 *   npx tsx scripts/import-strategies.ts --write    # 写入 packages/core/migrations-d1/0042_pojia_seed.sql
 *
 * 从 packages/proxy/src/strategies/index.ts 读取六大策略源元数据，
 * 生成 INSERT OR REPLACE 语句写入 strategy_sources 表。
 * 完整策略正文（51 固定 / 80 叶子 / 16 工具箱）由 ZakoProxyCLI profiles/ 导入后覆盖 payload_json。
 */

import { STRATEGY_SOURCES } from '../packages/proxy/src/strategies/index';

function sqlEscape(s: string): string {
	return s.replace(/'/g, "''");
}

function generateSql(): string {
	const lines: string[] = [
		'-- 破甲策略源种子数据（由 scripts/import-strategies.ts 生成，勿手改）',
		'-- 完整策略正文请通过 Admin API 或 ZakoProxyCLI 迁移工具导入覆盖 payload_json',
		'',
	];
	for (const src of STRATEGY_SOURCES) {
		const payloadJson = JSON.stringify({ system: src.payload });
		lines.push(
			`INSERT OR REPLACE INTO strategy_sources (id, name, version, source_hash, payload_json, created_at, updated_at)` +
				` VALUES ('${sqlEscape(src.id)}', '${sqlEscape(src.name)}', '${sqlEscape(src.version)}',` +
				` '${sqlEscape(src.sourceHash)}', '${sqlEscape(payloadJson)}', unixepoch(), unixepoch());`
		);
	}
	lines.push('');
	return lines.join('\n');
}

const write = process.argv.includes('--write');
const sql = generateSql();

if (write) {
	const fs = await import('node:fs');
	const path = await import('node:path');
	const out = path.resolve('packages/core/migrations-d1/0042_pojia_seed.sql');
	fs.writeFileSync(out, sql, 'utf-8');
	console.error(`已写入 ${out}`);
} else {
	process.stdout.write(sql);
}
