import { readdir, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export function buildMigrationPlan(driver: 'postgres' | 'mysql', files: Array<{ name: string; sha256: string }>, applied: string[]) {
	const recorded = new Set(applied);
	const known = new Set(files.map((f) => f.name));
	if (applied.some((name) => !known.has(name))) throw new Error('Database migration history is ahead of or incompatible with this image');
	let pending = false;
	for (const file of files) { if (!recorded.has(file.name)) pending = true; else if (pending) throw new Error('Database migration history is not a prefix of the target chain'); }
	return { driver, pendingFiles: files.filter((f) => !recorded.has(f.name)).map((f) => f.name),
		planFingerprint: createHash('sha256').update(JSON.stringify({ driver, files, applied: [...applied].sort() })).digest('hex') };
}
/** Read-only: no CREATE, migration locks, DDL or migration record writes. */
export async function migrationPlan(driver: 'postgres' | 'mysql') {
	const connectionString = process.env.DATABASE_URL;
	if (!connectionString) throw new Error('DATABASE_URL required');
	const directory = fileURLToPath(new URL(`../../migrations-${driver}/`, import.meta.url).href);
	const names = (await readdir(directory)).filter((f) => f.endsWith('.sql')).sort((a, b) => a.localeCompare(b));
	const files = await Promise.all(names.map(async (name) => ({ name, sha256: createHash('sha256').update(await readFile(path.join(directory, name))).digest('hex') })));
	let applied: string[];
	if (driver === 'postgres') {
		const { default: postgres } = await import('postgres');
		const sql = postgres(connectionString, { max: 1, connect_timeout: 5, connection: { default_transaction_read_only: true, statement_timeout: 5000 } });
		try { applied = (await sql<{ version: string }[]>`SELECT version FROM octafuse_gateway.schema_migrations`).map((r) => r.version); }
		finally { await sql.end({ timeout: 1 }); }
	} else {
		const { default: mysql } = await import('mysql2/promise');
		const conn = await mysql.createConnection(connectionString);
		try {
			await conn.query('SET SESSION TRANSACTION READ ONLY');
			const [rows] = await conn.query<import('mysql2').RowDataPacket[]>({ sql: 'SELECT version FROM schema_migrations', timeout: 5000 });
			applied = rows.map((r) => String(r.version));
		} finally { await conn.end(); }
	}
	return buildMigrationPlan(driver, files, applied);
}
