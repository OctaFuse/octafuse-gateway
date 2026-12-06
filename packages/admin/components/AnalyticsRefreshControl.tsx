'use client';

import { useCallback, useState, useSyncExternalStore } from 'react';
import { useTranslations } from 'next-intl';
import { AutoRefreshControl, type AutoRefreshState } from '@/components/AutoRefreshControl';
import { useBusinessTimezone } from '@/components/BusinessTimezoneProvider';
import { createRangeValue, type GatewayTimeRangeValue } from '@/lib/analytics-range';
import { ANALYTICS_REFRESH_INTERVAL_OPTIONS, analyticsRefreshPreference, type AutoRefreshIntervalMs } from '@/lib/auto-refresh-preference';
import { useAutoRefresh } from '@/lib/use-auto-refresh';
import type { AutoRefreshSource } from '@/lib/auto-refresh-scheduler';

export function resolveAnalyticsRefreshRange(
	range: GatewayTimeRangeValue,
	timeZone: string
): GatewayTimeRangeValue {
	return range.preset === 'custom' ? range : createRangeValue(range.preset, timeZone);
}

/**
 * Shared refresh & auto-refresh hook for all pages under `/gateway/analytics/*`.
 * Recomputes rolling/calendar presets to "now" on each refresh while pausing periodic polling on fixed custom ranges.
 */
export function useAnalyticsAutoRefresh({
	rangeValue,
	isLoading,
	onRefresh,
}: {
	rangeValue: GatewayTimeRangeValue;
	isLoading: boolean;
	onRefresh: (requestedRange: GatewayTimeRangeValue, source: AutoRefreshSource) => Promise<boolean>;
}) {
	const businessTimezone = useBusinessTimezone();
	const [lastUpdatedAt, setLastUpdatedAt] = useState<number | null>(null);
	const intervalMs = useSyncExternalStore(
		analyticsRefreshPreference.subscribe,
		analyticsRefreshPreference.read,
		() => 'off' as const
	);
	const paused = rangeValue.preset === 'custom';
	const refresh = useCallback(
		async (source: AutoRefreshSource): Promise<boolean> => {
			const requestedRange = resolveAnalyticsRefreshRange(rangeValue, businessTimezone);
			const ok = await onRefresh(requestedRange, source);
			if (ok) setLastUpdatedAt(Date.now());
			return ok;
		},
		[rangeValue, businessTimezone, onRefresh]
	);
	const controls = useAutoRefresh({ intervalMs, enabled: !isLoading, paused, refresh });
	const markUpdated = useCallback(() => setLastUpdatedAt(Date.now()), []);
	return {
		intervalMs,
		paused,
		controls: {
			...controls,
			lastUpdatedAt: lastUpdatedAt ?? controls.lastUpdatedAt,
		},
		markUpdated,
	};
}

export function AnalyticsRefreshControl({
	controls,
	intervalMs,
	paused,
	disabled,
}: {
	controls: AutoRefreshState & { refreshNow: () => Promise<void> };
	intervalMs: AutoRefreshIntervalMs;
	paused: boolean;
	disabled?: boolean;
}) {
	const t = useTranslations('analytics');
	return (
		<AutoRefreshControl
			{...controls}
			intervalMs={intervalMs}
			intervalOptions={ANALYTICS_REFRESH_INTERVAL_OPTIONS}
			onIntervalChange={analyticsRefreshPreference.write}
			refresh={controls.refreshNow}
			pausedHint={paused ? t('pausedRange') : undefined}
			disabled={disabled}
			label={t('refreshLabel')}
			refreshLabel={t('refresh')}
		/>
	);
}
