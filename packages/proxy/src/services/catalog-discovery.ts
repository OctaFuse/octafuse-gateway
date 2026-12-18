/**
 * Public model catalog discovery: active routes → upstream protocols per route group,
 * plus client inbound surfaces (protocol + operation).
 * Used by `GET /catalog/models` (no API key; sanitized, no provider secrets).
 */
import {
	normalizeUpstreamProtocol,
	parseModelModalitiesJson,
	parsePricingProfile,
	UPSTREAM_PROTOCOLS,
	type DisplayDiscountGroup,
	type GatewayRepositories,
	type ParsedPricingProfile,
	type PublicActiveModelRouteRow,
	type UpstreamProtocol,
} from '@octafuse/core';
import {
	filterRouteGroupsByAllowlist,
	normalizePublicModelVendor,
	parseMetadata,
	parseTags,
} from '../lib/model-list-parse';
import { collectInboundSurfaces, type InboundSurface } from './inbound-surfaces';
import { buildModelDisplayDiscounts, loadPublicModelListContext } from './public-models';

export type CatalogDiscoveryModel = {
	id: string;
	display_name: string | null;
	vendor: string;
	context_window: number | null;
	max_tokens: number | null;
	pricing_profile: ParsedPricingProfile | null;
	/** 运营维护的展示标签，不含派生 Discount.* */
	tags: string[];
	route_groups: string[];
	protocols: UpstreamProtocol[];
	protocols_by_group: Record<string, UpstreamProtocol[]>;
	/** Client request entries (protocol + operation), same shape as `GET /v1/models` `inbound`. */
	inbound: InboundSurface[];
	recommended_protocol: UpstreamProtocol;
	input_modalities: string[] | null;
	output_modalities: string[] | null;
	released_at: string | null;
	discounts?: Record<string, DisplayDiscountGroup>;
	metadata?: Record<string, unknown>;
};

function normalizeRowRouteGroup(routeGroup: string | undefined): string {
	if (typeof routeGroup === 'string' && routeGroup.trim() !== '') {
		return routeGroup.trim();
	}
	return 'default';
}

function sortProtocols(protocols: Iterable<UpstreamProtocol>): UpstreamProtocol[] {
	const set = new Set(protocols);
	return UPSTREAM_PROTOCOLS.filter((p) => set.has(p));
}

export function resolveRecommendedProtocol(protocols: UpstreamProtocol[]): UpstreamProtocol {
	if (protocols.includes('anthropic') && protocols.length > 1) return 'anthropic';
	if (protocols.includes('gemini') && protocols.length > 1) return 'gemini';
	return protocols[0] ?? 'openai';
}

function buildProtocolsByGroup(
	routes: readonly Pick<PublicActiveModelRouteRow, 'status' | 'route_group' | 'upstream_protocol'>[]
): Record<string, UpstreamProtocol[]> {
	const byGroup = new Map<string, Set<UpstreamProtocol>>();
	for (const row of routes) {
		if (row.status !== 'active') continue;
		const group = normalizeRowRouteGroup(row.route_group);
		let protocols = byGroup.get(group);
		if (!protocols) {
			protocols = new Set();
			byGroup.set(group, protocols);
		}
		try {
			protocols.add(normalizeUpstreamProtocol(row.upstream_protocol));
		} catch {
			continue;
		}
	}
	const out: Record<string, UpstreamProtocol[]> = {};
	for (const [group, protocols] of byGroup) {
		out[group] = sortProtocols(protocols);
	}
	return out;
}

export async function listCatalogDiscoveryModels(
	repos: GatewayRepositories,
	options?: { routeGroups?: string[] | null }
): Promise<CatalogDiscoveryModel[]> {
	const { models, routesByModel, timezone } = await loadPublicModelListContext(repos);
	const allowedGroups = options?.routeGroups ?? null;

	const list: CatalogDiscoveryModel[] = [];
	for (const m of models) {
		const routes = routesByModel.get(m.id) ?? [];
		const fullProtocolsByGroup = buildProtocolsByGroup(routes);
		let routeGroups = Object.keys(fullProtocolsByGroup).sort((a, b) => a.localeCompare(b));

		if (allowedGroups != null) {
			routeGroups = filterRouteGroupsByAllowlist(routeGroups, allowedGroups);
			if (routeGroups.length === 0) {
				continue;
			}
		}

		const protocolsByGroup: Record<string, UpstreamProtocol[]> = {};
		const protocolUnion = new Set<UpstreamProtocol>();
		for (const group of routeGroups) {
			const protocols = fullProtocolsByGroup[group] ?? [];
			protocolsByGroup[group] = protocols;
			for (const p of protocols) {
				protocolUnion.add(p);
			}
		}

		const protocols = sortProtocols(protocolUnion);
		if (protocols.length === 0) {
			continue;
		}
		const inbound = collectInboundSurfaces(routes, routeGroups);

		const discounts = buildModelDisplayDiscounts({
			model: m,
			routes,
			timezone,
			allowedRouteGroups: routeGroups,
		});

		list.push({
			id: m.id,
			display_name: m.display_name,
			vendor: normalizePublicModelVendor(m.vendor),
			context_window: m.context_window,
			max_tokens: m.max_tokens,
			pricing_profile: parsePricingProfile(m.pricing_profile ?? undefined),
			tags: parseTags(m.tags),
			route_groups: routeGroups,
			discounts,
			protocols,
			protocols_by_group: protocolsByGroup,
			inbound,
			recommended_protocol: resolveRecommendedProtocol(protocols),
			input_modalities: parseModelModalitiesJson(m.input_modalities),
			output_modalities: parseModelModalitiesJson(m.output_modalities),
			released_at: m.released_at ?? null,
			metadata: parseMetadata(m.metadata),
		});
	}

	return list;
}
