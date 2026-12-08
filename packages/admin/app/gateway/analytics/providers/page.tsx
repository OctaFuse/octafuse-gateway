'use client';

import { AdminPageTitle } from '@/components/admin-page-title';

/**
 * 供应商用量分析：时间范围、表格展示、支持 CSV 导出。
 */
import { Fragment, useCallback, useState, useEffect, useMemo, useRef } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { AnalyticsInsights, AnalyticsControls, AnalyticsLoadError } from '@/components/AnalyticsInsights';
import { analyticsColumnVisible, type AnalyticsView } from '@/lib/analytics-insights';
import { analyticsServiceKind, providerGroupKey, setProviderGroupFilter, useAnalyticsProviderKind, AnalyticsProviderKindFilter, AnalyticsProviderKindText, type AnalyticsProviderOption } from '@/components/AnalyticsProviderKind';
import { ProviderAccountLines } from '@/components/ProviderAccountLines';
import { AnalyticsTtftCell } from '@/components/AnalyticsTtftCell';
import { AnalyticsTokenCount } from '@/components/AnalyticsTokenCount';
import { AnalyticsTokenDisplayPicker } from '@/components/AnalyticsTokenDisplayPicker';
import { useAnalyticsRange } from '@/lib/use-analytics-range';
import { AnalyticsRangeControl } from '@/components/AnalyticsRangeControl';
import { AnalyticsRefreshControl, useAnalyticsAutoRefresh } from '@/components/AnalyticsRefreshControl';
import { FinancialAmount } from '@/components/FinancialAmount';
import { ArrowDownTrayIcon } from '@heroicons/react/24/outline';
import { readJson } from '@/lib/api-json';
import { compareAnalyticsTableRows, type GatewayTimeRangeValue } from '@/lib/analytics-range';
import { formatGatewayMoneyCode } from '@/lib/format-gateway-currency';
import { formatLatencyMs } from '@/lib/format-latency';
import { cacheHitRateClassName, successRateClassName } from '@/lib/analytics-rate-style';
import type { TokenDisplayMode } from '@/lib/format-token-count';
import { providerAccountIdentity, type ProviderKindLabels } from '@/lib/provider-kind';
import type { ApiResponse, ModelUsageRow, ProviderUsageRow } from '@/lib/types';
import { csvRowsToString, downloadCsvFile, filenameTimestamp } from '@/lib/csv';
import { useBillingCurrency } from '@/lib/use-billing-currency';

type SortKey = keyof ProviderUsageRow | 'provider_kind' | '';
type SortDir = 'asc' | 'desc';

function formatMaybeNumber(value: number | null | undefined, digits = 0): string {
	return value == null ? '' : value.toFixed(digits);
}

export default function ProviderUsagePage() {
	const t = useTranslations('analytics.providerUsage');
	const tA = useTranslations('analytics');
	const tCommon = useTranslations('common');
	const tKind = useTranslations('providers.kind');
	const locale = useLocale();
	const [rows, setRows] = useState<ProviderUsageRow[]>([]);
	const [providerCatalog, setProviderCatalog] = useState<AnalyticsProviderOption[]>([]);
	const [kindLabelsByKind, setKindLabelsByKind] = useState<Record<string, ProviderKindLabels>>({});
	const [kindFilter, setKindFilter] = useState('');
	const [search, setSearch] = useState('');
	const [view, setView] = useState<AnalyticsView>('overview');
	const [detailError, setDetailError] = useState(false);
	const [loadError, setLoadError] = useState(false);
	const [refresh, setRefresh] = useState(0);
	const queryGeneration = useRef(0);
	const [isLoading, setIsLoading] = useState(true);
	const [rangeValue, setRangeValue] = useAnalyticsRange(true);
	const [committedQuery, setCommittedQuery] = useState(rangeValue);
	const [sortKey, setSortKey] = useState<SortKey>('request_count');
	const [sortDir, setSortDir] = useState<SortDir>('desc');
	const [tokenDisplayMode, setTokenDisplayMode] = useState<TokenDisplayMode>('compact');
	const [expandedProviderIds, setExpandedProviderIds] = useState<Set<string>>(() => new Set());
	const [modelRowsByProvider, setModelRowsByProvider] = useState<Record<string, ModelUsageRow[]>>({});
	const [modelRowsLoading, setModelRowsLoading] = useState<Record<string, boolean>>({});
	const { currency: billingCurrency } = useBillingCurrency();

	const abortRef = useRef<AbortController | null>(null);

	const loadRows = useCallback(
		async (requestedRange: GatewayTimeRangeValue, mode: 'query' | 'refresh'): Promise<boolean> => {
			abortRef.current?.abort();
			const controller = new AbortController();
			abortRef.current = controller;
			queryGeneration.current += 1;
			if (mode === 'query') {
				setIsLoading(true);
				setLoadError(false);
				setDetailError(false);
				setRows([]);
			}
			try {
				const { start_date, end_date } = requestedRange;
				const params = new URLSearchParams({ start_date, end_date });
				const response = await fetch(`/api/admin/analytics/providers?${params.toString()}`, {
					signal: controller.signal,
					cache: 'no-store',
				});
				const data = await readJson<ApiResponse<ProviderUsageRow[]>>(response);
				if (controller.signal.aborted) return false;
				if (!response.ok || !data.success) throw new Error(data.message);
				setRows(data.data ?? []);
				setCommittedQuery(requestedRange);
				setLoadError(false);
				setDetailError(false);
				if (mode === 'query') setExpandedProviderIds(new Set());
				setModelRowsByProvider({});
				setModelRowsLoading({});
				return true;
			} catch (e) {
				if (controller.signal.aborted) return false;
				setLoadError(true);
				console.error('Fetch provider usage error:', e);
				return false;
			} finally {
				if (!controller.signal.aborted && mode === 'query') setIsLoading(false);
			}
		},
		[]
	);

	const onAutoRefresh = useCallback(
		(requestedRange: GatewayTimeRangeValue) => loadRows(requestedRange, 'refresh'),
		[loadRows]
	);
	const {
		intervalMs: refreshIntervalMs,
		paused: refreshPaused,
		controls: refreshControls,
		markUpdated,
	} = useAnalyticsAutoRefresh({ rangeValue, isLoading, onRefresh: onAutoRefresh });

	useEffect(() => {
		void loadRows(rangeValue, 'query').then((ok) => {
			if (ok) markUpdated();
		});
		return () => {
			abortRef.current?.abort();
			queryGeneration.current += 1;
		};
	}, [rangeValue, refresh, loadRows, markUpdated]);

	useEffect(() => {
		let cancelled = false;
		(async () => {
			try {
				const response = await fetch('/api/admin/analytics/provider-options');
				const data = await readJson<ApiResponse<AnalyticsProviderOption[]> & { kind_labels_by_kind?: Record<string, ProviderKindLabels> }>(response);
				if (!cancelled && data.success) {
					setProviderCatalog(data.data ?? []);
					setKindLabelsByKind(data.kind_labels_by_kind ?? {});
				}
			} catch (e) {
				console.error('Fetch providers for usage labels:', e);
			}
		})();
		return () => {
			cancelled = true;
		};
	}, []);

	const providerById = useMemo(() => {
		const map = new Map<string, AnalyticsProviderOption>();
		for (const provider of providerCatalog) map.set(provider.id, provider);
		return map;
	}, [providerCatalog]);

	const providerKind = useAnalyticsProviderKind(providerById, kindLabelsByKind);

	const providerUsageIdentity = (row: ProviderUsageRow) => {
		const provider = providerById.get(row.provider_id);
		return providerAccountIdentity(
			provider,
			locale,
			tKind('custom'),
			row.service_name != null ? row.service_name || '—' : row.provider_name?.trim() || row.provider_id
		);
	};

	const deletedProviderBadge = (providerId: string) => {
		const id = providerId.trim();
		if (!id || analyticsServiceKind(id) || providerById.has(id)) return null;
		return tA('deletedProvider');
	};

	const filteredRows = rows.filter(
		(r) =>
			(!kindFilter || providerKind(r.provider_id, r.provider_kind).key === kindFilter) &&
			[r.provider_id, r.provider_name, providerUsageIdentity(r).name, providerKind(r.provider_id, r.provider_kind).label].some(
				(value) => value?.toLowerCase().includes(search.trim().toLowerCase())
			)
	);

	const sorted = [...filteredRows].sort((a, b) => {
		if (sortKey === 'provider_kind' || sortKey === 'provider_name') {
			const label = (row: ProviderUsageRow) =>
				sortKey === 'provider_kind' ? providerKind(row.provider_id, row.provider_kind).label : providerUsageIdentity(row).name;
			const comparison = label(a).localeCompare(label(b), locale, { sensitivity: 'base' });
			return (sortDir === 'asc' ? comparison : -comparison) || a.provider_id.localeCompare(b.provider_id);
		}
		return compareAnalyticsTableRows(a, b, sortKey, sortDir);
	});

	const toggleSort = (key: SortKey) => {
		if (sortKey === key) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
		else {
			setSortKey(key);
			setSortDir('desc');
		}
	};

	const toggleProviderModels = async (row: ProviderUsageRow) => {
		const key = providerGroupKey(row);
		const isCurrentlyExpanded = expandedProviderIds.has(key);
		setExpandedProviderIds((prev) => {
			const next = new Set(prev);
			if (next.has(key)) next.delete(key);
			else next.add(key);
			return next;
		});
		if (isCurrentlyExpanded || modelRowsByProvider[key] || modelRowsLoading[key]) return;

		setModelRowsLoading((prev) => ({ ...prev, [key]: true }));
		setDetailError(false);
		const generation = queryGeneration.current;
		try {
			const { start_date, end_date } = committedQuery;
			const params = new URLSearchParams({ start_date, end_date });
			setProviderGroupFilter(params, row);
			const response = await fetch(`/api/admin/analytics/models?${params.toString()}`);
			const data = await readJson<ApiResponse<ModelUsageRow[]>>(response);
			if (generation !== queryGeneration.current) return;
			if (!response.ok || !data.success) throw new Error(data.message);
			if (data.success) {
				setModelRowsByProvider((prev) => ({ ...prev, [key]: data.data ?? [] }));
			}
		} catch (e) {
			console.error('Fetch provider model usage error:', e);
			if (generation === queryGeneration.current) setDetailError(true);
		} finally {
			if (generation === queryGeneration.current)
				setModelRowsLoading((prev) => ({ ...prev, [key]: false }));
		}
	};

	const Th = ({ label, columnKey }: { label: string; columnKey: SortKey }) => (
		<th
			hidden={!analyticsColumnVisible(columnKey, view)}
			className="px-4 py-3 text-left text-xs font-medium text-gray-500 normal-case tracking-normal whitespace-nowrap"
		>
			<button type="button" onClick={() => toggleSort(columnKey)} className="hover:text-gray-700">
				{label} {sortKey === columnKey && (sortDir === 'asc' ? '↑' : '↓')}
			</button>
		</th>
	);

	const exportCsv = () => {
		const { start_date, end_date } = committedQuery;
		const headers = [
			'provider_id',
			'provider_name',
			'request_count',
			'input_tokens',
			'output_tokens',
			'cache_read_tokens',
			'cache_write_tokens',
			'cache_hit_rate',
			'standard_cost',
			'charged_cost',
			'metered_cost',
			'success_count',
			'error_count',
			'success_rate',
			'avg_latency_ms',
			'avg_first_reasoning_token_ms',
			'avg_first_token_ms',
			'avg_effective_ttft_ms',
			'avg_reasoning_phase_ms',
			'reasoning_ttft_rate',
			'content_ttft_rate',
			'avg_upstream_response_ms',
			'tokens_per_second',
			'failover_rate',
			'avg_attempts',
			'avg_charged_per_request',
			'failover_request_count',
			'failover_request_rate',
			'stream_tokens_per_second',
			'stream_sample_count',
			'range_start_utc',
			'range_end_utc',
			'provider_kind',
			'provider_kind_label',
			'provider_account_name',
		];
		const dataRows: string[][] = sorted.map((r) => [
			r.provider_id,
			r.provider_name ?? '',
			String(r.request_count),
			String(r.input_tokens),
			String(r.output_tokens),
			String(r.cache_read_tokens),
			String(r.cache_write_tokens),
			String(r.cache_hit_rate),
			String(r.standard_cost ?? 0),
			String(r.charged_cost),
			String(r.metered_cost),
			String(r.success_count),
			String(r.error_count),
			String(r.success_rate),
			r.avg_latency_ms != null ? String(r.avg_latency_ms) : '',
			formatMaybeNumber(r.avg_first_reasoning_token_ms),
			formatMaybeNumber(r.avg_first_token_ms),
			formatMaybeNumber(r.avg_effective_ttft_ms),
			formatMaybeNumber(r.avg_reasoning_phase_ms),
			formatMaybeNumber(r.reasoning_ttft_rate, 1),
			formatMaybeNumber(r.content_ttft_rate, 1),
			formatMaybeNumber(r.avg_upstream_response_ms),
			formatMaybeNumber(r.tokens_per_second, 2),
			String(r.failover_rate),
			formatMaybeNumber(r.avg_attempts, 2),
			String(r.avg_charged_per_request),
			String(r.failover_request_count ?? ''),
			String(r.failover_request_rate ?? ''),
			String(r.stream_tokens_per_second ?? ''),
			String(r.stream_sample_count ?? ''),
			start_date,
			end_date,
			analyticsServiceKind(r.provider_id) ?? providerById.get(r.provider_id)?.kind ?? r.provider_kind ?? '',
			providerKind(r.provider_id, r.provider_kind).label,
			providerUsageIdentity(r).name,
		]);
		const csv = csvRowsToString([headers, ...dataRows]);
		downloadCsvFile(`provider-usage-${filenameTimestamp()}.csv`, csv);
	};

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
					<button
						type="button"
						onClick={exportCsv}
						disabled={isLoading || loadError || sorted.length === 0}
						className="inline-flex h-9 items-center gap-2 rounded-lg border border-gray-200 bg-white px-3 text-xs text-gray-600 hover:bg-gray-50 disabled:opacity-40"
					>
						<ArrowDownTrayIcon className="h-4 w-4" aria-hidden="true" />
						{tCommon('exportCsv')}
					</button>
				</div>
			</div>

			{loadError && <AnalyticsLoadError onRetry={() => setRefresh((n) => n + 1)} />}
			{detailError && (
				<p role="alert" className="mb-3 text-sm text-red-600">
					{tA('insights.detailError')}
				</p>
			)}
			{!isLoading && !loadError && (
				<AnalyticsInsights rows={filteredRows} currency={billingCurrency} scope="providers" />
			)}
			<AnalyticsControls
				search={search}
				onSearch={setSearch}
				view={view}
				onView={setView}
				count={filteredRows.length}
				users={false}
			>
				<AnalyticsProviderKindFilter
					value={kindFilter}
					onChange={setKindFilter}
					kinds={rows.map((r) => providerKind(r.provider_id, r.provider_kind))}
				/>
				{(view === 'cost' || view === 'all') && (
					<AnalyticsTokenDisplayPicker value={tokenDisplayMode} onChange={setTokenDisplayMode} label="" />
				)}
			</AnalyticsControls>
			<div className="admin-content-panel admin-table-surface overflow-hidden rounded-xl border border-gray-200 bg-white">
				<div className="overflow-x-auto">
					<table className="admin-data-table min-w-full divide-y divide-gray-200">
						<thead className="bg-gray-50">
							<tr>
								<Th label={tA('columns.providerKind')} columnKey="provider_kind" />
								<Th label={tA('columns.providerAccount')} columnKey="provider_name" />
								<Th label={tA('columns.requests')} columnKey="request_count" />
								<Th label={tA('columns.inputTokens')} columnKey="input_tokens" />
								<Th label={tA('columns.outputTokens')} columnKey="output_tokens" />
								<Th label={tA('columns.cacheHitRate')} columnKey="cache_hit_rate" />
								<Th label={tA('columns.standard')} columnKey="standard_cost" />
								<Th label={tA('columns.charged')} columnKey="charged_cost" />
								<Th label={tA('columns.metered')} columnKey="metered_cost" />
								<Th label={tA('columns.avgChargedPerReq')} columnKey="avg_charged_per_request" />
								<Th label={tA('columns.successRate')} columnKey="success_rate" />
								<Th label={tA('columns.avgLatencyMs')} columnKey="avg_latency_ms" />
								<Th label={tA('columns.ttft')} columnKey="avg_effective_ttft_ms" />
								<Th label={tA('columns.avgUpstreamMs')} columnKey="avg_upstream_response_ms" />
								<Th label={tA('insights.streamSpeed')} columnKey="stream_tokens_per_second" />
								<Th label={tA('insights.failoverShare')} columnKey="failover_request_rate" />
								<Th label={tA('columns.avgAttempts')} columnKey="avg_attempts" />
							</tr>
						</thead>
						<tbody className="bg-white divide-y divide-gray-200">
							{sorted.map((r) => {
								const { start_date, end_date } = committedQuery;
								const logQuery = new URLSearchParams();
								setProviderGroupFilter(logQuery, r);
								const key = providerGroupKey(r);
								logQuery.set('start_date', start_date);
								logQuery.set('end_date', end_date);
								const isExpanded = expandedProviderIds.has(key);
								const modelRows = modelRowsByProvider[key] ?? [];
								const isModelRowsLoading = modelRowsLoading[key] === true;
								const identity = providerUsageIdentity(r);
								return (
									<Fragment key={key}>
										<tr
											className={`cursor-pointer hover:bg-gray-50 ${
												isExpanded ? 'admin-data-row-open bg-gray-50/40' : ''
											}`}
											onClick={() => void toggleProviderModels(r)}
										>
											<td className="px-4 py-3 text-sm whitespace-nowrap text-gray-600">
												<AnalyticsProviderKindText label={providerKind(r.provider_id, r.provider_kind).label} />
											</td>
											<td
												hidden={!analyticsColumnVisible('provider_name', view)}
												className="px-4 py-3 text-sm"
											>
												<button
													type="button"
													className="w-full min-w-0 text-left"
													aria-expanded={isExpanded}
													title={identity.title}
												>
													<ProviderAccountLines
														identity={{ ...identity, kind: null }}
														nameClassName="font-medium text-gray-800"
														badge={deletedProviderBadge(r.provider_id)}
													/>
												</button>
											</td>
											<td
												hidden={!analyticsColumnVisible('request_count', view)}
												className="px-4 py-3 text-sm text-gray-900"
											>
												{r.request_count.toLocaleString()}
											</td>
											<td
												hidden={!analyticsColumnVisible('input_tokens', view)}
												className="px-4 py-3 text-sm"
											>
												<AnalyticsTokenCount value={r.input_tokens} mode={tokenDisplayMode} />
											</td>
											<td
												hidden={!analyticsColumnVisible('output_tokens', view)}
												className="px-4 py-3 text-sm"
											>
												<AnalyticsTokenCount value={r.output_tokens} mode={tokenDisplayMode} />
											</td>
											<td
												hidden={!analyticsColumnVisible('cache_hit_rate', view)}
												className="px-4 py-3 text-sm"
											>
												<span className={cacheHitRateClassName(r.cache_hit_rate)}>
													{r.input_tokens > 0 ? `${r.cache_hit_rate.toFixed(1)}%` : '—'}
												</span>
											</td>
											<td
												hidden={!analyticsColumnVisible('standard_cost', view)}
												className="px-4 py-3 text-sm text-gray-600 tabular-nums"
											>
												{formatGatewayMoneyCode(r.standard_cost ?? 0, billingCurrency, 4)}
											</td>
											<td
												hidden={!analyticsColumnVisible('charged_cost', view)}
												className="px-4 py-3 text-sm text-gray-600 tabular-nums"
											>
												<FinancialAmount
													value={r.charged_cost}
													standard={r.standard_cost}
													currency={billingCurrency}
												/>
											</td>
											<td
												hidden={!analyticsColumnVisible('metered_cost', view)}
												className="px-4 py-3 text-sm text-gray-600 tabular-nums"
											>
												<FinancialAmount
													value={r.metered_cost}
													standard={r.standard_cost}
													currency={billingCurrency}
												/>
											</td>
											<td
												hidden={!analyticsColumnVisible('avg_charged_per_request', view)}
												className="px-4 py-3 text-sm text-gray-600"
											>
												{formatGatewayMoneyCode(r.avg_charged_per_request, billingCurrency, 6)}
											</td>
											<td
												hidden={!analyticsColumnVisible('success_rate', view)}
												className="px-4 py-3 text-sm"
											>
												<span className={successRateClassName(r.success_rate)}>
													{r.success_rate.toFixed(1)}%
												</span>
											</td>
											<td
												hidden={!analyticsColumnVisible('avg_latency_ms', view)}
												className="px-4 py-3 text-sm text-gray-600 tabular-nums"
											>
												{r.avg_latency_ms != null ? formatLatencyMs(r.avg_latency_ms) : tCommon('noData')}
											</td>
											<td
												hidden={!analyticsColumnVisible('avg_effective_ttft_ms', view)}
												className="px-4 py-3 text-sm text-gray-600"
											>
												<AnalyticsTtftCell metrics={r} noDataLabel={tCommon('noData')} />
											</td>
											<td
												hidden={!analyticsColumnVisible('avg_upstream_response_ms', view)}
												className="px-4 py-3 text-sm text-gray-600 tabular-nums"
											>
												{r.avg_upstream_response_ms != null
													? formatLatencyMs(r.avg_upstream_response_ms)
													: tCommon('noData')}
											</td>
											<td
												title={tA('insights.streamSamples', { count: r.stream_sample_count ?? 0 })}
												hidden={!analyticsColumnVisible('stream_tokens_per_second', view)}
												className="px-4 py-3 text-sm text-gray-600"
											>
												{r.stream_tokens_per_second != null
													? r.stream_tokens_per_second.toFixed(1)
													: tCommon('noData')}
											</td>
											<td
												hidden={!analyticsColumnVisible('failover_request_rate', view)}
												className="px-4 py-3 text-sm text-gray-600"
											>
												{r.failover_request_rate != null ? `${r.failover_request_rate.toFixed(1)}%` : '—'}
											</td>
											<td
												hidden={!analyticsColumnVisible('avg_attempts', view)}
												className="px-4 py-3 text-sm text-gray-600"
											>
												{r.avg_attempts != null ? r.avg_attempts.toFixed(2) : tCommon('noData')}
											</td>
										</tr>
										{isExpanded ? (
											<tr key={`${key}:models`} className="bg-gray-50/60">
												<td
													colSpan={
														[
															'provider_kind',
															'provider_name',
															'request_count',
															'input_tokens',
															'output_tokens',
															'cache_hit_rate',
															'standard_cost',
															'charged_cost',
															'metered_cost',
															'avg_charged_per_request',
															'success_rate',
															'avg_latency_ms',
															'avg_effective_ttft_ms',
															'avg_upstream_response_ms',
															'stream_tokens_per_second',
															'failover_request_rate',
															'avg_attempts',
														].filter((key) => analyticsColumnVisible(key, view)).length
													}
													className="border-l-4 border-gray-300 px-5 py-4"
												>
													{isModelRowsLoading ? (
														<div className="py-4 text-sm text-gray-500">{tA('loadingModelUsage')}</div>
													) : modelRows.length === 0 ? (
														<div className="py-4 text-sm text-gray-500">{tA('noModelUsageForProvider')}</div>
													) : (
														<div className="overflow-hidden rounded-lg border border-gray-200 bg-white shadow-sm ring-1 ring-gray-100">
															<table className="min-w-full divide-y divide-gray-200">
																<thead className="bg-gray-50">
																	<tr>
																		<th className="px-3 py-2 text-left text-xs font-medium normal-case tracking-normal text-gray-500">
																			{tA('columns.model')}
																		</th>
																		<th className="px-3 py-2 text-left text-xs font-medium normal-case tracking-normal text-gray-500">
																			{tA('columns.routeGroup')}
																		</th>
																		<th className="px-3 py-2 text-left text-xs font-medium normal-case tracking-normal text-gray-500">
																			{tA('columns.requests')}
																		</th>
																		<th className="px-3 py-2 text-left text-xs font-medium normal-case tracking-normal text-gray-500">
																			{tA('columns.inputTokens')}
																		</th>
																		<th className="px-3 py-2 text-left text-xs font-medium normal-case tracking-normal text-gray-500">
																			{tA('columns.outputTokens')}
																		</th>
																		<th className="px-3 py-2 text-left text-xs font-medium normal-case tracking-normal text-gray-500">
																			{tA('columns.cacheHitRate')}
																		</th>
																		<th className="px-3 py-2 text-left text-xs font-medium normal-case tracking-normal text-gray-500">
																			{tA('columns.standard')}
																		</th>
																		<th className="px-3 py-2 text-left text-xs font-medium normal-case tracking-normal text-gray-500">
																			{tA('columns.charged')}
																		</th>
																		<th className="px-3 py-2 text-left text-xs font-medium normal-case tracking-normal text-gray-500">
																			{tA('columns.metered')}
																		</th>
																		<th className="px-3 py-2 text-left text-xs font-medium normal-case tracking-normal text-gray-500">
																			{tA('columns.avgChargedPerReq')}
																		</th>
																		<th className="px-3 py-2 text-left text-xs font-medium normal-case tracking-normal text-gray-500">
																			{tA('columns.successRate')}
																		</th>
																		<th className="px-3 py-2 text-left text-xs font-medium normal-case tracking-normal text-gray-500">
																			{tA('columns.avgLatencyMs')}
																		</th>
																		<th className="px-3 py-2 text-left text-xs font-medium normal-case tracking-normal text-gray-500">
																			{tA('columns.ttft')}
																		</th>
																		<th className="px-3 py-2 text-left text-xs font-medium normal-case tracking-normal text-gray-500">
																			{tA('insights.streamSpeed')}
																		</th>
																		<th className="px-3 py-2 text-left text-xs font-medium normal-case tracking-normal text-gray-500">
																			{tA('insights.failoverShare')}
																		</th>
																	</tr>
																</thead>
																<tbody className="divide-y divide-gray-100">
																	{modelRows.map((modelRow) => {
																		const modelLogQuery = new URLSearchParams(logQuery);
																		modelLogQuery.set('model_id', modelRow.model_id);
																		modelLogQuery.set('route_group', modelRow.route_group);
																		return (
																			<tr
																				key={`${r.provider_id}\t${modelRow.model_id}\t${modelRow.route_group}`}
																				className="hover:bg-gray-50"
																			>
																				<td className="px-3 py-2 text-sm">
																					<Link
																						href={`/gateway/request-logs?${modelLogQuery.toString()}`}
																						className="text-gray-800 hover:underline"
																						onClick={(event) => event.stopPropagation()}
																					>
																						{modelRow.model_id}
																					</Link>
																				</td>
																				<td className="px-3 py-2 text-sm font-mono text-gray-700">
																					{modelRow.route_group}
																				</td>
																				<td className="px-3 py-2 text-sm text-gray-900">
																					{modelRow.request_count.toLocaleString()}
																				</td>
																				<td className="px-3 py-2 text-sm">
																					<AnalyticsTokenCount
																						value={modelRow.input_tokens}
																						mode={tokenDisplayMode}
																					/>
																				</td>
																				<td className="px-3 py-2 text-sm">
																					<AnalyticsTokenCount
																						value={modelRow.output_tokens}
																						mode={tokenDisplayMode}
																					/>
																				</td>
																				<td className="px-3 py-2 text-sm">
																					<span className={cacheHitRateClassName(modelRow.cache_hit_rate)}>
																						{modelRow.input_tokens > 0
																							? `${modelRow.cache_hit_rate.toFixed(1)}%`
																							: '—'}
																					</span>
																				</td>
																				<td className="px-3 py-2 text-sm text-gray-600 tabular-nums">
																					{formatGatewayMoneyCode(
																						modelRow.standard_cost ?? 0,
																						billingCurrency,
																						4
																					)}
																				</td>
																				<td className="px-3 py-2 text-sm text-gray-600 tabular-nums">
																					<FinancialAmount
																						value={modelRow.charged_cost}
																						standard={modelRow.standard_cost}
																						currency={billingCurrency}
																					/>
																				</td>
																				<td className="px-3 py-2 text-sm text-gray-600 tabular-nums">
																					<FinancialAmount
																						value={modelRow.metered_cost}
																						standard={modelRow.standard_cost}
																						currency={billingCurrency}
																					/>
																				</td>
																				<td className="px-3 py-2 text-sm text-gray-600">
																					{formatGatewayMoneyCode(
																						modelRow.avg_charged_per_request,
																						billingCurrency,
																						6
																					)}
																				</td>
																				<td className="px-3 py-2 text-sm">
																					<span className={successRateClassName(modelRow.success_rate)}>
																						{modelRow.success_rate.toFixed(1)}%
																					</span>
																				</td>
																				<td className="px-3 py-2 text-sm text-gray-600 tabular-nums">
																					{modelRow.avg_latency_ms != null
																						? formatLatencyMs(modelRow.avg_latency_ms)
																						: tCommon('noData')}
																				</td>
																				<td className="px-3 py-2 text-sm text-gray-600">
																					<AnalyticsTtftCell
																						metrics={modelRow}
																						noDataLabel={tCommon('noData')}
																					/>
																				</td>
																				<td className="px-3 py-2 text-sm text-gray-600">
																					{modelRow.stream_tokens_per_second != null
																						? modelRow.stream_tokens_per_second.toFixed(1)
																						: tCommon('noData')}
																				</td>
																				<td className="px-3 py-2 text-sm text-gray-600">
																					{modelRow.failover_request_rate != null
																						? `${modelRow.failover_request_rate.toFixed(1)}%`
																						: '—'}
																				</td>
																			</tr>
																		);
																	})}
																</tbody>
															</table>
														</div>
													)}
												</td>
											</tr>
										) : null}
									</Fragment>
								);
							})}
						</tbody>
					</table>
				</div>
				{sorted.length === 0 && !isLoading && !loadError && (
					<div className="text-center py-12 text-gray-500">{tA('noData')}</div>
				)}
				{isLoading && <div className="text-center py-12 text-gray-500">{tCommon('loading')}</div>}
			</div>
		</div>
	);
}
