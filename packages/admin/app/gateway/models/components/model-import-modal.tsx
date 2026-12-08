'use client';

import { AdminContentMark } from '@/components/admin-content-mark';
import { ModelVendorIcon } from '@/components/model-vendor-icon';
import { useAdminDialog } from '@/components/use-admin-dialog';
import {
	ArrowPathIcon,
	CheckIcon,
	MagnifyingGlassIcon,
	XMarkIcon,
} from '@heroicons/react/24/outline';
import { formatCompactTokens } from '@/lib/format-compact-tokens';
import { formatPerMillionTokenUnit } from '@/lib/format-gateway-currency';
import {
	getModelVendorLabel,
	normalizeModelVendorInput,
} from '@/lib/model-vendor';
import { pickProviderCatalogText } from '@/lib/provider-kind';
import { useLocale, useTranslations } from 'next-intl';
import { useCallback, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { sortImportCatalogRows } from '../model-utils';
import {
	isModelRetiringSoon,
	resolveModelLifecycle,
} from '@/lib/model-lifecycle';
import {
	type ModelKindFilter,
	type ModelLifecycleFilter,
	type PresetCatalogRow,
} from '../types';

type Props = {
	open: boolean;
	catalogRows: PresetCatalogRow[];
	filteredCatalogRows: PresetCatalogRow[];
	catalogSearch: string;
	catalogKind: ModelKindFilter;
	catalogVendor: string;
	catalogVendors: string[];
	kindCounts: {
		llm: number;
		vlm: number;
		image: number;
		asr: number;
		tts: number;
		embedding: number;
	};
	catalogLifecycle: ModelLifecycleFilter;
	lifecycleCounts: { all: number; active: number; retired: number };
	catalogLoading: boolean;
	catalogError: string;
	selected: Record<string, boolean>;
	selectedCount: number;
	importableCount: number;
	submitting: boolean;
	billingCurrency: string;
	existingModelIds: Set<string>;
	onClose: () => void;
	onCatalogSearchChange: (value: string) => void;
	onCatalogKindChange: (kind: ModelKindFilter) => void;
	onCatalogVendorChange: (vendor: string) => void;
	onCatalogLifecycleChange: (lifecycle: ModelLifecycleFilter) => void;
	onSelectAll: () => void;
	onClearSelection: () => void;
	onReload: () => void;
	onTogglePreset: (id: string) => void;
	onImport: () => void;
};

function KindTab(props: {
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
			className={`relative -mb-px inline-flex items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2.5 text-sm transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-gray-500 disabled:opacity-50 ${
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

function LifecycleSegment(props: {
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
			onClick={onClick}
			disabled={disabled}
			aria-pressed={active}
			className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-gray-500 disabled:opacity-50 ${
				active
					? 'bg-white font-medium text-gray-900 shadow-xs'
					: 'text-gray-600 hover:text-gray-900'
			}`}
		>
			<span>{label}</span>
			<span className={`tabular-nums ${active ? 'text-gray-500' : 'text-gray-400'}`}>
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

/**
 * 表格内 absolute 气泡会被 overflow 裁切；用 fixed + portal 挂到 body。
 */
function CatalogPricingPreview(props: { label: string; detail: string }) {
	const { label, detail } = props;
	const tooltipId = useId();
	const triggerRef = useRef<HTMLButtonElement>(null);
	const tipRef = useRef<HTMLDivElement>(null);
	const [open, setOpen] = useState(false);
	const [coords, setCoords] = useState<{
		top: number;
		left: number;
		maxHeight: number;
	} | null>(null);

	const updatePosition = useCallback(() => {
		const el = triggerRef.current;
		if (!el) return;
		const rect = el.getBoundingClientRect();
		const margin = 8;
		const maxW = Math.min(28 * 16, window.innerWidth - 32);
		const spaceBelow = window.innerHeight - rect.bottom - margin;
		const spaceAbove = rect.top - margin;
		const placeAbove = spaceBelow < 180 && spaceAbove > spaceBelow;
		const maxHeight = Math.max(
			96,
			Math.min(360, placeAbove ? spaceAbove : spaceBelow)
		);
		const measured = tipRef.current?.offsetHeight;
		const tipH = measured && measured > 0 ? measured : Math.min(maxHeight, 220);
		const top = placeAbove
			? Math.max(margin, rect.top - tipH - margin)
			: Math.min(rect.bottom + margin, window.innerHeight - margin - 24);
		const left = Math.min(
			Math.max(margin, rect.right - maxW),
			window.innerWidth - maxW - margin
		);
		setCoords({ top, left, maxHeight });
	}, []);

	const show = useCallback(() => {
		setOpen(true);
		// 先估坐标让 portal 挂载，下一帧再用真实高度校正
		updatePosition();
	}, [updatePosition]);

	const hide = useCallback(() => {
		setOpen(false);
		setCoords(null);
	}, []);

	useLayoutEffect(() => {
		if (!open) return;
		updatePosition();
		const onScrollOrResize = () => updatePosition();
		window.addEventListener('scroll', onScrollOrResize, true);
		window.addEventListener('resize', onScrollOrResize);
		return () => {
			window.removeEventListener('scroll', onScrollOrResize, true);
			window.removeEventListener('resize', onScrollOrResize);
		};
	}, [open, detail, updatePosition]);

	return (
		<>
			<button
				ref={triggerRef}
				type="button"
				className="inline-flex cursor-help items-center justify-end text-xs font-medium text-gray-800 underline decoration-dotted decoration-gray-400 underline-offset-2"
				aria-label={detail}
				aria-expanded={open}
				aria-describedby={open ? tooltipId : undefined}
				onClick={(event) => {
					event.stopPropagation();
					show();
				}}
				onKeyDownCapture={(event) => {
					if (['Enter', ' ', 'Escape'].includes(event.key))
						event.stopPropagation();
					if (event.key === 'Escape') {
						event.preventDefault();
						hide();
					}
				}}
				onMouseEnter={show}
				onMouseLeave={hide}
				onFocus={show}
				onBlur={hide}
			>
				{label}
			</button>
			{open && coords
				? createPortal(
						<div
							ref={tipRef}
							role="tooltip"
							id={tooltipId}
							className="pointer-events-none fixed z-[200] w-max max-w-[28rem] overflow-y-auto whitespace-pre-line rounded-md bg-gray-900 px-2.5 py-2 text-left text-xs leading-snug text-white shadow-lg"
							style={{
								top: coords.top,
								left: coords.left,
								maxHeight: coords.maxHeight,
							}}
						>
							{detail}
						</div>,
						document.body
				  )
				: null}
		</>
	);
}

export function ModelImportModal(props: Props) {
	const {
		open,
		catalogRows,
		filteredCatalogRows,
		catalogSearch,
		catalogKind,
		catalogVendor,
		catalogVendors,
		kindCounts,
		catalogLifecycle,
		lifecycleCounts,
		catalogLoading,
		catalogError,
		selected,
		selectedCount,
		submitting,
		billingCurrency,
		existingModelIds,
		onClose,
		onCatalogSearchChange,
		onCatalogKindChange,
		onCatalogVendorChange,
		onCatalogLifecycleChange,
		onSelectAll,
		onClearSelection,
		onReload,
		onTogglePreset,
		onImport,
	} = props;

	const t = useTranslations('models.import');
	const tCommon = useTranslations('common');
	const tKind = useTranslations('models.filter');
	const locale = useLocale();
	const dialogRef = useAdminDialog(open, submitting, onClose);

	if (!open) return null;

	const hasSearch = catalogSearch.trim().length > 0;
	const sortedRows = sortImportCatalogRows(filteredCatalogRows);
	const canSelectAllVisible = filteredCatalogRows.some(
		(r) => !existingModelIds.has(r.id) && r.pricing_available
	);
	const canImport = catalogRows.some(
		(r) => selected[r.id] && !existingModelIds.has(r.id)
	);
	const unit = formatPerMillionTokenUnit(billingCurrency);
	const showTokenColumns = catalogKind === 'llm' || catalogKind === 'vlm';
	const kindScopedTotal = kindCounts[catalogKind];

	return (
		<div
			className="fixed inset-0 z-[60] flex items-center justify-center bg-gray-950/40 p-3 sm:p-6"
			onMouseDown={(e) => {
				if (e.target === e.currentTarget && !submitting) {
					onClose();
				}
			}}
		>
			<div
				ref={dialogRef}
				tabIndex={-1}
				className="admin-content-dialog flex h-[88dvh] max-h-[90dvh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl bg-white shadow-panel outline-none"
				role="dialog"
				aria-modal="true"
				aria-labelledby="import-catalog-title"
			>
				<div className="admin-dialog-header flex shrink-0 items-start justify-between gap-4 border-b border-gray-200 px-6 py-4">
					<div className="min-w-0">
						<div className="flex flex-wrap items-center gap-2">
							<h2
								id="import-catalog-title"
								className="admin-dialog-title text-lg font-medium text-gray-900"
							>
								<AdminContentMark />
								{t('title')}
							</h2>
							<span className="inline-flex items-center rounded-md bg-gray-100 px-2 py-0.5 font-mono text-xs font-medium text-gray-700">
								{billingCurrency}
							</span>
						</div>
						<p className="mt-1 text-xs text-gray-500">
							{t('subtitle', { currency: billingCurrency, unit })}
						</p>
					</div>
					<button
						type="button"
						onClick={onClose}
						className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-gray-400 transition-colors hover:bg-gray-100 hover:text-gray-600 disabled:opacity-50"
						disabled={submitting}
						aria-label={tCommon('close')}
					>
						<XMarkIcon className="h-5 w-5" aria-hidden />
					</button>
				</div>

				{/* 一级视图：模型类型页签 */}
				<div
					className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-gray-200 bg-white px-4 sm:px-6"
					role="tablist"
					aria-label={t('kindFilterAria')}
				>
					<KindTab
						label={tKind('kindLlm')}
						count={kindCounts.llm}
						active={catalogKind === 'llm'}
						disabled={submitting || catalogLoading}
						onClick={() => onCatalogKindChange('llm')}
					/>
					<KindTab
						label={tKind('kindVlm')}
						count={kindCounts.vlm}
						active={catalogKind === 'vlm'}
						disabled={submitting || catalogLoading}
						onClick={() => onCatalogKindChange('vlm')}
					/>
					<KindTab
						label={tKind('kindImage')}
						count={kindCounts.image}
						active={catalogKind === 'image'}
						disabled={submitting || catalogLoading}
						onClick={() => onCatalogKindChange('image')}
					/>
					<KindTab
						label={tKind('kindAsr')}
						count={kindCounts.asr}
						active={catalogKind === 'asr'}
						disabled={submitting || catalogLoading}
						onClick={() => onCatalogKindChange('asr')}
					/>
					<KindTab
						label={tKind('kindTts')}
						count={kindCounts.tts}
						active={catalogKind === 'tts'}
						disabled={submitting || catalogLoading}
						onClick={() => onCatalogKindChange('tts')}
					/>
					<KindTab
						label={tKind('kindEmbedding')}
						count={kindCounts.embedding}
						active={catalogKind === 'embedding'}
						disabled={submitting || catalogLoading}
						onClick={() => onCatalogKindChange('embedding')}
					/>
				</div>

				{/* 二级工具栏：搜索 + 厂商 + 状态分段 + 刷新 */}
				<div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-gray-200 bg-gray-50/70 px-4 py-2.5 sm:px-6">
					<div className="relative min-w-[12rem] flex-1">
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

					<select
						value={catalogVendor}
						onChange={(event) => onCatalogVendorChange(event.target.value)}
						disabled={submitting || catalogVendors.length === 0}
						aria-label={t('vendor')}
						aria-busy={catalogLoading}
						className="h-9 min-w-[8.5rem] rounded-lg border border-gray-200 bg-white px-2.5 text-sm text-gray-800 focus:border-gray-400 focus:outline-none focus:ring-2 focus:ring-gray-200 disabled:opacity-50"
					>
						<option value="">{t('allVendors')}</option>
						{catalogVendors
							.map((vendor) => ({ vendor, label: getModelVendorLabel(vendor) }))
							.sort((a, b) => a.label.localeCompare(b.label, locale))
							.map(({ vendor, label }) => (
								<option key={vendor} value={vendor}>
									{label}
								</option>
							))}
					</select>

					<div
						className="inline-flex items-center rounded-lg bg-gray-200/70 p-0.5"
						role="group"
						aria-label={t('lifecycleFilterAria')}
					>
						<LifecycleSegment
							label={tKind('lifecycleActive')}
							count={lifecycleCounts.active}
							active={catalogLifecycle === 'active'}
							disabled={submitting || catalogLoading}
							onClick={() => onCatalogLifecycleChange('active')}
						/>
						<LifecycleSegment
							label={tKind('lifecycleRetired')}
							count={lifecycleCounts.retired}
							active={catalogLifecycle === 'retired'}
							disabled={submitting || catalogLoading}
							onClick={() => onCatalogLifecycleChange('retired')}
						/>
						<LifecycleSegment
							label={tCommon('all')}
							count={lifecycleCounts.all}
							active={catalogLifecycle === 'all'}
							disabled={submitting || catalogLoading}
							onClick={() => onCatalogLifecycleChange('all')}
						/>
					</div>

					<button
						type="button"
						onClick={onReload}
						disabled={submitting || catalogLoading}
						className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-gray-200 bg-white text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-900 focus:outline-none focus:ring-2 focus:ring-gray-300 disabled:opacity-50"
						aria-label={t('reloadCatalog')}
						title={t('reloadCatalog')}
					>
						<ArrowPathIcon
							className={`h-4 w-4 ${catalogLoading ? 'animate-spin' : ''}`}
							aria-hidden
						/>
					</button>
				</div>

				<div className="admin-dialog-body min-h-0 flex-1 overflow-y-auto bg-white">
					{catalogLoading && (
						<div className="flex flex-col items-center justify-center gap-2 py-20 text-sm text-gray-500">
							<ArrowPathIcon className="h-5 w-5 animate-spin text-gray-400" aria-hidden />
							<span>{t('loadingCatalog')}</span>
						</div>
					)}
					{!catalogLoading && catalogError && (
						<div className="m-6 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">
							{catalogError}
						</div>
					)}
					{!catalogLoading && !catalogError && catalogRows.length === 0 && (
						<div className="py-20 text-center text-sm text-gray-500">
							{t('catalogEmpty')}
						</div>
					)}
					{!catalogLoading &&
						!catalogError &&
						catalogRows.length > 0 &&
						filteredCatalogRows.length === 0 && (
							<div className="py-20 text-center text-sm text-gray-500">
								{t('noMatch')}
							</div>
						)}
					{!catalogLoading &&
						!catalogError &&
						filteredCatalogRows.length > 0 && (
							<table className="min-w-full border-separate border-spacing-0 text-sm">
								<thead className="sticky top-0 z-10 bg-gray-50/95 backdrop-blur-xs">
									<tr>
										<th
											className="w-11 border-b border-gray-200 py-2.5 pl-6 pr-2 text-left"
											scope="col"
										>
											<span className="sr-only">{t('selectColumn')}</span>
										</th>
										<th className="border-b border-gray-200 px-3 py-2.5 text-left text-xs font-medium text-gray-500">
											{t('modelColumn')}
										</th>
										<th className="hidden border-b border-gray-200 px-3 py-2.5 text-left text-xs font-medium text-gray-500 lg:table-cell">
											{t('vendor')}
										</th>
										{showTokenColumns ? (
											<>
												<th className="hidden w-24 border-b border-gray-200 px-3 py-2.5 text-right text-xs font-medium text-gray-500 md:table-cell">
													{t('context')}
												</th>
												<th className="hidden w-24 border-b border-gray-200 px-3 py-2.5 text-right text-xs font-medium text-gray-500 md:table-cell">
													{t('maxTokens')}
												</th>
											</>
										) : null}
										<th className="border-b border-gray-200 py-2.5 pl-3 pr-6 text-right text-xs font-medium text-gray-500">
											<span>{t('pricing')}</span>
											{(catalogKind === 'llm' || catalogKind === 'vlm') && (
												<span className="ml-1.5 font-normal text-gray-400">
													({t('priceOrder')})
												</span>
											)}
										</th>
									</tr>
								</thead>
								<tbody className="divide-y divide-gray-100 bg-white">
									{sortedRows.map((row) => {
										const alreadyInGateway = existingModelIds.has(row.id);
										const noPricing = !row.pricing_available;
										const kind = row.kind;
										const vendorKey = normalizeModelVendorInput(row.vendor);
										const vendorLabel = getModelVendorLabel(vendorKey);
										const pricingLabel =
											row.pricing_label ??
											(kind === 'image'
												? t('pricingPerImageFallback')
												: kind === 'asr'
												? t('pricingPerSecondFallback')
												: t('catalogTiers', { count: row.tier_count }));
										const pricingDetail = row.pricing_preview ?? pricingLabel;
										const selectable =
											!submitting && !alreadyInGateway && !noPricing;
										const checked = selectable && !!selected[row.id];
										const intro = pickProviderCatalogText(
											{
												en: row.i18n?.en ?? row.description,
												zh: row.i18n?.zh,
												ja: row.i18n?.ja,
												ko: row.i18n?.ko,
											},
											locale
										);
										const lifecycle = resolveModelLifecycle(row.retired);
										const retiringSoon = isModelRetiringSoon(row.retired);

										return (
											<tr
												key={row.id}
												role={selectable ? 'checkbox' : undefined}
												aria-checked={selectable ? checked : undefined}
												aria-disabled={selectable ? undefined : true}
												aria-label={
													alreadyInGateway
														? t('alreadyInGatewayRow', { id: row.id })
														: t('importPresetRow', { id: row.id })
												}
												tabIndex={selectable ? 0 : undefined}
												onClick={
													selectable
														? () => onTogglePreset(row.id)
														: undefined
												}
												onKeyDown={
													selectable
														? (event) => {
																if (
																	event.key === 'Enter' ||
																	event.key === ' '
																) {
																	event.preventDefault();
																	onTogglePreset(row.id);
																}
														  }
														: undefined
												}
												className={`transition-colors ${
													!selectable
														? 'bg-gray-50/60 text-gray-400'
														: checked
														? 'cursor-pointer bg-sky-50/60 shadow-[inset_3px_0_0_0_#0284c7] hover:bg-sky-50/90 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-gray-500'
														: 'cursor-pointer hover:bg-gray-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-gray-500'
												}`}
											>
												<td className="py-2.5 pl-6 pr-2 align-middle">
													{alreadyInGateway ? (
														<span
															className="inline-flex h-4 w-4 items-center justify-center text-emerald-600/80"
															title={t('alreadyInGatewayRow', { id: row.id })}
															aria-hidden
														>
															<CheckIcon className="h-4 w-4 stroke-[2.25]" />
														</span>
													) : (
														<input
															type="checkbox"
															checked={checked}
															readOnly
															tabIndex={-1}
															disabled={!selectable}
															aria-hidden
															className="pointer-events-none h-4 w-4 rounded border-gray-300 text-gray-900 focus:ring-gray-500 disabled:cursor-not-allowed disabled:opacity-40"
														/>
													)}
												</td>
												<td className="min-w-48 max-w-md px-3 py-2.5 align-middle">
													<div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
														<span
															className={`text-sm font-medium ${
																selectable ? 'text-gray-900' : 'text-gray-500'
															}`}
														>
															{row.display_name || row.id}
														</span>
														{row.display_name && row.display_name !== row.id ? (
															<span className="break-all font-mono text-xs text-gray-400">
																{row.id}
															</span>
														) : null}
														{lifecycle === 'retired' ? (
															<span className="inline-flex rounded bg-gray-100 px-1.5 py-0.5 text-[11px] font-medium text-gray-600">
																{t('retiredBadge', { date: row.retired ?? '' })}
															</span>
														) : retiringSoon ? (
															<span className="inline-flex rounded bg-amber-50 px-1.5 py-0.5 text-[11px] font-medium text-amber-700">
																{t('retiringBadge', {
																	date: row.retired ?? '',
																})}
															</span>
														) : null}
														<span className="inline-flex items-center gap-1 text-xs text-gray-500 lg:hidden">
															<ModelVendorIcon vendor={vendorKey} size="compact" />
															<span>{vendorLabel}</span>
														</span>
													</div>
													{intro ? (
														<p
															className="mt-0.5 line-clamp-1 text-xs text-gray-500"
															title={intro}
														>
															{intro}
														</p>
													) : null}
												</td>
												<td className="hidden whitespace-nowrap px-3 py-2.5 align-middle lg:table-cell">
													<div className="inline-flex items-center gap-2 text-xs text-gray-700">
														<ModelVendorIcon vendor={vendorKey} size="compact" />
														<span>{vendorLabel}</span>
													</div>
												</td>
												{showTokenColumns ? (
													<>
														<td className="hidden whitespace-nowrap px-3 py-2.5 text-right align-middle font-mono text-xs tabular-nums text-gray-700 md:table-cell">
															{row.context_window != null
																? formatCompactTokens(row.context_window)
																: '—'}
														</td>
														<td className="hidden whitespace-nowrap px-3 py-2.5 text-right align-middle font-mono text-xs tabular-nums text-gray-700 md:table-cell">
															{row.max_tokens != null
																? formatCompactTokens(row.max_tokens)
																: '—'}
														</td>
													</>
												) : null}
												<td className="whitespace-nowrap py-2.5 pl-3 pr-6 text-right align-middle tabular-nums text-gray-700">
													{noPricing ? (
														<span className="text-xs text-amber-700">
															{t('noCatalogPrice', {
																currency: billingCurrency,
															})}
														</span>
													) : (
														<div className="inline-flex flex-col items-end gap-1">
															<CatalogPricingPreview
																label={pricingLabel}
																detail={pricingDetail}
															/>
															{row.pricing_converted ? (
																<span className="inline-flex rounded bg-amber-50 px-1.5 py-0.5 text-[11px] font-medium text-amber-700 ring-1 ring-inset ring-amber-200/80">
																	{t('convertedPriceBadge')}
																</span>
															) : null}
														</div>
													)}
												</td>
											</tr>
										);
									})}
								</tbody>
							</table>
						)}
				</div>

				<div className="admin-dialog-footer flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-gray-200 bg-gray-50 px-6 py-3.5">
					<div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-gray-600">
						<span className="tabular-nums">
							{tCommon('selected', { count: selectedCount })}{' '}
							{t('selectedShowing', {
								filtered: filteredCatalogRows.length,
								total: kindScopedTotal,
							})}
						</span>
						{canSelectAllVisible || selectedCount > 0 ? (
							<span className="text-gray-300" aria-hidden>
								·
							</span>
						) : null}
						{canSelectAllVisible ? (
							<ToolbarTextAction
								label={tCommon('selectAll')}
								disabled={submitting || catalogLoading}
								onClick={onSelectAll}
							/>
						) : null}
						{canSelectAllVisible && selectedCount > 0 ? (
							<span className="text-gray-300" aria-hidden>
								·
							</span>
						) : null}
						{selectedCount > 0 ? (
							<ToolbarTextAction
								label={t('clearSelection')}
								disabled={submitting || catalogLoading}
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
							onClick={onImport}
							disabled={submitting || catalogLoading || !canImport}
							className="rounded-lg admin-primary px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-gray-800 disabled:opacity-40"
						>
							{submitting
								? tCommon('importing')
								: t('importSelected', { count: selectedCount })}
						</button>
					</div>
				</div>
			</div>
		</div>
	);
}
