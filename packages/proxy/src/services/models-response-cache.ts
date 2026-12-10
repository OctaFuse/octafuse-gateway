/**
 * `GET /v1/models` 的 Cloudflare Cache API 边缘缓存。
 *
 * 背景：`public-models.ts` 已有 isolate 内存缓存（45s TTL），但仅对热 isolate 有效；
 * 冷启动或新 isolate 每次仍要查 D1，实测约 4 秒 / 132KB，移动端 App 拉列表会超时。
 * 这里用 `caches.default` 做边缘缓存（跨 isolate、跨请求共享），命中后直接从边缘返回，
 * 把 /v1/models 降到毫秒级。
 *
 * 隔离维度：响应里的 `discounts` 依赖用户的 `charged_cost_factors` 与时区/全局配置，
 * 因此 cache key 必须包含能区分用户/过滤条件的字段，避免不同用户串号。
 *
 * 非 Workers 环境（Node / 单测）没有 `caches` 全局，全部降级为「不缓存、直接计算」。
 */

/** 边缘缓存 TTL（秒）。与 isolate 缓存 45s 接近，避免两层缓存差异过大。 */
export const MODELS_RESPONSE_CACHE_TTL_SECONDS = 60;

/** 缓存命名空间 URL：仅作为 cache key，不要求真实可达。 */
const CACHE_NAMESPACE = 'https://octafuse-model-list.internal/v1/models';

export interface ModelsCacheKeyParams {
	/** api_keys.id — 区分用户/密钥 */
	keyId: string;
	/** 用户自定义成本因子，直接影响 discounts；空串表示无自定义 */
	chargedCostFactors: string | null;
	/** 原始 query 里的 route_groups（CSV） */
	routeGroups?: string | undefined;
	/** 原始 query 里的 kind */
	kind?: string | undefined;
}

/**
 * 构造 cache key（Request 对象）。维度：keyId + chargedCostFactors + route_groups + kind。
 * 用内部 URL 承载这些维度，Cache API 只把 URL 当 key，不发起真实请求。
 */
export function buildModelsCacheKey(params: ModelsCacheKeyParams): Request {
	const url = new URL(CACHE_NAMESPACE);
	url.searchParams.set('kid', params.keyId);
	url.searchParams.set('ccf', params.chargedCostFactors ?? '');
	if (params.routeGroups) url.searchParams.set('rg', params.routeGroups);
	if (params.kind) url.searchParams.set('kind', params.kind);
	return new Request(url.toString(), { method: 'GET' });
}

/** 返回 `caches.default`；非 Workers 环境返回 null。 */
export function resolveModelsCache(): Cache | null {
	try {
		if (typeof caches === 'undefined') return null;
		// 用断言规避不同 @cloudflare/workers-types 版本对 `default` 属性的声明差异。
		return (caches as unknown as { default?: Cache }).default ?? null;
	} catch {
		return null;
	}
}

/**
 * 读缓存：命中返回 Response，未命中或不可缓存时返回 null。
 */
export async function readModelsCache(cacheKey: Request): Promise<Response | null> {
	const cache = resolveModelsCache();
	if (!cache) return null;
	try {
		return (await cache.match(cacheKey)) ?? null;
	} catch {
		return null;
	}
}

/**
 * 写缓存：给响应补 `Cache-Control: max-age`，以 cacheKey 存入边缘缓存。
 * 通过 `waitUntil` 异步落缓存，不阻塞响应；无 waitUntil 时退化为 await。
 */
export async function writeModelsCache(
	cacheKey: Request,
	response: Response,
	options?: { waitUntil?: (promise: Promise<unknown>) => void }
): Promise<void> {
	const cache = resolveModelsCache();
	if (!cache) return;

	let toCache: Response;
	try {
		toCache = response.clone();
		toCache.headers.set('Cache-Control', `public, max-age=${MODELS_RESPONSE_CACHE_TTL_SECONDS}`);
	} catch {
		// 某些实现下 clone 后的 headers 不可变：用 buffer 重建。
		const body = await response.clone().arrayBuffer();
		toCache = new Response(body, {
			status: 200,
			headers: {
				'Content-Type': 'application/json; charset=UTF-8',
				'Cache-Control': `public, max-age=${MODELS_RESPONSE_CACHE_TTL_SECONDS}`,
			},
		});
	}

	const put = cache.put(cacheKey, toCache).catch(() => undefined);
	if (options?.waitUntil) options.waitUntil(put);
	else await put;
}

/**
 * 带缓存地执行 /v1/models 计算：
 * 1) 命中缓存直接返回（跳过全部 D1 查询与 discounts 计算）
 * 2) 未命中则 compute()，并异步写缓存
 * 3) 无缓存环境（Node/单测）等价于直接 compute()
 */
export async function withModelsCache(
	cacheKey: Request,
	compute: () => Promise<Response>,
	options?: { waitUntil?: (promise: Promise<unknown>) => void; bypass?: boolean }
): Promise<Response> {
	if (options?.bypass) return compute();

	const cached = await readModelsCache(cacheKey);
	if (cached) return cached;

	const response = await compute();
	await writeModelsCache(cacheKey, response, options);
	return response;
}
