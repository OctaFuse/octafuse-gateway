'use client';

import { Button, Checkbox, IconButton, NativeSelect, SearchInput } from '@/components/ui/controls';
import {
	ArrowPathIcon,
	CheckCircleIcon,
	PlusIcon,
	Squares2X2Icon,
	XMarkIcon,
} from '@heroicons/react/24/outline';
import { useProviderDialog } from '../use-provider-dialog';
import { VendorIcon } from '@/components/model-vendor-icon';
import { providerImportCatalogCopy } from '@/lib/provider-catalog-pure';
import type { UpstreamProtocol } from '@octafuse/core/upstream-protocol';
import { useLocale, useTranslations } from 'next-intl';
import { protocolSummariesFromEndpoints } from '../provider-utils';
import {
	PROVIDER_LIST_CATEGORY_FILTERS,
	PROVIDER_PROTOCOL_FILTERS,
	type ProviderImportCatalogRow,
	type ProviderListCategoryFilter,
} from '../types';
import { ProviderCatalogOutboundLink } from './provider-catalog-outbound-link';
import { ProviderProtocolBadges } from './provider-protocol-badges';
import { ProviderPresetHeaders } from './provider-preset-headers';

type ProviderImportModalProps = {
	open: boolean;
	catalogRows: ProviderImportCatalogRow[];
	filteredCatalogRows: ProviderImportCatalogRow[];
	configuredKinds: ReadonlySet<string>;
	catalogSearch: string;
	catalogProtocol: 'all' | UpstreamProtocol;
	catalogCategory: ProviderListCategoryFilter;
	catalogCategoryCounts: Record<ProviderListCategoryFilter, number>;
	catalogPlanOnly: boolean;
	catalogPlanCount: number;
	catalogLoading: boolean;
	catalogError: string;
	selected: Record<string, boolean>;
	selectedCount: number;
	submitting: boolean;
	onClose: () => void;
	onCatalogSearchChange: (value: string) => void;
	onCatalogProtocolChange: (protocol: 'all' | UpstreamProtocol) => void;
	onCatalogCategoryChange: (category: ProviderListCategoryFilter) => void;
	onCatalogPlanOnlyChange: (planOnly: boolean) => void;
	onReload: () => void;
	onManualCreate: () => void;
	onSelectAll: () => void;
	onClearSelection: () => void;
	onTogglePreset: (id: string) => void;
	onImport: () => void;
};

function CategoryTab(props: {
	label: string;
	count: number;
	active: boolean;
	disabled?: boolean;
	onClick: () => void;
}) {
	const { label, count, active, disabled, onClick } = props;
	return (
		<button
			type="button"
			role="tab"
			aria-selected={active}
			onClick={onClick}
			disabled={disabled}
			className={`relative -mb-px inline-flex items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2.5 text-sm transition-colors ui-focus ui-focus-inset disabled:opacity-50 ${
				active
					? 'border-gray-900 font-medium text-gray-950'
					: 'border-transparent text-gray-500 hover:border-gray-300 hover:text-gray-800'
			}`}
		>
			<span>{label}</span>
			<span
				className={`tabular-nums text-xs ${
					active ? 'text-gray-700' : 'text-gray-400'
				}`}
			>
				{count}
			</span>
		</button>
	);
}

function ToolbarTextAction(props: {
	label: string;
	disabled?: boolean;
	onClick: () => void;
}) {
	const { label, disabled, onClick } = props;
	return (
		<button
			type="button"
			onClick={onClick}
			disabled={disabled}
			className="font-medium text-gray-700 transition-colors hover:text-gray-950 hover:underline disabled:cursor-not-allowed disabled:text-gray-400 disabled:no-underline"
		>
			{label}
		</button>
	);
}

export function ProviderImportModal(props: ProviderImportModalProps) {
	const {
		open,
		catalogRows,
		filteredCatalogRows,
		configuredKinds,
		catalogSearch,
		catalogProtocol,
		catalogCategory,
		catalogCategoryCounts,
		catalogPlanOnly,
		catalogPlanCount,
		catalogLoading,
		catalogError,
		selected,
		selectedCount,
		submitting,
		onClose,
		onCatalogSearchChange,
		onCatalogProtocolChange,
		onCatalogCategoryChange,
		onCatalogPlanOnlyChange,
		onReload,
		onManualCreate,
		onSelectAll,
		onClearSelection,
		onTogglePreset,
		onImport,
	} = props;

	const t = useTranslations('providers.import');
	const tProviders = useTranslations('providers');
	const tUpstream = useTranslations('upstream');
	const tCommon = useTranslations('common');
	const locale = useLocale();
	const dialogRef = useProviderDialog(open, submitting, onClose);

	if (!open) return null;

	const hasFilters =
		catalogSearch.trim().length > 0 ||
		catalogProtocol !== 'all' ||
		catalogCategory !== 'all' ||
		catalogPlanOnly;
	const canSelectAll = filteredCatalogRows.length > 0;

	return (
		<div
			className="providers-design-workspace fixed inset-0 z-50 flex items-center justify-center bg-gray-950/40 p-3 sm:p-6"
			onMouseDown={(e) => {
				if (e.target === e.currentTarget && !submitting) {
					onClose();
				}
			}}
		>
			<div
				ref={dialogRef}
				tabIndex={-1}
				className="provider-dialog flex h-[min(780px,88dvh)] w-full max-w-5xl flex-col overflow-hidden rounded-2xl bg-white shadow-panel outline-none"
				role="dialog"
				aria-modal="true"
				aria-labelledby="provider-import-title"
			>
				<div className="shrink-0 border-b border-gray-200 bg-white">
					<div className="flex items-start justify-between gap-4 px-5 pb-3 pt-5 sm:px-6">
						<div className="min-w-0">
							<h2 id="provider-import-title" className="flex items-center gap-2.5 text-lg font-medium text-gray-900">
								<span className="provider-dialog-symbol" aria-hidden>
									<Squares2X2Icon className="h-5 w-5" />
								</span>
								{t('title')}
							</h2>
							<p className="mt-1 text-xs leading-5 text-gray-500">{t('subtitle')}</p>
						</div>
						<div className="flex shrink-0 items-center gap-2">
							<Button
								controlSize="compact"
								onClick={onManualCreate}
								disabled={submitting}
							>
								<PlusIcon className="h-4 w-4" aria-hidden />
								{t('manualCreate')}
							</Button>
							<IconButton
								onClick={onClose}
								disabled={submitting}
								controlSize="compact"
								aria-label={tCommon('close')}
							>
								<XMarkIcon className="h-5 w-5" aria-hidden />
							</IconButton>
						</div>
					</div>

					<div
						className="flex items-center gap-1 overflow-x-auto border-b border-gray-100 px-5 sm:px-6"
						role="tablist"
						aria-label={tProviders('filters.categoryAria')}
					>
						{PROVIDER_LIST_CATEGORY_FILTERS.map((category) => (
							<CategoryTab
								key={category}
								label={
									category === 'all'
										? tProviders('filters.all')
										: tProviders(`categories.${category}`)
								}
								count={catalogCategoryCounts[category]}
								active={catalogCategory === category}
								disabled={submitting || catalogLoading}
								onClick={() => onCatalogCategoryChange(category)}
							/>
						))}
					</div>

					<div className="flex flex-col gap-2 px-5 pb-3.5 pt-3 sm:flex-row sm:items-center sm:px-6">
						<div className="relative min-w-0 flex-1">
							<SearchInput
								clear={{ label: t('clearSearch'), onClear: () => onCatalogSearchChange('') }}
								controlSize="compact"
								value={catalogSearch}
								onChange={(e) => onCatalogSearchChange(e.target.value)}
								placeholder={t('searchPlaceholder')}
								aria-label={t('searchPlaceholder')}
								autoComplete="off"
							/>
						</div>
						<div className="flex flex-wrap items-center gap-2">
							<button
								type="button"
								aria-pressed={catalogPlanOnly}
								disabled={submitting || catalogLoading}
								onClick={() => onCatalogPlanOnlyChange(!catalogPlanOnly)}
								className={`ui-focus inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-xs transition-colors disabled:opacity-50 ${
									catalogPlanOnly
										? 'border-gray-900 bg-gray-900 font-medium text-white'
										: 'border-gray-200 bg-white text-gray-600 hover:border-gray-300 hover:bg-gray-50 hover:text-gray-900'
								}`}
							>
								<span>{tProviders('filters.planOnly')}</span>
								<span
									className={`font-mono text-[11px] tabular-nums ${
										catalogPlanOnly ? 'text-white/75' : 'text-gray-400'
									}`}
								>
									{catalogPlanCount}
								</span>
							</button>
							<NativeSelect
								controlSize="compact"
								className="w-auto min-w-[8rem] flex-1 sm:flex-none"
								aria-label={tProviders('filters.groupProtocol')}
								value={catalogProtocol}
								onChange={(e) =>
									onCatalogProtocolChange(e.target.value as 'all' | UpstreamProtocol)
								}
							>
								<option value="all">{tProviders('allProtocols')}</option>
								{PROVIDER_PROTOCOL_FILTERS.map((protocol) => (
									<option key={protocol} value={protocol}>
										{tUpstream(protocol)}
									</option>
								))}
							</NativeSelect>
							<IconButton
								controlSize="compact"
								disabled={submitting || catalogLoading}
								aria-label={t('reloadCatalog')}
								title={t('reloadCatalog')}
								onClick={onReload}
							>
								<ArrowPathIcon
									className={`h-4 w-4 ${catalogLoading ? 'animate-spin' : ''}`}
									aria-hidden
								/>
							</IconButton>
						</div>
					</div>
				</div>

				<div className="provider-import-body admin-quiet-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4 sm:px-6">
					{catalogLoading && catalogRows.length === 0 && (
						<div role="status" className="ui-dialog-card flex flex-col items-center justify-center gap-2 py-20 text-sm text-gray-500">
							<ArrowPathIcon className="h-5 w-5 animate-spin text-gray-400" aria-hidden />
							<span>{t('loadingCatalog')}</span>
						</div>
					)}
					{!catalogLoading && catalogError && (
						<div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-5 text-sm text-red-700">
							<p className="font-medium">{t('loadFailed')}</p>
							<p className="mt-1 text-xs leading-5 text-red-700/90">{catalogError}</p>
							<div className="mt-4 flex flex-wrap gap-2">
								<Button controlSize="compact" onClick={onReload}>
									{t('retry')}
								</Button>
								<Button controlSize="compact" tone="primary" onClick={onManualCreate}>
									<PlusIcon className="h-4 w-4" aria-hidden />
									{t('manualCreate')}
								</Button>
							</div>
						</div>
					)}
					{!catalogLoading && !catalogError && catalogRows.length === 0 && (
						<div className="ui-dialog-card py-20 text-center text-sm text-gray-500">
							<p>{t('catalogEmpty')}</p>
							<div className="mt-4 flex justify-center">
								<Button controlSize="compact" tone="primary" onClick={onManualCreate}>
									<PlusIcon className="h-4 w-4" aria-hidden />
									{t('manualCreate')}
								</Button>
							</div>
						</div>
					)}
					{!catalogLoading && !catalogError && catalogRows.length > 0 && filteredCatalogRows.length === 0 && (
						<div className="ui-dialog-card py-20 text-center text-sm text-gray-500">
							<p>{t('noMatch')}</p>
							<div className="mt-4 flex flex-wrap items-center justify-center gap-2">
								{hasFilters ? (
									<Button
										controlSize="compact"
										onClick={() => {
											onCatalogSearchChange('');
											onCatalogProtocolChange('all');
											onCatalogCategoryChange('all');
											onCatalogPlanOnlyChange(false);
										}}
									>
										{t('clearFilters')}
									</Button>
								) : null}
								<Button controlSize="compact" tone="primary" onClick={onManualCreate}>
									<PlusIcon className="h-4 w-4" aria-hidden />
									{t('manualCreate')}
								</Button>
							</div>
						</div>
					)}
					{!catalogError && filteredCatalogRows.length > 0 && (
						<ul className="provider-import-list grid grid-cols-1 gap-3 sm:grid-cols-2">
							{filteredCatalogRows.map((row) => {
								const checked = Boolean(selected[row.id]);
								const configured = configuredKinds.has(row.id);
								const copy = providerImportCatalogCopy(row, locale);
								return (
									<li
										key={row.id}
										className={`transition-all ${
											checked
												? '!border-sky-400/80 ring-1 ring-sky-200'
												: 'hover:border-gray-300 hover:shadow-xs'
										}`}
									>
										<div
											role="checkbox"
											aria-checked={checked}
											aria-label={t('selectRow', { name: copy.name })}
											tabIndex={submitting ? -1 : 0}
											onClick={() => {
												if (!submitting) onTogglePreset(row.id);
											}}
											onKeyDown={(e) => {
												if (!submitting && (e.key === 'Enter' || e.key === ' ')) {
													e.preventDefault();
													onTogglePreset(row.id);
												}
											}}
											className={`flex h-full cursor-pointer select-none flex-col p-3.5 transition-colors ui-focus ui-focus-inset ${
												checked ? 'bg-sky-50/45 hover:bg-sky-50/75' : 'hover:bg-gray-50/70'
											}`}
										>
											<div className="flex items-start justify-between gap-2.5">
												<div className="flex min-w-0 flex-1 items-center gap-2.5">
													<VendorIcon
														vendor={row.vendor_key}
														iconKey={row.icon_key}
														size="compact"
														className="shrink-0"
													/>
													<div className="flex min-w-0 flex-wrap items-center gap-1.5">
														<p className="truncate text-sm font-semibold text-gray-900" title={copy.name}>
															{copy.name}
														</p>
														{row.plan ? (
															<span className="inline-flex shrink-0 items-center rounded-full bg-sky-50 px-2 py-0.5 text-[11px] font-medium text-sky-700">
																{tProviders('filters.planBadge')}
															</span>
														) : null}
														{configured ? (
															<span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
																<CheckCircleIcon className="h-3 w-3" aria-hidden />
																{t('configured')}
															</span>
														) : null}
													</div>
												</div>
												<Checkbox
													className="pointer-events-none mt-0.5 shrink-0"
													checked={checked}
													readOnly
													tabIndex={-1}
													aria-hidden
												/>
											</div>

											{copy.description ? (
												<p
													className="mt-2 line-clamp-2 text-xs leading-5 text-gray-600"
													title={copy.description}
												>
													{copy.description}
												</p>
											) : null}
											{row.custom_params ? (
												<div className="mt-1">
													<ProviderPresetHeaders row={row} />
												</div>
											) : null}

											<div className="mt-auto pt-3">
												<div className="flex items-center justify-between gap-2 border-t border-gray-100 pt-2.5">
													<div className="min-w-0 flex-1">
														<ProviderProtocolBadges
															summaries={protocolSummariesFromEndpoints(row.endpoints, row.id)}
															compact
														/>
													</div>
													<ProviderCatalogOutboundLink
														links={row.links}
														stopPropagation
														className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-900"
													/>
												</div>
											</div>
										</div>
									</li>
								);
							})}
						</ul>
					)}
				</div>

				<div className="provider-dialog-footer flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-gray-200 bg-white px-5 py-3.5 sm:px-6">
					<div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-gray-600">
						<span className="tabular-nums">
							{tCommon('selected', { count: selectedCount })}
							{hasFilters ? (
								<>
									{' '}
									{t('selectedShowing', {
										filtered: filteredCatalogRows.length,
										total: catalogRows.length,
									})}
								</>
							) : (
								<>
									{' '}
									{t('selectedAvailable', { total: catalogRows.length })}
								</>
							)}
						</span>
						{canSelectAll || selectedCount > 0 ? (
							<span className="text-gray-300" aria-hidden>
								·
							</span>
						) : null}
						{canSelectAll ? (
							<ToolbarTextAction
								label={tCommon('selectAll')}
								disabled={submitting || catalogLoading}
								onClick={onSelectAll}
							/>
						) : null}
						{canSelectAll && selectedCount > 0 ? (
							<span className="text-gray-300" aria-hidden>
								·
							</span>
						) : null}
						{selectedCount > 0 ? (
							<ToolbarTextAction
								label={t('clear')}
								disabled={submitting || catalogLoading}
								onClick={onClearSelection}
							/>
						) : null}
					</div>
					<div className="flex items-center gap-2">
						<Button
							onClick={onClose}
							disabled={submitting}
						>
							{tCommon('cancel')}
						</Button>
						<Button
							onClick={() => void onImport()}
							disabled={submitting || catalogLoading || selectedCount === 0}
							tone="primary"
						>
							{submitting ? tCommon('importing') : t('importSelected', { count: selectedCount })}
						</Button>
					</div>
				</div>
			</div>
		</div>
	);
}
