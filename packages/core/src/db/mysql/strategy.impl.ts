import type { MySqlDatabaseClient } from '../../storage/database-client';
import { createStrategySqlRepository, type SqlExec } from '../strategy.repository';

export function createMySqlStrategyRepository(db: MySqlDatabaseClient) {
	const exec: SqlExec = async (query, params) => {
		const [rows] = await db.raw.query(query, params);
		return Array.isArray(rows) ? (rows as Array<Record<string, unknown>>) : [];
	};
	return createStrategySqlRepository(exec, 'mysql');
}
