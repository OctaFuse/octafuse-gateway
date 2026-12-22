import type { D1Database } from '@cloudflare/workers-types';
import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { URL } from 'node:url';

const directory = new URL('../migrations-d1/', import.meta.url);
export const migrations = readdirSync(directory).filter(file => file.endsWith('.sql')).sort();

function transaction<T>(db: DatabaseSync, run: () => T): T {
	db.exec('BEGIN');
	try {
		const result = run();
		db.exec('COMMIT');
		return result;
	} catch (error) {
		db.exec('ROLLBACK');
		throw error;
	}
}

export function applyMigration(db: DatabaseSync, name: string) {
	transaction(db, () => db.exec(readFileSync(new URL(name, directory), 'utf8')));
}

// Run the repository's own SQL on SQLite. A batch must not yield between statements.
export function d1(sqlite: DatabaseSync): D1Database {
	function prepare(query: string) {
		let binds: SQLInputValue[] = [];
		const prepared = {
			bind(...values: SQLInputValue[]) { binds = values; return prepared; },
			async all() { return { results: sqlite.prepare(query).all(...binds) }; },
			async raw() {
				const stmt = sqlite.prepare(query);
				stmt.setReturnArrays(true);
				return stmt.all(...binds);
			},
			async first(column?: string) {
				const row = sqlite.prepare(query).get(...binds);
				return row ? column ? row[column] : row : null;
			},
			execute() {
				const stmt = sqlite.prepare(query);
				if (stmt.columns().length > 0) {
					return { success: true, results: stmt.all(...binds), meta: {} };
				}
				return { success: true, results: [], meta: stmt.run(...binds) };
			},
			async run() { return prepared.execute(); },
		};
		return prepared;
	}
	return {
		prepare,
		async batch(statements: ReturnType<typeof prepare>[]) {
			return transaction(sqlite, () => statements.map(s => s.execute()));
		},
	} as unknown as D1Database;
}
