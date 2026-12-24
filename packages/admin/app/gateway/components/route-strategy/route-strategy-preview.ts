import { buildAffinityKey, routeAffinityScore } from '@octafuse/core/db/route-affinity-key';
import { STRATEGY_DIAGRAM_TARGETS, type RouteStrategyDiagramKind } from './route-strategy-meta';

type Target = { providerId: string; name: string; weight: number };

export type TierPreview = {
	modelId: string;
	protocol: string;
	routeGroup: string;
	targets: readonly Target[];
};

export const previewUsers = [1, 2, 3];

function sampleTargets(kind: RouteStrategyDiagramKind): Target[] {
	if (kind === 'hash_affinity' || kind === 'weighted_round_robin') {
		return [
			{ providerId: 'A', name: 'A', weight: 3 },
			{ providerId: 'B', name: 'B', weight: 1 },
		];
	}
	return STRATEGY_DIAGRAM_TARGETS.map(({ label, weightPct }) => ({
		providerId: label, name: label, weight: weightPct,
	}));
}

type Provider = Target & { weights: number[] };

function preferredProvider(providers: Provider[], key: string) {
	let best = 0;
	let bestScore = -1;
	for (const [index, provider] of providers.entries()) {
		const score = routeAffinityScore(key, provider.providerId, provider.weight);
		if (score > bestScore || (score === bestScore && provider.providerId.localeCompare(providers[best].providerId) < 0)) {
			bestScore = score;
			best = index;
		}
	}
	return best;
}

export function buildStrategyPreview(kind: RouteStrategyDiagramKind, tier?: TierPreview) {
	const targets = tier?.targets ?? sampleTargets(kind);
	if (!targets.length) return null;

	// Multiple targets can use one provider. Random and round robin give each
	// target its own share. Priority and affinity use the best individual score.
	const grouped = new Map<string, Provider>();
	for (const target of targets) {
		const current = grouped.get(target.providerId);
		if (!current) {
			grouped.set(target.providerId, { ...target, weights: [target.weight] });
		} else {
			current.weights.push(target.weight);
			current.weight = kind === 'weighted_random' || kind === 'weighted_round_robin'
				? current.weight + target.weight
				: Math.max(current.weight, target.weight);
		}
	}
	const providers = [...grouped.values()];
	// Keep the same provider markers across strategies, even when rank changes.
	const ranking = providers.map((_, index) => index);
	if (kind === 'weight_priority') {
		ranking.sort((a, b) => providers[b].weight - providers[a].weight ||
			providers[a].providerId.localeCompare(providers[b].providerId));
	}

	// Preserve target order for round robin without materializing one entry per unit of weight.
	const indices = new Map(providers.map((provider, index) => [provider.providerId, index]));
	let total = 0;
	const ranges = (kind === 'weighted_round_robin' ? targets : providers).map(target => {
		total += target.weight;
		return { end: total, index: indices.get(target.providerId)! };
	});
	const providerAt = (position: number) => ranges.find(range => position < range.end)!.index;
	const affinity = tier && kind === 'hash_affinity'
		? previewUsers.map(user => preferredProvider(providers,
			buildAffinityKey(`preview-user-${user}`, tier.modelId, tier.routeGroup, tier.protocol)))
		: [0, 0, 1];
	return { kind, configured: Boolean(tier), providers, total, providerAt, affinity, ranking };
}

export type StrategyPreview = NonNullable<ReturnType<typeof buildStrategyPreview>>;

export function previewRequest(plan: StrategyPreview, step: number, draw: number) {
	const user = step % previewUsers.length;
	const slot = step % plan.total;
	let unavailable = 0;
	let selected: number;
	switch (plan.kind) {
		case 'hash_affinity':
			selected = plan.affinity[user];
			break;
		case 'weighted_round_robin':
			selected = plan.providerAt(slot);
			break;
		case 'weighted_random':
			selected = plan.providerAt(draw * plan.total);
			break;
		case 'weight_priority':
			// Only the global example simulates outages on requests 10–12.
			if (!plan.configured) {
				const request = (step % 12) + 1;
				unavailable = request <= 9 ? 0 : request <= 11 ? 1 : 2;
			}
			selected = plan.ranking[unavailable];
			break;
	}
	return { step, user, slot, selected, unavailable, draw };
}
