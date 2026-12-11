/**
 * 熔断策略内存快照存储（无反向依赖，避免与各熔断器模块产生环依赖）。
 */
import {
	DEFAULT_CIRCUIT_BREAKER_POLICY,
	cloneCircuitBreakerPolicy,
	type CircuitBreakerPolicy,
} from '@octafuse/core/lib/circuit-breaker-policy';

let currentPolicy: CircuitBreakerPolicy = DEFAULT_CIRCUIT_BREAKER_POLICY;

export function getCurrentCircuitBreakerPolicy(): CircuitBreakerPolicy {
	return currentPolicy;
}

export function setCurrentCircuitBreakerPolicy(policy: CircuitBreakerPolicy): void {
	currentPolicy = policy;
}

/** 测试用：注入自定义熔断策略快照（传 null 恢复默认）。 */
export function setCircuitBreakerPolicyForTests(policy: CircuitBreakerPolicy | null): void {
	currentPolicy = policy ? cloneCircuitBreakerPolicy(policy) : DEFAULT_CIRCUIT_BREAKER_POLICY;
}
