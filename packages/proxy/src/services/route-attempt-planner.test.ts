import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { makeRoute } from '../testing/route-fixture';
import { buildRouteAttemptPlan } from './route-attempt-planner';
import { GatewayErrorCode } from './gateway-error-codes';
import { markProviderFailure, resetProviderCircuitStateForTests } from './provider-circuit-breaker';
import { resetWeightedRoundRobinStateForTests } from './route-strategies';

beforeEach(() => {
	resetProviderCircuitStateForTests();
	resetWeightedRoundRobinStateForTests();
});

describe('buildRouteAttemptPlan', () => {
	it('orders higher priority tiers first', () => {
		const routes = [
			makeRoute('low', { routePriority: 1 }),
			makeRoute('high', { routePriority: 10 }),
		];
		const plan = buildRouteAttemptPlan(
			routes,
			{ affinityKey: 'u|m|default|openai', tierKeyPrefix: 'm|default|openai' },
			'weight_priority'
		);
		assert.deepEqual(
			plan.attempts.map((r) => r.providerId),
			['high', 'low']
		);
	});

	it('skips circuit-open providers and tracks earliest retry', () => {
		const t0 = 1_000_000;
		markProviderFailure('p1', GatewayErrorCode.upstreamRateLimited, 8_000, t0);
		const routes = [makeRoute('p1'), makeRoute('p2')];
		const plan = buildRouteAttemptPlan(
			routes,
			{ affinityKey: 'u|m|default|openai', tierKeyPrefix: 'm|default|openai' },
			'weight_priority',
			t0
		);
		assert.deepEqual(
			plan.attempts.map((r) => r.providerId),
			['p2']
		);
		assert.equal(plan.skippedByCircuit, 1);
		assert.equal(plan.earliestRetryAfterMs, 8_000);
	});

	it('returns empty attempts when all providers are circuit-open', () => {
		const t0 = 1_000_000;
		markProviderFailure('p1', GatewayErrorCode.upstreamRateLimited, 5_000, t0);
		const plan = buildRouteAttemptPlan(
			[makeRoute('p1')],
			{ affinityKey: 'u|m|default|openai', tierKeyPrefix: 'm|default|openai' },
			'hash_affinity',
			t0
		);
		assert.equal(plan.attempts.length, 0);
		assert.equal(plan.skippedByCircuit, 1);
		assert.equal(plan.earliestRetryAfterMs, 5_000);
	});

	it('applies strict ordering within a tier by weight then providerId', () => {
		const routes = [
			makeRoute('b', { routeWeight: 1 }),
			makeRoute('a', { routeWeight: 5 }),
			makeRoute('c', { routeWeight: 5 }),
		];
		const plan = buildRouteAttemptPlan(
			routes,
			{ affinityKey: 'u|m|default|openai', tierKeyPrefix: 'm|default|openai' },
			'weight_priority'
		);
		assert.deepEqual(
			plan.attempts.map((r) => r.providerId),
			['a', 'c', 'b']
		);
	});

	it('rotates only the overridden tier and keeps the base strategy below it', () => {
		const routes = [
			makeRoute('low-b'),
			makeRoute('high-b', { routePriority: 10 }),
			makeRoute('low-a', { routeWeight: 5 }),
			makeRoute('high-a', { routePriority: 10, routeWeight: 5 }),
		];
		const order = () => buildRouteAttemptPlan(
			routes,
			{ affinityKey: 'u|m|default|openai', tierKeyPrefix: 'm|default|openai' },
			'weight_priority',
			Date.now(),
			new Map([[10, 'weighted_round_robin']])
		).attempts.map((route) => route.providerId);

		assert.deepEqual(order(), ['high-b', 'high-a', 'low-a', 'low-b']);
		assert.deepEqual(order(), ['high-a', 'high-b', 'low-a', 'low-b']);
	});

	it('keeps another model on the same provider when only one model is rate limited', () => {
		const now = 1_000_000;
		markProviderFailure('p1', GatewayErrorCode.upstreamRateLimited, 8_000, now, { providerModelName: 'x' });
		markProviderFailure('p2', GatewayErrorCode.upstreamAuthFailed, null, now);
		const plan = buildRouteAttemptPlan(
			[
				makeRoute('p1', { targetId: 'p1-x', providerModelName: 'x' }),
				makeRoute('p1', { targetId: 'p1-y', providerModelName: 'y' }),
				makeRoute('p2', { targetId: 'p2-y', providerModelName: 'y' }),
			],
			{ affinityKey: 'u|m|default|openai', tierKeyPrefix: 'm|default|openai' },
			'weight_priority',
			now
		);
		assert.deepEqual(plan.attempts.map((route) => route.targetId), ['p1-y']);
		assert.equal(plan.skippedByCircuit, 2);
		assert.equal(plan.earliestRetryAfterMs, 8_000);
	});
});
