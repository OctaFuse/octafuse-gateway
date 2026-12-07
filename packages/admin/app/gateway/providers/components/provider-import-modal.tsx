'use client';

import { ArrowDownTrayIcon, ArrowPathIcon, ChevronDownIcon, MagnifyingGlassIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { useProviderDialog } from '../use-provider-dialog';
import { VendorIcon } from '@/components/model-vendor-icon';
import { providerImportCatalogCopy } from '@/lib/provider-catalog-pure';
import { useLocale, useTranslations } from 'next-intl';
import { protocolSummariesFromEndpoints } from '../provider-utils';
import type { ProviderImportCatalogRow } from '../types';
import { ProviderCatalogOutboundLink } from './provider-catalog-outbound-link';
import { ProviderProtocolBadges } from './provider-protocol-badges';

type ProviderImportModalProps = {
	open: boolean;
	catalogRows: ProviderImportCatalogRow[];
	filteredCatalogRows: ProviderImportCatalogRow[];
	catalogSearch: string;
	catalogLoading: boolean;
	catalogError: string;
	selected: Record<string, boolean>;
	selectedCount: number;
	submitting: boolean;
	canImport: boolean;
	onClose: () => void;
	onCatalogSearchChange: (value: string) => void;
	onSelectAll: () => void;
	onClearSelection: () => void;
	onTogglePreset: (id: string) => void;
	onImport: () => void;
};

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
		catalogSearch,
		catalogLoading,
		catalogError,
		selected,
		selectedCount,
		submitting,
		canImport,
		onClose,
		onCatalogSearchChange,
		onSelectAll,
		onClearSelection,
		onTogglePreset,
		onImport,
	} = props;

	const t = useTranslations('providers.import');
	const tCommon = useTranslations('common');
	const locale = useLocale();
	const dialogRef = useProviderDialog(open, submitting, onClose);

	if (!open) return null;

	const hasSearch = catalogSearch.trim().length > 0;
	const canSelectAll = filteredCatalogRows.length > 0;
	const selectionDisabled = !canImport || submitting || catalogLoading;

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
				className="provider-dialog flex h-[86dvh] max-h-[90dvh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl bg-white shadow-panel outline-none"
				role="dialog"
				aria-modal="true"
				aria-labelledby="provider-import-title"
			>
				<div className="provider-dialog-heading flex shrink-0 items-start justify-between gap-4 border-b border-gray-200 px-6 py-4">
					<div className="min-w-0">
						<h2 id="provider-import-title" className="flex items-center gap-2.5 text-lg font-medium text-gray-900">
							<span className="provider-dialog-symbol" aria-hidden>
								<ArrowDownTrayIcon className="h-5 w-5" />
							</span>
							{t('title')}
						</h2>
						<p className="mt-1 text-xs text-gray-500">{t('subtitle')}</p>
					</div>
					<button
						type="button"
						onClick={onClose}
						disabled={submitting}
						className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-gray-400 transition-colors hover:bg-gray-100 hover:text-gray-600 disabled:opacity-50"
						aria-label={tCommon('close')}
					>
						<XMarkIcon className="h-5 w-5" aria-hidden />
					</button>
				</div>

				<div className="flex shrink-0 items-center gap-3 border-b border-gray-200 bg-gray-50/70 px-5 py-2.5 sm:px-6">
					<div className="relative min-w-0 flex-1">
						<MagnifyingGlassIcon
							className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400"
							aria-hidden
						/>
						<input
							type="search"
							value={catalogSearch}
							onChange={(e) => onCatalogSearchChange(e.target.value)}
							className="h-9 w-full rounded-lg border border-gray-200 bg-white pl-9 pr-8 text-sm text-gray-900 placeholder:text-gray-400 focus:border-gray-400 focus:outline-none focus:ring-2 focus:ring-gray-200"
							placeholder={t('searchPlaceholder')}
							aria-label={t('searchPlaceholder')}
							autoComplete="off"
						/>
						{hasSearch && (
							<button
								type="button"
								onClick={() => onCatalogSearchChange('')}
								className="absolute right-1.5 top-1/2 inline-flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-gray-400 transition-colors hover:bg-gray-100 hover:text-gray-600 focus:outline-none focus:ring-2 focus:ring-gray-300"
								aria-label={t('clearSearch')}
							>
								<XMarkIcon className="h-3.5 w-3.5" aria-hidden />
							</button>
						)}
					</div>
				</div>

				<div className="provider-import-body min-h-0 flex-1 overflow-y-auto px-5 py-4 sm:px-6">
					{catalogLoading && (
						<div className="flex flex-col items-center justify-center gap-2 py-20 text-sm text-gray-500">
							<ArrowPathIcon className="h-5 w-5 animate-spin text-gray-400" aria-hidden />
							<span>{t('loadingCatalog')}</span>
						</div>
					)}
					{!catalogLoading && catalogError && (
						<div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">
							{catalogError}
						</div>
					)}
					{!catalogLoading && !catalogError && catalogRows.length === 0 && (
						<div className="py-20 text-center text-sm text-gray-500">{t('catalogEmpty')}</div>
					)}
					{!catalogLoading && !catalogError && catalogRows.length > 0 && filteredCatalogRows.length === 0 && (
						<div className="py-20 text-center text-sm text-gray-500">{t('noMatch')}</div>
					)}
					{!catalogLoading && !catalogError && filteredCatalogRows.length > 0 && (
						<ul className="provider-import-list grid grid-cols-1 gap-2.5 sm:grid-cols-2">
							{filteredCatalogRows.map((row) => {
								const checked = Boolean(selected[row.id]);
								const copy = providerImportCatalogCopy(row, locale);
								const selectLabel = t('selectRow', { name: copy.name });
								return (
									<li
										key={row.id}
										className={`transition-colors ${
											checked
												? '!border-sky-300 ring-1 ring-sky-200'
												: 'hover:border-gray-300'
										}`}
									>
										<div
											role={selectionDisabled ? undefined : 'checkbox'}
											aria-checked={selectionDisabled ? undefined : checked}
											aria-label={selectionDisabled ? undefined : selectLabel}
											tabIndex={selectionDisabled ? undefined : 0}
											onClick={() => {
												if (!selectionDisabled) onTogglePreset(row.id);
											}}
											onKeyDown={(e) => {
												if (!selectionDisabled && (e.key === 'Enter' || e.key === ' ')) {
													e.preventDefault();
													onTogglePreset(row.id);
												}
											}}
											className={`flex h-full items-start gap-3 p-3.5 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-gray-500 ${
												selectionDisabled ? '' : 'cursor-pointer'
											} ${
												checked ? 'bg-sky-50/50 hover:bg-sky-50/80' : 'hover:bg-gray-50/80'
											}`}
										>
											<input
												type="checkbox"
												checked={checked}
												readOnly
												tabIndex={-1}
												disabled={selectionDisabled}
												className="pointer-events-none mt-1 h-4 w-4 shrink-0 rounded border-gray-300 text-gray-900"
												aria-label={selectionDisabled ? selectLabel : undefined}
												aria-hidden={!selectionDisabled}
											/>
											<VendorIcon
												vendor={row.vendor_key}
												iconKey={row.icon_key}
												size="compact"
												className="mt-0.5 shrink-0"
											/>
											<div className="flex min-w-0 flex-1 select-none flex-col">
												<div className="flex items-start justify-between gap-2">
													<p className="truncate text-sm font-medium text-gray-900" title={copy.name}>
														{copy.name}
													</p>
													<ProviderCatalogOutboundLink
														links={row.links}
														stopPropagation
														className="-mr-1 -mt-0.5 inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-900"
													/>
												</div>
												{copy.description ? (
													<details
														className="group mt-1 text-xs leading-5 text-gray-500"
														onClick={(event) => event.stopPropagation()}
														onKeyDown={(event) => event.stopPropagation()}
													>
														<summary
															aria-label={t('templateDetails')}
															className="flex cursor-pointer list-none items-start gap-2 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-500"
														>
															<span className="min-w-0 flex-1 line-clamp-2 group-open:hidden" title={copy.description}>
																{copy.description}
															</span>
															<span className="hidden flex-1 group-open:inline">{t('templateDetails')}</span>
															<ChevronDownIcon className="mt-1 h-3 w-3 shrink-0 transition-transform group-open:rotate-180" aria-hidden />
														</summary>
														<p className="mt-2">{copy.description}</p>
													</details>
												) : null}
												<div className="mt-auto pt-2.5">
													<ProviderProtocolBadges
														summaries={protocolSummariesFromEndpoints(row.endpoints, row.id)}
														compact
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

				<div className="provider-dialog-footer flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-gray-200 bg-gray-50 px-6 py-3.5">
					<div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-gray-600">
						<span className="tabular-nums">
							{tCommon('selected', { count: selectedCount })}
							{hasSearch ? (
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
								disabled={selectionDisabled}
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
								disabled={selectionDisabled}
								onClick={onClearSelection}
							/>
						) : null}
					</div>
					<div className="flex items-center gap-2.5">
						<button
							type="button"
							onClick={onClose}
							disabled={submitting}
							className="rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 transition-colors hover:bg-gray-50 disabled:opacity-50"
						>
							{tCommon('cancel')}
						</button>
						<button
							type="button"
							onClick={() => void onImport()}
						disabled={selectionDisabled || selectedCount === 0}
							className="rounded-lg admin-primary px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-gray-800 disabled:opacity-40"
						>
							{submitting ? tCommon('importing') : t('importSelected', { count: selectedCount })}
						</button>
					</div>
				</div>
			</div>
		</div>
	);
}
