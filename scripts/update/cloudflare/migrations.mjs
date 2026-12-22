import { mkdir, writeFile, readFile, readdir, rename } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { hash } from './protocol.mjs';

/** No network call until the outer executor has checked the current owner and full history. */
export async function applyMigrationFiles({
	plan,
	source,
	home,
	config,
	check,
	apply,
	history,
	verify,
	confirmed = async () => {},
}) {
	let applied = [...plan.history];
	for (const name of plan.pendingFiles) {
		const row = plan.files.find((f) => f.name === name);
		if (!row || !/^\d+_[\w.-]+\.sql$/.test(name) || path.basename(name) !== name)
			throw Error('Invalid fixed migration filename');
		await check({ name, applied });
		const content = await readFile(path.join(source, name));
		if (hash(content) !== row.sha256) throw Error('Migration contents changed');
		const dir = path.join(home, `one-migration-${randomUUID()}`);
		await mkdir(dir, { mode: 0o700 });
		const sqlDir = path.join(dir, 'sql');
		await mkdir(sqlDir, { mode: 0o700 });
		await writeFile(path.join(sqlDir, name), content, { flag: 'wx', mode: 0o400 });
		const fixed = {
			name: 'octafuse-update-migration',
			account_id: config.accountId,
			compatibility_date: '2025-04-01',
			d1_databases: [
				{
					binding: 'DB',
					database_id: config.d1Id,
					database_name: config.d1Name,
					migrations_dir: 'sql',
					migrations_table: 'd1_migrations',
				},
			],
		};
		const file = path.join(dir, 'wrangler.json');
		await writeFile(file, JSON.stringify(fixed), { flag: 'wx', mode: 0o400 });
		if ((await readdir(sqlDir)).join() !== name) throw Error('One pending file per subprocess required');
		// apply must journal an intent before spawn; thrown/lost response stops this loop.
		const operation = await apply({ name, file, digest: row.sha256 });
		const actual = await history();
		const expected = [...applied, name].sort();
		if (JSON.stringify([...actual].sort()) !== JSON.stringify(expected))
			throw Error('Migration outcome unknown or history drift');
		await verify({ name, applied: actual });
		await confirmed(operation, { name, history: [...actual] });
		applied = [...actual];
	}
	return applied;
}
export async function writeJson(file, value) {
	const temp = `${file}.${randomUUID()}.tmp`;
	await writeFile(temp, JSON.stringify(value, null, 2), { flag: 'wx', mode: 0o600 });
	await rename(temp, file);
}
