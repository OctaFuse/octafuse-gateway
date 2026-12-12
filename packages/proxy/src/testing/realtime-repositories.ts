import { createD1DatabaseClient, type GatewayRepositories } from '@octafuse/core';

type Overrides = Record<string, Record<string, (...args: never[]) => unknown>>;

/** Exercise the real D1 batch builder without committing usage to a database. */
export function realtimeRepositories(overrides: Overrides, logWrites?: string[]): GatewayRepositories {
	const client = createD1DatabaseClient({
		prepare: (sql: string) => ({
			bind: () => ({
				sql,
				raw: async () => {
					if (sql.includes('system_config')) return [];
					// User budget snapshot in D1 projection order.
					if (sql.includes('users')) return [[0, 100, 'none', null, 0, 0]];
					throw new Error('Unexpected realtime fixture query: ' + sql);
				},
			}),
		}),
		batch: async (statements: { sql: string }[]) => {
			for (const { sql } of statements) {
				if (/INSERT INTO api_key_request_logs/i.test(sql)) logWrites?.push(sql);
			}
			return statements.map(() => ({ success: true }));
		},
	} as unknown as D1Database);
	return new Proxy({ client }, {
		get(target, namespace: string) {
			if (namespace === 'client') return target.client;
			return new Proxy({}, {
				get: (_, method: string) => overrides[namespace]?.[method] ?? (async () => null),
			});
		},
	}) as unknown as GatewayRepositories;
}
