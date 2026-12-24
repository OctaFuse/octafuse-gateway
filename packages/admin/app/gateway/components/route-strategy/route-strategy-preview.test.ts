import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildAffinityKey, routeAffinityScore } from '@octafuse/core/db/route-affinity-key';
import { buildStrategyPreview, previewRequest, type TierPreview } from './route-strategy-preview';

const tier: TierPreview = {
	modelId: 'model', protocol: 'openai', routeGroup: 'default',
	targets: [
		{ providerId: 'west', name: 'West', weight: 3 },
		{ providerId: 'east', name: 'East', weight: 5 },
		{ providerId: 'west', name: 'West', weight: 3 },
	],
};

describe('tier strategy preview', () => {
	it('keeps round-robin target order while counting by provider', () => {
		const plan = buildStrategyPreview('weighted_round_robin', tier)!;
		assert.deepEqual(plan.providers.map(p => p.weight), [6, 5]);
		const picks = Array.from({ length: 12 }, (_, step) => previewRequest(plan, step, 0).selected);
		assert.deepEqual(picks, [0, 0, 0, 1, 1, 1, 1, 1, 0, 0, 0, 0]);
	});

	it('uses each provider’s combined share for the first random pick', () => {
		const plan = buildStrategyPreview('weighted_random', tier)!;
		assert.equal(previewRequest(plan, 0, 0.5).selected, 0);
		assert.equal(previewRequest(plan, 0, 0.6).selected, 1);
	});

	it('ranks by the best individual target, without injecting the global demo outages', () => {
		const plan = buildStrategyPreview('weight_priority', tier)!;
		for (const step of [0, 9, 11, 12]) {
			const request = previewRequest(plan, step, 0);
			assert.equal(plan.providers[request.selected].providerId, 'east');
			assert.equal(request.unavailable, 0);
		}
		const tied = buildStrategyPreview('weight_priority', {
			...tier, targets: tier.targets.map(t => ({ ...t, weight: 1 })),
		})!;
		assert.equal(tied.providers[tied.ranking[0]].providerId, 'east');
	});

	it('uses the gateway affinity key and weighted scores for each simulated user', () => {
		const plan = buildStrategyPreview('hash_affinity', tier)!;
		for (let step = 0; step < 6; step++) {
			const key = buildAffinityKey(`preview-user-${step % 3 + 1}`, 'model', 'default', 'openai');
			const expected = routeAffinityScore(key, 'west', 3) > routeAffinityScore(key, 'east', 5) ? 'west' : 'east';
			assert.equal(plan.providers[previewRequest(plan, step, 0).selected].providerId, expected);
		}
	});
});
