/**
 * 对外模型列表：`GET /v1/models` / `GET /catalog/models` 共用的只读视图。
 *
 * `loadPublicModelListContext` 只缓存「模型 + active 路由 + timezone + billingCurrency + userChargedFactorMode」；
 * 用户 `charged_cost_factors` 不进缓存，由 `/v1/models` 在请求时再叠。
 */
import {
	BILLING_CURRENCY_KEY,
	BUSINESS_TIMEZONE_KEY,
	buildModelDisplayDiscounts as buildCoreModelDisplayDiscounts,
	getBusinessTimezone,
	normalizeBillingCurrencyCode,
	normalizeBusinessTimezone,
	normalizeUserChargedCostFactorMode,
	USER_CHARGED_COST_FACTOR_MODE_KEY,
	type DisplayDiscountGroup,
	type DisplayDiscountRouteInput,
	type GatewayRepositories,
	type ModelRow,
	type PublicActiveModelRouteRow,
	type UserChargedCostFactorMode,
} from '@octafuse/core';

export type PublicModelListContext = {
	models: ModelRow[];
	routesByModel: Map<string, PublicActiveModelRouteRow[]>;
	timezone: string;
	billingCurrency: string;
	userChargedFactorMode: UserChargedCostFactorMode;
};

const PUBLIC_MODEL_LIST_CONFIG_KEYS = [
	BUSINESS_TIMEZONE_KEY,
	BILLING_CURRENCY_KEY,
	USER_CHARGED_COST_FACTOR_MODE_KEY,
] as const;

/** Cloudflare isolate 本地短 TTL；Admin 写模型/路由无跨进程失效钩子。 */
export const PUBLIC_MODEL_LIST_CONTEXT_CACHE_TTL_MS = 45_000;

type CacheEntry = {
	value: PublicModelListContext;
	expiresAt: number;
};

let cache: CacheEntry | null = null;
let inflight: Promise<PublicModelListContext> | null = null;

export function resetPublicModelListContextCacheForTests(): void {
	cache = null;
	inflight = null;
}

export function groupActiveRoutesByModel<T extends { status: string; model_id: string }>(
	routes: readonly T[]
): Map<string, T[]> {
	const map = new Map<string, T[]>();
	for (const row of routes) {
		if (row.status !== 'active') continue;
		const list = map.get(row.model_id);
		if (list) {
			list.push(row);
		} else {
			map.set(row.model_id, [row]);
		}
	}
	return map;
}

async function fetchPublicModelListContext(repos: GatewayRepositories): Promise<PublicModelListContext> {
	if (repos.modelRouting.loadPublicModelListSnapshot) {
		const snapshot = await repos.modelRouting.loadPublicModelListSnapshot(PUBLIC_MODEL_LIST_CONFIG_KEYS);
		return {
			models: snapshot.models,
			routesByModel: groupActiveRoutesByModel(snapshot.routes),
			timezone: normalizeBusinessTimezone(snapshot.configs[BUSINESS_TIMEZONE_KEY]),
			billingCurrency: normalizeBillingCurrencyCode(snapshot.configs[BILLING_CURRENCY_KEY]),
			userChargedFactorMode: normalizeUserChargedCostFactorMode(
				snapshot.configs[USER_CHARGED_COST_FACTOR_MODE_KEY]
			),
		};
	}

	const [models, routes, timezone, rawCurrency, rawChargedMode] = await Promise.all([
		repos.modelRouting.listModelsWithActiveRoutes(),
		repos.routes.listModelRoutesWithJoins({ status: 'active' }),
		getBusinessTimezone(repos),
		repos.systemConfig.getConfig(BILLING_CURRENCY_KEY),
		repos.systemConfig.getConfig(USER_CHARGED_COST_FACTOR_MODE_KEY),
	]);
	return {
		models,
		routesByModel: groupActiveRoutesByModel(routes),
		timezone,
		billingCurrency: normalizeBillingCurrencyCode(rawCurrency),
		userChargedFactorMode: normalizeUserChargedCostFactorMode(rawChargedMode),
	};
}

export async function loadPublicModelListContext(repos: GatewayRepositories): Promise<PublicModelListContext> {
	const now = Date.now();
	if (cache && cache.expiresAt > now) {
		return cache.value;
	}
	if (!inflight) {
		inflight = fetchPublicModelListContext(repos)
			.then((value) => {
				cache = { value, expiresAt: Date.now() + PUBLIC_MODEL_LIST_CONTEXT_CACHE_TTL_MS };
				return value;
			})
			.finally(() => {
				inflight = null;
			});
	}
	return inflight;
}

export function buildModelDisplayDiscounts(options: {
	model: ModelRow;
	routes: readonly DisplayDiscountRouteInput[];
	timezone: string;
	allowedRouteGroups?: readonly string[] | null;
	/** 按 route group 取用户倍率；缺省时保持目录折扣。 */
	resolveUserChargedFactor?: (group: string) => number | null;
	userChargedFactorMode?: UserChargedCostFactorMode;
}): Record<string, DisplayDiscountGroup> {
	return buildCoreModelDisplayDiscounts({
		pricingProfileJson: options.model.pricing_profile,
		routes: options.routes,
		timezone: options.timezone,
		allowedRouteGroups: options.allowedRouteGroups,
		resolveUserChargedFactor: options.resolveUserChargedFactor,
		userChargedFactorMode: options.userChargedFactorMode,
	});
}
