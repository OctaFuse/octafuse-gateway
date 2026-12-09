/**
 * USD→CNY 实时汇率获取（对标需求：系统配置汇率从手动固定值改为 API 实时拉取）。
 *
 * 设计：
 * - 多源回退：open.er-api.com（免费无 key）→ exchangerate-api 公开端点
 * - 超时保护：单源 8 秒超时，全部失败抛错由调用方回退手动值
 * - 结果校验：复用 `tryParseUsdToCnyRate`（0 < rate < 100）
 * - 不缓存：每次调用现拉，管理端手动触发（非热路径）
 */
import { tryParseUsdToCnyRate } from './billing-currency';

/** 单个汇率源的超时（毫秒）。 */
const RATE_FETCH_TIMEOUT_MS = 8_000;

interface RateSourceResult {
	rate: number | null;
	source: string;
	fetchedAt: string;
}

/** open.er-api.com：免费、无需 key、JSON 响应 {rates: {CNY: number}}。 */
async function fetchFromOpenErApi(signal: AbortSignal): Promise<number | null> {
	const response = await fetch('https://open.er-api.com/v6/latest/USD', { signal });
	if (!response.ok) return null;
	const data = (await response.json()) as { rates?: Record<string, number> };
	const rate = data.rates?.CNY;
	return typeof rate === 'number' && Number.isFinite(rate) ? rate : null;
}

/** exchangerate-api 公开端点（备用）：{conversion_rates: {CNY: number}} 或 {rates: {CNY}}。 */
async function fetchFromExchangerateApi(signal: AbortSignal): Promise<number | null> {
	const response = await fetch('https://api.exchangerate-api.com/v4/latest/USD', { signal });
	if (!response.ok) return null;
	const data = (await response.json()) as { rates?: Record<string, number>; conversion_rates?: Record<string, number> };
	const rates = data.rates ?? data.conversion_rates;
	const rate = rates?.CNY;
	return typeof rate === 'number' && Number.isFinite(rate) ? rate : null;
}

const RATE_SOURCES: ReadonlyArray<{ name: string; fetch: (signal: AbortSignal) => Promise<number | null> }> = [
	{ name: 'open.er-api.com', fetch: fetchFromOpenErApi },
	{ name: 'exchangerate-api.com', fetch: fetchFromExchangerateApi },
];

/**
 * 拉取实时 USD→CNY 汇率。按源顺序尝试，任一成功即返回；全部失败抛错。
 */
export async function fetchUsdToCnyRate(): Promise<RateSourceResult> {
	let lastError: unknown = null;
	for (const source of RATE_SOURCES) {
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), RATE_FETCH_TIMEOUT_MS);
		try {
			const rate = await source.fetch(controller.signal);
			if (rate !== null && tryParseUsdToCnyRate(String(rate)) !== null) {
				return { rate, source: source.name, fetchedAt: new Date().toISOString() };
			}
		} catch (error) {
			lastError = error;
		} finally {
			clearTimeout(timer);
		}
	}
	throw new Error(`All exchange rate sources failed: ${lastError instanceof Error ? lastError.message : String(lastError)}`);
}
