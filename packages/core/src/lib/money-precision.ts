/**
 * Gateway 持久化金额（`users` 周期与永久额度列、`api_key_request_logs` 成本列、审计日志等）的小数位约定。
 */
export const GATEWAY_MONEY_DECIMAL_PLACES = 6;

const SCALE = 10 ** GATEWAY_MONEY_DECIMAL_PLACES;

/**
 * 按网关金额精度舍入，使应用侧计算与各存储后端的金额口径一致。
 */
export function roundGatewayMoney(value: number): number {
	if (typeof value !== 'number' || Number.isNaN(value)) {
		return 0;
	}
	if (!Number.isFinite(value)) {
		return 0;
	}
	return Math.round(value * SCALE) / SCALE;
}

/**
 * 生成聚合查询中的 `ROUND(<expr>, p)` 片段，使 SUM 等读出形状统一。
 */
export function sqlMoneyRound(expr: string): string {
	return `ROUND(${expr}, ${GATEWAY_MONEY_DECIMAL_PLACES})`;
}
