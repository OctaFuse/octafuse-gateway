/**
 * 对外目录折扣：从模型官方时段 + 代表路由 `price_override` 派生前台展示用 factor。
 * 不参与计费；计费仍走 usage-tracker。
 * `GET /catalog/models` 只返回本结构；`GET /v1/models` 与 `GET /admin/users/:id/display-discounts` 再按用户倍率叠一层（见 {@link applyUserChargedFactorToDisplayDiscounts}）。
 */
import { parsePricingProfile } from './pricing-profile';
import {
	formatLocalHhMm,
	formatLocalIsoWeekday,
	isEveryIsoWeekday,
	nextIsoWeekday,
	normalizeScheduleFactor,
	isProviderFactorActive,
	parseHhMmToMinutes,
	parseRouteBaseFactors,
	parseRoutePricingSchedule,
	resolveEffectiveRouteFactor,
	resolveProviderFactorValidity,
	resolveRouteEffectiveFactors,
	mergeScheduleSidesToSharedWindows,
	windowCoversLocal,
	effectiveIsoWeekdays,
	type DailyScheduleWindow,
	type RoutePricingScheduleMode,
} from './pricing-schedule';
import {
	DEFAULT_USER_CHARGED_COST_FACTOR_MODE,
	type UserChargedCostFactorMode,
} from '../lib/user-charged-cost-factor-mode';
import { resolveCombinedChargedFactor } from './user-charged-cost-factors';

export type DisplayDiscountKind = 'flat' | 'schedule';

export type DisplayDiscountWindow = {
	start?: string;
	end?: string;
	days?: number[];
	catalog_factor: number;
	route_factor: number;
	composite_factor: number;
};

export type DisplayDiscountProviderFactor = {
	base: number;
	/** 当刻供应商倍率（含分时；不在有效期内为 1）。 */
	effective: number;
	active: boolean;
	starts_at: string | null;
	expires_at: string | null;
};

export type DisplayDiscountGroup = {
	timezone: string;
	kind: DisplayDiscountKind;
	schedule_mode: RoutePricingScheduleMode;
	route: { priority: number; weight: number };
	current: DisplayDiscountWindow;
	windows: DisplayDiscountWindow[];
	/**
	 * 路由配置了供应商倍率（基数不是 1、有有效期或有分时）时返回。
	 * `route_factor` 已乘上当刻 `effective`。
	 */
	provider_factor: DisplayDiscountProviderFactor | null;
};

export type DisplayDiscountRouteInput = {
	status: string;
	priority: number;
	weight?: number;
	route_group?: string | null;
	price_override: string | null;
};

const MINUTES_PER_DAY = 24 * 60;

export function normalizeDisplayRouteGroup(routeGroup?: string | null): string {
	const g = routeGroup?.trim();
	return g && g.length > 0 ? g : 'default';
}

export function formatDisplayDiscountLabel(composite: number): string {
	if (!Number.isFinite(composite) || composite <= 0 || composite >= 1) {
		return '';
	}
	const percent = (1 - composite) * 100;
	const percentLabel = Number.isInteger(percent) ? percent.toString() : percent.toFixed(1).replace(/\.0$/, '');
	return `-${percentLabel}%`;
}

export type PickRepresentativeRouteContext = {
	pricingProfileJson?: string | null;
	timezone: string;
	now?: Date;
};

/**
 * `status=active` 时按 priority DESC、同层 weight DESC 取代表路由。
 * 两者仍并列且提供了计价上下文时，取当刻 `current.composite_factor` 最小的一条；倍率相同则保持原顺序。
 */
export function pickRepresentativeRoute<T extends DisplayDiscountRouteInput>(
	routes: readonly T[],
	context?: PickRepresentativeRouteContext
): T | null {
	const active = routes.filter((r) => r.status === 'active');
	if (active.length === 0) {
		return null;
	}

	let bestPriority = Number.NEGATIVE_INFINITY;
	for (const row of active) {
		const priority = row.priority ?? 0;
		if (priority > bestPriority) {
			bestPriority = priority;
		}
	}
	const atPriority = active.filter((row) => (row.priority ?? 0) === bestPriority);

	let bestWeight = Number.NEGATIVE_INFINITY;
	for (const row of atPriority) {
		const weight = row.weight ?? 1;
		if (weight > bestWeight) {
			bestWeight = weight;
		}
	}
	const tied = atPriority.filter((row) => (row.weight ?? 1) === bestWeight);
	const first = tied[0];
	if (!first) {
		return null;
	}
	if (tied.length === 1 || !context) {
		return first;
	}

	let best = first;
	let bestFactor = currentCompositeFactor(first, context);
	for (let i = 1; i < tied.length; i++) {
		const row = tied[i]!;
		const factor = currentCompositeFactor(row, context);
		if (factor < bestFactor) {
			best = row;
			bestFactor = factor;
		}
	}
	return best;
}

function currentCompositeFactor(
	row: DisplayDiscountRouteInput,
	context: PickRepresentativeRouteContext
): number {
	return buildDisplayDiscountForRoute({
		pricingProfileJson: context.pricingProfileJson,
		priceOverrideJson: row.price_override,
		timezone: context.timezone,
		priority: row.priority ?? 0,
		weight: row.weight ?? 1,
		now: context.now,
	}).current.composite_factor;
}

function formatMinutesToHhMm(minutes: number): string {
	if (minutes >= MINUTES_PER_DAY) {
		return '24:00';
	}
	const h = Math.floor(minutes / 60);
	const m = minutes % 60;
	return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function windowToDaySegments(w: DailyScheduleWindow): Array<{ start: number; end: number }> {
	const startM = parseHhMmToMinutes(w.start);
	const endM = parseHhMmToMinutes(w.end);
	if (startM == null || endM == null) {
		return [];
	}
	if (startM < endM) {
		return [{ start: startM, end: endM }];
	}
	return [
		{ start: startM, end: MINUTES_PER_DAY },
		{ start: 0, end: endM },
	];
}

function mergeAdjacentDailyWindows(windows: DailyScheduleWindow[]): DailyScheduleWindow[] {
	const sorted = [...windows].sort((a, b) => {
		const as = parseHhMmToMinutes(a.start) ?? 0;
		const bs = parseHhMmToMinutes(b.start) ?? 0;
		return as - bs;
	});
	const out: DailyScheduleWindow[] = [];
	for (const w of sorted) {
		const last = out[out.length - 1];
		if (last && last.end === w.start && last.factor === w.factor && isEveryIsoWeekday(last.days) && isEveryIsoWeekday(w.days)) {
			last.end = w.end;
		} else {
			out.push({ ...w });
		}
	}
	return out;
}

function mergeGapWindowsByDays(windows: DailyScheduleWindow[]): DailyScheduleWindow[] {
	const grouped = new Map<string, { window: DailyScheduleWindow; days: Set<number> }>();
	for (const w of windows) {
		const key = `${w.start}|${w.end}|${w.factor}`;
		const days = effectiveIsoWeekdays(w.days);
		const existing = grouped.get(key);
		if (existing) {
			for (const day of days) existing.days.add(day);
			continue;
		}
		grouped.set(key, { window: { start: w.start, end: w.end, factor: w.factor }, days: new Set(days) });
	}
	const out: DailyScheduleWindow[] = [];
	for (const { window, days } of grouped.values()) {
		const sorted = [...days].sort((a, b) => a - b);
		if (sorted.length === 7) {
			out.push(window);
		} else {
			out.push({ ...window, days: sorted });
		}
	}
	return out;
}

/**
 * 目录（或路由）时段未覆盖满每天 24h 时补 factor=1 的兜底窗。
 * 带 `days` 的窗口按 ISO 星期逐日补缝（工作日高峰之外的谷、周末整日）。
 */
export function fillDailyScheduleGaps(windows: DailyScheduleWindow[]): DailyScheduleWindow[] {
	if (windows.length === 0) {
		return [];
	}
	if (windows.every((w) => isEveryIsoWeekday(w.days))) {
		const bounds = new Set<number>([0, MINUTES_PER_DAY]);
		for (const w of windows) {
			for (const seg of windowToDaySegments(w)) {
				bounds.add(seg.start);
				bounds.add(seg.end);
			}
		}
		const sorted = [...bounds].sort((a, b) => a - b);
		const gaps: DailyScheduleWindow[] = [];
		for (let i = 0; i < sorted.length - 1; i++) {
			const a = sorted[i]!;
			const b = sorted[i + 1]!;
			if (a >= b) {
				continue;
			}
			const mid = Math.floor((a + b) / 2);
			const covered = windows.some((w) => windowCoversLocal(w, mid, 1));
			if (!covered) {
				gaps.push({
					start: formatMinutesToHhMm(a),
					end: formatMinutesToHhMm(b),
					factor: 1,
				});
			}
		}
		return [...windows, ...mergeAdjacentDailyWindows(gaps)];
	}

	const extras: DailyScheduleWindow[] = [];
	for (let day = 1; day <= 7; day++) {
		const applicable = windows.filter((w) => effectiveIsoWeekdays(w.days).includes(day));
		if (applicable.length === 0) {
			extras.push({ start: '00:00', end: '24:00', factor: 1, days: [day] });
			continue;
		}
		const bounds = new Set<number>([0, MINUTES_PER_DAY]);
		for (const w of applicable) {
			for (const seg of windowToDaySegments(w)) {
				bounds.add(seg.start);
				bounds.add(seg.end);
			}
		}
		const sorted = [...bounds].sort((a, b) => a - b);
		for (let i = 0; i < sorted.length - 1; i++) {
			const a = sorted[i]!;
			const b = sorted[i + 1]!;
			if (a >= b) {
				continue;
			}
			const mid = Math.floor((a + b) / 2);
			const covered = applicable.some((w) => windowCoversLocal(w, mid, day));
			if (!covered) {
				extras.push({
					start: formatMinutesToHhMm(a),
					end: formatMinutesToHhMm(b),
					factor: 1,
					days: [day],
				});
			}
		}
	}
	return [...windows, ...mergeGapWindowsByDays(extras)];
}

function windowMidpoint(w: DailyScheduleWindow): { minutes: number; isoWeekday: number } {
	const startM = parseHhMmToMinutes(w.start) ?? 0;
	const endM = parseHhMmToMinutes(w.end) ?? MINUTES_PER_DAY;
	const startDay = !isEveryIsoWeekday(w.days) && w.days?.[0] ? w.days[0] : 1;
	if (startM < endM) {
		return { minutes: Math.floor((startM + endM) / 2), isoWeekday: startDay };
	}
	const duration = MINUTES_PER_DAY - startM + endM;
	const midOffset = Math.floor(duration / 2);
	if (startM + midOffset < MINUTES_PER_DAY) {
		return { minutes: startM + midOffset, isoWeekday: startDay };
	}
	return { minutes: startM + midOffset - MINUTES_PER_DAY, isoWeekday: nextIsoWeekday(startDay) };
}

function hitWindowAt(
	windows: DailyScheduleWindow[],
	minutes: number,
	isoWeekday: number
): DailyScheduleWindow | null {
	for (const w of windows) {
		if (windowCoversLocal(w, minutes, isoWeekday)) {
			return w;
		}
	}
	return null;
}

function resolveSideFactorAt(
	windows: DailyScheduleWindow[],
	mode: RoutePricingScheduleMode,
	base: number,
	minutes: number,
	isoWeekday: number
): number {
	const hit = hitWindowAt(windows, minutes, isoWeekday);
	return resolveEffectiveRouteFactor(
		base,
		{
			factor: hit?.factor ?? 1,
			localTime: formatMinutesToHhMm(minutes),
			localWeekday: isoWeekday,
			timezone: 'UTC',
			evaluatedAtUtc: '',
			window: hit,
		},
		mode
	);
}

function resolveChargedRouteFactorAt(options: {
	chargedWindows: DailyScheduleWindow[];
	providerWindows: DailyScheduleWindow[];
	mode: RoutePricingScheduleMode;
	baseCharged: number;
	baseProvider: number;
	providerActive: boolean;
	minutes: number;
	isoWeekday: number;
}): number {
	const charged = resolveSideFactorAt(
		options.chargedWindows,
		options.mode,
		options.baseCharged,
		options.minutes,
		options.isoWeekday
	);
	const provider = options.providerActive
		? resolveSideFactorAt(
				options.providerWindows,
				options.mode,
				options.baseProvider,
				options.minutes,
				options.isoWeekday
			)
		: 1;
	return normalizeScheduleFactor(provider * charged);
}

function toDisplayWindow(
	shape: DailyScheduleWindow | { start?: string; end?: string; days?: number[] },
	catalogFactor: number,
	routeFactor: number
): DisplayDiscountWindow {
	const composite = normalizeScheduleFactor(catalogFactor * routeFactor);
	const out: DisplayDiscountWindow = {
		catalog_factor: normalizeScheduleFactor(catalogFactor),
		route_factor: normalizeScheduleFactor(routeFactor),
		composite_factor: composite,
	};
	if (shape.start) {
		out.start = shape.start;
	}
	if (shape.end) {
		out.end = shape.end;
	}
	if (shape.days && shape.days.length > 0) {
		out.days = shape.days;
	}
	return out;
}

function flattenIfUniform(windows: DisplayDiscountWindow[]): {
	kind: DisplayDiscountKind;
	windows: DisplayDiscountWindow[];
} {
	if (windows.length === 0) {
		const flat = toDisplayWindow({}, 1, 1);
		return { kind: 'flat', windows: [flat] };
	}
	const first = windows[0]!.composite_factor;
	const uniform = windows.every((w) => w.composite_factor === first);
	if (uniform) {
		return {
			kind: 'flat',
			windows: [
				{
					catalog_factor: windows[0]!.catalog_factor,
					route_factor: windows[0]!.route_factor,
					composite_factor: first,
				},
			],
		};
	}
	return { kind: 'schedule', windows };
}

export function resolveDisplayDiscountAt(
	windows: DisplayDiscountWindow[],
	nowUtc: Date,
	timezone: string
): DisplayDiscountWindow | null {
	if (windows.length === 0) {
		return null;
	}
	if (windows.length === 1 && windows[0]!.start == null) {
		return windows[0]!;
	}
	const minutes = parseHhMmToMinutes(formatLocalHhMm(nowUtc, timezone));
	const weekday = formatLocalIsoWeekday(nowUtc, timezone);
	if (minutes == null) {
		return windows[0] ?? null;
	}
	for (const w of windows) {
		if (!w.start || !w.end) {
			continue;
		}
		const shape: DailyScheduleWindow = { start: w.start, end: w.end, factor: w.composite_factor, days: w.days };
		if (windowCoversLocal(shape, minutes, weekday)) {
			return w;
		}
	}
	return null;
}

export function buildDisplayDiscountForRoute(options: {
	pricingProfileJson: string | null | undefined;
	priceOverrideJson: string | null | undefined;
	timezone: string;
	priority: number;
	weight: number;
	now?: Date;
}): DisplayDiscountGroup {
	const now = options.now ?? new Date();
	const profile = parsePricingProfile(options.pricingProfileJson ?? undefined);
	const catalogWindows = profile?.schedule ?? [];
	const schedule = parseRoutePricingSchedule(options.priceOverrideJson);
	const bases = parseRouteBaseFactors(options.priceOverrideJson);
	const mode = schedule.mode;
	const providerActive = isProviderFactorActive(bases, now);
	const providerConfigured =
		bases.providerFactor !== 1 ||
		bases.providerStartsAt != null ||
		bases.providerExpiresAt != null ||
		bases.providerWindowInvalid ||
		schedule.provider.length > 0;

	let sourceWindows: DailyScheduleWindow[];
	let catalogLookup: DailyScheduleWindow[];
	if (catalogWindows.length > 0) {
		sourceWindows = fillDailyScheduleGaps(catalogWindows);
		catalogLookup = catalogWindows;
	} else if (schedule.charged.length > 0) {
		sourceWindows = fillDailyScheduleGaps(schedule.charged);
		catalogLookup = [];
	} else if (schedule.provider.length > 0) {
		sourceWindows = fillDailyScheduleGaps(schedule.provider);
		catalogLookup = [];
	} else {
		sourceWindows = [];
		catalogLookup = [];
	}
	// Keep every pricing boundary, including independent provider periods within a catalog window.
	if (schedule.provider.length > 0) {
		sourceWindows = fillDailyScheduleGaps(mergeScheduleSidesToSharedWindows(catalogWindows, schedule.charged, {
			mode: 'override', chargedBase: 1, meteredBase: mode === 'multiply' ? 1 : bases.chargedFactor,
			provider: schedule.provider, providerBase: mode === 'multiply' ? 1 : bases.providerFactor,
		}).map((w) => ({ start: w.start, end: w.end, days: w.days, factor: 1 })));
	}

	const routeFactorAt = (minutes: number, isoWeekday: number) =>
		resolveChargedRouteFactorAt({
			chargedWindows: schedule.charged,
			providerWindows: schedule.provider,
			mode,
			baseCharged: bases.chargedFactor,
			baseProvider: bases.providerFactor,
			providerActive: isProviderFactorActive(resolveProviderFactorValidity(
				bases, hitWindowAt(schedule.provider, minutes, isoWeekday),
			), now),
			minutes,
			isoWeekday,
		});

	const priced: DisplayDiscountWindow[] =
		sourceWindows.length === 0
			? [
					toDisplayWindow(
						{},
						1,
						providerActive
							? normalizeScheduleFactor(bases.providerFactor * bases.chargedFactor)
							: bases.chargedFactor
					),
				]
			: sourceWindows.map((w) => {
					const mid = windowMidpoint(w);
					const catalogHit = hitWindowAt(catalogLookup, mid.minutes, mid.isoWeekday);
					const catalogFactor = catalogHit?.factor ?? 1;
					return toDisplayWindow(w, catalogFactor, routeFactorAt(mid.minutes, mid.isoWeekday));
				});

	const { kind, windows } = flattenIfUniform(priced);
	let providerFactor: DisplayDiscountProviderFactor | null = null;
	if (providerConfigured) {
		const liveProvider = resolveRouteEffectiveFactors({
			priceOverrideJson: options.priceOverrideJson,
			nowUtc: now,
			timezone: options.timezone,
		}).provider;
		providerFactor = {
			base: bases.providerFactor,
			effective: liveProvider.effective,
			active: liveProvider.active,
			starts_at: liveProvider.startsAt,
			expires_at: liveProvider.expiresAt,
		};
	}
	const matched = resolveDisplayDiscountAt(windows, now, options.timezone);
	let current: DisplayDiscountWindow;
	if (matched) {
		current = matched;
	} else if (kind === 'flat') {
		current = windows[0]!;
	} else {
		const liveMinutes = parseHhMmToMinutes(formatLocalHhMm(now, options.timezone));
		const liveWeekday = formatLocalIsoWeekday(now, options.timezone);
		const liveCatalog =
			liveMinutes == null ? 1 : (hitWindowAt(catalogLookup, liveMinutes, liveWeekday)?.factor ?? 1);
		const liveRoute =
			liveMinutes == null
				? providerActive
					? normalizeScheduleFactor(bases.providerFactor * bases.chargedFactor)
					: bases.chargedFactor
				: routeFactorAt(liveMinutes, liveWeekday);
		current = toDisplayWindow({}, liveCatalog, liveRoute);
	}

	return {
		timezone: options.timezone,
		kind,
		schedule_mode: mode,
		route: { priority: options.priority, weight: options.weight },
		current,
		windows,
		provider_factor: providerFactor,
	};
}

export function buildDisplayDiscountsByRouteGroup(options: {
	routes: readonly DisplayDiscountRouteInput[];
	pricingProfileJson: string | null | undefined;
	timezone: string;
	now?: Date;
	allowedRouteGroups?: readonly string[] | null;
}): Record<string, DisplayDiscountGroup> {
	const byGroup = new Map<string, DisplayDiscountRouteInput[]>();
	for (const row of options.routes) {
		if (row.status !== 'active') {
			continue;
		}
		const group = normalizeDisplayRouteGroup(row.route_group);
		const list = byGroup.get(group);
		if (list) {
			list.push(row);
		} else {
			byGroup.set(group, [row]);
		}
	}

	const allowed =
		options.allowedRouteGroups == null
			? null
			: new Set(options.allowedRouteGroups.map((g) => g.trim().toLowerCase()).filter(Boolean));

	const out: Record<string, DisplayDiscountGroup> = {};
	for (const [group, rows] of byGroup) {
		if (allowed && !allowed.has(group.toLowerCase())) {
			continue;
		}
		const representative = pickRepresentativeRoute(rows, {
			pricingProfileJson: options.pricingProfileJson,
			timezone: options.timezone,
			now: options.now,
		});
		if (!representative) {
			continue;
		}
		out[group] = buildDisplayDiscountForRoute({
			pricingProfileJson: options.pricingProfileJson,
			priceOverrideJson: representative.price_override,
			timezone: options.timezone,
			priority: representative.priority ?? 0,
			weight: representative.weight ?? 1,
			now: options.now,
		});
	}
	return out;
}

function applyUserChargedFactorToDisplayWindow(
	window: DisplayDiscountWindow,
	userFactor: number,
	mode: UserChargedCostFactorMode
): DisplayDiscountWindow {
	const combined = resolveCombinedChargedFactor(window.route_factor, userFactor, mode);
	const routeFactor = combined ?? window.route_factor;
	return toDisplayWindow(window, window.catalog_factor, routeFactor);
}

function applyUserChargedFactorToDisplayDiscountGroup(
	group: DisplayDiscountGroup,
	userFactor: number,
	mode: UserChargedCostFactorMode
): DisplayDiscountGroup {
	const mappedWindows = group.windows.map((window) =>
		applyUserChargedFactorToDisplayWindow(window, userFactor, mode)
	);
	const { kind, windows } = flattenIfUniform(mappedWindows);
	const mappedCurrent = applyUserChargedFactorToDisplayWindow(group.current, userFactor, mode);
	return {
		...group,
		kind,
		current: kind === 'flat' ? windows[0]! : mappedCurrent,
		windows,
	};
}

/**
 * 把用户 Charged 倍率叠进已算好的目录折扣（只改 `route_factor` / `composite_factor`）。
 * `resolveUserChargedFactor` 按分组返回倍率；返回 `null` 的分组保持目录折扣。`catalog_factor` 不变。
 */
export function applyUserChargedFactorToDisplayDiscounts(
	discounts: Record<string, DisplayDiscountGroup>,
	resolveUserChargedFactor: ((group: string) => number | null) | null | undefined,
	mode: UserChargedCostFactorMode = DEFAULT_USER_CHARGED_COST_FACTOR_MODE
): Record<string, DisplayDiscountGroup> {
	if (!resolveUserChargedFactor) {
		return discounts;
	}
	let changed = false;
	const out: Record<string, DisplayDiscountGroup> = {};
	for (const [group, value] of Object.entries(discounts)) {
		const userFactor = resolveUserChargedFactor(group);
		if (userFactor == null) {
			out[group] = value;
			continue;
		}
		changed = true;
		out[group] = applyUserChargedFactorToDisplayDiscountGroup(value, userFactor, mode);
	}
	return changed ? out : discounts;
}

/** 官方时段 × 代表路由 Charged，再按分组叠用户倍率。 */
export function buildModelDisplayDiscounts(options: {
	pricingProfileJson: string | null | undefined;
	routes: readonly DisplayDiscountRouteInput[];
	timezone: string;
	now?: Date;
	allowedRouteGroups?: readonly string[] | null;
	/** 按 route group 取用户倍率；缺省或返回 null 时该分组保持目录折扣。 */
	resolveUserChargedFactor?: (group: string) => number | null;
	userChargedFactorMode?: UserChargedCostFactorMode;
}): Record<string, DisplayDiscountGroup> {
	const discounts = buildDisplayDiscountsByRouteGroup({
		routes: options.routes,
		pricingProfileJson: options.pricingProfileJson,
		timezone: options.timezone,
		now: options.now,
		allowedRouteGroups: options.allowedRouteGroups,
	});
	return applyUserChargedFactorToDisplayDiscounts(
		discounts,
		options.resolveUserChargedFactor,
		options.userChargedFactorMode
	);
}
