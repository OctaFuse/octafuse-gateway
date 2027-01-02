import { EMPTY_GROUPED_SELECTION, isEmptyGroupedSelection, type GroupedSelection } from '@/lib/grouped-selection';
import type { RouteStrategyName } from '@octafuse/core';
import { parsePricingProfile } from '@octafuse/core/db/pricing-profile';
import { resolveModelKind } from '@octafuse/core/db/model-kind';
import {
	modelMatchesModalityFilter,
	type ModelInputModality,
	type ModelOutputModality,
} from '@octafuse/core/db/model-modalities';
import {
	DEFAULT_ROUTE_STRATEGY,
	isRouteStrategyName,
	parseModelRoutePolicy,
	routePolicyRuleKey,
} from '@octafuse/core/db/model-route-policy';
import { parseRoutePoolTierStrategies } from '@octafuse/core/db/route-pool-tier-strategies';
import { parseRoutePoolStickyConfig } from '@octafuse/core/db/route-pool-sticky-types';
import { composeRouteCustomParamsEnvelope, splitRouteCustomParams } from '@octafuse/core/route-custom-params';
import {
	listConfiguredCapabilities,
	parseProviderEndpoints,
	type ProviderEndpointCapability,
} from '@octafuse/core/provider-endpoints';
import {
	isDashScopeRealtimeAsrModelOperationCompatible,
	isRouteAdapterCompatible,
	GEMINI_EMBED_OPERATION,
	REQUEST_OPERATIONS_BY_PROTOCOL,
	ROUTE_ADAPTERS,
} from '@octafuse/core/route-topology';
import {
	PASSTHROUGH_ROUTE_ADAPTER,
	adaptersForModelKind,
	getAdapterByOptionKey,
	getAdapterByPresetIntent,
	isDashScopeAsyncFileAdapter,
	listSelectableAdapters,
	matchAdapterUpstreamModel,
	type AdapterModelMatch,
	requestOperationsFromRegistry,
	requestSurfacePath as requestSurfacePathFromRegistry,
	requiredCapabilitiesForUpstreamOperation,
	SURFACE_PATH_MODEL_PLACEHOLDER,
	upstreamOperationsFromRegistry,
	type AdapterDescriptor,
	type AdapterModelKind,
	type AdapterPresetIntent,
} from '@octafuse/core/adapters/registry';
import {
	findDailyWindowOverlap,
	coerceProviderFactorValidity,
	isProviderFactorActive,
	formatIsoWeekdaysHint,
	mergeScheduleSidesToSharedWindows,
	normalizeIsoWeekdays,
	normalizeScheduleFactor,
	parseHhMmToMinutes,
	parseRouteBaseFactors,
	parseRoutePricingSchedule,
	resolveProviderFactorValidity,
	scheduleWindowKey,
	type ProviderFactorValidity,
	type DailyScheduleWindow,
	type SharedScheduleWindow,
} from '@octafuse/core/db/pricing-schedule';
import { compareModelsByReleasedAtDesc } from '@/lib/model-catalog-sort';
import { getModelVendorLabel, normalizeModelVendorInput } from '@/lib/model-vendor';
import {
	compareProvidersByKindThenName,
	liveProviderAccountLabel,
	providerKindFilterKey,
	type ProviderKindSortable,
} from '@/lib/provider-kind';
import { compareRouteGroupsForDisplay, normalizeRouteGroup } from '@/lib/route-group-ui';
import { UPSTREAM_PROTOCOLS, isUpstreamProtocol, type UpstreamProtocol } from '@/lib/upstream-protocol';
import type { GatewayModelRoute } from '@/lib/types';
import type { TierPreview } from '../components/route-strategy/route-strategy-preview';
import type { RouteModelOption, RouteProviderOption } from './types';
import {
	DEFAULT_ROUTE_KIND_FILTER,
	FACTOR_CHIP_BASE,
	PROTOCOL_DISPLAY_LABEL,
	type RouteCustomHeaderRow,
	type RouteFormData,
	type RouteKindFilter,
	type RouteListRow,
	type RouteProtocolGroupSection,
	type RoutePolicyDialogState,
	type RouteScheduleFormSide,
	type RouteScheduleFormWindow,
	type RouteStrategySource,
} from './types';

export function compareRouteProtocolsForDisplay(a: string, b: string): number {
	const knownA = isUpstreamProtocol(a);
	const knownB = isUpstreamProtocol(b);
	if (knownA && knownB) {
		return (UPSTREAM_PROTOCOLS as readonly string[]).indexOf(a) - (UPSTREAM_PROTOCOLS as readonly string[]).indexOf(b);
	}
	if (knownA !== knownB) return knownA ? -1 : 1;
	return a.localeCompare(b, undefined, { sensitivity: 'base' });
}

export function getProtocolDisplayLabel(protocol: string): string {
	return PROTOCOL_DISPLAY_LABEL[protocol] ?? protocol;
}

/** 跨模型汇总时路径里的模型占位符（Gemini / DashScope 入口含 model）。 */
export { SURFACE_PATH_MODEL_PLACEHOLDER };

/** 将公开协议操作映射为客户端实际调用路径，避免把带点的操作名直接拼进 URL。 */
export function requestSurfacePath(protocol: string, operation: string, modelId?: string): string {
	return requestSurfacePathFromRegistry(protocol, operation, modelId);
}

/**
 * Request Logs 密集列表用协议端点：模型 ID 已另列，Gemini 不展开 `{model}:action`。
 * 是否流式由独立列展示，不写进路径。
 */
export function requestLogProtocolPath(protocol: string, operation: string): string {
	if (protocol === 'gemini') {
		return '/v1beta/models';
	}
	return requestSurfacePath(protocol, operation);
}

export type EffectiveRouteStrategy = {
	strategy: RouteStrategyName;
	source: RouteStrategySource;
	inherited: boolean;
};

/**
 * Mirrors the proxy's route strategy resolution order so the admin UI can show
 * both the configured value and the value that will actually take effect.
 *
 * When `priority` is provided, `poolTierStrategies[priority]` wins first
 * (source `'tier'`).
 */
export function resolveEffectiveRouteStrategy(params: {
	poolStrategy?: string | null;
	poolTierStrategies?: string | null;
	priority?: number;
	routePolicyRaw?: string | null;
	protocol: string;
	requestOperation?: string | null;
	routeGroup: string;
	globalStrategy?: string | null;
}): EffectiveRouteStrategy {
	if (params.priority !== undefined) {
		const tierMap = parseRoutePoolTierStrategies(params.poolTierStrategies);
		const tierStrategy = tierMap.get(params.priority);
		if (tierStrategy) {
			return { strategy: tierStrategy, source: 'tier', inherited: false };
		}
	}

	if (params.poolStrategy && isRouteStrategyName(params.poolStrategy)) {
		return {
			strategy: params.poolStrategy,
			source: 'pool',
			inherited: params.priority !== undefined,
		};
	}

	const policy = parseModelRoutePolicy(params.routePolicyRaw);
	const operation = params.requestOperation?.trim();
	if (operation && operation !== '*') {
		const operationStrategy = policy?.rules.get(
			routePolicyRuleKey(params.protocol, operation, params.routeGroup),
		)?.strategy;
		if (operationStrategy) {
			return {
				strategy: operationStrategy,
				source: 'modelOperation',
				inherited: true,
			};
		}
	}

	const protocolStrategy = policy?.rules.get(routePolicyRuleKey(params.protocol, null, params.routeGroup))?.strategy;
	if (protocolStrategy) {
		return {
			strategy: protocolStrategy,
			source: 'modelProtocol',
			inherited: true,
		};
	}
	if (policy?.strategy) {
		return { strategy: policy.strategy, source: 'model', inherited: true };
	}
	if (params.globalStrategy && isRouteStrategyName(params.globalStrategy)) {
		return {
			strategy: params.globalStrategy,
			source: 'global',
			inherited: true,
		};
	}
	return {
		strategy: DEFAULT_ROUTE_STRATEGY,
		source: 'default',
		inherited: true,
	};
}

export function protocolBadgeClass(protocol: string): string {
	if (protocol === 'openai') {
		return 'bg-emerald-50 text-emerald-800 ring-emerald-200';
	}
	if (protocol === 'anthropic') {
		return 'bg-orange-50 text-orange-800 ring-orange-200';
	}
	if (protocol === 'gemini') {
		return 'bg-gray-50 text-gray-900 ring-gray-200';
	}
	return 'bg-amber-50 text-amber-900 ring-amber-200';
}

type RouteSurfaceSummary = {
	id?: string;
	request_protocol?: string;
	request_operation?: string;
	status?: string;
};

function parseRouteSurfaces(raw: string | null | undefined): RouteSurfaceSummary[] {
	if (!raw) return [];
	try {
		const parsed = JSON.parse(raw) as unknown;
		return Array.isArray(parsed)
			? parsed.filter((entry): entry is RouteSurfaceSummary => Boolean(entry && typeof entry === 'object'))
			: [];
	} catch {
		return [];
	}
}

export function splitRoutesByProtocolAndRouteGroup<
	T extends {
		upstream_protocol: string;
		route_group?: string | null;
		route_pool_id?: string | null;
		pool_name?: string | null;
		pool_strategy?: string | null;
		pool_tier_strategies?: string | null;
		pool_sticky_enabled?: boolean | number | null;
		pool_sticky_idle_ttl_seconds?: number | null;
		surfaces?: string | null;
	},
>(routes: T[]): RouteProtocolGroupSection<T>[] {
	const bySection = new Map<string, RouteProtocolGroupSection<T>>();
	for (const r of routes) {
		const g = normalizeRouteGroup(r.route_group);
		const surfaces = parseRouteSurfaces(r.surfaces);
		const entries =
			surfaces.length > 0
				? surfaces
				: [
						{
							request_protocol: r.upstream_protocol,
							request_operation: '*',
							status: 'active',
						},
				  ];
		for (const surface of entries) {
			if (surface.status === 'disabled') continue;
			const protocol = String(surface.request_protocol ?? r.upstream_protocol)
				.trim()
				.toLowerCase();
			const requestOperation = String(surface.request_operation ?? '*');
			const key = `${r.route_pool_id ?? 'legacy'}\u0000${surface.id ?? `${protocol}:${requestOperation}`}\u0000${g}`;
			const sticky = parseRoutePoolStickyConfig({
				stickyEnabled: r.pool_sticky_enabled,
				stickyIdleTtlSeconds: r.pool_sticky_idle_ttl_seconds,
			});
			const section =
				bySection.get(key) ??
				{
					key,
					protocol,
					protocolLabel: getProtocolDisplayLabel(protocol),
					requestOperation,
					surfaceId: surface.id ?? null,
					poolId: r.route_pool_id ?? null,
					poolName: r.pool_name ?? null,
					poolStrategy: r.pool_strategy ?? null,
					poolTierStrategies: r.pool_tier_strategies ?? null,
					poolStickyEnabled: sticky.enabled,
					poolStickyIdleTtlSeconds: sticky.idleTtlSeconds,
					group: g,
					routes: [],
			};
			section.routes.push(r);
			bySection.set(key, section);
		}
	}
	return [...bySection.values()].sort((a, b) => {
		const protocolCmp = compareRouteProtocolsForDisplay(a.protocol, b.protocol);
		if (protocolCmp !== 0) return protocolCmp;
		return compareRouteGroupsForDisplay(a.group, b.group);
	});
}

export type RequestSurfaceGroup<T = RouteListRow> = {
	key: string;
	protocol: string;
	protocolLabel: string;
	requestOperation: string;
	sections: RouteProtocolGroupSection<T>[];
};

export function requestSurfaceGroupKey(protocol: string, requestOperation: string): string {
	return `${protocol}\u0000${requestOperation}`;
}

export function groupSectionsByRequestSurface<T>(
	sections: RouteProtocolGroupSection<T>[],
): RequestSurfaceGroup<T>[] {
	const groups = new Map<string, RequestSurfaceGroup<T>>();
	for (const section of sections) {
		const key = requestSurfaceGroupKey(section.protocol, section.requestOperation);
		const group =
			groups.get(key) ??
			{
				key,
				protocol: section.protocol,
				protocolLabel: section.protocolLabel,
				requestOperation: section.requestOperation,
				sections: [],
			};
		group.sections.push(section);
		groups.set(key, group);
	}
	return [...groups.values()].sort((a, b) => {
		const protocolCmp = compareRouteProtocolsForDisplay(a.protocol, b.protocol);
		if (protocolCmp !== 0) return protocolCmp;
		return a.requestOperation.localeCompare(b.requestOperation, undefined, { sensitivity: 'base' });
	});
}

export type RoutePrioritySortContext = {
	providersById: ReadonlyMap<string, ProviderKindSortable>;
	locale: string;
	customKindLabel: string;
};

type PriorityLayerRoute = Pick<GatewayModelRoute, 'weight' | 'provider_id' | 'id'> & {
	provider_name?: string | null;
};

function providerForPrioritySort(
	route: PriorityLayerRoute,
	providersById: ReadonlyMap<string, ProviderKindSortable>,
): ProviderKindSortable {
	const provider = providersById.get(route.provider_id);
	const snapshotName = route.provider_name?.trim() || route.provider_id;
	if (!provider) return { name: snapshotName, kind: '' };
	return {
		name: provider.name?.trim() || snapshotName,
		kind: provider.kind,
		kind_labels: provider.kind_labels,
	};
}

/** Same-priority layer: weight DESC, then provider kind and account name (independent of enabled status). */
export function compareRoutesWithinPriorityLayer(
	a: PriorityLayerRoute,
	b: PriorityLayerRoute,
	context: RoutePrioritySortContext,
): number {
	const dw = (b.weight ?? 1) - (a.weight ?? 1);
	if (dw !== 0) return dw;
	const byProvider = compareProvidersByKindThenName(
		providerForPrioritySort(a, context.providersById),
		providerForPrioritySort(b, context.providersById),
		context.locale,
		context.customKindLabel,
	);
	if (byProvider !== 0) return byProvider;
	return a.id.localeCompare(b.id, context.locale, { sensitivity: 'base' });
}

export function compareModelRoutesForCardDisplay(
	a: Pick<GatewayModelRoute, 'upstream_protocol' | 'priority' | 'weight' | 'provider_id' | 'id'> & {
		provider_name?: string | null;
	},
	b: Pick<GatewayModelRoute, 'upstream_protocol' | 'priority' | 'weight' | 'provider_id' | 'id'> & {
		provider_name?: string | null;
	},
	context: RoutePrioritySortContext,
): number {
	const knownA = isUpstreamProtocol(a.upstream_protocol);
	const knownB = isUpstreamProtocol(b.upstream_protocol);
	if (knownA && knownB) {
		const ia = (UPSTREAM_PROTOCOLS as readonly string[]).indexOf(a.upstream_protocol);
		const ib = (UPSTREAM_PROTOCOLS as readonly string[]).indexOf(b.upstream_protocol);
		if (ia !== ib) return ia - ib;
	} else if (knownA !== knownB) {
		return knownA ? -1 : 1;
	} else {
		const protoCmp = a.upstream_protocol.localeCompare(b.upstream_protocol, undefined, {
			sensitivity: 'base',
		});
		if (protoCmp !== 0) return protoCmp;
	}
	const dp = b.priority - a.priority;
	if (dp !== 0) return dp;
	return compareRoutesWithinPriorityLayer(a, b, context);
}

export function compareModelVendorsForDisplay(a: string, b: string): number {
	if (a === 'other') return 1;
	if (b === 'other') return -1;
	return getModelVendorLabel(a).localeCompare(getModelVendorLabel(b), undefined, {
		sensitivity: 'base',
	});
}

export function formatFactorValue(n: number): string {
	if (!Number.isFinite(n)) return '—';
	if (Number.isInteger(n)) return String(n);
	return String(Number(n.toFixed(6)));
}

export function formatFactorValueForChip(n: number): string {
	return formatFactorValue(n);
}

export function formatFactorMultiplier(value: number): string {
	return `×${formatFactorValue(value)}`;
}

export function formatFactorMultiplierForChip(value: number): string {
	return formatFactorMultiplier(value);
}

export function chargedFactorTooltip(value: number | null): string {
	if (value == null) {
		return 'Charged factor: not set · customer billing multiplier vs catalog price';
	}
	return `Charged factor: ${formatFactorMultiplier(value)} · customer billing multiplier vs catalog price`;
}

export function meteredFactorTooltip(value: number | null): string {
	if (value == null) {
		return 'Metered factor: not set · provider cost multiplier vs catalog price';
	}
	return `Metered factor: ${formatFactorMultiplier(value)} · provider cost multiplier vs catalog price`;
}

export type RouteFactorKind = 'charged' | 'metered';

export type RouteFactorLevel = 'invalid' | 'zero' | 'veryLow' | 'low' | 'baseline' | 'high' | 'veryHigh';

/**
 * Keep small pricing fluctuations visually quiet, then increase emphasis when a
 * factor moves farther away from the catalog baseline.
 */
export function factorLevelForValue(n: number): RouteFactorLevel {
	if (!Number.isFinite(n) || n < 0) return 'invalid';
	if (n === 0) return 'zero';
	if (n < 0.8) return 'veryLow';
	if (n < 0.95) return 'low';
	if (n <= 1.05) return 'baseline';
	if (n <= 1.2) return 'high';
	return 'veryHigh';
}

export function factorChipClassForValue(n: number, kind: RouteFactorKind): string {
	const level = factorLevelForValue(n);
	if (level === 'invalid' || level === 'zero') {
		return `${FACTOR_CHIP_BASE} bg-rose-100 text-rose-950 ring-rose-300/90`;
	}
	if (level === 'baseline') {
		return `${FACTOR_CHIP_BASE} bg-zinc-100 text-zinc-700 ring-zinc-200/90`;
	}
	if (level === 'veryHigh') {
		return `${FACTOR_CHIP_BASE} bg-rose-100 text-rose-950 ring-rose-300/90`;
	}
	if (level === 'high') {
		return `${FACTOR_CHIP_BASE} bg-amber-100 text-amber-950 ring-amber-300/90`;
	}

	if (kind === 'charged') {
		return level === 'veryLow'
			? `${FACTOR_CHIP_BASE} bg-orange-100 text-orange-950 ring-orange-300/90`
			: `${FACTOR_CHIP_BASE} bg-sky-100 text-sky-900 ring-sky-300/90`;
	}
	return level === 'veryLow'
		? `${FACTOR_CHIP_BASE} bg-emerald-200 text-emerald-950 ring-emerald-400/80`
		: `${FACTOR_CHIP_BASE} bg-emerald-100 text-emerald-900 ring-emerald-300/90`;
}

/** Provider factor chip: neutral at ×1; otherwise distinguish active and inactive values. */
export function providerFactorChipClass(n: number, active: boolean): string {
	if (!Number.isFinite(n) || n < 0) return `${FACTOR_CHIP_BASE} bg-rose-100 text-rose-950 ring-rose-300/90`;
	if (n === 1) return `${FACTOR_CHIP_BASE} bg-zinc-100 text-zinc-700 ring-zinc-200/90`;
	return active
		? `${FACTOR_CHIP_BASE} bg-violet-100 text-violet-900 ring-violet-300/90`
		: `${FACTOR_CHIP_BASE} bg-zinc-100 text-zinc-500 ring-zinc-200/90 opacity-80`;
}

/** Base factors only; schedule windows may change the effective relationship. */
export function hasBasePricingInversion(charged: number, metered: number): boolean {
	return (
		Number.isFinite(charged) && Number.isFinite(metered) && charged >= 0 && metered >= 0 && charged + 1e-6 < metered
	);
}

function parseNonNegativeFactorText(text: string, fieldLabel: string): number {
	const trimmed = text.trim();
	const n = trimmed === '' ? 1 : Number(trimmed);
	if (!Number.isFinite(n) || n < 0) {
		throw new Error(`${fieldLabel} must be a number ≥ 0`);
	}
	return n;
}

/** Preview each row's factors at the current date, before the catalog multiplier. */
export function previewRouteBillingFactors(
	factors: Pick<RouteFormData, 'charged_factor' | 'metered_factor' | 'provider_factor'>,
	validity: ProviderFactorValidity,
	now: Date,
	scheduled = false
): { charged: number | null; metered: number | null; provider: number | null; providerInactive: boolean } {
	const resolved = resolveProviderFactorValidity(
		{ providerStartsAt: null, providerExpiresAt: null, providerWindowInvalid: false },
		{ start: '00:00', end: '24:00', factor: 1, validity }
	);
	const parse = (value: string, requireValue: boolean) => {
		if (requireValue && !value.trim()) return null;
		try {
			return parseNonNegativeFactorText(value, 'Factor');
		} catch {
			return null;
		}
	};
	const providerInactive = !isProviderFactorActive(resolved, now);
	const provider = resolved.providerWindowInvalid
		? null
		: providerInactive
		? 1
		: parse(factors.provider_factor, false);
	const combine = (value: string) => {
		const factor = parse(value, scheduled);
		if (provider == null || factor == null) return null;
		const product = provider * factor;
		return Number.isFinite(product) ? Number(product.toPrecision(12)) : null;
	};
	return {
		charged: combine(factors.charged_factor),
		metered: combine(factors.metered_factor),
		provider,
		providerInactive,
	};
}

function parseSharedWindowFactor(text: string, fieldLabel: string, index: number): number {
	const factor = text.trim() === '' ? Number.NaN : Number(text.trim());
	if (!Number.isFinite(factor) || factor < 0) {
		throw new Error(`Schedule window ${index + 1}: ${fieldLabel} must be a number ≥ 0`);
	}
	return factor;
}

function parseOptionalIsoTimestamp(text: string | undefined, fieldLabel: string): string | undefined {
	const trimmed = text?.trim() ?? '';
	if (trimmed === '') {
		return undefined;
	}
	const parsed = new Date(trimmed);
	if (Number.isNaN(parsed.getTime())) {
		throw new Error(`${fieldLabel} must be an ISO-8601 timestamp`);
	}
	return parsed.toISOString();
}

/** Materialize inherited route-level default dates before editing, so each visible row is independent. */
export function independentProviderWindows(form: RouteFormData, windows: RouteScheduleFormWindow[]) {
	return windows.map((w) => ({ ...w, provider_validity: w.provider_validity ?? {
		...(form.provider_factor_starts_at ? { starts_at: form.provider_factor_starts_at } : {}),
		...(form.provider_factor_expires_at ? { expires_at: form.provider_factor_expires_at } : {}),
	} }));
}

export function buildRoutePriceOverride(formData: RouteFormData): Record<string, unknown> {
	const chargedFactor = parseNonNegativeFactorText(formData.charged_factor, 'Charged factor');
	const meteredFactor = parseNonNegativeFactorText(formData.metered_factor, 'Metered factor');
	const providerFactor = parseNonNegativeFactorText(formData.provider_factor, 'Provider factor');
	const startsAt = parseOptionalIsoTimestamp(formData.provider_factor_starts_at, 'Provider factor start');
	const expiresAt = parseOptionalIsoTimestamp(formData.provider_factor_expires_at, 'Provider factor end');
	if (startsAt && expiresAt && startsAt >= expiresAt) {
		throw new Error('Provider factor start must be earlier than end');
	}
	const scheduleWindows = validateSharedScheduleWindows(formData.schedule_windows, providerFactor);
	const priceOverride: Record<string, unknown> = {
		charged_factor: chargedFactor,
		metered_factor: meteredFactor,
	};
	if (providerFactor !== 1 || startsAt || expiresAt) {
		priceOverride.provider_factor = providerFactor;
	}
	if (startsAt) {
		priceOverride.provider_factor_starts_at = startsAt;
	}
	if (expiresAt) {
		priceOverride.provider_factor_expires_at = expiresAt;
	}
	if (scheduleWindows.length > 0) {
		const providerSide = scheduleWindows.some(
			(w) => w.provider_factor !== providerFactor || w.provider_validity !== undefined
		);
		priceOverride.schedule = {
			mode: 'override',
			charged: scheduleWindows.map((w) => persistScheduleSideWindow(w, w.charged_factor)),
			metered: scheduleWindows.map((w) => persistScheduleSideWindow(w, w.metered_factor)),
			...(providerSide
				? {
						provider: scheduleWindows.map((w) => ({
							...persistScheduleSideWindow(w, w.provider_factor),
							...(w.provider_validity !== undefined ? { validity: w.provider_validity } : {}),
						})),
				  }
				: {}),
		};
	}
	return priceOverride;
}

export function formatRoutePriceOverridePreview(formData: RouteFormData): {
	ok: true;
	text: string;
} | { ok: false; text: string } {
	try {
		return { ok: true, text: JSON.stringify(buildRoutePriceOverride(formData), null, 2) };
	} catch (error) {
		return {
			ok: false,
			text: error instanceof Error ? error.message : String(error),
		};
	}
}

function persistableScheduleDays(days: number[] | undefined): number[] | undefined {
	if (!days || days.length === 0) {
		return undefined;
	}
	const normalized = normalizeIsoWeekdays(days);
	if (normalized === null) {
		return undefined;
	}
	return normalized;
}

function persistScheduleSideWindow(
	w: Pick<SharedScheduleWindow, 'start' | 'end' | 'days'>,
	factor: number,
): DailyScheduleWindow {
	const days = persistableScheduleDays(w.days);
	return days ? { start: w.start, end: w.end, factor, days } : { start: w.start, end: w.end, factor };
}

function parseFormScheduleDays(days: number[] | undefined, index: number): number[] | undefined {
	if (!days || days.length === 0) {
		return undefined;
	}
	const normalized = normalizeIsoWeekdays(days);
	if (normalized === null) {
		throw new Error(`Schedule window ${index + 1}: days must be a non-empty unique array of integers 1–7`);
	}
	return normalized;
}

function validateSharedScheduleWindows(
	windows: RouteScheduleFormSide,
	providerFallback: number,
): SharedScheduleWindow[] {
	const cleaned: SharedScheduleWindow[] = [];
	for (let i = 0; i < windows.length; i++) {
		const w = windows[i]!;
		const start = String(w.start ?? '').trim();
		const end = String(w.end ?? '').trim();
		if (!start || !end) {
			throw new Error(`Schedule window ${i + 1}: start and end are required (HH:mm)`);
		}
		const startMinutes = parseHhMmToMinutes(start);
		const endMinutes = parseHhMmToMinutes(end);
		if (startMinutes == null || startMinutes === 24 * 60 || endMinutes == null || startMinutes === endMinutes) {
			throw new Error(
				`Schedule window ${i + 1}: start must be HH:mm, end may also be 24:00, and duration must be non-zero`,
			);
		}
		const days = parseFormScheduleDays(w.days, i);
		const validity =
			w.provider_validity === undefined ? undefined : coerceProviderFactorValidity(w.provider_validity);
		if (validity && !validity.ok) throw new Error(`Schedule window ${i + 1}: ${validity.message}`);
		cleaned.push({
			start,
			end,
			charged_factor: parseSharedWindowFactor(w.charged_factor, 'Charged factor', i),
			metered_factor: parseSharedWindowFactor(w.metered_factor, 'Metered factor', i),
			provider_factor:
				w.provider_factor == null || w.provider_factor.trim() === ''
					? providerFallback
					: parseSharedWindowFactor(w.provider_factor, 'Provider factor', i),
			...(days ? { days } : {}),
			...(validity?.ok ? { provider_validity: validity.validity } : {}),
		});
	}
	const overlap = findDailyWindowOverlap(
		cleaned.map((w) => ({ start: w.start, end: w.end, factor: w.charged_factor, days: w.days })),
	);
	if (overlap) {
		throw new Error(`Schedule: ${overlap}`);
	}
	return cleaned;
}

export function formatScheduleFactorText(n: number): string {
	return String(normalizeScheduleFactor(n));
}

export function catalogScheduleWindowsFromModel(
	model: RouteModelOption | undefined | null
): DailyScheduleWindow[] {
	return parsePricingProfile(model?.pricing_profile ?? undefined)?.schedule ?? [];
}

export function alignRouteScheduleWindowsToCatalog(
	catalog: DailyScheduleWindow[],
	existing: RouteScheduleFormWindow[],
	defaultFactor = '1',
	defaultProviderFactor = defaultFactor,
): RouteScheduleFormWindow[] {
	if (catalog.length === 0) {
		return existing;
	}
	const byKey = new Map(existing.map((w) => [scheduleWindowKey(w), w]));
	return catalog.map((w) => {
		const prev = byKey.get(scheduleWindowKey(w));
		return {
			start: w.start,
			end: w.end,
			days: w.days ? [...w.days] : [],
			charged_factor: prev?.charged_factor ?? defaultFactor,
			metered_factor: prev?.metered_factor ?? defaultFactor,
			provider_factor: prev?.provider_factor ?? defaultProviderFactor,
			...(prev?.provider_validity !== undefined ? { provider_validity: { ...prev.provider_validity } } : {}),
		};
	});
}

export function emptyCustomHeaderRows(): RouteCustomHeaderRow[] {
	return [];
}

export function customHeaderRowsHaveValues(rows: RouteCustomHeaderRow[]): boolean {
	return rows.some((row) => row.name.trim().length > 0 || row.value.trim().length > 0);
}

/** 将 `custom_params` JSON 拆成请求体编辑区、HTTP 头行与分侧强制覆盖。 */
export function parseCustomParamsForm(raw: string | null | undefined): {
	custom_params_json: string;
	custom_headers: RouteCustomHeaderRow[];
	custom_params_force_override_headers: boolean;
	custom_params_force_override_body: boolean;
} {
	const empty = {
		custom_params_json: '',
		custom_headers: emptyCustomHeaderRows(),
		custom_params_force_override_headers: false,
		custom_params_force_override_body: false,
	};
	const text = raw?.trim() ?? '';
	if (!text) return empty;
	try {
		const parsed = JSON.parse(text) as unknown;
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
			return { ...empty, custom_params_json: text };
		}
		const split = splitRouteCustomParams(parsed as Record<string, unknown>);
		const bodyJson = Object.keys(split.body).length > 0 ? JSON.stringify(split.body, null, 2) : '';
		const headerRows = Object.entries(split.extraHeaders).map(([name, value]) => ({ name, value }));
		return {
			custom_params_json: bodyJson,
			custom_headers: headerRows.length > 0 ? headerRows : emptyCustomHeaderRows(),
			custom_params_force_override_headers: split.forceOverrideHeaders,
			custom_params_force_override_body: split.forceOverrideBody,
		};
	} catch {
		return { ...empty, custom_params_json: text };
	}
}

/** 把表单的请求体 JSON、头行与分侧强制覆盖合成信封。空则返回 null。 */
export function composeCustomParamsJson(
	bodyJson: string,
	headers: RouteCustomHeaderRow[],
	forceOverride?: { headers?: boolean; body?: boolean },
): string | null {
	const extraHeaders: Record<string, string> = {};
	for (const row of headers) {
		const name = row.name.trim();
		if (!name) continue;
		extraHeaders[name] = row.value;
	}

	const bodyText = bodyJson.trim();
	let body: Record<string, unknown> = {};
	if (bodyText) {
		const parsed = JSON.parse(bodyText) as unknown;
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
			throw new Error('custom_params must be a JSON object');
		}
		body = { ...(parsed as Record<string, unknown>) };
	}

	const envelope = composeRouteCustomParamsEnvelope({
		body,
		extraHeaders,
		forceOverrideHeaders: forceOverride?.headers,
		forceOverrideBody: forceOverride?.body,
	});
	return envelope ? JSON.stringify(envelope) : null;
}

/** Configuration availability only; this is not a live upstream health check. */
export function isRouteConfigurationAvailable(
	route: Pick<RouteListRow, 'status'>,
	provider: Pick<RouteProviderOption, 'status'> | undefined,
): boolean {
	return route.status === 'active' && provider?.status !== 'disabled';
}

/** Summarize effective custom fields without exposing header or body values. */
export function summarizeRouteCustomParams(raw: string | null | undefined) {
	let parsed: Record<string, unknown> | null = null;
	try {
		parsed = JSON.parse(raw ?? 'null') as Record<string, unknown> | null;
	} catch {
		// Invalid legacy JSON is ignored by the runtime as well.
	}
	const split = splitRouteCustomParams(parsed);
	return {
		headers: Object.keys(split.extraHeaders).length > 0,
		body: Object.keys(split.body).length > 0,
		forceOverrideHeaders: split.forceOverrideHeaders,
		forceOverrideBody: split.forceOverrideBody,
	};
}

export function routeHasCustomParamsForceOverride(raw: string | null | undefined): boolean {
	const parsed = parseCustomParamsForm(raw);
	return parsed.custom_params_force_override_headers || parsed.custom_params_force_override_body;
}

export function buildFormDataFromRoute(route: GatewayModelRoute, models: RouteModelOption[]): RouteFormData {
	const factors = parseRouteBaseFactors(route.price_override ?? null);
	const schedule = parseRoutePricingSchedule(route.price_override);
	const existingWindows = resolveRouteScheduleDisplay(route.price_override).map((w) => ({
		start: w.start,
		end: w.end,
		charged_factor: formatScheduleFactorText(w.charged_factor),
		metered_factor: formatScheduleFactorText(w.metered_factor),
		provider_factor: formatScheduleFactorText(w.provider_factor),
		...(w.provider_validity !== undefined
			? { provider_validity: { ...w.provider_validity } }
			: factors.providerStartsAt || factors.providerExpiresAt
			? {
					provider_validity: {
						...(factors.providerStartsAt ? { starts_at: factors.providerStartsAt } : {}),
						...(factors.providerExpiresAt ? { expires_at: factors.providerExpiresAt } : {}),
					},
			  }
			: {}),
		days: w.days ?? [],
	}));
	const catalog = catalogScheduleWindowsFromModel(models.find((m) => m.id === route.model_id));
	const alignedWindows = alignRouteScheduleWindowsToCatalog(
		catalog,
		existingWindows,
		'1',
		String(factors.providerFactor)
	);
	// Display merging may combine adjacent equal-rate rows. Restore exact catalog rows when editing,
	// including their independent validity, instead of replacing them with default multipliers.
	if (catalog.length > 0) {
		for (const window of alignedWindows) {
			const key = scheduleWindowKey(window);
			for (const [side, base] of [
				['charged', factors.chargedFactor],
				['metered', factors.meteredFactor],
				['provider', factors.providerFactor],
			] as const) {
				const match = schedule[side].find((w) => scheduleWindowKey(w) === key);
				if (match)
					window[`${side}_factor`] = formatScheduleFactorText(
						match.factor * (schedule.mode === 'multiply' ? base : 1)
					);
			}
			const provider = schedule.provider.find((w) => scheduleWindowKey(w) === key);
			if (provider?.validity !== undefined) window.provider_validity = { ...provider.validity };
		}
	}
	return {
		model_id: route.model_id,
		provider_id: route.provider_id,
		provider_model_name: route.provider_model_name,
		request_protocol: (() => {
			const [surface] = parseRouteSurfaces(route.surfaces);
			return typeof surface?.request_protocol === 'string' && isUpstreamProtocol(surface.request_protocol)
				? surface.request_protocol
				: isUpstreamProtocol(route.upstream_protocol)
				? route.upstream_protocol
				: 'openai';
		})(),
		request_operation: parseRouteSurfaces(route.surfaces)[0]?.request_operation ?? '*',
		upstream_protocol: (isUpstreamProtocol(route.upstream_protocol)
			? route.upstream_protocol
			: 'openai') as UpstreamProtocol,
		upstream_operation: route.upstream_operation ?? '*',
		adapter: route.adapter ?? 'passthrough',
		priority: route.priority,
		weight: Number(route.weight ?? 1) || 1,
		...parseCustomParamsForm(route.custom_params),
		route_group: route.route_group ?? 'default',
		charged_factor: String(factors.chargedFactor),
		metered_factor: String(factors.meteredFactor),
		provider_factor: String(factors.providerFactor),
		provider_factor_starts_at: factors.providerStartsAt ?? '',
		provider_factor_expires_at: factors.providerExpiresAt ?? '',
		schedule_windows: alignedWindows,
	};
}

export function buildRouteSavePayload(
	formData: RouteFormData,
	editingRoute: GatewayModelRoute | null,
): Record<string, unknown> {
	const priceOverride = buildRoutePriceOverride(formData);

	const payload: Record<string, unknown> = {
		model_id: formData.model_id,
		provider_id: formData.provider_id,
		provider_model_name: formData.provider_model_name,
		request_protocol: formData.request_protocol,
		request_operation: formData.request_operation,
		upstream_protocol: formData.upstream_protocol,
		upstream_operation: formData.upstream_operation,
		adapter: formData.adapter,
		priority: formData.priority,
		weight: Math.max(1, Math.floor(Number(formData.weight) || 1)),
		route_group: formData.route_group.trim() || 'default',
		price_override: JSON.stringify(priceOverride),
		custom_params: composeCustomParamsJson(formData.custom_params_json, formData.custom_headers, {
			headers: formData.custom_params_force_override_headers,
			body: formData.custom_params_force_override_body,
		}),
	};
	if (!editingRoute) {
		payload.status = 'inactive';
	}
	return payload;
}

/** 向量专属 public operation：非向量模型的候选需排除。 */
const EMBEDDING_REQUEST_OPERATIONS: ReadonlySet<string> = new Set(['embeddings', GEMINI_EMBED_OPERATION]);

export function modelKindForModel(model: RouteModelOption | undefined): AdapterModelKind {
	return model ? resolveModelKind(model) : 'llm';
}

function sortOperationsForProtocol(protocol: UpstreamProtocol, operations: readonly string[]): string[] {
	const order = REQUEST_OPERATIONS_BY_PROTOCOL[protocol] as readonly string[];
	return [...operations].sort((a, b) => {
		const ia = order.indexOf(a);
		const ib = order.indexOf(b);
		return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
	});
}

function filterRealtimeOperations(operations: readonly string[], providerModelName: string): string[] {
	if (!providerModelName.trim()) return [...operations];
	return operations.filter((operation) =>
		isDashScopeRealtimeAsrModelOperationCompatible(providerModelName, operation),
	);
}

/** Public operations that make sense for the selected model modality. */
export function requestOperationsForModel(
	model: RouteModelOption | undefined,
	protocol: UpstreamProtocol,
	providerModelName = '',
): readonly string[] {
	const kind = modelKindForModel(model);
	if (model && (kind !== 'llm' || protocol === 'openai')) {
		const operations = requestOperationsFromRegistry(protocol, kind);
		if (kind === 'asr' && protocol === 'dashscope') {
			return filterRealtimeOperations(operations, providerModelName);
		}
		return operations;
	}
	// 非向量模型：向量入口（OpenAI embeddings / Gemini models.embed）不应出现在候选里。
	return REQUEST_OPERATIONS_BY_PROTOCOL[protocol].filter((operation) => !EMBEDDING_REQUEST_OPERATIONS.has(operation));
}

export type DashScopeAsrRoutePreset = 'flash-convert' | 'flash-passthrough' | 'filetrans';
export type DashScopeTtsRoutePreset = 'realtime' | 'nonrealtime';
export type DashScopeImageRoutePreset = 'qwen' | 'wan';

/**
 * 将 DashScope ASR 的用户意图转换为完整路由拓扑。
 * flash 转换保持 OpenAI 兼容入口；透传使用原生 multimodal HTTP；filetrans 走异步 submit/poll。
 */
const ASR_PRESET_INTENT: Record<DashScopeAsrRoutePreset, AdapterPresetIntent> = {
	'flash-convert': 'dashscope-asr-flash-convert',
	'flash-passthrough': 'dashscope-asr-flash-passthrough',
	filetrans: 'dashscope-asr-filetrans',
};

export function applyAdapterDescriptorToForm(
	formData: RouteFormData,
	descriptor: AdapterDescriptor,
): RouteFormData {
	return {
		...formData,
		request_protocol: descriptor.request.protocol,
		request_operation: descriptor.request.operation,
		upstream_protocol: descriptor.upstream.protocol,
		upstream_operation: descriptor.upstream.operations[0] ?? descriptor.request.operation,
		adapter: descriptor.id,
	};
}

export function applyDashScopeAsrRoutePreset(formData: RouteFormData, preset: DashScopeAsrRoutePreset): RouteFormData {
	const descriptor = getAdapterByPresetIntent(ASR_PRESET_INTENT[preset]);
	if (!descriptor) return formData;
	return applyAdapterDescriptorToForm(formData, descriptor);
}

/**
 * 将 DashScope TTS 的用户意图转换为完整路由拓扑。
 * 非实时模式保持 OpenAI 兼容入口，实时模式使用网关原生 DashScope WSS 入口。
 */
const TTS_PRESET_INTENT: Record<DashScopeTtsRoutePreset, AdapterPresetIntent> = {
	nonrealtime: 'dashscope-tts-nonrealtime',
	realtime: 'dashscope-tts-realtime',
};

export function applyDashScopeTtsRoutePreset(formData: RouteFormData, preset: DashScopeTtsRoutePreset): RouteFormData {
	const descriptor = getAdapterByPresetIntent(TTS_PRESET_INTENT[preset]);
	if (!descriptor) return formData;
	return applyAdapterDescriptorToForm(formData, descriptor);
}

const IMAGE_PRESET_INTENT: Record<DashScopeImageRoutePreset, AdapterPresetIntent> = {
	qwen: 'dashscope-image-qwen',
	wan: 'dashscope-image-wan',
};

export function applyDashScopeImageRoutePreset(
	formData: RouteFormData,
	preset: DashScopeImageRoutePreset,
): RouteFormData {
	const descriptor = getAdapterByPresetIntent(IMAGE_PRESET_INTENT[preset]);
	if (!descriptor) return formData;
	return applyAdapterDescriptorToForm(formData, descriptor);
}

/**
 * Provider-side operations supported by both the provider endpoint config and
 * the selected model modality. A protocol base enables its standard derived
 * capabilities; otherwise only explicitly configured capability URLs qualify.
 */
function routeProviderCapabilities(provider: RouteProviderOption, protocol: UpstreamProtocol): readonly ProviderEndpointCapability[] {
	if (provider.capabilities) return provider.capabilities[protocol] ?? [];
	const endpoints = parseProviderEndpoints(provider);
	return endpoints[protocol] ? listConfiguredCapabilities(endpoints, protocol) : [];
}

export function upstreamOperationsForProviderModel(
	provider: RouteProviderOption | undefined,
	model: RouteModelOption | undefined,
	protocol: UpstreamProtocol,
	providerModelName = '',
): readonly string[] {
	if (!provider) return [];
	const providerOperations = routeProviderCapabilities(provider, protocol);
	const capabilities = new Set(providerOperations);

	const kind = modelKindForModel(model);
	if (model && kind !== 'llm') {
		const listed = sortOperationsForProtocol(protocol, upstreamOperationsFromRegistry(protocol, kind));
		const operations = listed.filter((operation) => {
			const required = requiredCapabilitiesForUpstreamOperation(protocol, operation);
			return required.every((capability) => capabilities.has(capability as ProviderEndpointCapability));
		});
		if (kind === 'asr') {
			return filterRealtimeOperations(operations, providerModelName);
		}
		return operations;
	}
	const modelOperations = new Set(requestOperationsForModel(model, protocol));
	return providerOperations.filter((operation) => modelOperations.has(operation));
}

export type AdapterOptionAvailability = {
	descriptor: AdapterDescriptor;
	available: boolean;
	missingCapabilities: readonly string[];
	modelMatch: AdapterModelMatch;
};

export type AdapterOptionList = {
	options: AdapterOptionAvailability[];
	/** 供应商模型名没有命中任何带规则的可用适配器，下拉已回退为全部可用项。 */
	modelUnrecognized: boolean;
};

export function listAdapterOptionsForModel(
	model: RouteModelOption | undefined,
	provider: RouteProviderOption | undefined,
	providerModelName = '',
): AdapterOptionList {
	const kind = modelKindForModel(model);
	const capabilitiesByProtocol = new Map<string, ReadonlySet<string>>();
	if (provider) {
		for (const protocol of UPSTREAM_PROTOCOLS) {
			capabilitiesByProtocol.set(protocol, new Set(routeProviderCapabilities(provider, protocol)));
		}
	}
	const options = adaptersForModelKind(kind).map((descriptor) => {
		const capabilities = capabilitiesByProtocol.get(descriptor.upstream.protocol);
		const missingCapabilities = provider
			? descriptor.requiredUpstreamCapabilities.filter((capability) => !capabilities?.has(capability))
			: descriptor.requiredUpstreamCapabilities;
		return {
			descriptor,
			available: missingCapabilities.length === 0 && Boolean(provider),
			missingCapabilities,
			modelMatch: matchAdapterUpstreamModel(descriptor, providerModelName),
		};
	});
	const available = options.filter((option) => option.available);
	const hasCompatible = available.some((option) => option.modelMatch !== 'mismatch');
	const hasModelRules = available.some((option) => option.modelMatch !== 'generic');
	return {
		options,
		modelUnrecognized: providerModelName.trim().length > 0 && !hasCompatible && hasModelRules,
	};
}

export function resolveAdapterOptionKey(
	formData: Pick<RouteFormData, 'adapter' | 'request_protocol' | 'request_operation' | 'upstream_protocol' | 'upstream_operation'>,
	modelKind?: AdapterModelKind,
	providerModelName = '',
): string | null {
	const matches = listSelectableAdapters().filter(
		(descriptor) =>
			descriptor.id === formData.adapter &&
			descriptor.request.protocol === formData.request_protocol &&
			descriptor.request.operation === formData.request_operation &&
			descriptor.upstream.protocol === formData.upstream_protocol &&
			descriptor.upstream.operations.includes(formData.upstream_operation),
	);
	const named = providerModelName.trim();
	if (named) {
		const matched = matches.find((descriptor) => matchAdapterUpstreamModel(descriptor, named) === 'match');
		if (matched) return matched.optionKey;
	}
	const preferred = modelKind ? matches.find((descriptor) => descriptor.modelKind === modelKind) : undefined;
	return preferred?.optionKey ?? matches[0]?.optionKey ?? null;
}

export function applyAdapterOptionToForm(formData: RouteFormData, optionKey: string): RouteFormData {
	const descriptor = getAdapterByOptionKey(optionKey);
	if (!descriptor) return formData;
	return applyAdapterDescriptorToForm(formData, descriptor);
}

/**
 * 当前对外协议与上游对不上任何可用适配器时，套用最匹配的适配器。
 * 透传会把两边写成同一协议；转换适配器则保留它声明的对外入口。
 */
export function alignRouteFormAdapter(
	formData: RouteFormData,
	model: RouteModelOption | undefined,
	provider: RouteProviderOption | undefined,
): RouteFormData {
	if (!model || !provider) return formData;
	const { options, modelUnrecognized } = listAdapterOptionsForModel(
		model,
		provider,
		formData.provider_model_name,
	);
	const currentKey = resolveAdapterOptionKey(formData, modelKindForModel(model), formData.provider_model_name);
	const current = options.find((option) => option.descriptor.optionKey === currentKey);
	const providerModelNamed = formData.provider_model_name.trim().length > 0;
	const currentFits =
		current?.available === true &&
		(!providerModelNamed || modelUnrecognized || current.modelMatch !== 'mismatch');
	if (currentFits) return formData;
	const candidates = options.filter((option) => {
		if (!option.available) return false;
		if (!providerModelNamed || modelUnrecognized) return true;
		return option.modelMatch !== 'mismatch';
	});
	const preferred =
		candidates.find((option) => option.modelMatch === 'match') ??
		candidates.find((option) => option.modelMatch === 'generic') ??
		candidates[0];
	if (!preferred) return formData;
	return applyAdapterDescriptorToForm(formData, preferred.descriptor);
}

function formatPythonLiteral(value: unknown): string {
	if (value === null) return 'None';
	if (typeof value === 'boolean') return value ? 'True' : 'False';
	if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'None';
	if (typeof value === 'string') return JSON.stringify(value);
	if (Array.isArray(value)) return `[${value.map((item) => formatPythonLiteral(item)).join(', ')}]`;
	if (value != null && typeof value === 'object') {
		const entries = Object.entries(value as Record<string, unknown>).map(([key, item]) => {
			const renderedKey = JSON.stringify(key);
			return `${renderedKey}: ${formatPythonLiteral(item)}`;
		});
		return `{${entries.join(', ')}}`;
	}
	return 'None';
}

/** OpenAI 转换适配器的 Python 调用示例。透传和非 OpenAI 入口返回 null。 */
export function buildOpenAiAdapterCallSample(
	descriptor: Pick<AdapterDescriptor, 'id' | 'request' | 'extraBodyExample'>,
	modelId = 'your-model',
): string | null {
	if (descriptor.id === PASSTHROUGH_ROUTE_ADAPTER || descriptor.request.protocol !== 'openai') return null;
	const model = JSON.stringify(modelId);
	const extra = descriptor.extraBodyExample ? formatPythonLiteral(descriptor.extraBodyExample) : null;
	const extraLine = extra ? `,\n    extra_body=${extra}` : '';
	if (isDashScopeAsyncFileAdapter(descriptor.id)) {
		return `import os
import httpx

response = httpx.post(
    os.environ["OCTAFUSE_BASE_URL"].rstrip("/") + "/audio/transcriptions",
    headers={"Authorization": "Bearer " + os.environ["OCTAFUSE_API_KEY"]},
    files={
        "model": (None, ${model}),
        "file_url": (None, "https://example.com/audio.mp3"),
    },
    timeout=300,
)
response.raise_for_status()
print(response.json())`;
	}
	if (descriptor.request.operation === 'images.generations') {
		return `client.images.generate(\n    model=${model},\n    prompt="a red apple"${extraLine},\n)`;
	}
	if (descriptor.request.operation === 'images.edits') {
		return `client.images.edit(\n    model=${model},\n    image=open("input.png", "rb"),\n    prompt="change the background to sunset"${extraLine},\n)`;
	}
	if (descriptor.request.operation === 'audio.speech') {
		return `client.audio.speech.create(\n    model=${model},\n    input="Hello",\n    voice="YOUR_VOICE_ID"${descriptor.id === 'dashscope-tts-qwen' ? ',\n    response_format="wav"' : ''}${extraLine},\n)`;
	}
	if (descriptor.request.operation === 'audio.transcriptions') {
		return `client.audio.transcriptions.create(\n    model=${model},\n    file=open("audio.mp3", "rb")${extraLine},\n)`;
	}
	return null;
}

/** 下拉项后缀：透传只标 request；转换标 request → upstream。 */
export function adapterOptionMappingSuffix(descriptor: AdapterDescriptor): string {
	const from = `${descriptor.request.protocol}/${descriptor.request.operation}`;
	if (descriptor.id === 'passthrough') {
		return ` · ${from}`;
	}
	const to = descriptor.upstream.operations
		.map((operation) => `${descriptor.upstream.protocol}/${operation}`)
		.join(', ');
	return ` · ${from} → ${to}`;
}

/** 返回能精确连接当前对外端点与上游目标的 adapter。 */
export function compatibleAdaptersForRoute(
	input: Pick<RouteFormData, 'request_protocol' | 'request_operation' | 'upstream_protocol' | 'upstream_operation'>,
): readonly string[] {
	return ROUTE_ADAPTERS.filter((adapter) =>
		isRouteAdapterCompatible({
			adapter,
			requestProtocol: input.request_protocol,
			requestOperation: input.request_operation,
			upstreamProtocol: input.upstream_protocol,
			upstreamOperation: input.upstream_operation,
		}),
	);
}

export function buildTierStrategyDialog(
	modelTitle: string,
	section: RouteProtocolGroupSection<RouteListRow>,
	priority: number,
	routePolicyRaw: string | null | undefined,
	globalStrategy: string | null
): RoutePolicyDialogState {
	const { protocol, protocolLabel, requestOperation, group, poolId, poolStrategy, poolTierStrategies } = section;
	return {
		modelId: section.routes[0]?.model_id ?? '',
		modelTitle,
		protocol,
		protocolLabel,
		routeGroup: group,
		requestOperation,
		poolId,
		poolStrategy,
		poolTierStrategies,
		routePolicyRaw,
		globalStrategy,
		priority,
		savedOverride: poolId ? parseRoutePoolTierStrategies(poolTierStrategies).get(priority) ?? '' : '',
	};
}

export function hasOperationStrategy(protocol: string, group: string, routePolicyRaw?: string | null) {
	if (!routePolicyRaw || !isUpstreamProtocol(protocol)) return false;
	const policy = parseModelRoutePolicy(routePolicyRaw);
	return REQUEST_OPERATIONS_BY_PROTOCOL[protocol].some(operation =>
		policy?.rules.has(routePolicyRuleKey(protocol, operation, group)));
}

export function resolveTierInheritance(
	dialog: RoutePolicyDialogState,
	requestOperation = dialog.requestOperation,
): Pick<EffectiveRouteStrategy, 'strategy' | 'source'> {
	const { protocol, routeGroup, poolStrategy, routePolicyRaw, globalStrategy } = dialog;
	// Legacy rows without a pool display the protocol rule read-only, as before.
	if (!dialog.poolId) {
		const rule = parseModelRoutePolicy(routePolicyRaw)?.rules.get(routePolicyRuleKey(protocol, null, routeGroup));
		if (rule) return { strategy: rule.strategy, source: 'modelProtocol' };
	}
	return resolveEffectiveRouteStrategy({ poolStrategy, routePolicyRaw, protocol, requestOperation, routeGroup, globalStrategy });
}

function tierPreviewOperations(dialog: RoutePolicyDialogState, routes: readonly RouteListRow[], model?: RouteModelOption) {
	const { protocol, requestOperation, modelId, routeGroup } = dialog;
	if (requestOperation !== '*' || !isUpstreamProtocol(protocol)) return [requestOperation];

	// An active exact surface wins before the proxy checks whether its targets are enabled.
	const exact = new Set<string>();
	const operations = new Set(requestOperationsForModel(model, protocol));
	for (const route of routes) {
		if (route.model_id !== modelId || normalizeRouteGroup(route.route_group).toLowerCase() !== routeGroup.toLowerCase()) continue;
		if (route.pool_status && route.pool_status !== 'active') continue;
		if (route.route_pool_id === dialog.poolId && route.upstream_protocol === protocol &&
			route.upstream_operation && route.upstream_operation !== '*') {
			operations.add(route.upstream_operation);
		}
		for (const surface of parseRouteSurfaces(route.surfaces)) {
			if (surface.status === 'active' && surface.request_protocol?.toLowerCase() === protocol && surface.request_operation) {
				exact.add(surface.request_operation);
			}
		}
	}
	return [...operations].filter(operation => !exact.has(operation));
}

/** Use the full route list because catalog filters can hide other targets in this tier. */
export function buildTierPreviews(
	dialog: RoutePolicyDialogState,
	routes: readonly RouteListRow[],
	providerMeta: ReadonlyMap<string, RouteProviderOption>,
	model?: RouteModelOption,
) {
	const { modelId, protocol, routeGroup, poolId, priority } = dialog;
	const candidates = routes.filter(route => {
		if (route.priority !== priority || (route.route_pool_id ?? null) !== poolId) return false;
		if (route.pool_status && route.pool_status !== 'active') return false;
		if (!poolId) {
			if (route.model_id !== modelId) return false;
			if (normalizeRouteGroup(route.route_group).toLowerCase() !== routeGroup.toLowerCase()) return false;
		}
		const provider = providerMeta.get(route.provider_id);
		return isRouteConfigurationAvailable(route, provider) && provider?.has_api_key !== false;
	});

	const preview = (operation: string, targets: TierPreview['targets']) => ({
		operation,
		tier: { modelId, protocol, routeGroup, targets },
		inherited: resolveTierInheritance(dialog, operation),
	});
	const previews = tierPreviewOperations(dialog, routes, model).map(operation => {
		const targets = [];
		for (const route of candidates) {
			const upstreamProtocol = route.upstream_protocol.trim().toLowerCase();
			if (!isUpstreamProtocol(protocol) || !isUpstreamProtocol(upstreamProtocol)) continue;
			if (!isRouteAdapterCompatible({
				adapter: route.adapter ?? PASSTHROUGH_ROUTE_ADAPTER,
				requestProtocol: protocol,
				requestOperation: operation,
				upstreamProtocol,
				upstreamOperation: route.upstream_operation ?? '*',
			})) continue;
			targets.push({
				providerId: route.provider_id,
				name: providerMeta.get(route.provider_id)?.name?.trim() || route.provider_name?.trim() || route.provider_id,
				weight: typeof route.weight === 'number' && route.weight > 0 ? route.weight : 1,
			});
		}
		return preview(operation, targets);
	}).filter(item => item.tier.targets.length);

	if (!previews.length) return [preview(dialog.requestOperation, [])];
	// A fully wildcard tier normally has just one distribution for all operations.
	if (previews.length === 1) return previews;
	const [first] = previews;
	const targetsKey = JSON.stringify(first.tier.targets);
	if (previews.every(({ tier, inherited }) =>
		inherited.strategy === first.inherited.strategy && inherited.source === first.inherited.source &&
		JSON.stringify(tier.targets) === targetsKey
	)) return [{ ...first, operation: '*' }];
	return previews;
}

export function buildTierStrategyPatch(
	dialog: Pick<RoutePolicyDialogState, 'priority' | 'poolTierStrategies'>,
	value: string
) {
	const tiers = parseRoutePoolTierStrategies(dialog.poolTierStrategies);
	const next = value.trim().toLowerCase();
	if (isRouteStrategyName(next)) tiers.set(dialog.priority, next);
	else tiers.delete(dialog.priority);
	return { tier_strategies: tiers.size ? Object.fromEntries(tiers) : null };
}

export type RouteModelGroup = {
	model_id: string;
	title: string;
	groupRoutes: RouteListRow[];
	activeCount: number;
	vendor: string;
};

export function modelMatchesKindFilter(meta: RouteModelOption | undefined, filterKind: RouteKindFilter): boolean {
	if (filterKind === 'all') return true;
	if (!meta) {
		return filterKind === 'llm';
	}
	return resolveModelKind(meta) === filterKind;
}

/** Normalize API tags (string[] or JSON string) for route card display. */
export function parseModelTagsList(meta: RouteModelOption | undefined): string[] {
	if (!meta) return [];
	const raw = (meta as { tags?: unknown }).tags;
	if (Array.isArray(raw)) {
		return raw.map((t) => String(t).trim()).filter(Boolean);
	}
	if (typeof raw === 'string' && raw.trim()) {
		try {
			const parsed = JSON.parse(raw) as unknown;
			if (Array.isArray(parsed)) {
				return parsed.map((t) => String(t).trim()).filter(Boolean);
			}
		} catch {
			// ignore
		}
	}
	return [];
}

export function buildRoutesByModel(params: {
	routes: RouteListRow[];
	models: RouteModelOption[];
	modelMeta: Map<string, RouteModelOption>;
	filterModels?: GroupedSelection;
	filterProviders?: GroupedSelection;
	providers?: Array<Pick<RouteProviderOption, 'id' | 'name' | 'kind' | 'kind_labels'>>;
	locale?: string;
	customKindLabel?: string;
	filterRouteGroup: string;
	filterStatus: string;
	filterKind?: RouteKindFilter;
	filterInputModalities?: readonly ModelInputModality[];
	filterOutputModalities?: readonly ModelOutputModality[];
	searchQuery?: string;
}): RouteModelGroup[] {
	const {
		routes,
		models,
		modelMeta,
		filterModels = EMPTY_GROUPED_SELECTION,
		filterProviders = EMPTY_GROUPED_SELECTION,
		providers = [],
		locale = 'en',
		customKindLabel = 'Custom',
		filterRouteGroup,
		filterStatus,
		filterKind = DEFAULT_ROUTE_KIND_FILTER,
		filterInputModalities = [],
		filterOutputModalities = [],
		searchQuery = '',
	} = params;
	const searchTerms = searchQuery.toLowerCase().trim().split(/\s+/).filter(Boolean);
	const providerKindById = new Map(providers.map((provider) => [provider.id, provider.kind]));
	const routeSortContext: RoutePrioritySortContext = {
		providersById: new Map(providers.map((provider) => [provider.id, provider])),
		locale,
		customKindLabel,
	};

	const modelIds = new Set(filterModels.items);
	const modelVendors = new Set(filterModels.groups);
	const providerIds = new Set(filterProviders.items);
	const providerKinds = new Set(filterProviders.groups);
	const modelMatchesSelection = (modelId: string) =>
		isEmptyGroupedSelection(filterModels) || modelIds.has(modelId) ||
		modelVendors.has(normalizeModelVendorInput(modelMeta.get(modelId)?.vendor));
	const providerMatchesSelection = (providerId: string) =>
		isEmptyGroupedSelection(filterProviders) || providerIds.has(providerId) ||
		(providerKindById.has(providerId) && providerKinds.has(providerKindFilterKey(providerKindById.get(providerId))));

	const modelMatchesKind = (modelId: string) => modelMatchesKindFilter(modelMeta.get(modelId), filterKind);
	const modelMatchesModalities = (modelId: string) =>
		modelMatchesModalityFilter(modelMeta.get(modelId), {
			input: filterInputModalities,
			output: filterOutputModalities,
		});

	const routeByModelId = new Map<string, RouteListRow[]>();
	for (const r of routes) {
		if (!modelMatchesSelection(r.model_id)) continue;
		if (!modelMatchesKind(r.model_id)) continue;
		if (!modelMatchesModalities(r.model_id)) continue;
		if (!providerMatchesSelection(r.provider_id)) continue;
		if (filterStatus && r.status !== filterStatus) continue;
		if (filterRouteGroup && normalizeRouteGroup(r.route_group) !== filterRouteGroup) continue;
		const list = routeByModelId.get(r.model_id) ?? [];
		list.push(r);
		routeByModelId.set(r.model_id, list);
	}

	for (const list of routeByModelId.values()) {
		list.sort((a, b) => compareModelRoutesForCardDisplay(a, b, routeSortContext));
	}

	const candidateModelIds = new Set<string>();
	for (const model of models) {
		if (!modelMatchesSelection(model.id)) continue;
		if (!modelMatchesKind(model.id)) continue;
		if (!modelMatchesModalities(model.id)) continue;
		candidateModelIds.add(model.id);
	}
	for (const route of routes) {
		if (!modelMatchesSelection(route.model_id)) continue;
		if (!modelMatchesKind(route.model_id)) continue;
		if (!modelMatchesModalities(route.model_id)) continue;
		candidateModelIds.add(route.model_id);
	}

	const hasRouteLevelFilter = Boolean(!isEmptyGroupedSelection(filterProviders) || filterStatus || filterRouteGroup);
	const entries = [...candidateModelIds].sort((idA, idB) => {
		const nameA = modelMeta.get(idA)?.display_name || idA;
		const nameB = modelMeta.get(idB)?.display_name || idB;
		return nameA.localeCompare(nameB, undefined, { sensitivity: 'base' });
	});

	return entries
		.map((model_id) => {
			const groupRoutes = routeByModelId.get(model_id) ?? [];
			if (hasRouteLevelFilter && groupRoutes.length === 0) {
				return null;
			}
			const active = groupRoutes.filter((r) => r.status === 'active').length;
			const meta = modelMeta.get(model_id);
			const title = meta?.display_name || groupRoutes[0]?.model_name || model_id;
			const vendor = normalizeModelVendorInput(meta?.vendor);
			const searchText = [model_id, title, ...groupRoutes.flatMap(route => [
				route.provider_model_name, route.provider_name, route.model_name,
				routeSortContext.providersById?.get(route.provider_id)?.name,
			])].filter(Boolean).join(' ').toLowerCase();
			if (!searchTerms.every(term => searchText.includes(term))) return null;
			return { model_id, title, groupRoutes, activeCount: active, vendor };
		})
		.filter((group): group is RouteModelGroup => group !== null);
}

export type SurfaceCatalogModel = {
	card: RouteModelGroup;
	sections: RouteProtocolGroupSection<RouteListRow>[];
};

export type SurfaceCatalogGroup = {
	key: string;
	protocol: string;
	protocolLabel: string;
	requestOperation: string;
	models: SurfaceCatalogModel[];
};

export type RouteSurfaceCatalogData = {
	surfaces: SurfaceCatalogGroup[];
	unrouted: RouteModelGroup[];
};

export function buildRouteSurfaceCatalog(cards: RouteModelGroup[]): RouteSurfaceCatalogData {
	const surfaces = new Map<string, SurfaceCatalogGroup>();
	const unrouted: RouteModelGroup[] = [];

	for (const card of cards) {
		const sections = splitRoutesByProtocolAndRouteGroup(card.groupRoutes);
		const grouped = groupSectionsByRequestSurface(sections);
		if (grouped.length === 0) {
			unrouted.push(card);
			continue;
		}
		for (const surface of grouped) {
			const existing =
				surfaces.get(surface.key) ??
				{
					key: surface.key,
					protocol: surface.protocol,
					protocolLabel: surface.protocolLabel,
					requestOperation: surface.requestOperation,
					models: [],
				};
			existing.models.push({ card, sections: surface.sections });
			surfaces.set(surface.key, existing);
		}
	}

	const sorted = [...surfaces.values()].sort((a, b) => {
		const protocolCmp = compareRouteProtocolsForDisplay(a.protocol, b.protocol);
		if (protocolCmp !== 0) return protocolCmp;
		return a.requestOperation.localeCompare(b.requestOperation, undefined, { sensitivity: 'base' });
	});

	return { surfaces: sorted, unrouted };
}

export function sortRouteCards(
	routesByModel: RouteModelGroup[],
	modelMeta: Map<string, RouteModelOption>,
): RouteModelGroup[] {
	return [...routesByModel].sort((a, b) => {
		const ma = modelMeta.get(a.model_id);
		const mb = modelMeta.get(b.model_id);
		return compareModelsByReleasedAtDesc(
			ma ?? { id: a.model_id, display_name: a.title },
			mb ?? { id: b.model_id, display_name: b.title },
		);
	});
}

export function buildVendorFilterOptions(params: {
	models: RouteModelOption[];
	routes: RouteListRow[];
	modelMeta: Map<string, RouteModelOption>;
}) {
	const { models, routes, modelMeta } = params;
	const routeCountByVendor = new Map<string, number>();
	for (const r of routes) {
		const key = normalizeModelVendorInput(modelMeta.get(r.model_id)?.vendor);
		routeCountByVendor.set(key, (routeCountByVendor.get(key) ?? 0) + 1);
	}
	const keys = new Set<string>();
	for (const m of models) {
		keys.add(normalizeModelVendorInput(m.vendor));
	}
	for (const key of routeCountByVendor.keys()) {
		keys.add(key);
	}
	return [...keys]
		.sort((a, b) => {
			if (a === 'other') return 1;
			if (b === 'other') return -1;
			return a.localeCompare(b, undefined, { sensitivity: 'base' });
		})
		.map((key) => ({
			key,
			label: getModelVendorLabel(key),
			count: routeCountByVendor.get(key) ?? 0,
		}));
}

export function buildRouteCardVendorGroups(
	routeCards: RouteModelGroup[],
	filterVendor: string,
): Array<{ vendor: string; cards: RouteModelGroup[]; showHeader: boolean }> {
	if (filterVendor) {
		return [{ vendor: filterVendor, cards: routeCards, showHeader: false }];
	}

	const byVendor = new Map<string, RouteModelGroup[]>();
	for (const card of routeCards) {
		const list = byVendor.get(card.vendor) ?? [];
		list.push(card);
		byVendor.set(card.vendor, list);
	}

	return [...byVendor.keys()].sort(compareModelVendorsForDisplay).map((vendor) => ({
		vendor,
		cards: byVendor.get(vendor)!,
		showHeader: true,
	}));
}

export function buildActiveFilterSummary(params: {
	filterStatus: string;
	filterRouteGroup: string;
	filterVendor: string;
	filterProviderId: string;
	filterProviderKindLabel?: string;
	providers: RouteProviderOption[];
	locale: string;
	customKindLabel: string;
}): string[] {
	const {
		filterStatus,
		filterRouteGroup,
		filterVendor,
		filterProviderId,
		filterProviderKindLabel,
		providers,
		locale,
		customKindLabel,
	} = params;
	const parts: string[] = [];
	if (filterStatus) parts.push(filterStatus === 'active' ? 'Active' : 'Inactive');
	if (filterRouteGroup) parts.push(`Group: ${filterRouteGroup}`);
	if (filterVendor) parts.push(getModelVendorLabel(filterVendor));
	if (filterProviderKindLabel) parts.push(filterProviderKindLabel);
	if (filterProviderId) {
		const p = providers.find((x) => x.id === filterProviderId);
		parts.push(p ? liveProviderAccountLabel(p, locale, customKindLabel, filterProviderId) : filterProviderId);
	}
	return parts;
}

export function createInitialRouteForm(models: RouteModelOption[], presetModelId?: string): RouteFormData {
	const presetModel = presetModelId ? models.find((model) => model.id === presetModelId) : undefined;
	const presetKind = presetModel ? resolveModelKind(presetModel) : 'llm';
	const defaultOperation =
		presetKind === 'embedding'
			? 'embeddings'
			: presetKind === 'image'
			? 'images.generations'
			: presetKind === 'asr'
			? 'audio.transcriptions'
			: presetKind === 'tts'
			? 'audio.speech'
			: 'chat';
	return {
		model_id: presetModelId ?? '',
		provider_id: '',
		provider_model_name: '',
		request_protocol: 'openai',
		request_operation: defaultOperation,
		upstream_protocol: 'openai',
		upstream_operation: defaultOperation,
		adapter: 'passthrough',
		priority: 0,
		weight: 1,
		custom_params_json: '',
		custom_headers: emptyCustomHeaderRows(),
		custom_params_force_override_headers: false,
		custom_params_force_override_body: false,
		route_group: 'default',
		charged_factor: '1',
		metered_factor: '1',
		provider_factor: '1',
		provider_factor_starts_at: '',
		provider_factor_expires_at: '',
		schedule_windows: alignRouteScheduleWindowsToCatalog(
			catalogScheduleWindowsFromModel(presetModel),
			[]
		),
	};
}

function formatScheduleTime(value: string): string {
	const hhmm = value.length >= 5 ? value.slice(0, 5) : value;
	if (hhmm === '24:00') return '24:00';
	const match = /^(\d{2}):([0-5]\d)$/.exec(hhmm);
	if (!match) return hhmm;
	return `${Number(match[1])}:${match[2]}`;
}

export function formatScheduleRange(start: string, end: string): string {
	return `${formatScheduleTime(start)}-${formatScheduleTime(end)}`;
}

export type ScheduleWindowGroup = {
	ranges: string[];
	factor: number;
};

function formatScheduleRangeWithDays(start: string, end: string, days?: number[]): string {
	const range = formatScheduleRange(start, end);
	const daysHint = formatIsoWeekdaysHint(days);
	return daysHint ? `${daysHint} ${range}` : range;
}

export function groupScheduleWindows(windows: DailyScheduleWindow[]): ScheduleWindowGroup[] {
	const groups: ScheduleWindowGroup[] = [];
	for (const w of windows) {
		const range = formatScheduleRangeWithDays(w.start, w.end, w.days);
		const last = groups[groups.length - 1];
		if (last && last.factor === w.factor) {
			last.ranges.push(range);
		} else {
			groups.push({ ranges: [range], factor: w.factor });
		}
	}
	return groups;
}

export function scheduleWindowShapeKey(windows: DailyScheduleWindow[]): string {
	return windows
		.map((w) => `${w.start.slice(0, 5)}|${w.end.slice(0, 5)}|${(w.days ?? []).join('.')}`)
		.join(',');
}

/** Format schedule windows for tooltips, e.g. `9:00-12:00, 14:00-18:00 ×2`. */
export function formatScheduleWindowsHint(windows: DailyScheduleWindow[]): string | null {
	const groups = groupScheduleWindows(windows);
	if (groups.length === 0) return null;
	return groups
		.map((g) => `${g.ranges.join(', ')} ${formatFactorMultiplier(g.factor)}`)
		.join(' · ');
}

/** 列表 / 表单共用：把存量叠乘 bake 成对标准价的有效倍率。 */
export function resolveRouteScheduleDisplay(
	priceOverride: string | null | undefined,
): SharedScheduleWindow[] {
	const factors = parseRouteBaseFactors(priceOverride ?? null);
	const schedule = parseRoutePricingSchedule(priceOverride ?? null);
	return mergeScheduleSidesToSharedWindows(schedule.charged, schedule.metered, {
		mode: schedule.mode,
		chargedBase: factors.chargedFactor,
		meteredBase: factors.meteredFactor,
		provider: schedule.provider,
		providerBase: factors.providerFactor,
	});
}

export type ProviderFactorTiming = 'scheduled' | 'active' | 'expired';

/** 列表用：未配置供应商倍率时返回 null。 */
export function providerFactorTiming(
	priceOverride: string | null | undefined,
	now: Date = new Date(),
	window?: SharedScheduleWindow
): ProviderFactorTiming | null {
	const factors = parseRouteBaseFactors(priceOverride ?? null);
	const validity = resolveProviderFactorValidity(
		factors,
		window
			? {
					start: window.start,
					end: window.end,
					factor: window.provider_factor,
					...(window.provider_validity !== undefined ? { validity: window.provider_validity } : {}),
			  }
			: null
	);
	const configured =
		(window?.provider_factor ?? factors.providerFactor) !== 1 ||
		validity.providerStartsAt != null ||
		validity.providerExpiresAt != null ||
		validity.providerWindowInvalid;
	if (!configured) {
		return null;
	}
	if (validity.providerWindowInvalid) {
		return 'expired';
	}
	if (isProviderFactorActive(validity, now)) {
		return 'active';
	}
	if (validity.providerStartsAt != null && Date.parse(validity.providerStartsAt) > now.getTime()) {
		return 'scheduled';
	}
	return 'expired';
}

export function formatSharedScheduleWindowsHint(windows: SharedScheduleWindow[]): string | null {
	if (windows.length === 0) return null;
	return windows
		.map((w) => {
			const range = formatScheduleRangeWithDays(w.start, w.end, w.days);
			const same = w.charged_factor === w.metered_factor && w.provider_factor === 1;
			if (same) {
				return `${range} ${formatFactorMultiplier(w.charged_factor)}`;
			}
			const provider =
				w.provider_factor === 1 ? '' : ` · P ${formatFactorMultiplier(w.provider_factor)}`;
			return `${range} C ${formatFactorMultiplier(w.charged_factor)} · M ${formatFactorMultiplier(w.metered_factor)}${provider}`;
		})
		.join(' · ');
}
