'use client';

import { AdminPageTitle } from '@/components/admin-page-title';
import { useCallback, useMemo, useState, type ComponentType, type ReactNode } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { ArrowUpRightIcon, ArrowsRightLeftIcon, BanknotesIcon, BoltIcon, ClockIcon, InformationCircleIcon, ShieldCheckIcon } from '@heroicons/react/24/outline';
import { DashboardRangeControl } from '@/components/dashboard/DashboardRangeControl';
import { DashboardCosts, DashboardOperations } from '@/components/dashboard/DashboardOperations';
import { dashboardPeriodChange } from '@/components/dashboard/dashboard-comparison';
import { DashboardActivity } from '@/components/dashboard/DashboardActivity';
import { DashboardModelDistributionChart } from '@/components/dashboard/DashboardModelDistributionChart';
import { DashboardTokenSummary } from '@/components/dashboard/DashboardTokenSummary';
import { DashboardTokenTrendChart } from '@/components/dashboard/DashboardTokenTrendChart';
import { dashboardLogsHref } from '@/components/dashboard/dashboard-links';
import { createRangeValue, formatGatewayRangeSummary, isRollingPreset, type GatewayTimeRangeValue } from '@/lib/analytics-range';
import { formatCompactTokens } from '@/lib/format-compact-tokens';
import { formatGatewayMoneyCode } from '@/lib/format-gateway-currency';
import { useBillingCurrency } from '@/lib/use-billing-currency';
import { useAnalyticsRange } from '@/lib/use-analytics-range';
import { AutoRefreshControl } from '@/components/AutoRefreshControl';
import { DASHBOARD_REFRESH_INTERVAL_OPTIONS, dashboardRefreshPreference } from '@/lib/auto-refresh-preference';
import { useDashboardSnapshot } from '@/components/dashboard/use-dashboard-snapshot';
import { DashboardNumber } from '@/components/dashboard/DashboardNumber';
import { InfoHintPopover } from '@/components/InfoHintPopover';
import { useGatewayDateTime } from '@/lib/use-gateway-datetime';

function DashboardHint({ label, trigger, children }: { label: string; trigger?: ReactNode; children: ReactNode }) {
  return (
    <InfoHintPopover label={label} openOnHover openOnFocus portal align="start"
      icon={trigger ?? <InformationCircleIcon className="h-6 w-6 p-1 text-gray-500" aria-hidden />}>
      <div className="space-y-2 leading-5">{children}</div>
    </InfoHintPopover>
  );
}

function Metric({ icon: Icon, tone, label, value, format, scope, change, hint, children }: {
  icon: ComponentType<{ className?: string }>; tone: string; label: string;
  value: number | null | undefined; format: (value: number) => string; scope: string;
  change: { label: string; tone: string; hint?: string } | null; hint?: ReactNode; children?: ReactNode;
}) {
  const badge = change && (
    <span className={`rounded px-1.5 py-0.5 text-[11px] font-medium tabular-nums ${change.tone}`}>
      {change.label}
    </span>
  );
  return (
    <div className="dashboard-metric admin-content-panel min-w-0 rounded-xl border border-gray-200 bg-white p-3 sm:p-5">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-1">
        <div className="flex min-h-8 items-center text-xs leading-4 text-gray-600">
          <span className={`dashboard-metric-icon mr-2 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${tone}`}>
            <Icon className="h-4 w-4" aria-hidden="true" />
          </span>
          <span className="min-w-0">{label}</span>
          {hint && <DashboardHint label={label}>{hint}</DashboardHint>}
        </div>
        <p className="dashboard-metric-value col-span-full mt-3 truncate font-mono text-3xl font-medium tabular-nums text-gray-950">
          <DashboardNumber value={value} format={format} scope={scope} />
        </p>
        {change && (
          <span className="dashboard-metric-change col-start-2 row-start-1 inline-flex">
            {change.hint ? <DashboardHint label={change.label} trigger={badge}>{change.hint}</DashboardHint> : badge}
          </span>
        )}
      </div>
      {children && <div className="mt-2 text-xs leading-5 text-gray-600">{children}</div>}
    </div>
  );
}

function DashboardThroughput({ rpm, tpm, scope }: { rpm: number; tpm: number; scope: string }) {
  const t = useTranslations('dashboard');
  const review = useTranslations('dashboard.review');
  const metrics = [
    { label: 'RPM', hint: review('rpmHint'), value: rpm, format: (value: number) => Math.round(value).toLocaleString() },
    { label: 'TPM', hint: review('tpmHint'), value: tpm, format: (value: number) => formatCompactTokens(Math.round(value)) },
  ];
  return (
    <div className="dashboard-throughput flex min-w-0 flex-wrap items-center justify-center gap-x-3 gap-y-1 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2">
      <div className="flex items-center whitespace-nowrap text-sm font-medium text-blue-700">
        <BoltIcon className="mr-1 h-4 w-4" aria-hidden />{review('lastMinute')}
        <DashboardHint label={t('throughput')}>
          <p>{review('throughputHint')}</p>
          {metrics.map(metric => (
            <p key={metric.label} className="flex justify-between gap-2">
              <span>{metric.label} · {metric.hint}</span>
              <strong className="tabular-nums text-gray-900">{Math.round(metric.value).toLocaleString()}</strong>
            </p>
          ))}
        </DashboardHint>
      </div>
      <dl className="flex flex-wrap items-baseline justify-center gap-y-1 divide-x divide-blue-200" aria-label={t('throughput')}>
        {metrics.map(metric => (
          <div key={metric.label} className="inline-flex items-baseline gap-1.5 whitespace-nowrap first:pr-4 last:pl-4">
            <dt className="order-2 text-sm font-medium text-gray-700">{metric.label}</dt>
            <dd className="order-1 font-mono text-2xl font-semibold leading-7 tabular-nums text-gray-950">
              <DashboardNumber value={metric.value} format={metric.format} scope={scope} />
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export default function DashboardPage() {
  const t = useTranslations('dashboard');
  const c = useTranslations('common');
  const op = useTranslations('dashboard.operations');
  const tr = useTranslations('timeRange');
  const review = useTranslations('dashboard.review');
  const [range, setRange, rangeReady] = useAnalyticsRange(true);
  const [rangeOpen, setRangeOpen] = useState(false);
  const { currency, loading: uiContextLoading } = useBillingCurrency();
  const { businessTimezone, formatTime, formatDateTime } = useGatewayDateTime();
  const pausedHint = rangeOpen ? t('liveRefresh.pausedDialog') : range.preset === 'custom' ? t('liveRefresh.pausedRange') : undefined;
  const { snapshot, loading, loadError, intervalMs, controls } = useDashboardSnapshot(range, businessTimezone, {
    ready: rangeReady && !uiContextLoading,
    paused: Boolean(pausedHint),
  });
  const stats = snapshot?.data;
  const operations = stats?.operations;
  const baseline = operations?.previous;
  const loadedRange = snapshot?.range ?? range;
  const scope = snapshot?.scope ?? 'initial';
  const rangeLabel = (value: GatewayTimeRangeValue) => formatGatewayRangeSummary(value, p => t(`rangeLabels.${p}`), tr('custom'), businessTimezone);
  const selectedRangeLabel = rangeLabel(range);
  const loadedRangeLabel = rangeLabel(loadedRange);
  const errorsHref = useMemo(() => dashboardLogsHref(loadedRange, { status: 'error' }), [loadedRange]);
  const kpi = stats?.kpi;
  const hasMetrics = kpi != null;
  const count = kpi?.totalRequests ?? 0;
  const hasTraffic = hasMetrics && count > 0;
  const errorRate = kpi?.errorRate ?? 0;
  const formatLatency = (value: number) => value >= 1000 ? `${(value / 1000).toFixed(2)}s` : `${Math.round(value)}ms`;
  const formatCount = (value: number) => Math.round(value).toLocaleString();
  const current = operations?.current;
  const { preset } = loadedRange;
  const comparisonLabel = preset === 'today' ? op('compareYesterday')
    : isRollingPreset(preset) ? op(preset === '1h' ? 'compareHours' : 'compareDays', { count: parseInt(preset, 10) })
    : op('comparePrevious');
  const timingDetails = (median?: number | null, samples?: number) => {
    if (!samples) return operations ? review('noTimingSamples') : '—';
    return (
      <Link href={dashboardLogsHref(loadedRange, { status: 'success' })} className="inline-flex max-w-full items-center gap-1 hover:text-gray-950">
        <span className="flex min-w-0 flex-wrap gap-x-2">
          <span>{op('median', { value: median == null ? '—' : formatLatency(median) })}</span>
          <span>{op('sampleCount', { count: samples })}</span>
        </span>
        <ArrowUpRightIcon className="h-3 w-3 shrink-0" aria-hidden />
      </Link>
    );
  };
  const change = (value: number | null | undefined, before: number | null | undefined, kind: 'count' | 'rate' | 'latency' | 'money') => {
    const result = dashboardPeriodChange(value, before, kind);
    if (!result) return null;
    const magnitude = result.value.toFixed(1);
    const sign = result.delta > 0 ? '+' : '−';
    const label = result.unit === 'new' ? op('newActivity')
      : sign + (result.unit === 'points' ? t('liveRefresh.points', { value: magnitude }) : `${magnitude}%`);
    const better = kind === 'rate' ? result.delta > 0 : kind === 'latency' ? result.delta < 0 : null;
    const tone = better === null ? 'bg-gray-100 text-gray-600'
      : better ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700';
    const hint = result.unit === 'points' && value != null && before != null
      ? t('liveRefresh.pointsHint', { current: value.toFixed(1), previous: before.toFixed(1) })
      : undefined;
    return { label, tone, hint };
  };
  const exploreWeek = useCallback(() => setRange(createRangeValue('7d', businessTimezone)), [setRange, businessTimezone]);
  const retry = () => void controls.refreshNow();

  return <div className="admin-content-workspace content-tone-inference min-h-full min-w-0 space-y-5 p-4 sm:space-y-6 sm:p-6 lg:p-8" aria-busy={loading}>
    <header className="dashboard-header">
      <div className="dashboard-heading grid min-w-0 items-center gap-x-6 gap-y-3" data-range={range.preset}>
        <AdminPageTitle>{t('title')}</AdminPageTitle>
        {kpi && <DashboardThroughput rpm={kpi.rpm ?? 0} tpm={kpi.tpm ?? 0} scope={scope} />}
        <div className="dashboard-controls flex min-w-0 flex-wrap items-center gap-2">
          <DashboardRangeControl value={range} label={selectedRangeLabel} timeZone={businessTimezone} onChange={setRange} onOpenChange={setRangeOpen} />
          <AutoRefreshControl {...controls} intervalMs={intervalMs} intervalOptions={DASHBOARD_REFRESH_INTERVAL_OPTIONS}
            onIntervalChange={dashboardRefreshPreference.write} refresh={controls.refreshNow} pausedHint={pausedHint} disabled={loading}
            label={t('liveRefresh.refreshLabel')} refreshLabel={t('refresh')} lastUpdatedAt={snapshot?.updatedAt ?? controls.lastUpdatedAt} />
        </div>
      </div>
    </header>
    {loadError && <div role="alert" className="flex items-center justify-between gap-4 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800"><span>{t('loadError')}</span><button type="button" onClick={retry} className="shrink-0 underline underline-offset-2">{t('retry')}</button></div>}
    <section aria-labelledby="dashboard-overview">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs text-gray-600">
        <div className="flex min-h-6 flex-wrap items-center gap-x-3">
          <h2 id="dashboard-overview" className="text-sm font-medium text-gray-900">{t('overview')}</h2>
          {loadedRangeLabel !== selectedRangeLabel && <span>{loadedRangeLabel}</span>}
          {operations && (
            <div className="flex items-center">
              {comparisonLabel}
              <DashboardHint label={comparisonLabel}>
                <p>{op('comparisonHint')}</p>
                <dl className="grid grid-cols-[auto_1fr] gap-x-3 tabular-nums">
                  <dt>{tr('start')}</dt>
                  <dd className="text-gray-900">{formatDateTime(operations.window.previousStart)}</dd>
                  <dt>{tr('end')}</dt>
                  <dd className="text-gray-900">{formatDateTime(operations.window.previousEnd)}</dd>
                </dl>
                <p>{op('comparisonGuide')}</p>
              </DashboardHint>
            </div>
          )}
        </div>
        <span role="status" className="tabular-nums">
          {loading ? c('loading') : snapshot && t('liveRefresh.updatedAt', { time: formatTime(new Date(snapshot.updatedAt).toISOString()) })}
        </span>
      </div>
      <div className="admin-summary-canvas grid grid-cols-2 gap-3 lg:grid-cols-3 lg:gap-4 2xl:grid-cols-6">
        <Metric icon={ArrowsRightLeftIcon} tone="bg-blue-50 text-blue-700" label={t('requests')} scope={scope}
          value={hasMetrics ? count : null} format={formatCount} change={change(count, baseline?.requests, 'count')}>
          {hasMetrics ? op('activeUsers', { count: kpi.activeUsers }) : '—'}
        </Metric>
        <Metric icon={ShieldCheckIcon} tone="bg-emerald-50 text-emerald-700" label={t('successRate')} scope={scope}
          value={hasTraffic ? kpi.successRate : null} format={value => `${value.toFixed(1)}%`}
          change={change(hasTraffic ? kpi.successRate : null, baseline && baseline.requests > 0 ? baseline.success / baseline.requests * 100 : null, 'rate')}
          hint={<>
            <p>{op('successHint')}</p>
            {current && hasTraffic && <p>{op('successBreakdown', {
              success: current.success, errors: current.errors, incomplete: current.incomplete, cancelled: current.cancelled,
            })}</p>}
          </>}>
          {hasTraffic && errorRate > 0 ? (
            <Link href={errorsHref} className="inline-flex items-center gap-1 hover:text-gray-950">
              {op('errorCount', { count: current?.errors ?? Math.round(count * errorRate / 100) })}
              <ArrowUpRightIcon className="h-3 w-3 shrink-0" aria-hidden />
            </Link>
          ) : hasTraffic ? null : hasMetrics ? t('waitingForRequests') : '—'}
        </Metric>
        <Metric icon={BoltIcon} tone="bg-cyan-50 text-cyan-700" label={op('ttftP95')} hint={op('ttftHint')} scope={scope}
          value={current?.ttftP95} format={formatLatency} change={change(current?.ttftP95, baseline?.ttftP95, 'latency')}>
          {timingDetails(current?.ttftP50, current?.ttftSamples)}
        </Metric>
        <Metric icon={ClockIcon} tone="bg-amber-50 text-amber-700" label={op('latencyP95')} hint={op('latencyHint')} scope={scope}
          value={current?.latencyP95} format={formatLatency} change={change(current?.latencyP95, baseline?.latencyP95, 'latency')}>
          {timingDetails(current?.latencyP50, current?.latencySamples)}
        </Metric>
        <Metric icon={BanknotesIcon} tone="bg-violet-50 text-violet-700" label={t('chargedCost')} scope={scope}
          value={kpi?.totalCost} format={value => formatGatewayMoneyCode(value, currency, 4)} change={change(kpi?.totalCost, baseline?.charged, 'money')}>
          {hasTraffic ? t('avgRequestCost', { amount: formatGatewayMoneyCode(kpi.totalCost / count, currency, 6) }) : hasMetrics ? t('noCharges') : '—'}
        </Metric>
        <Metric icon={BanknotesIcon} tone="bg-orange-50 text-orange-700" label={op('metered')} scope={scope} hint={op('recordedCost')}
          value={current?.metered} format={value => formatGatewayMoneyCode(value, currency, 4)} change={change(current?.metered, baseline?.metered, 'money')} />
      </div>
    </section>
    <div className={`grid min-w-0 items-stretch gap-5 ${hasTraffic ? 'xl:grid-cols-[minmax(0,1fr)_320px]' : ''}`}>
      <DashboardTokenTrendChart timeseries={stats?.timeseries ?? []} granularity={stats?.granularity ?? 'hour'} billingCurrency={currency} businessTimezone={businessTimezone} onExplore={range.preset === '7d' ? undefined : exploreWeek} />
      {hasTraffic && <div className="grid min-w-0 content-start gap-5 sm:grid-cols-2 xl:grid-cols-1">
        {operations && <DashboardCosts operations={operations} range={loadedRange} currency={currency} scope={scope} />}
        <DashboardTokenSummary kpi={kpi} rangeLabel={loadedRangeLabel} scope={scope} />
      </div>}
    </div>
    {operations && hasTraffic && <DashboardOperations operations={operations} range={loadedRange} />}
    <div className={`grid min-w-0 items-stretch gap-5 ${hasTraffic ? 'xl:grid-cols-2' : ''}`}>
      {hasTraffic && <DashboardModelDistributionChart motionScope={scope} modelDistribution={stats?.modelDistribution ?? []} topUsers={stats?.topUsers ?? []} billingCurrency={currency} range={loadedRange} rangeLabel={loadedRangeLabel} />}
      <DashboardActivity billingCurrency={currency} logs={stats?.recentLogs ?? []} errors={stats?.recentErrors ?? []} />
    </div>
  </div>;
}
