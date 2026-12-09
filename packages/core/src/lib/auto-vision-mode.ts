/**
 * 视觉模型路由模式：`system_config.AUTO_VISION_MODE`。
 *
 * 控制聚合路由模型（如 auto）收到带图片请求时的行为：
 * - `route_filter`（默认）：带图请求只在具备视觉能力的上游路由中选择；
 *   无可用视觉路由时报错，不降级到纯文本路由。
 * - `two_stage`：带图请求先调视觉模型分析图片，再将结果交给文本模型加工。
 *   （二期实现；一期读取到该值时按 `route_filter` 行为处理并记录日志。）
 * - `off`：不做特殊处理，带图请求与纯文本请求一样全量分流。
 *
 * 进程内缓存 30s；非法值回退 {@link DEFAULT_AUTO_VISION_MODE}。
 */

import type { GatewayRepositories } from '../storage/repositories-types';

export const AUTO_VISION_MODE_KEY = 'AUTO_VISION_MODE';
export const AUTO_VISION_MODE_CACHE_TTL_MS = 30_000;

export const AUTO_VISION_MODES = ['route_filter', 'two_stage', 'off'] as const;
export type AutoVisionMode = (typeof AUTO_VISION_MODES)[number];

export const DEFAULT_AUTO_VISION_MODE: AutoVisionMode = 'route_filter';

type CacheEntry = {
	value: AutoVisionMode;
	expiresAt: number;
};

let cache: CacheEntry | null = null;

export function resetAutoVisionModeCacheForTests(): void {
	cache = null;
}

export function isAutoVisionMode(raw: unknown): raw is AutoVisionMode {
	return typeof raw === 'string' && (AUTO_VISION_MODES as readonly string[]).includes(raw);
}

function normalizeAutoVisionMode(raw: string | null | undefined): AutoVisionMode {
	const s = (raw ?? '').trim().toLowerCase();
	return isAutoVisionMode(s) ? s : DEFAULT_AUTO_VISION_MODE;
}

/**
 * 读取视觉模型路由模式（带进程内存缓存）。
 */
export async function getAutoVisionMode(repos: GatewayRepositories): Promise<AutoVisionMode> {
	const now = Date.now();
	if (cache && cache.expiresAt > now) {
		return cache.value;
	}
	const raw = await repos.systemConfig.getConfig(AUTO_VISION_MODE_KEY);
	const value = normalizeAutoVisionMode(raw);
	cache = { value, expiresAt: now + AUTO_VISION_MODE_CACHE_TTL_MS };
	return value;
}
