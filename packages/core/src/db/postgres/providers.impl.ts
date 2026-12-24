/**
 * Postgres：`providers` 表（Drizzle）。
 */
import { and, eq, sql } from 'drizzle-orm';
import type { ProviderRow } from '../../types';
import type { PostgresDatabaseClient } from '../../storage/database-client';
import type { ProvidersRepository } from '../../storage/gateway-repository-interfaces';
import { providersTable as pgProvidersTable } from '../../storage/drizzle/schema.pg';
import type { ProviderProtocolBases } from '../providers-types';
import type { ProviderAdminRow } from '../../storage/repository-dtos';
import { PROVIDER_PATCH_COLS } from '../patch-allowlists';

function snakeToCamel(key: string): string {
	return key.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
}

function mapPgProviderRow(r: {
	id: string;
	name: string;
	kind: string;
	endpoints: string | null;
	apiKey: string;
	status: string;
	note: string | null;
	customParams: string | null;
	createdAt: string;
}): ProviderRow {
	return {
		id: r.id,
		name: r.name,
		kind: r.kind,
		endpoints: r.endpoints,
		api_key: r.apiKey,
		status: r.status,
		note: r.note,
		custom_params: r.customParams,
		created_at: r.createdAt,
	};
}

export function createPostgresProvidersRepository(db: PostgresDatabaseClient): ProvidersRepository {
	const drizzle = db.drizzle;
	const pg = db.raw;
	return {
		async listProviders(): Promise<ProviderAdminRow[]> {
			const rows = await pg<
				Array<{
					id: string;
					name: string;
					kind: string;
					endpoints: string | null;
					api_key: string;
					status: string;
					note: string | null;
					custom_params: string | null;
					created_at: string;
					routes_count: number;
					active_routes_count: number;
				}>
			>`
		SELECT p.id, p.name, p.kind, p.endpoints, p.api_key, p.status, p.note, p.custom_params, p.created_at::text,
			(SELECT COUNT(*)::int FROM model_routes WHERE provider_id = p.id) AS routes_count,
			(SELECT COUNT(*)::int FROM model_routes WHERE provider_id = p.id AND status = 'active') AS active_routes_count
		FROM providers p ORDER BY p.created_at DESC
	`;
			return rows.map((r) => ({
				id: r.id,
				name: r.name,
				kind: r.kind,
				endpoints: r.endpoints,
				api_key: r.api_key,
				status: r.status,
				note: r.note,
				custom_params: r.custom_params,
				created_at: r.created_at,
				routes_count: Number(r.routes_count ?? 0),
				active_routes_count: Number(r.active_routes_count ?? 0),
			}));
		},

		async providerIdExists(id: string): Promise<boolean> {
			const row = await drizzle.select({ id: pgProvidersTable.id }).from(pgProvidersTable).where(eq(pgProvidersTable.id, id)).limit(1);
			return row.length > 0;
		},

		async insertProvider(params: {
			id: string;
			name: string;
			kind?: string;
			endpoints: string | null;
			note: unknown;
			apiKey?: string;
			status?: string;
			customParams?: string | null;
		}): Promise<void> {
			const now = new Date().toISOString();
			await drizzle.insert(pgProvidersTable).values({
				id: params.id,
				name: params.name,
				kind: params.kind ?? '',
				endpoints: params.endpoints,
				apiKey: params.apiKey ?? '',
				status: params.status ?? 'active',
				note: params.note == null ? null : String(params.note),
				customParams: params.customParams ?? null,
				createdAt: now,
			});
		},

		async updateProviderByPatch(id, body, expected): Promise<number> {
			const set: Record<string, unknown> = {};
			for (const [key, value] of Object.entries(body)) {
				if (key === 'id' || value === undefined) continue;
				if (!PROVIDER_PATCH_COLS.has(key)) continue;
				const camel = snakeToCamel(key);
				set[camel] = value;
			}
			if (Object.keys(set).length === 0) return 0;
			const guard = expected
				? and(
						eq(pgProvidersTable.kind, expected.kind),
						sql`${pgProvidersTable.customParams} IS NOT DISTINCT FROM ${expected.custom_params}`,
						sql`${pgProvidersTable.endpoints} IS NOT DISTINCT FROM ${expected.endpoints}`
					)
				: undefined;
			const updated = await drizzle
				.update(pgProvidersTable)
				.set(set as Record<string, never>)
				.where(and(eq(pgProvidersTable.id, id), guard))
				.returning({ id: pgProvidersTable.id });
			return updated.length;
		},

		async deleteProviderById(id: string): Promise<number> {
			const deleted = await drizzle.delete(pgProvidersTable).where(eq(pgProvidersTable.id, id)).returning({ id: pgProvidersTable.id });
			return deleted.length;
		},

		async getProviderById(id: string): Promise<ProviderRow | null> {
			const rows = await drizzle.select().from(pgProvidersTable).where(eq(pgProvidersTable.id, id)).limit(1);
			return rows[0] ? mapPgProviderRow(rows[0]) : null;
		},

		async getProviderRowById(id: string): Promise<ProviderAdminRow | null> {
			const rows = await pg<
				Array<{
					id: string;
					name: string;
					kind: string;
					endpoints: string | null;
					api_key: string;
					status: string;
					note: string | null;
					custom_params: string | null;
					created_at: string;
					routes_count: number;
					active_routes_count: number;
				}>
			>`
		SELECT p.id, p.name, p.kind, p.endpoints, p.api_key, p.status, p.note, p.custom_params, p.created_at::text,
			(SELECT COUNT(*)::int FROM model_routes WHERE provider_id = p.id) AS routes_count,
			(SELECT COUNT(*)::int FROM model_routes WHERE provider_id = p.id AND status = 'active') AS active_routes_count
		FROM providers p WHERE p.id = ${id}
	`;
			const r = rows[0];
			if (!r) return null;
			return {
				id: r.id,
				name: r.name,
				kind: r.kind,
				endpoints: r.endpoints,
				api_key: r.api_key,
				status: r.status,
				note: r.note,
				custom_params: r.custom_params,
				created_at: r.created_at,
				routes_count: Number(r.routes_count ?? 0),
				active_routes_count: Number(r.active_routes_count ?? 0),
			};
		},

		async getProviderProtocolBases(providerId: string): Promise<ProviderProtocolBases | null> {
			const rows = await drizzle
				.select({
					id: pgProvidersTable.id,
					endpoints: pgProvidersTable.endpoints,
				})
				.from(pgProvidersTable)
				.where(eq(pgProvidersTable.id, providerId))
				.limit(1);
			return rows[0] ?? null;
		},

		async getProviderApiKeyPlaintext(providerId: string): Promise<{ api_key: string } | null> {
			const rows = await drizzle
				.select({ api_key: pgProvidersTable.apiKey })
				.from(pgProvidersTable)
				.where(eq(pgProvidersTable.id, providerId))
				.limit(1);
			return rows[0] ?? null;
		},
	};
}
