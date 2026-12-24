/**
 * 熔断策略运行时热加载与 `reset_epoch` 热清空桥接。
 */
import type { GatewayRepositories } from '@octafuse/core';
import {
	DEFAULT_CIRCUIT_BREAKER_POLICY,
	getCircuitBreakerPolicy,
	resetCircuitBreakerPolicyCacheForTests,
} from '@octafuse/core/lib/circuit-breaker-policy';
import {
	getCurrentCircuitBreakerPolicy,
	setCurrentCircuitBreakerPolicy,
	setCircuitBreakerPolicyForTests,
} from './circuit-policy-store';
import { resetProviderCircuitStateForTests } from './provider-circuit-breaker';
import { resetUserModelCircuitStateForTests } from './user-model-circuit-breaker';

let lastSeenResetEpoch: number | undefined;

export { getCurrentCircuitBreakerPolicy, setCircuitBreakerPolicyForTests };

export async function refreshCircuitBreakerPolicy(
	repos: Pick<GatewayRepositories, 'systemConfig'>,
	now = Date.now()
): Promise<void> {
	const policy = await getCircuitBreakerPolicy(repos, now);
	setCurrentCircuitBreakerPolicy(policy);
	if (policy.reset_epoch !== undefined && policy.reset_epoch !== lastSeenResetEpoch) {
		const shouldClear = lastSeenResetEpoch !== undefined || policy.reset_epoch > 0;
		lastSeenResetEpoch = policy.reset_epoch;
		if (shouldClear) {
			resetProviderCircuitStateForTests();
			resetUserModelCircuitStateForTests();
		}
	}
}

export function resetCircuitPolicyRuntimeForTests(): void {
	lastSeenResetEpoch = undefined;
	resetCircuitBreakerPolicyCacheForTests();
	setCurrentCircuitBreakerPolicy(DEFAULT_CIRCUIT_BREAKER_POLICY);
}
