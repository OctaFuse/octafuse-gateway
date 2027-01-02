'use client';

import { Button, IconButton, Input, Radio, SearchInput } from '@/components/ui/controls';
import { MultiplierBadge } from '@/components/financial-value';
import { useAdminPagePermissions } from '@/lib/admin-page-permissions';

import { useEffect, useId, useState, type RefObject } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import {
	ArrowPathIcon,
	MagnifyingGlassIcon,
	DocumentTextIcon,
	BeakerIcon,
	ShieldCheckIcon,
	ServerStackIcon,
	AdjustmentsHorizontalIcon,
	ClockIcon,
	LinkIcon,
	BookOpenIcon,
	KeyIcon,
	ChevronRightIcon,
	PencilSquareIcon,
} from '@heroicons/react/24/outline';
import { useProxyBaseUrlInput } from '@/components/proxy-connection-provider';
import { ProxyConnectionHint } from '@/components/proxy-connection-hint';
import { InfoHintPopover } from '@/components/InfoHintPopover';
import { AdminDialog } from '@/components/admin-dialog';
import { formatGatewayMoneyCompact } from '@/lib/format-gateway-currency';
import { GATEWAY_TOOLS } from '@/lib/gateway-tools';
import { invocationLogsHref } from '@/lib/request-log-kind';
import { ToolApiReference, ToolEndpoint, type ToolReferenceView } from './tool-api-guide';
import { TOOL_API_DEFINITIONS, isRestToolId, normalizeToolProxyUrl } from '../tool-api-guide';
import styles from './tool-provider-list.module.css';
import { ToolEngineDetails } from './tool-engine-details';
import { providerActivationBlock } from '../tool-provider-activation';
import { toolConfigurationState } from '../tool-workspace-state';
import {
	getPriceSummaryParts,
	parseDraftMoney,
	priceMultiplier,
	type PriceTripleDraft,
	type ProviderCardStatusFlags,
} from './provider-card-state';

type ServiceItem = {
	id: string;
	label: string;
	prices: PriceTripleDraft;
	savedPrices: PriceTripleDraft;
	savedConfigured: boolean;
	status: ProviderCardStatusFlags;
	unitLabel?: string;
	savedUnitLabel?: string;
};
export type ToolProviderGroup = {
	id: string;
	label: string;
	description: string;
	unitLabel: string;
	items: ServiceItem[];
	onSelect: (id: string) => void;
	onActivate?: (id: string) => void;
	busy: boolean;
	activatingId: string | null;
	feedback?: { kind: 'success' | 'error'; message: string };
};
const TYPE_ICONS: Record<string, typeof ServerStackIcon> = {
	'web-search': MagnifyingGlassIcon,
	'web-fetch': DocumentTextIcon,
	'web-deep-search': BeakerIcon,
	'ai-detection': ShieldCheckIcon,
};
const TYPE_TONES: Record<string, string> = {
	'web-search': 'bg-blue-50 text-blue-600',
	'web-fetch': 'bg-teal-50 text-teal-600',
	'web-deep-search': 'bg-violet-50 text-violet-600',
	'ai-detection': 'bg-amber-50 text-amber-600',
};

function formatDraftMoney(raw: string, currency: string): string {
	const amount = parseDraftMoney(raw);
	return amount == null ? '—' : formatGatewayMoneyCompact(amount, currency);
}

function formatPriceMultiplier(value: string, standard: string, locale: string): string | null {
	const factor = priceMultiplier(value, standard);
	return factor == null
		? null
		: `×${new Intl.NumberFormat(locale, {
				maximumSignificantDigits: 6,
		  }).format(factor)}`;
}

export function ToolProviderList({
	groups,
	currency,
	searchRef,
	refreshing = false,
	refreshDisabled = false,
	onRefresh,
}: {
	groups: ToolProviderGroup[];
	currency: string;
	searchRef: RefObject<HTMLInputElement>;
	refreshing?: boolean;
	refreshDisabled?: boolean;
	onRefresh?: () => void;
}) {
	const t = useTranslations('tools.workspace');
	const list = useTranslations('tools.serviceList');
	const api = useTranslations('tools.apiGuide');
	const badges = useTranslations('tools.providerCards');
	const ui = useTranslations('tools.ui');
	const common = useTranslations('common');
	const priceLabels = useTranslations('tools.unitPrices');
	const locale = useLocale();
	const permissions = useAdminPagePermissions();
	const canReadLogs = permissions.includes('logs.read');
	const canTestInPlayground = permissions.includes('routes.write');
	const proxyConnection = useProxyBaseUrlInput();
	const proxyBaseUrl = proxyConnection.value;
	const proxyInvalid = proxyBaseUrl.trim() !== '' && normalizeToolProxyUrl(proxyBaseUrl) == null;
	const [addressOpen, setAddressOpen] = useState(false);
	const [query, setQuery] = useState('');
	const [selectedId, setSelectedId] = useState(groups[0]?.id ?? '');
	const [view, setView] = useState<ToolReferenceView>('api');
	useEffect(() => {
		const revealAnchor = () => {
			const id = window.location.hash.slice(1);
			if (!GATEWAY_TOOLS.some((tool) => tool.configAnchor === id)) return;
			setSelectedId(id);
			setQuery('');
		};
		revealAnchor();
		window.addEventListener('hashchange', revealAnchor);
		return () => window.removeEventListener('hashchange', revealAnchor);
	}, []);

	const search = query.trim().toLocaleLowerCase();
	const visibleGroups = groups.filter(
		(group) =>
			!search ||
			[
				group.id,
				group.label,
				group.description,
				...(isRestToolId(group.id) ? [TOOL_API_DEFINITIONS[group.id].name] : []),
				...group.items.flatMap((item) => [item.id, item.label]),
			].some((value) => value.toLocaleLowerCase().includes(search))
	);
	const selected = groups.find((group) => group.id === selectedId) ?? groups[0];
	const current = selected ? toolConfigurationState(selected.items) : null;
	const Icon = selected ? TYPE_ICONS[selected.id] ?? ServerStackIcon : ServerStackIcon;
	const selectedDefinition = selected && isRestToolId(selected.id) ? TOOL_API_DEFINITIONS[selected.id] : null;
	function chooseTool(id: string) {
		setSelectedId(id);
		window.history.replaceState(window.history.state, '', `${window.location.pathname}${window.location.search}#${id}`);
	}

	const tabs = ['api', 'agent'] as const;
	const activePrices = current?.active ? getPriceSummaryParts(current.active.savedPrices) : null;
	return (
		<section className="min-w-0" aria-label={list('tools')}>
			<div className="grid min-w-0 items-start gap-4 lg:grid-cols-[212px_minmax(0,1fr)] xl:grid-cols-[232px_minmax(0,1fr)]">
				<aside className="min-w-0 space-y-2.5 lg:sticky lg:top-0" aria-label={t('directory')}>
					<div className="flex items-center justify-between gap-2 px-0.5">
						<h2 className="text-sm font-medium text-gray-900">{t('directory')}</h2>
						{onRefresh ? (
							<IconButton
								disabled={refreshing || refreshDisabled}
								onClick={onRefresh}
								aria-label={common('reload')}
								title={common('reload')}
							>
								<ArrowPathIcon className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
							</IconButton>
						) : null}
					</div>
					<div className="relative">
						<SearchInput
							ref={searchRef}
							value={query}
							onChange={(e) => setQuery(e.target.value)}
							aria-label={list('search')}
							placeholder={list('search')}
						/>
					</div>
					<div role="group" aria-label={t('selectTool')} className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-1">
						{visibleGroups.map((group) => {
							const state = toolConfigurationState(group.items);
							const active = selected?.id === group.id;
							const toolCode = isRestToolId(group.id) ? TOOL_API_DEFINITIONS[group.id].name : group.id;
							const dotClass =
								state.dirty || (state.active && !state.ready)
									? 'bg-amber-500'
									: state.ready
									? 'bg-emerald-500'
									: 'bg-gray-300';
							return (
								<button
									key={group.id}
									type="button"
									aria-pressed={active}
									onClick={() => chooseTool(group.id)}
									className={`relative flex min-w-0 flex-col gap-1.5 rounded-xl border px-3 py-2.5 text-left transition-all ui-focus ${
										active
											? 'border-teal-500/45 bg-white shadow-sm ring-1 ring-teal-500/15'
											: 'border-gray-200/80 bg-white/70 hover:border-gray-300 hover:bg-white'
									}`}
								>
									{active ? (
										<span
											className="absolute inset-y-2.5 left-0 w-[3px] rounded-r-full bg-teal-600"
											aria-hidden="true"
										/>
									) : null}
									<span className="flex min-w-0 items-center gap-2">
										<span className={`h-2 w-2 shrink-0 rounded-full ${dotClass}`} aria-hidden="true" />
										<span
											className={`min-w-0 flex-1 truncate text-sm leading-5 ${
												active ? 'font-semibold text-gray-950' : 'font-medium text-gray-800'
											}`}
											title={group.label}
										>
											{group.label}
										</span>
									</span>
									<span className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 pl-4">
										<span className="min-w-0 truncate font-mono text-[11px] leading-4 text-gray-400" title={toolCode}>
											{toolCode}
										</span>
										<span className="flex flex-wrap items-center gap-1 text-[11px] leading-4">
											{state.ready ? (
												<span className="rounded-md bg-teal-50 px-1.5 py-0.5 font-medium text-teal-700">
													{t('configured')}
												</span>
											) : (
												<span className="rounded-md bg-gray-100 px-1.5 py-0.5 text-gray-500">
													{ui('notConfigured')}
												</span>
											)}
											{state.dirty ? (
												<span className="rounded-md bg-amber-50 px-1.5 py-0.5 font-medium text-amber-700">
													{badges('unsaved')}
												</span>
											) : null}
										</span>
									</span>
								</button>
							);
						})}
					</div>
					{visibleGroups.length === 0 ? <p className="px-1 text-xs leading-5 text-gray-500">{t('noMatches')}</p> : null}
					{search ? (
						<button
							type="button"
							onClick={() => setQuery('')}
							className="px-1 text-xs text-gray-900 underline"
						>
							{list('clearFilters')}
						</button>
					) : null}
				</aside>
				{selected && current ? (
					<section id={selected.id} aria-labelledby="rest-tool-heading" className="min-w-0 space-y-4">
						<header className="admin-content-panel min-w-0 rounded-xl border border-gray-200 bg-white">
							<div className="space-y-3 p-4 sm:p-5">
								<div className="flex flex-wrap items-start justify-between gap-3">
									<div className="flex min-w-0 items-center gap-3">
										<span
											className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
												TYPE_TONES[selected.id]
											}`}
										>
											<Icon className="h-4 w-4" aria-hidden="true" />
										</span>
										<div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
											<div className="min-w-0">
												<h2 id="rest-tool-heading" className="break-words text-base font-semibold text-gray-950">
													{selected.label}
												</h2>
												{selectedDefinition ? (
													<p className="break-all font-mono text-xs text-gray-500">{selectedDefinition.name}</p>
												) : null}
											</div>
											<div className="flex flex-wrap items-center gap-1.5 text-xs">
												<span
													className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 font-medium ${
														current.ready ? 'bg-teal-50 text-teal-700' : 'bg-gray-100 text-gray-600'
													}`}
												>
													<span
														className={`h-1.5 w-1.5 rounded-full ${
															current.ready ? 'bg-emerald-500' : 'bg-gray-400'
														}`}
														aria-hidden="true"
													/>
													{current.ready ? t('configured') : ui('notConfigured')}
												</span>
												{current.dirty ? (
													<span className="rounded-full bg-amber-50 px-2 py-0.5 font-medium text-amber-700">
														{badges('unsaved')}
													</span>
												) : null}
											</div>
										</div>
									</div>
									<div className="flex flex-wrap items-center gap-1">
										{canTestInPlayground ? (
											<Link
												href={`/gateway/playground?mode=tools&tool=${selected.id}${
													current.active ? `&provider=${encodeURIComponent(current.active.id)}` : ''
												}`}
												aria-label={t('testTool')}
												title={`${t('testTool')} · ${ui('testSavedConfig')}`}
												className="ui-focus inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-900"
											>
												<BeakerIcon className="h-4 w-4" aria-hidden="true" />
											</Link>
										) : null}
										{canReadLogs ? (
											<Link
												href={invocationLogsHref({ source: 'rest', tool: selected.id })}
												aria-label={ui('invocations')}
												title={ui('invocations')}
												className="ui-focus inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-900"
											>
												<ClockIcon className="h-4 w-4" aria-hidden="true" />
											</Link>
										) : null}
									</div>
								</div>
								<p className="text-sm leading-6 text-gray-500">{selected.description}</p>
							</div>
							<div className="space-y-3 border-t border-gray-100 px-4 py-4 sm:px-5">
								{isRestToolId(selected.id) ? (
									<ToolEndpoint
										toolId={selected.id}
										baseUrl={proxyBaseUrl}
										action={
											<button
												type="button"
												onClick={() => setAddressOpen(true)}
												aria-haspopup="dialog"
												title={t('addressSettings')}
												className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-xs text-gray-500 hover:bg-gray-100 hover:text-gray-900 ui-focus"
											>
												<LinkIcon className="h-4 w-4" aria-hidden="true" />
												<span>{t('addressSettings')}</span>
											</button>
										}
									/>
								) : null}
								{current.active && activePrices ? (
									<div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-xl border border-gray-200/80 bg-gray-50/70 px-4 py-3 text-xs">
										<div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
											<span className="text-gray-500">{t('appliedProvider')}</span>
											<span className="font-medium text-gray-900">{current.active.label}</span>
											{!current.ready ? (
												<span className="rounded-md bg-amber-50 px-1.5 py-0.5 font-medium text-amber-800">
													{ui('notConfigured')}
												</span>
											) : null}
											<span className="text-gray-400">· {current.active.savedUnitLabel ?? selected.unitLabel}</span>
										</div>
										<dl className="flex flex-wrap items-center gap-x-5 gap-y-1">
											{(['standard', 'charged', 'metered'] as const).map((kind) => {
												const factor =
													kind === 'standard' ? null : formatPriceMultiplier(activePrices[kind], activePrices.standard, locale);
												return (
													<div key={kind} className="flex flex-wrap items-center gap-1.5">
														<dt className="text-xs text-gray-500">{priceLabels(kind)}</dt>
														<dd className="flex flex-wrap items-center gap-1.5">
															<span className="font-mono text-sm font-medium tabular-nums text-gray-900">
																{formatDraftMoney(activePrices[kind], currency)}
															</span>
															{factor ? <MultiplierBadge title={ui('multiplierHint')}>{factor}</MultiplierBadge> : null}
														</dd>
													</div>
												);
											})}
										</dl>
									</div>
								) : (
									<p className="rounded-lg border border-amber-200/80 bg-amber-50/80 px-3.5 py-2.5 text-xs leading-5 text-amber-900">
										{t('setupHint')}
									</p>
								)}
							</div>
						</header>
						<section
							aria-labelledby={`${selected.id}-providers-heading`}
							className="admin-content-panel min-w-0 overflow-hidden rounded-xl border border-gray-200 bg-white"
						>
							<div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 px-4 py-4 sm:px-5">
								<div className="flex flex-wrap items-center gap-2">
									<h3 id={`${selected.id}-providers-heading`} className="ui-section-title">
										<AdjustmentsHorizontalIcon className="h-4 w-4 text-gray-500" aria-hidden="true" />
										{t('tabs.providers')}
									</h3>
									<span className="font-mono text-xs text-gray-400">{selected.items.length}</span>
									<InfoHintPopover label={t('providersHelp')} openOnHover openOnFocus portal align="start">
										<p className="leading-5">{t('providersHint')}</p>
									</InfoHintPopover>
								</div>
								<div className="flex flex-wrap items-center gap-2 text-xs">
									<span className="text-gray-500">{list('savedConfigHint')}</span>
									{current.dirty ? (
										<span className="rounded-md bg-amber-50 px-1.5 py-0.5 font-medium text-amber-700">
											{badges('unsaved')}
										</span>
									) : null}
								</div>
							</div>
							<div className="min-w-0 px-4 sm:px-5">
								<ToolEngineList key={selected.id} group={selected} currency={currency} />
							</div>
						</section>
						<section
							aria-labelledby={`${selected.id}-docs-heading`}
							className="admin-content-panel min-w-0 overflow-hidden rounded-xl border border-gray-200 bg-white"
						>
							<div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-gray-100 px-4 py-3 sm:px-5">
								<h3 id={`${selected.id}-docs-heading`} className="ui-section-title">
									<BookOpenIcon className="h-4 w-4 text-gray-500" aria-hidden="true" />
									{t('documentation')}
								</h3>
								<div role="group" aria-label={t('documentation')} className="ui-pill-tabs">
									{tabs.map((tab) => (
										<button
											key={tab}
											type="button"
											aria-pressed={view === tab}
											onClick={() => setView(tab)}
											className="ui-pill-tab ui-focus !py-1 text-xs"
										>
											{t(`tabs.${tab}`)}
										</button>
									))}
								</div>
							</div>
							<div className="min-w-0 p-4 sm:p-5">
								{isRestToolId(selected.id) ? (
									<ToolApiReference key={selected.id} toolId={selected.id} baseUrl={proxyBaseUrl} view={view} />
								) : null}
							</div>
						</section>
					</section>
				) : (
					<div className="admin-content-panel rounded-xl border border-gray-200 bg-white px-5 py-16 text-center text-sm text-gray-500">
						{list('noResults')}
					</div>
				)}
			</div>
			<AdminDialog
				open={addressOpen}
				title={t('addressSettings')}
				hint={api('proxyHint')}
				onClose={() => setAddressOpen(false)}
				size="md"
				fallbackFocusRef={searchRef}
			>
				<div className="ui-dialog-card">
					<label htmlFor="rest-proxy-base" className="ui-label">
						{api('proxyBase')}
					</label>
					<Input
						className="font-mono"
						id="rest-proxy-base"
						type="url"
						value={proxyBaseUrl}
						placeholder="https://gateway.example.com"
						onChange={(e) => proxyConnection.setValue(e.target.value)}
						onBlur={proxyConnection.commit}
						aria-invalid={proxyInvalid}
						aria-describedby="rest-proxy-hint"
					/>
					<ProxyConnectionHint
						source={proxyConnection.source}
						canReset={proxyConnection.canReset}
						onReset={proxyConnection.reset}
					/>
					<p id="rest-proxy-hint" className={`mt-2 text-xs leading-5 ${proxyInvalid ? 'text-red-600' : 'text-gray-500'}`}>
						{proxyInvalid ? api('invalidBase') : api('authHint')}
					</p>
				</div>
			</AdminDialog>
		</section>
	);
}

function ToolEngineList({ group, currency }: { group: ToolProviderGroup; currency: string }) {
	const t = useTranslations('tools.serviceList');
	const ui = useTranslations('tools.ui');
	const badges = useTranslations('tools.providerCards');
	const prices = useTranslations('tools.unitPrices');
	const locale = useLocale();
	const usageName = useId();
	const detailsId = useId();
	const [expandedId, setExpandedId] = useState<string | null>(null);
	const toggleDetails = (id: string) => setExpandedId((current) => (current === id ? null : id));
	return (
		<div className={styles.container}>
			<div className={`${styles.row} ${styles.heading} border-b border-gray-100 py-3 text-xs text-gray-500`}>
				<span>
					{t('engines')} <span className="ml-2 font-mono text-gray-400">{currency}</span>
				</span>
				<span>{t('usageStatus')}</span>
				{(['standard', 'charged', 'metered'] as const).map((kind) => (
					<span key={kind} className="text-right">
						{prices(kind)}
					</span>
				))}
				<span className="text-right">{t('actions')}</span>
			</div>
			<div className="flex items-center justify-between gap-3 border-b border-gray-100 py-3 text-xs text-gray-500">
				<span>{t('currency', { currency })}</span>
			</div>
			<fieldset>
				<legend className="sr-only">{t('usageStatus')}</legend>
				<ul className="divide-y divide-gray-100" aria-label={t('enginesForTool', { name: group.label })}>
					{group.items.map((item) => {
						const flags = item.status;
						const parts = getPriceSummaryParts(item.savedPrices);
						const ready = item.savedConfigured && flags.isImplemented;
						const loss = Number(parts.charged) < Number(parts.metered);
						const open = () => group.onSelect(item.id);
						const blocked = providerActivationBlock(item);
						const switching = group.activatingId === item.id;
						const expanded = expandedId === item.id;
						const panelId = `${detailsId}-${item.id}`;
						return (
							<li key={item.id} data-tool={group.id} data-provider={item.id} className="relative">
								<div
									role="presentation"
									onClick={(event) => {
										if (
											!(event.target instanceof Element) ||
											event.target.closest('button,input,label,a,select,textarea')
										)
											return;
										toggleDetails(item.id);
									}}
									className={`${
										styles.row
									} relative cursor-pointer items-center py-3.5 transition-colors hover:bg-gray-50 ${
										flags.isActive ? 'bg-teal-50/30' : ''
									}`}
								>
									{flags.isActive ? (
										<span
											className="absolute inset-y-2.5 -left-4 w-[3px] rounded-r-full bg-teal-600 sm:-left-5"
											aria-hidden="true"
										/>
									) : null}
									<div className={`${styles.provider} min-w-0`}>
										<button
											type="button"
											aria-expanded={expanded}
											aria-controls={panelId}
											aria-label={t('engineDetails', { name: item.label })}
											onClick={() => toggleDetails(item.id)}
											className="flex w-full min-w-0 items-start gap-2 rounded text-left ui-focus"
										>
											<ChevronRightIcon
												className={`mt-0.5 h-4 w-4 shrink-0 text-gray-400 transition-transform duration-150 motion-reduce:transition-none ${
													expanded ? 'rotate-90' : ''
												}`}
												aria-hidden="true"
											/>
											<span className="min-w-0">
												<span className="block text-sm font-medium text-gray-900">{item.label}</span>
												<span className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-gray-500">
													<span className="inline-flex items-center gap-1">
														<KeyIcon className="h-3.5 w-3.5" aria-hidden="true" />
														{t(item.savedConfigured ? 'credentialsSaved' : 'credentialsMissing')}
													</span>
													{flags.isDirty ? <span className="text-amber-700">· {badges('unsaved')}</span> : null}
												</span>
											</span>
										</button>
									</div>
									<div className={styles.status}>
										<label
											title={
												flags.isActive
													? t('usageSelectionHint')
													: blocked
													? t(`activationBlocked.${blocked}`)
													: t('activateSavedHint')
											}
											className={`inline-flex min-h-9 items-center gap-2 rounded-lg px-2 text-xs ${
												flags.isActive
													? 'font-medium text-teal-700'
													: blocked
													? 'cursor-not-allowed text-gray-400'
													: 'cursor-pointer text-gray-600 hover:bg-gray-100'
											}`}
										>
											<Radio
												className="accent-teal-600"
												name={usageName}
												value={item.id}
												checked={flags.isActive}
												disabled={!group.onActivate || group.busy || (!flags.isActive && blocked != null)}
												aria-label={t('enableEngine', { name: item.label })}
												onChange={() => group.onActivate?.(item.id)}
											/>
											<span className="whitespace-nowrap">
												{switching
													? t('switching')
													: flags.isActive
													? t('inUse')
													: !flags.isImplemented
													? t('unavailable')
													: ready
													? t('standby')
													: t('needsSetup')}
											</span>
										</label>
									</div>
									{(['standard', 'charged', 'metered'] as const).map((kind) => {
										const factor = kind === 'standard' ? null : formatPriceMultiplier(parts[kind], parts.standard, locale);
										return (
											<div key={kind} className={`${styles.price} min-w-0 text-xs`}>
												<span className={`${styles.priceLabel} mb-1 block text-gray-500`}>{prices(kind)}</span>
												<div className={`${styles.amount} flex flex-wrap items-baseline gap-x-2 gap-y-1`}>
													<span
														className={`font-mono text-sm font-medium tabular-nums ${
															ready ? 'text-gray-900' : 'text-gray-500'
														}`}
													>
														{formatDraftMoney(parts[kind], currency)}
													</span>
													{factor ? (
														<MultiplierBadge title={ui('multiplierHint')}>{factor}</MultiplierBadge>
													) : null}
												</div>
												{kind === 'standard' ? (
													<span className="mt-1 block text-gray-400">{item.savedUnitLabel ?? group.unitLabel}</span>
												) : null}
												{kind === 'metered' && loss ? (
													<span className="mt-1 block text-amber-700">{badges('lossPricing')}</span>
												) : null}
											</div>
										);
									})}
									<div className={`${styles.actions} flex items-center justify-end`}>
										<Button
											disabled={group.busy}
											aria-label={t('configureEngine', { name: item.label })}
											aria-haspopup="dialog"
											onClick={(event) => {
												event.currentTarget.focus();
												open();
											}}
											controlSize="dense"
										>
											<PencilSquareIcon className="h-3.5 w-3.5" aria-hidden="true" />
											{t('configure')}
										</Button>
									</div>
								</div>
								<section
									id={panelId}
									hidden={!expanded}
									aria-label={t('engineDetails', { name: item.label })}
									className="border-t border-gray-100 bg-gray-50/60 px-4 py-4 sm:pl-6"
								>
									<ToolEngineDetails toolId={group.id} providerId={item.id} />
								</section>
							</li>
						);
					})}
				</ul>
			</fieldset>
			{group.feedback ? (
				<p
					role={group.feedback.kind === 'error' ? 'alert' : 'status'}
					className={`border-t border-gray-100 py-3 text-xs ${
						group.feedback.kind === 'error' ? 'text-red-600' : 'text-emerald-700'
					}`}
				>
					{group.feedback.message}
				</p>
			) : null}
		</div>
	);
}
