import type { RouteStrategyName } from '@octafuse/core';
import { ROUTE_STRATEGY_NAMES } from '@octafuse/core/db/model-route-policy';

export type RouteStrategyDiagramKind = RouteStrategyName;

export type RouteStrategyMeta = {
	id: RouteStrategyName;
	/** Shown as a secondary monospace badge; never localized. */
	machineId: RouteStrategyName;
	diagram: RouteStrategyDiagramKind;
};

const META_BY_ID: Record<RouteStrategyName, RouteStrategyMeta> = {
	hash_affinity: {
		id: 'hash_affinity',
		machineId: 'hash_affinity',
		diagram: 'hash_affinity',
	},
	weight_priority: {
		id: 'weight_priority',
		machineId: 'weight_priority',
		diagram: 'weight_priority',
	},
	weighted_random: {
		id: 'weighted_random',
		machineId: 'weighted_random',
		diagram: 'weighted_random',
	},
	weighted_round_robin: {
		id: 'weighted_round_robin',
		machineId: 'weighted_round_robin',
		diagram: 'weighted_round_robin',
	},
};

/**
 * Admin UI card order (most commonly used first).
 * Persisted enum order remains `ROUTE_STRATEGY_NAMES` in core.
 */
export const ROUTE_STRATEGY_UI_ORDER = [
	'weighted_round_robin',
	'weighted_random',
	'hash_affinity',
	'weight_priority',
] as const satisfies readonly RouteStrategyName[];

export const ROUTE_STRATEGY_META_LIST: RouteStrategyMeta[] = ROUTE_STRATEGY_UI_ORDER.map(
	(id) => META_BY_ID[id]
);

export function getRouteStrategyMeta(id: string): RouteStrategyMeta | null {
	if (!ROUTE_STRATEGY_NAMES.includes(id as RouteStrategyName)) return null;
	return META_BY_ID[id as RouteStrategyName];
}

/** The priority and random examples share a single 60/30/10 tier. */
export const STRATEGY_DIAGRAM_TARGETS = [
	{ label: 'A', weightPct: 60 },
	{ label: 'B', weightPct: 30 },
	{ label: 'C', weightPct: 10 },
] as const;
