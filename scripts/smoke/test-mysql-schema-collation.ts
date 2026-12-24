/**
 * 迁移后的 MySQL 库中，全部表与文本列都应为 utf8mb4_bin。
 * 应在默认排序规则（非 utf8mb4_bin）的实例上运行，才能发现建表时漏写 COLLATE。
 */
import assert from 'node:assert/strict';
import mysql, { type RowDataPacket } from 'mysql2/promise';

assert.ok(process.env.DATABASE_URL, 'DATABASE_URL is required');
const db = await mysql.createConnection({ uri: process.env.DATABASE_URL });
try {
	const [rows] = await db.query<RowDataPacket[]>(`
		SELECT TABLE_NAME AS name, TABLE_COLLATION AS collation_name
		FROM information_schema.TABLES
		WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE'
		UNION ALL
		SELECT CONCAT(TABLE_NAME, '.', COLUMN_NAME), COLLATION_NAME
		FROM information_schema.COLUMNS
		WHERE TABLE_SCHEMA = DATABASE() AND COLLATION_NAME IS NOT NULL`);
	assert.ok(rows.length > 0, 'No tables found; apply MySQL migrations first');
	const wrong = rows.filter((row) => row.collation_name !== 'utf8mb4_bin').map((row) => `${row.name} (${row.collation_name})`);
	assert.deepEqual(wrong, [], 'Every MySQL table and text column must use utf8mb4_bin');
	console.log(`[mysql-collation] ${rows.length} tables and columns use utf8mb4_bin`);
} finally {
	await db.end();
}
