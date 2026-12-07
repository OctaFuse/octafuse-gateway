'use client';

import { AdminPageTitle } from '@/components/admin-page-title';

/**
 * 用户（邮箱）用量分析：预算占用、成功率等；支持 CSV 导出。
 */
import { Fragment, useCallback, useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { AnalyticsInsights, AnalyticsControls, AnalyticsLoadError } from '@/components/AnalyticsInsights';
import { analyticsColumnVisible, type AnalyticsView } from '@/lib/analytics-insights';
import { AnalyticsTokenCount } from '@/components/AnalyticsTokenCount';
import { AnalyticsTtftCell } from '@/components/AnalyticsTtftCell';
import { AnalyticsTokenDisplayPicker } from '@/components/AnalyticsTokenDisplayPicker';
import { useAnalyticsRange } from '@/lib/use-analytics-range';
import { AnalyticsRangeControl } from '@/components/AnalyticsRangeControl';
import { AnalyticsRefreshControl, useAnalyticsAutoRefresh } from '@/components/AnalyticsRefreshControl';
import { FinancialAmount } from '@/components/FinancialAmount';
import { ArrowDownTrayIcon, ChevronRightIcon } from '@heroicons/react/24/outline';
import { readApiJson, readJson } from '@/lib/api-json';
import { compareAnalyticsTableRows, type GatewayTimeRangeValue } from '@/lib/analytics-range';
import { formatGatewayMoneyCode } from '@/lib/format-gateway-currency';
import { formatLatencyMs } from '@/lib/format-latency';
import { cacheHitRateClassName, successRateClassName } from '@/lib/analytics-rate-style';
import type { TokenDisplayMode } from '@/lib/format-token-count';
import type { ApiResponse, ModelUsageRow, UserUsageRow } from '@/lib/types';
import { csvRowsToString, downloadCsvFile, filenameTimestamp } from '@/lib/csv';
import { useBillingCurrency } from '@/lib/use-billing-currency';
import { useGatewayDateTime } from '@/lib/use-gateway-datetime';

type SortKey = keyof UserUsageRow | '';
type SortDir = 'asc' | 'desc';

export default function UserUsagePage() {
	const t = useTranslations('analytics.userUsage');
	const tA = useTranslations('analytics');
	const tCommon = useTranslations('common');
	const [rows, setRows] = useState<UserUsageRow[]>([]);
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
	const [expandedUserEmails, setExpandedUserEmails] = useState<Set<string>>(() => new Set());
	const [modelRowsByUser, setModelRowsByUser] = useState<Record<string, ModelUsageRow[]>>({});
	const [modelRowsLoading, setModelRowsLoading] = useState<Record<string, boolean>>({});
	const { currency: billingCurrency } = useBillingCurrency();
	const { formatDateTime } = useGatewayDateTime();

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
				const response = await fetch(`/api/admin/analytics/users?${params.toString()}`, {
					signal: controller.signal,
					cache: 'no-store',
				});
				const data = await readApiJson<UserUsageRow[]>(response);
				if (controller.signal.aborted) return false;
				if (!response.ok || !data.success) throw new Error(data.message);
				setRows(data.data ?? []);
				setCommittedQuery(requestedRange);
				setLoadError(false);
				setDetailError(false);
				if (mode === 'query') setExpandedUserEmails(new Set());
				setModelRowsByUser({});
				setModelRowsLoading({});
				return true;
			} catch (e) {
				if (controller.signal.aborted) return false;
				setLoadError(true);
				console.error('Fetch user usage error:', e);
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

	const filteredRows = rows.filter((r) =>
		[r.user_email].some((value) => value?.toLowerCase().includes(search.trim().toLowerCase()))
	);

	const sorted = [...filteredRows].sort((a, b) => compareAnalyticsTableRows(a, b, sortKey, sortDir));

	const toggleSort = (key: SortKey) => {
		if (sortKey === key) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
		else {
			setSortKey(key);
			setSortDir('desc');
		}
	};

	const toggleUserModels = async (userEmail: string) => {
		const isCurrentlyExpanded = expandedUserEmails.has(userEmail);
		setExpandedUserEmails((prev) => {
			const next = new Set(prev);
			if (next.has(userEmail)) next.delete(userEmail);
			else next.add(userEmail);
			return next;
		});
		if (isCurrentlyExpanded || modelRowsByUser[userEmail] || modelRowsLoading[userEmail]) return;

		setModelRowsLoading((prev) => ({ ...prev, [userEmail]: true }));
		setDetailError(false);
		const generation = queryGeneration.current;
		try {
			const { start_date, end_date } = committedQuery;
			const params = new URLSearchParams({ start_date, end_date, user_email: userEmail });
			const response = await fetch(`/api/admin/analytics/models?${params.toString()}`);
			const data = await readJson<ApiResponse<ModelUsageRow[]>>(response);
			if (generation !== queryGeneration.current) return;
			if (!response.ok || !data.success) throw new Error(data.message);
			if (data.success) {
				setModelRowsByUser((prev) => ({ ...prev, [userEmail]: data.data ?? [] }));
			}
		} catch (e) {
			console.error('Fetch user model usage error:', e);
			if (generation === queryGeneration.current) setDetailError(true);
		} finally {
			if (generation === queryGeneration.current)
				setModelRowsLoading((prev) => ({ ...prev, [userEmail]: false }));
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

	const formatDate = (s: string | null) => formatDateTime(s);

	const exportCsv = () => {
		const { start_date, end_date } = committedQuery;
		const headers = [
			'user_email',
			'request_count',
			'input_tokens',
			'output_tokens',
			'standard_cost',
			'charged_cost',
			'metered_cost',
			'distinct_models',
			'last_active_at',
			'budget_max',
			'budget_spent',
			'wallet_granted',
			'wallet_spent',
			'budget_usage_rate_pct',
			'success_rate_pct',
			'error_count',
			'range_start_utc',
			'range_end_utc',
		];
		const dataRows: string[][] = sorted.map((r) => [
			r.user_email,
			String(r.request_count),
			String(r.input_tokens),
			String(r.output_tokens),
			String(r.standard_cost ?? 0),
			String(r.charged_cost),
			String(r.metered_cost),
			String(r.distinct_models),
			r.last_active_at ?? '',
			r.budget_max != null ? String(r.budget_max) : '',
			String(r.budget_spent),
			String(r.wallet_granted ?? 0),
			String(r.wallet_spent ?? 0),
			r.budget_usage_rate != null ? String(r.budget_usage_rate) : '',
			String(r.success_rate),
			String(r.error_count),
			start_date,
			end_date,
		]);
		const csv = csvRowsToString([headers, ...dataRows]);
		downloadCsvFile(`user-usage-${filenameTimestamp()}.csv`, csv);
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
				<AnalyticsInsights rows={filteredRows} currency={billingCurrency} scope="users" />
			)}
			<AnalyticsControls
				search={search}
				onSearch={setSearch}
				view={view}
				onView={setView}
				count={filteredRows.length}
				users={true}
			>
				{(view === 'cost' || view === 'all') && (
					<AnalyticsTokenDisplayPicker value={tokenDisplayMode} onChange={setTokenDisplayMode} label="" />
				)}
			</AnalyticsControls>
			<div className="admin-content-panel admin-table-surface overflow-hidden rounded-xl border border-gray-200 bg-white">
				<div className="overflow-x-auto">
					<table className="admin-data-table min-w-full divide-y divide-gray-200">
						<thead className="bg-gray-50">
							<tr>
								<Th label={tA('columns.userEmail')} columnKey="user_email" />
								<Th label={tA('columns.requests')} columnKey="request_count" />
								<Th label={tA('columns.inputTokens')} columnKey="input_tokens" />
								<Th label={tA('columns.outputTokens')} columnKey="output_tokens" />
								<Th label={tA('columns.standard')} columnKey="standard_cost" />
								<Th label={tA('columns.charged')} columnKey="charged_cost" />
								<Th label={tA('columns.metered')} columnKey="metered_cost" />
								<Th label={tA('columns.models')} columnKey="distinct_models" />
								<Th label={tA('columns.lastActive')} columnKey="last_active_at" />
								<Th label={tA('columns.budgetUsage')} columnKey="budget_usage_rate" />
								<Th label={tA('columns.wallet')} columnKey="wallet_granted" />
								<Th label={tA('columns.successRate')} columnKey="success_rate" />
							</tr>
						</thead>
						<tbody className="bg-white divide-y divide-gray-200">
							{sorted.map((r) => {
								const budgetHigh = r.budget_usage_rate != null && r.budget_usage_rate >= 80;
								const budgetCritical = r.budget_usage_rate != null && r.budget_usage_rate >= 100;
								const { start_date, end_date } = committedQuery;
								const logQuery = new URLSearchParams();
								logQuery.set('user_email', r.user_email);
								logQuery.set('start_date', start_date);
								logQuery.set('end_date', end_date);
								const isExpanded = expandedUserEmails.has(r.user_email);
								const modelRows = modelRowsByUser[r.user_email] ?? [];
								const isModelRowsLoading = modelRowsLoading[r.user_email] === true;
								return (
									<Fragment key={r.user_email}>
										<tr
											className={`cursor-pointer hover:bg-gray-50 ${
												isExpanded
													? 'bg-gray-50/40'
													: budgetCritical
													? 'bg-red-50'
													: budgetHigh
													? 'bg-yellow-50'
													: ''
											}`}
											onClick={() => void toggleUserModels(r.user_email)}
										>
											<td hidden={!analyticsColumnVisible('user_email', view)} className="px-4 py-3 text-sm">
												<div className="flex items-center gap-2">
													<button
														type="button"
														aria-label={tA('insights.detailLabel')}
														aria-expanded={isExpanded}
														onClick={(event) => {
															event.stopPropagation();
															void toggleUserModels(r.user_email);
														}}
														className="rounded p-1 text-gray-500 hover:bg-gray-100"
													>
														<ChevronRightIcon
															className={`h-4 w-4 ${isExpanded ? 'rotate-90' : ''}`}
															aria-hidden="true"
														/>
													</button>
													<Link
														href={`/gateway/request-logs?${logQuery.toString()}`}
														className="hover:underline"
														onClick={(event) => event.stopPropagation()}
													>
														{r.user_email}
													</Link>
												</div>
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
												hidden={!analyticsColumnVisible('distinct_models', view)}
												className="px-4 py-3 text-sm text-gray-600"
											>
												{r.distinct_models}
											</td>
											<td
												hidden={!analyticsColumnVisible('last_active_at', view)}
												className="px-4 py-3 text-sm text-gray-600"
											>
												{formatDate(r.last_active_at)}
											</td>
											<td
												hidden={!analyticsColumnVisible('budget_usage_rate', view)}
												className="px-4 py-3 text-sm"
											>
												{r.budget_usage_rate != null ? (
													<span
														className={
															budgetCritical
																? 'text-red-600 font-medium'
																: budgetHigh
																? 'text-yellow-600'
																: 'text-gray-600'
														}
													>
														{r.budget_usage_rate.toFixed(1)}%
													</span>
												) : (
													tCommon('noData')
												)}
											</td>
											<td
												hidden={!analyticsColumnVisible('wallet_granted', view)}
												className="px-4 py-3 text-sm tabular-nums text-gray-600"
											>
												{formatGatewayMoneyCode(
													Number(r.wallet_granted ?? 0) - Number(r.wallet_spent ?? 0),
													billingCurrency,
													2
												)}
											</td>
											<td
												hidden={!analyticsColumnVisible('success_rate', view)}
												className="px-4 py-3 text-sm"
											>
												<span className={successRateClassName(r.success_rate)}>
													{r.success_rate.toFixed(1)}%
												</span>
											</td>
										</tr>
										{isExpanded ? (
											<tr key={`${r.user_email}:models`} className="bg-gray-50/60">
												<td
													colSpan={
														[
															'user_email',
															'request_count',
															'input_tokens',
															'output_tokens',
															'standard_cost',
															'charged_cost',
															'metered_cost',
															'distinct_models',
															'last_active_at',
															'budget_usage_rate',
															'wallet_granted',
															'success_rate',
														].filter((key) => analyticsColumnVisible(key, view)).length
													}
													className="border-l-4 border-gray-300 px-5 py-4"
												>
													{isModelRowsLoading ? (
														<div className="py-4 text-sm text-gray-500">{tA('loadingModelUsage')}</div>
													) : modelRows.length === 0 ? (
														<div className="py-4 text-sm text-gray-500">{tA('noModelUsageForUser')}</div>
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
																			{tA('columns.successRate')}
																		</th>
																		<th className="px-3 py-2 text-left text-xs font-medium normal-case tracking-normal text-gray-500">
																			{tA('columns.avgLatencyMs')}
																		</th>
																		<th className="px-3 py-2 text-left text-xs font-medium normal-case tracking-normal text-gray-500">
																			{tA('columns.ttft')}
																		</th>
																		<th className="px-3 py-2 text-left text-xs font-medium normal-case tracking-normal text-gray-500">
																			{tA('columns.avgUpstreamMs')}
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
																				key={`${r.user_email}\t${modelRow.model_id}\t${modelRow.route_group}`}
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
																				<td className="px-3 py-2 text-sm">
																					<AnalyticsTtftCell
																						metrics={modelRow}
																						noDataLabel={tCommon('noData')}
																					/>
																				</td>
																				<td className="px-3 py-2 text-sm text-gray-600 tabular-nums">
																					{modelRow.avg_upstream_response_ms != null
																						? formatLatencyMs(modelRow.avg_upstream_response_ms)
																						: tCommon('noData')}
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
