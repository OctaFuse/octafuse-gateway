import type { PostgresDatabaseClient } from '../../storage/database-client';
import { createStrategySqlRepository, type SqlExec } from '../strategy.repository';

function toPg(query: string): string {
	let index = 0;
	return query.replace(/\?/g, () => {
		index += 1;
		return `$${index}`;
	});
}

export function createPostgresStrategyRepository(db: PostgresDatabaseClient) {
	const exec: SqlExec = async (query, params) => {
		const rows = await db.raw.unsafe(toPg(query), params as never[]);
		return Array.isArray(rows) ? (rows as Array<Record<string, unknown>>) : [];
	};
	return createStrategySqlRepository(exec, 'postgres');
}
