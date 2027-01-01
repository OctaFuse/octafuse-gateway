'use client';

import {
	AdjustmentsHorizontalIcon,
	ChevronDoubleLeftIcon,
	XMarkIcon,
} from '@heroicons/react/24/outline';
import { useTranslations } from 'next-intl';
import { IconButton, SearchInput } from '@/components/ui/controls';
import {
	CatalogViewToggle,
	type CatalogView,
} from '../../components/catalog-view-toggle';
import {
	PROVIDER_LIST_CATEGORY_FILTERS,
	PROVIDER_LIST_FILTERS,
	PROVIDER_PROTOCOL_FILTERS,
	type ProviderListCategoryFilter,
	type ProviderListFilter,
} from '../types';

export type ProviderFilterSidebarProps = {
	selectedCategory: ProviderListCategoryFilter;
	categoryCounts: Record<ProviderListCategoryFilter, number>;
	planOnly: boolean;
	planCount: number;
	selectedFilter: ProviderListFilter;
	selectedProtocol: ProviderListFilter;
	filterCounts: Record<ProviderListFilter, number>;
	activeSidebarFilterCount: number;
	onSelectCategory: (category: ProviderListCategoryFilter) => void;
	onPlanOnlyChange: (planOnly: boolean) => void;
	onSelectFilter: (filter: ProviderListFilter) => void;
	onSelectProtocol: (protocol: ProviderListFilter) => void;
	onClearFilter: () => void;
	onCollapse: () => void;
};

export function ProviderFilterSidebar({
	selectedCategory,
	categoryCounts,
	planOnly,
	planCount,
	selectedFilter,
	selectedProtocol,
	filterCounts,
	activeSidebarFilterCount,
	onSelectCategory,
	onPlanOnlyChange,
	onSelectFilter,
	onSelectProtocol,
	onClearFilter,
	onCollapse,
}: ProviderFilterSidebarProps) {
	const t = useTranslations('providers');
	const f = useTranslations('filter');
	const upstream = useTranslations('upstream');

	const statuses = PROVIDER_LIST_FILTERS.filter(
		(filter) =>
			!PROVIDER_PROTOCOL_FILTERS.includes(filter) &&
			(filter !== 'outdated' ||
				filterCounts.outdated > 0 ||
				selectedFilter === 'outdated')
	);

	return (
		<aside
			aria-label={t('filters.aria')}
			className="provider-filter-panel admin-quiet-scroll space-y-4 lg:sticky lg:top-6 lg:max-h-[calc(100dvh-5rem)] lg:overflow-y-auto lg:overscroll-contain"
		>
			<div className="flex items-center justify-between gap-2 border-b border-gray-100 pb-3">
				<div className="flex min-w-0 items-center gap-2">
					<AdjustmentsHorizontalIcon
						className="h-4 w-4 shrink-0 text-gray-500"
						aria-hidden
					/>
					<h2 className="truncate text-sm font-medium text-gray-900">
						{t('filters.title')}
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
						aria-label={t('filters.hideFilters')}
						title={t('filters.hideFilters')}
					>
						<ChevronDoubleLeftIcon
							className="hidden h-4 w-4 lg:block"
							aria-hidden
						/>
						<XMarkIcon className="h-4 w-4 lg:hidden" aria-hidden />
					</IconButton>
				</div>
			</div>

			{/* 分类 + 仅看套餐 */}
			<div className="space-y-2">
				<div className="text-xs font-medium text-gray-500">
					{t('filters.groupCategory')}
				</div>
				<div
					className="flex flex-wrap gap-1 lg:flex-col lg:flex-nowrap"
					role="group"
					aria-label={t('filters.categoryAria')}
				>
					{PROVIDER_LIST_CATEGORY_FILTERS.map((category) => {
						const active = selectedCategory === category;
						const label =
							category === 'all'
								? t('filters.all')
								: t(`categories.${category}`);
						return (
							<button
								key={category}
								type="button"
								aria-pressed={active}
								onClick={() => onSelectCategory(category)}
								className={`ui-focus inline-flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-xs transition-colors lg:w-full ${
									active
										? 'bg-gray-900 font-medium text-white'
										: 'text-gray-700 hover:bg-gray-100 hover:text-gray-950'
								}`}
							>
								<span className="truncate">{label}</span>
								<span
									className={`font-mono text-[11px] tabular-nums ${
										active ? 'text-white/75' : 'text-gray-400'
									}`}
								>
									{categoryCounts[category]}
								</span>
							</button>
						);
					})}
				</div>
				<div className="pt-1">
					<button
						type="button"
						aria-pressed={planOnly}
						onClick={() => onPlanOnlyChange(!planOnly)}
						className={`ui-focus inline-flex w-full items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-xs transition-colors ${
							planOnly
								? 'border-gray-900 bg-gray-900 font-medium text-white'
								: 'border-gray-200 bg-white text-gray-600 hover:border-gray-300 hover:bg-gray-50 hover:text-gray-900'
						}`}
					>
						<span className="truncate">{t('filters.planOnly')}</span>
						<span
							className={`font-mono text-[11px] tabular-nums ${
								planOnly ? 'text-white/75' : 'text-gray-400'
							}`}
						>
							{planCount}
						</span>
					</button>
				</div>
			</div>

			{/* 状态 */}
			<div className="space-y-2 border-t border-gray-100 pt-3.5">
				<div className="text-xs font-medium text-gray-500">
					{t('filters.groupStatus')}
				</div>
				<div
					className="flex flex-wrap gap-1 lg:flex-col lg:flex-nowrap"
					role="group"
					aria-label={t('filters.groupStatus')}
				>
					{statuses.map((status) => {
						const active = selectedFilter === status;
						return (
							<button
								key={status}
								type="button"
								aria-pressed={active}
								onClick={() => onSelectFilter(status)}
								className={`ui-focus inline-flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-xs transition-colors lg:w-full ${
									active
										? 'bg-gray-900 font-medium text-white'
										: 'text-gray-700 hover:bg-gray-100 hover:text-gray-950'
								}`}
							>
								<span className="flex min-w-0 items-center gap-2">
									{status !== 'all' ? (
										<span
											aria-hidden
											className={`h-1.5 w-1.5 shrink-0 rounded-full ${
												status === 'active'
													? 'bg-emerald-500'
													: status === 'pending' || status === 'outdated'
													? 'bg-amber-500'
													: status === 'no_key'
													? 'bg-rose-500'
													: 'bg-gray-400'
											}`}
										/>
									) : null}
									<span className="truncate">{t(`filters.${status}`)}</span>
								</span>
								<span
									className={`font-mono text-[11px] tabular-nums ${
										active ? 'text-white/75' : 'text-gray-400'
									}`}
								>
									{filterCounts[status]}
								</span>
							</button>
						);
					})}
				</div>
			</div>

			{/* 协议 */}
			<div className="space-y-2 border-t border-gray-100 pt-3.5">
				<div className="flex items-center justify-between gap-2">
					<span className="text-xs font-medium text-gray-500">
						{t('filters.groupProtocol')}
					</span>
					{selectedProtocol !== 'all' ? (
						<button
							type="button"
							onClick={() => onSelectProtocol('all')}
							className="ui-focus rounded px-1 text-[11px] text-gray-400 hover:text-gray-700"
						>
							{f('clear')}
						</button>
					) : null}
				</div>
				<div
					className="flex flex-wrap gap-1.5"
					role="group"
					aria-label={t('filters.groupProtocol')}
				>
					{PROVIDER_PROTOCOL_FILTERS.map((protocol) => {
						const active = selectedProtocol === protocol;
						return (
							<button
								key={protocol}
								type="button"
								aria-pressed={active}
								onClick={() => onSelectProtocol(active ? 'all' : protocol)}
								className={`ui-focus inline-flex items-center rounded-lg border px-2.5 py-1 text-xs transition-colors ${
									active
										? 'border-gray-900 bg-gray-900 font-medium text-white'
										: 'border-gray-200 bg-white text-gray-600 hover:border-gray-300 hover:bg-gray-50 hover:text-gray-900'
								}`}
							>
								{upstream(protocol)}
							</button>
						);
					})}
				</div>
			</div>
		</aside>
	);
}

export type ProviderCatalogToolbarProps = {
	view: CatalogView;
	onViewChange: (view: CatalogView) => void;
	providerSearch: string;
	onSearchChange: (value: string) => void;
	filteredCount: number;
	totalCount: number;
	desktopSidebarOpen: boolean;
	mobileSidebarOpen: boolean;
	onToggleDesktopSidebar: () => void;
	onToggleMobileSidebar: () => void;
	activeSidebarFilterCount: number;
	selectedCategory: ProviderListCategoryFilter;
	planOnly: boolean;
	selectedFilter: ProviderListFilter;
	selectedProtocol: ProviderListFilter;
	onSelectCategory: (category: ProviderListCategoryFilter) => void;
	onPlanOnlyChange: (planOnly: boolean) => void;
	onSelectFilter: (filter: ProviderListFilter) => void;
	onSelectProtocol: (protocol: ProviderListFilter) => void;
	onClearFilter: () => void;
};

export function ProviderCatalogToolbar({
	view,
	onViewChange,
	providerSearch,
	onSearchChange,
	filteredCount,
	totalCount,
	desktopSidebarOpen,
	mobileSidebarOpen,
	onToggleDesktopSidebar,
	onToggleMobileSidebar,
	activeSidebarFilterCount,
	selectedCategory,
	planOnly,
	selectedFilter,
	selectedProtocol,
	onSelectCategory,
	onPlanOnlyChange,
	onSelectFilter,
	onSelectProtocol,
	onClearFilter,
}: ProviderCatalogToolbarProps) {
	const t = useTranslations('providers');
	const f = useTranslations('filter');
	const c = useTranslations('common');
	const upstream = useTranslations('upstream');

	const chips: Array<{ key: string; label: string; clear: () => void }> = [];
	if (selectedCategory !== 'all') {
		chips.push({
			key: `category:${selectedCategory}`,
			label: `${t('filters.groupCategory')}: ${t(`categories.${selectedCategory}`)}`,
			clear: () => onSelectCategory('all'),
		});
	}
	if (planOnly) {
		chips.push({
			key: 'plan:only',
			label: t('filters.planOnly'),
			clear: () => onPlanOnlyChange(false),
		});
	}
	if (selectedFilter !== 'all') {
		chips.push({
			key: `status:${selectedFilter}`,
			label: `${t('filters.groupStatus')}: ${t(`filters.${selectedFilter}`)}`,
			clear: () => onSelectFilter('all'),
		});
	}
	if (selectedProtocol !== 'all') {
		chips.push({
			key: `protocol:${selectedProtocol}`,
			label: `${t('filters.groupProtocol')}: ${upstream(selectedProtocol)}`,
			clear: () => onSelectProtocol('all'),
		});
	}

	return (
		<div className="mb-4 space-y-2.5">
			<div className="provider-filter-panel flex flex-wrap items-center gap-3 !p-3">
				<button
					type="button"
					onClick={onToggleMobileSidebar}
					aria-expanded={mobileSidebarOpen}
					aria-label={t('filters.toggleFilters')}
					className={`ui-focus inline-flex h-10 items-center gap-2 rounded-lg border px-3 text-xs font-medium transition-colors lg:hidden ${
						mobileSidebarOpen || activeSidebarFilterCount > 0
							? 'border-gray-900 bg-gray-900 text-white'
							: 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50'
					}`}
				>
					<AdjustmentsHorizontalIcon className="h-4 w-4" aria-hidden />
					<span>{t('filters.showFilters')}</span>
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
						aria-label={t('filters.toggleFilters')}
						className={`ui-focus hidden h-10 items-center gap-2 rounded-lg border px-3 text-xs font-medium transition-colors lg:inline-flex ${
							activeSidebarFilterCount > 0
								? 'border-gray-900 bg-gray-900 text-white'
								: 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50'
						}`}
					>
						<AdjustmentsHorizontalIcon className="h-4 w-4" aria-hidden />
						<span>{t('filters.showFilters')}</span>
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
						value={providerSearch}
						onChange={(event) => onSearchChange(event.target.value)}
						placeholder={t('searchPlaceholder')}
						aria-label={t('searchPlaceholder')}
						autoComplete="off"
					/>
				</div>

				<div className="ml-auto flex items-center gap-3">
					<span className="text-xs tabular-nums text-gray-500" aria-live="polite">
						{c('showing', { filtered: filteredCount, total: totalCount })}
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
							aria-label={t('filters.removeFilter', { label: chip.label })}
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
