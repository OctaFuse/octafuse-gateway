'use client';

import { deferQuery } from '@/lib/defer-query';
import { AdminPageTitle } from '@/components/admin-page-title';

/**
 * 可靠性：按供应商 / 模型×供应商 矩阵与近期错误片段；聚合自 `api_key_request_logs`。
 */
import { useCallback, useState, useEffect, useMemo, useRef } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { AnalyticsInsights, AnalyticsLoadError } from '@/components/AnalyticsInsights';
import { AnalyticsTtftCell } from '@/components/AnalyticsTtftCell';
import { analyticsLogQuery } from '@/lib/analytics-query';
import { useAnalyticsRange } from '@/lib/use-analytics-range';
import { AnalyticsRangeControl } from '@/components/AnalyticsRangeControl';
import { AnalyticsRefreshControl, useAnalyticsAutoRefresh } from '@/components/AnalyticsRefreshControl';
import type { GatewayTimeRangeValue } from '@/lib/analytics-range';
import { dashboardErrorSummary } from '@/components/dashboard/dashboard-presentation';
import { ShieldCheckIcon } from '@heroicons/react/24/outline';
import { analyticsServiceKind, providerGroupKey, setProviderGroupFilter, useAnalyticsProviderKind, AnalyticsProviderKindText, type AnalyticsProviderOption } from '@/components/AnalyticsProviderKind';
import { ProviderAccountLines } from '@/components/ProviderAccountLines';
import { readApiJson } from '@/lib/api-json';
import { providerAccountIdentity, type ProviderKindLabels } from '@/lib/provider-kind';
import { formatLatencyMs } from '@/lib/format-latency';
import { successRateClassName } from '@/lib/analytics-rate-style';
import type { ProviderReliabilityRow, ModelProviderRow, GatewayRequestLog } from '@/lib/types';
import { useBillingCurrency } from '@/lib/use-billing-currency';
import { useGatewayDateTime } from '@/lib/use-gateway-datetime';

type ReliabilityPayload = {
	providers: ProviderReliabilityRow[];
	modelProviders: ModelProviderRow[];
	recentErrors: GatewayRequestLog[];
};

export default function ReliabilityPage() {
	const t = useTranslations('analytics.reliability');
	const tA = useTranslations('analytics');
	const tDashboard = useTranslations('dashboard');
	const tCommon = useTranslations('common');
	const tKind = useTranslations('providers.kind');
	const locale = useLocale();
	const [liveProviders, setLiveProviders] = useState<Map<string, AnalyticsProviderOption>>(new Map());
	const [kindLabelsByKind, setKindLabelsByKind] = useState<Record<string, ProviderKindLabels>>({});
	const [providers, setProviders] = useState<ProviderReliabilityRow[]>([]);
	const [modelProviders, setModelProviders] = useState<ModelProviderRow[]>([]);
	const [recentErrors, setRecentErrors] = useState<GatewayRequestLog[]>([]);
	const [loadError, setLoadError] = useState(false);
	const [refresh, setRefresh] = useState(0);
	const [isLoading, setIsLoading] = useState(true);
	const [rangeValue, setRangeValue, rangeReady] = useAnalyticsRange(true);
	const [committedQuery, setCommittedQuery] = useState<GatewayTimeRangeValue | null>(null);
	const { currency: billingCurrency } = useBillingCurrency();
	const { formatDateTime } = useGatewayDateTime();

	useEffect(() => {
		let cancelled = false;
		const cancel = deferQuery(async () => {
			try {
				const response = await fetch('/api/admin/analytics/provider-options');
				const data = await readApiJson<AnalyticsProviderOption[]>(response) as {
					success: boolean;
					data?: AnalyticsProviderOption[];
					kind_labels_by_kind?: Record<string, ProviderKindLabels>;
				};
				if (cancelled || !data.success || !Array.isArray(data.data)) return;
				setLiveProviders(new Map(data.data.map((provider) => [provider.id, provider])));
				setKindLabelsByKind(data.kind_labels_by_kind ?? {});
			} catch (e) {
				console.error('Fetch providers error:', e);
			}
		});
		return () => {
			cancel();
			cancelled = true;
		};
	}, []);

	const providerKind = useAnalyticsProviderKind(liveProviders, kindLabelsByKind);

	const providerIdentity = (
		providerId: string | null | undefined,
		snapshotName: string | null | undefined,
		serviceName?: string | null
	) => {
		const id = providerId?.trim() ?? '';
		const live = id ? liveProviders.get(id) : undefined;
		return providerAccountIdentity(live, locale, tKind('custom'), analyticsServiceKind(id) ? serviceName || '—' : snapshotName?.trim() || id || '—');
	};

	const deletedProviderBadge = (providerId: string | null | undefined) => {
		const id = providerId?.trim() ?? '';
		if (!id || analyticsServiceKind(id) || liveProviders.has(id)) return null;
		return tA('deletedProvider');
	};

	const abortRef = useRef<AbortController | null>(null);

	const loadReliability = useCallback(
		async (requestedRange: GatewayTimeRangeValue, mode: 'query' | 'refresh'): Promise<boolean> => {
			abortRef.current?.abort();
			const controller = new AbortController();
			abortRef.current = controller;
			if (mode === 'query') {
				setIsLoading(true);
				setLoadError(false);
				setProviders([]);
				setModelProviders([]);
				setRecentErrors([]);
				setCommittedQuery(null);
			}
			try {
				const { start_date, end_date } = requestedRange;
				const params = new URLSearchParams({ start_date, end_date });
				const response = await fetch(`/api/admin/analytics/reliability?${params}`, {
					signal: controller.signal,
					cache: 'no-store',
				});
				const data = await readApiJson<ReliabilityPayload>(response);
				if (controller.signal.aborted) return false;
				if (!response.ok || !data.success || !data.data) throw new Error(data.message);
				setProviders(
					[...data.data.providers].sort(
						(a, b) => b.error_count - a.error_count || b.request_count - a.request_count
					)
				);
				setModelProviders(
					[...data.data.modelProviders].sort(
						(a, b) =>
							a.model_id.localeCompare(b.model_id) ||
							a.success_rate - b.success_rate ||
							b.request_count - a.request_count
					)
				);
				setRecentErrors(data.data.recentErrors);
				setCommittedQuery(requestedRange);
				setLoadError(false);
				return true;
			} catch {
				if (!controller.signal.aborted) setLoadError(true);
				return false;
			} finally {
				if (!controller.signal.aborted && mode === 'query') setIsLoading(false);
			}
		},
		[]
	);

	const onAutoRefresh = useCallback(
		(requestedRange: GatewayTimeRangeValue) => loadReliability(requestedRange, 'refresh'),
		[loadReliability]
	);
	const {
		intervalMs: refreshIntervalMs,
		paused: refreshPaused,
		controls: refreshControls,
		markUpdated,
	} = useAnalyticsAutoRefresh({ rangeValue, isLoading, onRefresh: onAutoRefresh });

	useEffect(() => {
		if (!rangeReady) return;
		void loadReliability(rangeValue, 'query').then((ok) => {
			if (ok) markUpdated();
		});
		return () => abortRef.current?.abort();
	}, [rangeReady, rangeValue, refresh, loadReliability, markUpdated]);

	const errorLogHref = (row?: ProviderReliabilityRow) => {
		const params = analyticsLogQuery(committedQuery ?? rangeValue);
		params.set('status', 'error');
		if (row) setProviderGroupFilter(params, row);
		return `/gateway/request-logs?${params}`;
	};

	const byModel = useMemo(() => {
		const map: Record<string, ModelProviderRow[]> = {};
		for (const r of modelProviders) {
			if (!map[r.model_id]) map[r.model_id] = [];
			map[r.model_id].push(r);
		}
		return map;
	}, [modelProviders]);

	const formatDate = (s: string) => formatDateTime(s);

	return (
		<div className="admin-content-workspace content-tone-analytics min-w-0 p-4 sm:p-6 lg:p-8">
			<div className="mb-6 flex flex-wrap items-start justify-between gap-4">
				<div>
					<AdminPageTitle>{t('title')}</AdminPageTitle>
					<p className="text-sm text-gray-500 mt-1">{t('subtitle')}</p>
				</div>
				<div className="flex flex-wrap items-center gap-2">
					<AnalyticsRangeControl value={rangeValue} onChange={setRangeValue} />
					<AnalyticsRefreshControl
						controls={refreshControls}
						intervalMs={refreshIntervalMs}
						paused={refreshPaused}
						disabled={isLoading}
					/>
				</div>
			</div>

			{loadError && <AnalyticsLoadError onRetry={() => setRefresh((n) => n + 1)} />}
			{!isLoading && !loadError && (
				<AnalyticsInsights rows={providers} currency={billingCurrency} scope="reliability" />
			)}
			{/* Provider table */}
			<div className="mb-8">
				<h2 className="admin-section-title flex items-center gap-2 text-base font-medium text-gray-900 mb-3">
					<ShieldCheckIcon className="h-4 w-4 text-gray-400" aria-hidden="true" />
					{t('providerQuality')}
				</h2>
				<div className="admin-content-panel admin-table-surface overflow-hidden rounded-xl border border-gray-200 bg-white">
					<div className="overflow-x-auto">
						<table className="admin-reliability-table admin-data-table min-w-full divide-y divide-gray-200">
							<thead className="bg-gray-50">
								<tr>
									<th className="px-4 py-3 text-left text-xs font-medium text-gray-500 normal-case tracking-normal">
										{tA('columns.providerKind')}
									</th>
									<th className="px-4 py-3 text-left text-xs font-medium text-gray-500 normal-case tracking-normal">
										{tA('columns.providerAccount')}
									</th>
									<th className="px-4 py-3 text-left text-xs font-medium text-gray-500 normal-case tracking-normal">
										{tA('columns.requests')}
									</th>
									<th className="px-4 py-3 text-left text-xs font-medium text-gray-500 normal-case tracking-normal">
										{tA('columns.successRate')}
									</th>
									<th className="px-4 py-3 text-left text-xs font-medium text-gray-500 normal-case tracking-normal">
										{tA('columns.errors')}
									</th>
									<th className="px-4 py-3 text-left text-xs font-medium text-gray-500 normal-case tracking-normal">
										{tA('columns.avgLatencyMs')}
									</th>
									<th className="px-4 py-3 text-left text-xs font-medium text-gray-500 normal-case tracking-normal">
										{tA('columns.ttft')}
									</th>
									<th className="px-4 py-3 text-left text-xs font-medium text-gray-500 normal-case tracking-normal">
										{tA('columns.avgUpstreamMs')}
									</th>
									<th className="px-4 py-3 text-left text-xs font-medium text-gray-500 normal-case tracking-normal">
										{tA('insights.failoverShare')}
									</th>
									<th className="px-4 py-3 text-left text-xs font-medium text-gray-500 normal-case tracking-normal">
										{tA('columns.avgAttempts')}
									</th>
								</tr>
							</thead>
							<tbody className="bg-white divide-y divide-gray-200">
								{providers.map((p) => (
									<tr key={providerGroupKey(p)} className="hover:bg-gray-50">
										<td className="px-4 py-3 text-sm whitespace-nowrap text-gray-600">
											<AnalyticsProviderKindText label={providerKind(p.provider_id, p.provider_kind).label} />
										</td>
										<td className="px-4 py-3 text-sm">
											<ProviderAccountLines
												identity={{ ...providerIdentity(p.provider_id, p.provider_name, p.service_name), kind: null }}
												badge={deletedProviderBadge(p.provider_id)}
											/>
										</td>
										<td className="px-4 py-3 text-sm text-gray-600">{p.request_count.toLocaleString()}</td>
										<td className="px-4 py-3 text-sm">
											<span className={successRateClassName(p.success_rate)}>
												{p.success_rate.toFixed(1)}%
											</span>
										</td>
										<td className="px-4 py-3 text-sm">
											<Link className="text-red-600 hover:underline" href={errorLogHref(p)}>
												{p.error_count.toLocaleString()}
											</Link>
										</td>
										<td className="px-4 py-3 text-sm text-gray-600 tabular-nums">
											{p.avg_latency_ms != null ? formatLatencyMs(p.avg_latency_ms) : tCommon('noData')}
										</td>
										<td className="px-4 py-3 text-sm">
											<AnalyticsTtftCell metrics={p} noDataLabel={tCommon('noData')} />
										</td>
										<td className="px-4 py-3 text-sm text-gray-600 tabular-nums">
											{p.avg_upstream_response_ms != null
												? formatLatencyMs(p.avg_upstream_response_ms)
												: tCommon('noData')}
										</td>
										<td className="px-4 py-3 text-sm text-gray-600">
											{p.failover_request_rate != null ? `${p.failover_request_rate.toFixed(1)}%` : '—'}
										</td>
										<td className="px-4 py-3 text-sm text-gray-600">
											{p.avg_attempts != null ? p.avg_attempts.toFixed(2) : tCommon('noData')}
										</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
					{providers.length === 0 && !isLoading && !loadError && (
						<div className="text-center py-8 text-gray-500">{tA('noData')}</div>
					)}
				</div>
			</div>

			{/* Model–provider breakdown */}
			<details className="admin-content-panel mb-6 rounded-xl border border-gray-200 bg-white p-4">
				<summary className="cursor-pointer text-sm font-medium text-gray-900">
					{t('perModelComparison')}
				</summary>
				<div className="admin-content-panel admin-table-surface mt-4 overflow-hidden rounded-xl border border-gray-200 bg-white">
					<div className="overflow-x-auto">
						<table className="admin-reliability-table admin-data-table min-w-full divide-y divide-gray-200">
							<thead className="bg-gray-50">
								<tr>
									<th className="px-4 py-3 text-left text-xs font-medium text-gray-500 normal-case tracking-normal">
										{tA('columns.model')}
									</th>
									<th className="px-4 py-3 text-left text-xs font-medium text-gray-500 normal-case tracking-normal">
										{tA('columns.providerKind')}
									</th>
									<th className="px-4 py-3 text-left text-xs font-medium text-gray-500 normal-case tracking-normal">
										{tA('columns.providerAccount')}
									</th>
									<th className="px-4 py-3 text-left text-xs font-medium text-gray-500 normal-case tracking-normal">
										{tA('columns.requests')}
									</th>
									<th className="px-4 py-3 text-left text-xs font-medium text-gray-500 normal-case tracking-normal">
										{tA('columns.successRate')}
									</th>
									<th className="px-4 py-3 text-left text-xs font-medium text-gray-500 normal-case tracking-normal">
										{tA('columns.avgLatencyMs')}
									</th>
									<th className="px-4 py-3 text-left text-xs font-medium text-gray-500 normal-case tracking-normal">
										{tA('columns.ttft')}
									</th>
									<th className="px-4 py-3 text-left text-xs font-medium text-gray-500 normal-case tracking-normal">
										{tA('columns.avgUpstreamMs')}
									</th>
									<th className="px-4 py-3 text-left text-xs font-medium text-gray-500 normal-case tracking-normal">
										{tA('insights.failoverShare')}
									</th>
									<th className="px-4 py-3 text-left text-xs font-medium text-gray-500 normal-case tracking-normal">
										{tA('columns.avgAttempts')}
									</th>
								</tr>
							</thead>
							<tbody className="bg-white divide-y divide-gray-200">
								{Object.entries(byModel).map(([modelId, list]) =>
									list.map((r) => (
										<tr key={`${r.model_id}-${providerGroupKey(r)}`} className="hover:bg-gray-50">
											<td className="px-4 py-3 text-sm font-medium text-gray-900">{modelId}</td>
											<td className="px-4 py-3 text-sm whitespace-nowrap text-gray-600">
												<AnalyticsProviderKindText label={providerKind(r.provider_id, r.provider_kind).label} />
											</td>
											<td className="px-4 py-3 text-sm">
												<ProviderAccountLines
													identity={{ ...providerIdentity(r.provider_id, r.provider_name, r.service_name), kind: null }}
													nameClassName="font-normal text-gray-700"
													badge={deletedProviderBadge(r.provider_id)}
												/>
											</td>
											<td className="px-4 py-3 text-sm text-gray-600">{r.request_count.toLocaleString()}</td>
											<td className="px-4 py-3 text-sm">
												<span className={successRateClassName(r.success_rate)}>
													{r.success_rate.toFixed(1)}%
												</span>
											</td>
											<td className="px-4 py-3 text-sm text-gray-600 tabular-nums">
												{r.avg_latency_ms != null ? formatLatencyMs(r.avg_latency_ms) : tCommon('noData')}
											</td>
											<td className="px-4 py-3 text-sm">
												<AnalyticsTtftCell metrics={r} noDataLabel={tCommon('noData')} />
											</td>
											<td className="px-4 py-3 text-sm text-gray-600 tabular-nums">
												{r.avg_upstream_response_ms != null
													? formatLatencyMs(r.avg_upstream_response_ms)
													: tCommon('noData')}
											</td>
											<td className="px-4 py-3 text-sm text-gray-600">
												{r.failover_request_rate != null ? `${r.failover_request_rate.toFixed(1)}%` : '—'}
											</td>
											<td className="px-4 py-3 text-sm text-gray-600">
												{r.avg_attempts != null ? r.avg_attempts.toFixed(2) : tCommon('noData')}
											</td>
										</tr>
									))
								)}
							</tbody>
						</table>
					</div>
					{modelProviders.length === 0 && !isLoading && !loadError && (
						<div className="text-center py-8 text-gray-500">{tA('noData')}</div>
					)}
				</div>
			</details>

			{/* {tA('insights.rangeErrors')} */}
			<div>
				<h2 className="flex items-center gap-2 text-base font-medium text-gray-900 mb-3 flex-wrap justify-between">
					{tA('insights.rangeErrors')}
					<Link href={errorLogHref()} className="text-sm text-gray-800 hover:underline">
						{t('viewAllErrors')}
					</Link>
				</h2>
				<div className="admin-content-panel admin-table-surface overflow-hidden rounded-xl border border-gray-200 bg-white">
					<div className="overflow-x-auto">
						<table className="admin-reliability-table admin-data-table min-w-full divide-y divide-gray-200">
							<thead className="bg-gray-50">
								<tr>
									<th className="px-4 py-3 text-left text-xs font-medium text-gray-500 normal-case tracking-normal">
										{tCommon('time')}
									</th>
									<th className="px-4 py-3 text-left text-xs font-medium text-gray-500 normal-case tracking-normal">
										{tA('columns.model')}
									</th>
									<th className="px-4 py-3 text-left text-xs font-medium text-gray-500 normal-case tracking-normal">
										{tA('columns.providerKind')}
									</th>
									<th className="px-4 py-3 text-left text-xs font-medium text-gray-500 normal-case tracking-normal">
										{tA('columns.providerAccount')}
									</th>
									<th className="px-4 py-3 text-left text-xs font-medium text-gray-500 normal-case tracking-normal">
										{tA('columns.errors')}
									</th>
								</tr>
							</thead>
							<tbody className="bg-white divide-y divide-gray-200">
								{recentErrors.map((log) => (
									<tr key={log.id} className="hover:bg-gray-50">
										<td className="px-4 py-3 text-sm text-gray-600 whitespace-nowrap">
											<Link
												href={`/gateway/request-logs?id=${encodeURIComponent(log.id)}&start_date=&end_date=`}
												className="rounded hover:text-gray-950 hover:underline"
											>
												{formatDate(log.created_at)}
											</Link>
										</td>
										<td className="px-4 py-3 text-sm">
											<div className="truncate text-gray-900">{log.model_id ?? '—'}</div>
										</td>
										<td className="px-4 py-3 text-sm whitespace-nowrap text-gray-600">
											<AnalyticsProviderKindText label={providerKind(log.provider_id, log.provider_kind).label} />
										</td>
										<td className="px-4 py-3 text-sm">
											<ProviderAccountLines
												identity={{ ...providerIdentity(log.provider_id, log.provider_name, log.provider_model_name), kind: null }}
												nameClassName="text-xs font-normal text-gray-500"
												badge={deletedProviderBadge(log.provider_id)}
											/>
										</td>
										<td
											className="px-4 py-3 text-sm text-red-600 truncate max-w-xs"
											title={dashboardErrorSummary(log.error_message, tDashboard('upstreamError'))}
										>
											{dashboardErrorSummary(log.error_message, tDashboard('upstreamError'))}
										</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
					{recentErrors.length === 0 && !isLoading && !loadError && (
						<div className="text-center py-8 text-gray-500">{tCommon('noRecentErrors')}</div>
					)}
				</div>
			</div>

			{isLoading && <div className="text-center py-4 text-gray-500">{tCommon('loading')}</div>}
		</div>
	);
}
