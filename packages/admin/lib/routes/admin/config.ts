import { Hono, type Context } from 'hono';
import type { AdminEnv } from '@/lib/admin-env';
import { listAdminSystemConfigService, updateAdminSystemConfigService } from '@/lib/services/admin/dashboard-service';
import { badRequest } from '@/lib/services/admin/errors';
import { adminPermissionDenied } from '@/lib/admin-authorize';
import { handleAdminRouteError } from './error-response';
import { hasAdminPermission } from '@/lib/admin-principal';
import { prepareAdminConfigRows, prepareConfigWrite, requiresConfigSecretWrite, MASKED_ADMIN_SECRET } from '@/lib/admin-config-secrets';
import { RBAC_WRITE_CONFLICT } from '@octafuse/core';
import { fetchUsdToCnyRate } from '@octafuse/core/lib/exchange-rate';
import { USD_TO_CNY_RATE_KEY } from '@octafuse/core/lib/billing-currency';
import { WEB_SEARCH_ACTIVE_KEY, WEB_SEARCH_CATALOG_KEY } from '@octafuse/core/lib/web-search-system-config';
import { WEB_FETCH_ACTIVE_KEY, WEB_FETCH_CATALOG_KEY } from '@octafuse/core/lib/web-fetch-system-config';
import { WEB_DEEP_SEARCH_ACTIVE_KEY, WEB_DEEP_SEARCH_CATALOG_KEY } from '@octafuse/core/lib/web-deep-search-system-config';
import { AI_DETECTION_ACTIVE_KEY, AI_DETECTION_CATALOG_KEY } from '@octafuse/core/lib/ai-detection-system-config';

export const adminConfigRoutes = new Hono<AdminEnv>();
export const adminRestServiceRoutes = new Hono<AdminEnv>();

const REST_KEYS = new Set<string>([
	WEB_SEARCH_ACTIVE_KEY, WEB_SEARCH_CATALOG_KEY, WEB_FETCH_ACTIVE_KEY, WEB_FETCH_CATALOG_KEY,
	WEB_DEEP_SEARCH_ACTIVE_KEY, WEB_DEEP_SEARCH_CATALOG_KEY, AI_DETECTION_ACTIVE_KEY, AI_DETECTION_CATALOG_KEY,
]);

async function list(c: Context<AdminEnv>, rest: boolean) {
	try {
		const rows = await listAdminSystemConfigService(c.get('repositories'));
		const principal = c.get('principal');
		// 系统配置列表也包含工具目录，明文权限跟随配置键所属模块。
		const data = prepareAdminConfigRows(
			rest ? rows.filter((row) => REST_KEYS.has(row.key)) : rows,
			rest
				? hasAdminPermission(principal, 'rest.secrets.read')
				: (key) => REST_KEYS.has(key)
					? hasAdminPermission(principal, 'rest.secrets.read')
					: hasAdminPermission(principal, 'config.secrets.read')
		);
		return c.json({ success: true, data }, 200, { 'Cache-Control': 'no-store' });
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to get config');
	}
}

async function save(c: Context<AdminEnv>, rest: boolean) {
	try {
		const input: unknown = await c.req.json().catch(() => null);
		if (!input || typeof input !== 'object' || Array.isArray(input)) throw badRequest('Invalid body');
		const rows = rest && 'changes' in input ? input.changes : [input];
		if (!Array.isArray(rows) || rows.length < 1 || rows.length > (rest ? REST_KEYS.size : 1)) throw badRequest('Invalid changes');
		const changes = new Map<string, string | null | undefined>();
		for (const row of rows) {
			const key = typeof row?.key === 'string' ? row.key.trim() : '';
			if (!key || changes.has(key) || (rest && !REST_KEYS.has(key))) throw badRequest('Invalid configuration key');
			if (row.value != null && typeof row.value !== 'string') throw badRequest('Value must be a string');
			if (rest && row.value === undefined) continue;
			changes.set(key, row.value);
		}
		const repos = c.get('repositories');
		await repos.adminRbac.mutate(async (tx) => {
			const proposed = new Map<string, string | null | undefined>();
			for (const [key, next] of changes) {
				const previous = requiresConfigSecretWrite(key) ? await tx.configValue(key) : null;
				const prepared = prepareConfigWrite(key, previous, next);
				if (next !== MASKED_ADMIN_SECRET || !requiresConfigSecretWrite(key)) proposed.set(key, prepared.value);
			}
			// 目录与启用项可在同一批中互相引用。校验先看本批新值，全部通过后再交给事务写入。
			const normalized = new Map<string, string>();
			const storage = { systemConfig: {
				getConfig: async (key: string) => normalized.get(key) ??
					(proposed.has(key) ? proposed.get(key) ?? '' : await tx.configValue(key)),
				async upsertSystemConfigValue(key: string, value: string) { normalized.set(key, value); },
			} };
			for (const [key, value] of proposed) await updateAdminSystemConfigService(storage, { key, value: value ?? '' });
			for (const [key, value] of normalized) tx.upsertConfig(key, value);
		});
		return c.json({ success: true, message: 'Config updated' });
	} catch (error) {
		if (String(error).includes(RBAC_WRITE_CONFLICT)) return c.json({ success: false, message: 'Configuration changed. Reload and try again.' }, 409);
		return handleAdminRouteError(c, error, 'Failed to update config');
	}
}

adminConfigRoutes.get('/', (c) => list(c, false));
adminConfigRoutes.put('/', (c) => save(c, false));

/**
 * 拉取实时 USD→CNY 汇率并写入 `system_config.USD_TO_CNY_RATE`。
 * 多源回退（open.er-api.com → exchangerate-api），全部失败返回 502，
 * 调用方（配置页）保留手动值不受影响。
 */
adminConfigRoutes.post('/exchange-rate/fetch', async (c) => {
	if (!hasAdminPermission(c.get('principal'), 'config.write')) return adminPermissionDenied();
	try {
		const result = await fetchUsdToCnyRate();
		const repos = c.get('repositories');
		await repos.adminRbac.mutate(async (tx) => {
			tx.upsertConfig(USD_TO_CNY_RATE_KEY, String(result.rate));
		});
		return c.json({
			success: true,
			data: { rate: result.rate, source: result.source, fetchedAt: result.fetchedAt },
			message: `Exchange rate updated: 1 USD = ${result.rate} CNY (${result.source})`,
		});
	} catch (error) {
		return c.json(
			{ success: false, message: `Failed to fetch exchange rate: ${error instanceof Error ? error.message : String(error)}` },
			502
		);
	}
});

adminRestServiceRoutes.get('/', (c) => list(c, true));
adminRestServiceRoutes.put('/', (c) => save(c, true));
