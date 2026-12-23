import assert from 'node:assert/strict';
import type { RowDataPacket } from 'mysql2/promise';
import { initMySqlDrizzle } from '../../packages/core/src/storage/drizzle/client-mysql';

assert.ok(process.env.DATABASE_URL, 'DATABASE_URL is required');
// Keep SET SESSION and the application's pool.query() on the same connection.
const { pool } = await initMySqlDrizzle(process.env.DATABASE_URL, { connectionLimit: 1 });
try {
	const label = "O'Brien\\Lab";
	for (const mode of ['NO_BACKSLASH_ESCAPES', '']) {
		await pool.query('SET SESSION sql_mode = ?', [mode]);
		const [[row]] = await pool.query<RowDataPacket[]>('SELECT ? AS label', [label]);
		assert.equal(row.label, label, `Text parameter changed with sql_mode=${mode}`);
	}
	console.log('[mysql] Text parameters preserved with and without backslash escapes');
} finally {
	await pool.end();
}
