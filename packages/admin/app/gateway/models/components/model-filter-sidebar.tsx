'use client';

import {
	AdjustmentsHorizontalIcon,
	ChevronDoubleLeftIcon,
	XMarkIcon,
} from '@heroicons/react/24/outline';
import {
	MODEL_INPUT_MODALITIES,
	MODEL_OUTPUT_MODALITIES,
	type ModelInputModality,
	type ModelOutputModality,
} from '@octafuse/core/db/model-modalities';
import { useTranslations } from 'next-intl';
import { ModelVendorIcon } from '@/components/model-vendor-icon';
import { IconButton, SearchInput } from '@/components/ui/controls';
import { getModelVendorLabel } from '@/lib/model-vendor';
import {
	CatalogViewToggle,
	type CatalogView,
} from '../../components/catalog-view-toggle';
import {
	ALL_VENDORS_KEY,
	type ModelLifecycleFilter,
	type ModelListKindFilter,
} from '../types';

export type ModelFilterSidebarProps = {
	selectedVendor: string;
	modelsByVendor: [string, unknown[]][];
	selectedKind: ModelListKindFilter;
	selectedInputModalities: ModelInputModality[];
	selectedOutputModalities: ModelOutputModality[];
	kindCounts: {
		llm: number;
		image: number;
		asr: number;
		tts: number;
		embedding: number;
	};
	kindAllCount: number;
	selectedLifecycle: ModelLifecycleFilter;
	lifecycleCounts: { active: number; retired: number };
	modelCount: number;
	activeSidebarFilterCount: number;
	onSelectLifecycle: (lifecycle: ModelLifecycleFilter) => void;
	onSelectVendor: (vendor: string) => void;
	onSelectKind: (kind: ModelListKindFilter) => void;
	onSelectInputModalities: (modalities: ModelInputModality[]) => void;
	onSelectOutputModalities: (modalities: ModelOutputModality[]) => void;
	onClearFilter: () => void;
	onCollapse: () => void;
};

export function ModelFilterSidebar({
	selectedVendor,
	modelsByVendor,
	selectedKind,
	selectedInputModalities,
	selectedOutputModalities,
	kindCounts,
	kindAllCount,
	selectedLifecycle,
	lifecycleCounts,
	modelCount,
	activeSidebarFilterCount,
	onSelectLifecycle,
	onSelectVendor,
	onSelectKind,
	onSelectInputModalities,
	onSelectOutputModalities,
	onClearFilter,
	onCollapse,
}: ModelFilterSidebarProps) {
	const t = useTranslations('models.filter');
	const f = useTranslations('filter');
	const m = useTranslations('modalities');

	const kinds = [
		{ key: 'all', label: f('all'), count: kindAllCount },
		...(['llm', 'image', 'asr', 'tts', 'embedding'] as const).map((key) => ({
			key,
			label: t(
				{
					llm: 'kindLlm',
					image: 'kindImage',
					asr: 'kindAsr',
					tts: 'kindTts',
					embedding: 'kindEmbedding',
				}[key]
			),
			count: kindCounts[key],
		})),
	];

	const toggleInputModality = (modality: ModelInputModality) => {
		const next = new Set(selectedInputModalities);
		if (next.has(modality)) next.delete(modality);
		else next.add(modality);
		onSelectInputModalities(MODEL_INPUT_MODALITIES.filter((item) => next.has(item)));
	};

	const toggleOutputModality = (modality: ModelOutputModality) => {
		const next = new Set(selectedOutputModalities);
		if (next.has(modality)) next.delete(modality);
		else next.add(modality);
		onSelectOutputModalities(MODEL_OUTPUT_MODALITIES.filter((item) => next.has(item)));
	};

	const vendorTotalCount = modelsByVendor.reduce(
		(sum, [, items]) => sum + items.length,
		0
	);

	return (
		<aside
			aria-label={t('title')}
			className="admin-filter-surface admin-quiet-scroll space-y-4 lg:sticky lg:top-6 lg:max-h-[calc(100dvh-5rem)] lg:overflow-y-auto lg:overscroll-contain"
		>
			<div className="flex items-center justify-between gap-2 border-b border-gray-100 pb-3">
				<div className="flex min-w-0 items-center gap-2">
					<AdjustmentsHorizontalIcon className="h-4 w-4 shrink-0 text-gray-500" aria-hidden />
					<h2 className="truncate text-sm font-medium text-gray-900">
						{t('title')}
					</h2>
					{activeSidebarFilterCount > 0 ? (
						<span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-gray-900 px-1.5 font-mono text-[11px] font-medium tabular-nums text-white">
							{activeSidebarFilterCount}
						</span>
					) : null}
				</div>
				<div className="flex shrink-0 items-center gap-1">
					{activeSidebarFilterCount > 0 ? (
						<button
							type="button"
							onClick={onClearFilter}
							className="ui-focus rounded-md px-2 py-1 text-xs text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-900"
						>
							{f('clear')}
						</button>
					) : null}
					<IconButton
						controlSize="dense"
						onClick={onCollapse}
						aria-label={t('hideFilters')}
						title={t('hideFilters')}
					>
						<ChevronDoubleLeftIcon className="hidden h-4 w-4 lg:block" aria-hidden />
						<XMarkIcon className="h-4 w-4 lg:hidden" aria-hidden />
					</IconButton>
				</div>
			</div>

			{/* 模型类型 */}
			<div className="space-y-2">
				<div className="text-xs font-medium text-gray-500">{t('kind')}</div>
				<div
					className="flex flex-wrap gap-1 lg:flex-col lg:flex-nowrap"
					role="group"
					aria-label={t('kindAria')}
				>
					{kinds.map((kind) => {
						const active = selectedKind === kind.key;
						return (
							<button
								key={kind.key}
								type="button"
								aria-pressed={active}
								onClick={() => onSelectKind(kind.key as ModelListKindFilter)}
								className={`ui-focus inline-flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-xs transition-colors lg:w-full ${
									active
										? 'bg-gray-900 font-medium text-white'
										: 'text-gray-700 hover:bg-gray-100 hover:text-gray-950'
								}`}
							>
								<span className="truncate">{kind.label}</span>
								<span
									className={`font-mono text-[11px] tabular-nums ${
										active ? 'text-white/75' : 'text-gray-400'
									}`}
								>
									{kind.count}
								</span>
							</button>
						);
					})}
				</div>
			</div>

			{/* 输入模态 */}
			<div className="space-y-2 border-t border-gray-100 pt-3.5">
				<div className="flex items-center justify-between gap-2">
					<span className="text-xs font-medium text-gray-500">
						{f('inputModality')}
					</span>
					{selectedInputModalities.length > 0 ? (
						<button
							type="button"
							onClick={() => onSelectInputModalities([])}
							className="ui-focus rounded px-1 text-[11px] text-gray-400 hover:text-gray-700"
						>
							{f('clear')}
						</button>
					) : null}
				</div>
				<div
					className="flex flex-wrap gap-1.5"
					role="group"
					aria-label={f('inputModality')}
				>
					{MODEL_INPUT_MODALITIES.map((modality) => {
						const active = selectedInputModalities.includes(modality);
						return (
							<button
								key={modality}
								type="button"
								aria-pressed={active}
								onClick={() => toggleInputModality(modality)}
								className={`ui-focus inline-flex items-center rounded-lg border px-2.5 py-1 text-xs transition-colors ${
									active
										? 'border-gray-900 bg-gray-900 font-medium text-white'
										: 'border-gray-200 bg-white text-gray-600 hover:border-gray-300 hover:bg-gray-50 hover:text-gray-900'
								}`}
							>
								{m(modality)}
							</button>
						);
					})}
				</div>
			</div>

			{/* 输出模态 */}
			<div className="space-y-2 border-t border-gray-100 pt-3.5">
				<div className="flex items-center justify-between gap-2">
					<span className="text-xs font-medium text-gray-500">
						{f('outputModality')}
					</span>
					{selectedOutputModalities.length > 0 ? (
						<button
							type="button"
							onClick={() => onSelectOutputModalities([])}
							className="ui-focus rounded px-1 text-[11px] text-gray-400 hover:text-gray-700"
						>
							{f('clear')}
						</button>
					) : null}
				</div>
				<div
					className="flex flex-wrap gap-1.5"
					role="group"
					aria-label={f('outputModality')}
				>
					{MODEL_OUTPUT_MODALITIES.map((modality) => {
						const active = selectedOutputModalities.includes(modality);
						return (
							<button
								key={modality}
								type="button"
								aria-pressed={active}
								onClick={() => toggleOutputModality(modality)}
								className={`ui-focus inline-flex items-center rounded-lg border px-2.5 py-1 text-xs transition-colors ${
									active
										? 'border-gray-900 bg-gray-900 font-medium text-white'
										: 'border-gray-200 bg-white text-gray-600 hover:border-gray-300 hover:bg-gray-50 hover:text-gray-900'
								}`}
							>
								{m(modality)}
							</button>
						);
					})}
				</div>
				<p className="text-[11px] leading-4 text-gray-400">
					{f('modalityFilterHint')}
				</p>
			</div>

			{/* 状态 */}
			<div className="space-y-2 border-t border-gray-100 pt-3.5">
				<div className="text-xs font-medium text-gray-500">{t('lifecycle')}</div>
				<div
					className="grid grid-cols-3 rounded-lg bg-gray-100 p-0.5"
					role="group"
					aria-label={t('lifecycle')}
				>
					{(
						[
							{ key: 'all', label: f('all'), count: modelCount },
							{ key: 'active', label: t('lifecycleActive'), count: lifecycleCounts.active },
							{ key: 'retired', label: t('lifecycleRetired'), count: lifecycleCounts.retired },
						] as const
					).map((item) => {
						const active = selectedLifecycle === item.key;
						return (
							<button
								key={item.key}
								type="button"
								aria-pressed={active}
								onClick={() => onSelectLifecycle(item.key)}
								className={`ui-focus flex flex-col items-center justify-center rounded-md px-1.5 py-1 text-xs transition-colors ${
									active
										? 'bg-white font-medium text-gray-900 shadow-xs'
										: 'text-gray-600 hover:text-gray-900'
								}`}
							>
								<span className="truncate">{item.label}</span>
								<span
									className={`font-mono text-[10px] tabular-nums ${
										active ? 'text-gray-500' : 'text-gray-400'
									}`}
								>
									{item.count}
								</span>
							</button>
						);
					})}
				</div>
			</div>

			{/* 厂商 */}
			<div className="space-y-2 border-t border-gray-100 pt-3.5">
				<div className="flex items-center justify-between gap-2">
					<span className="text-xs font-medium text-gray-500">{f('vendor')}</span>
					{selectedVendor !== ALL_VENDORS_KEY ? (
						<button
							type="button"
							onClick={() => onSelectVendor(ALL_VENDORS_KEY)}
							className="ui-focus rounded px-1 text-[11px] text-gray-400 hover:text-gray-700"
						>
							{f('clear')}
						</button>
					) : null}
				</div>
				<div
					className="space-y-0.5"
					role="group"
					aria-label={t('vendorAria')}
				>
					<button
						type="button"
						aria-pressed={selectedVendor === ALL_VENDORS_KEY}
						onClick={() => onSelectVendor(ALL_VENDORS_KEY)}
						className={`ui-focus flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-xs transition-colors ${
							selectedVendor === ALL_VENDORS_KEY
								? 'bg-gray-900 font-medium text-white'
								: 'text-gray-700 hover:bg-gray-100 hover:text-gray-950'
						}`}
					>
						<span className="truncate">{t('allVendors')}</span>
						<span
							className={`font-mono text-[11px] tabular-nums ${
								selectedVendor === ALL_VENDORS_KEY
									? 'text-white/75'
									: 'text-gray-400'
							}`}
						>
							{vendorTotalCount}
						</span>
					</button>
					{modelsByVendor.map(([key, items]) => {
						const active = selectedVendor === key;
						return (
							<button
								key={key}
								type="button"
								aria-pressed={active}
								onClick={() => onSelectVendor(key)}
								className={`ui-focus flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-xs transition-colors ${
									active
										? 'bg-gray-900 font-medium text-white'
										: 'text-gray-700 hover:bg-gray-100 hover:text-gray-950'
								}`}
							>
								<span className="flex min-w-0 items-center gap-2">
									<ModelVendorIcon vendor={key} size="compact" />
									<span className="truncate">{getModelVendorLabel(key)}</span>
								</span>
								<span
									className={`shrink-0 font-mono text-[11px] tabular-nums ${
										active ? 'text-white/75' : 'text-gray-400'
									}`}
								>
									{items.length}
								</span>
							</button>
						);
					})}
				</div>
			</div>
		</aside>
	);
}

export type ModelCatalogToolbarProps = {
	view: CatalogView;
	onViewChange: (view: CatalogView) => void;
	search: string;
	onSearchChange: (value: string) => void;
	filteredCount: number;
	modelCount: number;
	desktopSidebarOpen: boolean;
	mobileSidebarOpen: boolean;
	onToggleDesktopSidebar: () => void;
	onToggleMobileSidebar: () => void;
	activeSidebarFilterCount: number;
	selectedKind: ModelListKindFilter;
	selectedVendor: string;
	selectedLifecycle: ModelLifecycleFilter;
	selectedInputModalities: ModelInputModality[];
	selectedOutputModalities: ModelOutputModality[];
	onSelectKind: (kind: ModelListKindFilter) => void;
	onSelectVendor: (vendor: string) => void;
	onSelectLifecycle: (lifecycle: ModelLifecycleFilter) => void;
	onSelectInputModalities: (modalities: ModelInputModality[]) => void;
	onSelectOutputModalities: (modalities: ModelOutputModality[]) => void;
	onClearFilter: () => void;
};

export function ModelCatalogToolbar({
	view,
	onViewChange,
	search,
	onSearchChange,
	filteredCount,
	modelCount,
	desktopSidebarOpen,
	mobileSidebarOpen,
	onToggleDesktopSidebar,
	onToggleMobileSidebar,
	activeSidebarFilterCount,
	selectedKind,
	selectedVendor,
	selectedLifecycle,
	selectedInputModalities,
	selectedOutputModalities,
	onSelectKind,
	onSelectVendor,
	onSelectLifecycle,
	onSelectInputModalities,
	onSelectOutputModalities,
	onClearFilter,
}: ModelCatalogToolbarProps) {
	const t = useTranslations('models.filter');
	const f = useTranslations('filter');
	const m = useTranslations('modalities');
	const c = useTranslations('common');

	const chips: Array<{ key: string; label: string; clear: () => void }> = [];
	if (selectedKind !== 'all') {
		const kindLabel = t(
			{
				llm: 'kindLlm',
				image: 'kindImage',
				asr: 'kindAsr',
				tts: 'kindTts',
				embedding: 'kindEmbedding',
			}[selectedKind]
		);
		chips.push({
			key: `kind:${selectedKind}`,
			label: `${t('kind')}: ${kindLabel}`,
			clear: () => onSelectKind('all'),
		});
	}
	for (const modality of selectedInputModalities) {
		chips.push({
			key: `in:${modality}`,
			label: `${f('inputModalityShort')}: ${m(modality)}`,
			clear: () =>
				onSelectInputModalities(
					selectedInputModalities.filter((item) => item !== modality)
				),
		});
	}
	for (const modality of selectedOutputModalities) {
		chips.push({
			key: `out:${modality}`,
			label: `${f('outputModalityShort')}: ${m(modality)}`,
			clear: () =>
				onSelectOutputModalities(
					selectedOutputModalities.filter((item) => item !== modality)
				),
		});
	}
	if (selectedLifecycle !== 'all') {
		chips.push({
			key: `lifecycle:${selectedLifecycle}`,
			label: `${t('lifecycle')}: ${t(
				selectedLifecycle === 'active' ? 'lifecycleActive' : 'lifecycleRetired'
			)}`,
			clear: () => onSelectLifecycle('all'),
		});
	}
	if (selectedVendor !== ALL_VENDORS_KEY) {
		chips.push({
			key: `vendor:${selectedVendor}`,
			label: `${f('vendor')}: ${getModelVendorLabel(selectedVendor)}`,
			clear: () => onSelectVendor(ALL_VENDORS_KEY),
		});
	}

	return (
		<div className="mb-4 space-y-2.5">
			<div className="admin-filter-surface flex flex-wrap items-center gap-3 !p-3">
				<button
					type="button"
					onClick={onToggleMobileSidebar}
					aria-expanded={mobileSidebarOpen}
					aria-label={t('toggleFilters')}
					className={`ui-focus inline-flex h-10 items-center gap-2 rounded-lg border px-3 text-xs font-medium transition-colors lg:hidden ${
						mobileSidebarOpen || activeSidebarFilterCount > 0
							? 'border-gray-900 bg-gray-900 text-white'
							: 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50'
					}`}
				>
					<AdjustmentsHorizontalIcon className="h-4 w-4" aria-hidden />
					<span>{t('showFilters')}</span>
					{activeSidebarFilterCount > 0 ? (
						<span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-white/20 px-1 font-mono text-[11px] tabular-nums">
							{activeSidebarFilterCount}
						</span>
					) : null}
				</button>

				{!desktopSidebarOpen ? (
					<button
						type="button"
						onClick={onToggleDesktopSidebar}
						aria-expanded={false}
						aria-label={t('toggleFilters')}
						className={`ui-focus hidden h-10 items-center gap-2 rounded-lg border px-3 text-xs font-medium transition-colors lg:inline-flex ${
							activeSidebarFilterCount > 0
								? 'border-gray-900 bg-gray-900 text-white'
								: 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50'
						}`}
					>
						<AdjustmentsHorizontalIcon className="h-4 w-4" aria-hidden />
						<span>{t('showFilters')}</span>
						{activeSidebarFilterCount > 0 ? (
							<span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-white/20 px-1 font-mono text-[11px] tabular-nums">
								{activeSidebarFilterCount}
							</span>
						) : null}
					</button>
				) : null}

				<div className="relative min-w-0 flex-1 basis-56 sm:max-w-md">
					<SearchInput
						clear={{ label: t('clearSearch'), onClear: () => onSearchChange('') }}
						value={search}
						onChange={(event) => onSearchChange(event.target.value)}
						aria-label={t('searchPlaceholder')}
						placeholder={t('searchPlaceholder')}
						autoComplete="off"
					/>
				</div>

				<div className="ml-auto flex items-center gap-3">
					<span className="text-xs tabular-nums text-gray-500" aria-live="polite">
						{c('showing', { filtered: filteredCount, total: modelCount })}
					</span>
					<div className="[&>div>span]:sr-only">
						<CatalogViewToggle value={view} onChange={onViewChange} />
					</div>
				</div>
			</div>

			{chips.length > 0 && (!desktopSidebarOpen || !mobileSidebarOpen) ? (
				<div
					className={`${mobileSidebarOpen ? 'hidden' : 'flex'} flex-wrap items-center gap-1.5 ${
						desktopSidebarOpen ? 'lg:hidden' : 'lg:flex'
					}`}
				>
					{chips.map((chip) => (
						<button
							key={chip.key}
							type="button"
							onClick={chip.clear}
							aria-label={t('removeFilter', { label: chip.label })}
							className="ui-focus inline-flex items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-2.5 py-1 text-xs text-gray-600 transition-colors hover:border-gray-300 hover:text-gray-900"
						>
							<span>{chip.label}</span>
							<XMarkIcon className="h-3 w-3 shrink-0" aria-hidden />
						</button>
					))}
					<button
						type="button"
						onClick={onClearFilter}
						className="ui-focus rounded-lg px-2 py-1 text-xs text-gray-500 hover:bg-gray-100 hover:text-gray-900"
					>
						{f('clear')}
					</button>
				</div>
			) : null}
		</div>
	);
}
