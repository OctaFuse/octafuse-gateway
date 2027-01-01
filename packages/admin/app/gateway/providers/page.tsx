'use client';

import { Button } from '@/components/ui/controls';
import './providers-workspace.css';

import { AdminPageTitle } from '@/components/admin-page-title';
import { useAdminPagePermissions } from '@/lib/admin-page-permissions';

/**
 * 上游供应商：CRUD、各协议 base URL 与单键 API Key；对应 Worker `/admin/providers`。
 * 左侧可折叠筛选侧栏（分类 / 套餐 / 状态 / 协议），右侧搜索栏与卡片/列表视图切换；`?q=` / `?filter=` / `?protocol=` / `?category=` / `?plan=` 持久化筛选（`useSearchParams` + Suspense）。
 */
import { Suspense, useCallback, useState, useSyncExternalStore } from 'react';
import { useTranslations } from 'next-intl';
import { useCatalogView } from '../components/use-catalog-view';
import { PlusIcon } from '@heroicons/react/24/outline';
import {
	PROVIDER_LIST_COLUMNS,
	ProviderCard,
} from './components/provider-card';
import {
	ProviderCatalogToolbar,
	ProviderFilterSidebar,
} from './components/provider-filter-sidebar';
import { ProviderImportModal } from './components/provider-import-modal';
import { ProviderModal } from './components/provider-modal';
import { ProviderSyncCheckButton } from './components/provider-sync-check-button';
import { ProviderSyncBanner } from './components/provider-sync-banner';
import { ProviderSyncModal } from './components/provider-sync-modal';
import {
	PROVIDER_SYNC_ORPHANS_KEY,
	useProviderSync,
} from './use-provider-sync';
import { useProvidersPageState } from './use-providers-page-state';
import {
	DEFAULT_PROVIDER_CATEGORY_FILTER,
	DEFAULT_PROVIDER_LIST_FILTER,
} from './types';

const PROVIDERS_FILTER_SIDEBAR_STORAGE_KEY = 'octafuse.admin.providers.filterSidebar';
const PROVIDERS_FILTER_SIDEBAR_EVENT = 'octafuse-admin-providers-filter-sidebar';

function readStoredFilterSidebarOpen(): boolean {
	if (typeof window === 'undefined') return true;
	try {
		return window.localStorage.getItem(PROVIDERS_FILTER_SIDEBAR_STORAGE_KEY) !== 'collapsed';
	} catch {
		return true;
	}
}

function subscribeFilterSidebarOpen(onStoreChange: () => void) {
	window.addEventListener('storage', onStoreChange);
	window.addEventListener(PROVIDERS_FILTER_SIDEBAR_EVENT, onStoreChange);
	return () => {
		window.removeEventListener('storage', onStoreChange);
		window.removeEventListener(PROVIDERS_FILTER_SIDEBAR_EVENT, onStoreChange);
	};
}

function ProvidersContent() {
	const t = useTranslations('providers');
	const permissions = useAdminPagePermissions();
	const canWrite = permissions.includes('providers.write');
	const tCommon = useTranslations('common');
	const state = useProvidersPageState();
	const [initialTab, setInitialTab] = useState<'basic' | 'endpoints' | 'routes'>('basic');
	const [view, setView] = useCatalogView('octafuse.admin.providers.view');
	const desktopSidebarOpen = useSyncExternalStore(
		subscribeFilterSidebarOpen,
		readStoredFilterSidebarOpen,
		() => true
	);
	const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
	const setDesktopSidebarOpen = useCallback((open: boolean) => {
		try {
			window.localStorage.setItem(
				PROVIDERS_FILTER_SIDEBAR_STORAGE_KEY,
				open ? 'open' : 'collapsed'
			);
		} catch {
			// Ignore quota / private-mode failures.
		}
		window.dispatchEvent(new Event(PROVIDERS_FILTER_SIDEBAR_EVENT));
	}, []);
	const sync = useProviderSync({
		onChanged: state.refreshProviders,
		onReport: state.setOfficialReport,
	});

	if (state.isLoading) {
		return (
			<div className="flex h-full items-center justify-center">
				<div className="text-gray-600">{tCommon('loading')}</div>
			</div>
		);
	}

	const officialUpdateProviders = state.providers.filter(
		(p) => Number(p.official_update_count ?? 0) > 0
	);
	const officialUpdateCount = officialUpdateProviders.length;
	const officialUpdateKindCount = new Set(
		officialUpdateProviders.map((p) => p.kind)
	).size;
	const orphanCount = state.providers.filter((p) => p.kind_orphaned).length;

	const handleManualCreate = () => {
		state.setShowImportModal(false);
		setInitialTab('basic');
		state.handleCreate();
	};

	const activeSidebarFilterCount =
		Number(state.selectedCategory !== DEFAULT_PROVIDER_CATEGORY_FILTER) +
		Number(state.planOnly) +
		Number(state.selectedFilter !== DEFAULT_PROVIDER_LIST_FILTER) +
		Number(state.selectedProtocol !== 'all');

	const hasQueryOrFilter =
		Boolean(state.providerSearch.trim()) || activeSidebarFilterCount > 0;

	return (
		<div className="providers-design-workspace min-h-full min-w-0 overflow-x-clip bg-gray-50 p-4 pb-6 sm:p-6 lg:p-8">
			<div className="mb-6 flex flex-wrap items-start justify-between gap-3">
				<div className="min-w-0">
					<AdminPageTitle>
						{t('title')}
					</AdminPageTitle>
					<p className="mt-1 text-sm text-gray-500">{t('overviewSubtitle')}</p>
				</div>
				<div className="flex flex-wrap items-start gap-2">
					<ProviderSyncCheckButton
						checking={sync.loading || sync.checking}
						onCheck={() => sync.openSync()}
					/>
					<Button
						disabled={state.importSubmitting || !canWrite}
						title={t('addCard.title')}
						onClick={state.openImportModal}
						tone="primary"
					>
						<PlusIcon className="h-4 w-4" aria-hidden />
						{tCommon('add')}
					</Button>
				</div>
			</div>

			<ProviderSyncBanner
				updateCount={officialUpdateCount}
				kindCount={officialUpdateKindCount}
				orphanCount={orphanCount}
				onOpen={() => sync.openSync()}
				onShowOnly={() => state.setSelectedFilter('outdated')}
			/>

			<div
				className={`grid min-w-0 items-start gap-5 ${
					desktopSidebarOpen ? 'lg:grid-cols-[232px_minmax(0,1fr)]' : 'grid-cols-1'
				}`}
			>
				<div
					className={`min-w-0 ${
						mobileSidebarOpen ? 'block' : 'hidden'
					} ${desktopSidebarOpen ? 'lg:block' : 'lg:hidden'}`}
				>
					<ProviderFilterSidebar
						selectedCategory={state.selectedCategory}
						categoryCounts={state.categoryCounts}
						planOnly={state.planOnly}
						planCount={state.planCount}
						selectedFilter={state.selectedFilter}
						selectedProtocol={state.selectedProtocol}
						filterCounts={state.filterCounts}
						activeSidebarFilterCount={activeSidebarFilterCount}
						onSelectCategory={state.setSelectedCategory}
						onPlanOnlyChange={state.setPlanOnly}
						onSelectFilter={state.setSelectedFilter}
						onSelectProtocol={state.setSelectedProtocol}
						onClearFilter={state.clearFilters}
						onCollapse={() => {
							if (typeof window !== 'undefined' && window.matchMedia('(min-width: 1024px)').matches) {
								setDesktopSidebarOpen(false);
							} else {
								setMobileSidebarOpen(false);
							}
						}}
					/>
				</div>

				<div className="min-w-0">
					<ProviderCatalogToolbar
						view={view}
						onViewChange={setView}
						providerSearch={state.providerSearch}
						onSearchChange={state.setProviderSearch}
						filteredCount={state.filteredProviders.length}
						totalCount={state.providers.length}
						desktopSidebarOpen={desktopSidebarOpen}
						mobileSidebarOpen={mobileSidebarOpen}
						onToggleDesktopSidebar={() =>
							setDesktopSidebarOpen(!desktopSidebarOpen)
						}
						onToggleMobileSidebar={() =>
							setMobileSidebarOpen((prev) => !prev)
						}
						activeSidebarFilterCount={activeSidebarFilterCount}
						selectedCategory={state.selectedCategory}
						planOnly={state.planOnly}
						selectedFilter={state.selectedFilter}
						selectedProtocol={state.selectedProtocol}
						onSelectCategory={state.setSelectedCategory}
						onPlanOnlyChange={state.setPlanOnly}
						onSelectFilter={state.setSelectedFilter}
						onSelectProtocol={state.setSelectedProtocol}
						onClearFilter={state.clearFilters}
					/>

					<div
						className={
							view === 'list'
								? 'provider-list-canvas overflow-hidden rounded-2xl'
								: 'provider-card-canvas admin-catalog-grid'
						}
					>
						{view === 'list' && (
							<div
								className={`provider-list-heading hidden gap-4 px-4 py-3 text-xs font-medium text-slate-500 xl:grid ${PROVIDER_LIST_COLUMNS}`}
								aria-hidden
							>
								<span>{t('list.provider')}</span>
								<span>{t('list.status')}</span>
								<span>{t('list.protocols')}</span>
								<span>{t('list.keyAndQuota')}</span>
								<span>{t('list.routes')}</span>
							</div>
						)}
						<div
							className={view === 'list' ? 'provider-list-items' : 'contents'}
							role={view === 'list' ? 'list' : undefined}
							aria-label={view === 'list' ? t('title') : undefined}
						>
							{state.filteredProviders.map((provider) => (
								<ProviderCard
									key={provider.id}
									view={view}
									provider={provider}
									copiedId={state.copiedId}
									statusTogglingId={state.statusTogglingId}
									onEdit={(provider) => {
										setInitialTab('basic');
										state.handleEdit(provider);
									}}
									onViewEndpoints={(provider) => {
										setInitialTab('endpoints');
										state.handleEdit(provider);
									}}
									onViewRoutes={(provider) => {
										setInitialTab('routes');
										state.handleEdit(provider);
									}}
									onToggleStatus={state.handleToggleStatus}
									onCopyApiKey={state.handleCopyApiKey}
									onReviewOfficialUpdate={() =>
										sync.openSync(
											provider.kind_orphaned
												? PROVIDER_SYNC_ORPHANS_KEY
												: provider.kind
										)
									}
								/>
							))}
							{view === 'list' && state.filteredProviders.length === 0 ? (
								<div
									role="listitem"
									className="p-8 text-center text-sm text-slate-500"
								>
									<p>{hasQueryOrFilter ? t('emptySearch') : t('empty')}</p>
									{hasQueryOrFilter ? (
										<p className="mt-1 text-xs text-slate-400">
											{t('emptyFilterHint')}
										</p>
									) : canWrite ? (
										<div className="mt-3 flex justify-center">
											<Button
												controlSize="compact"
												tone="primary"
												disabled={state.importSubmitting}
												onClick={state.openImportModal}
											>
												<PlusIcon className="h-4 w-4" aria-hidden />
												{t('addCard.title')}
											</Button>
										</div>
									) : null}
								</div>
							) : null}
						</div>
					</div>
					{view === 'cards' && state.filteredProviders.length === 0 ? (
						<div className="mt-4 text-center text-sm text-gray-500">
							<p>{hasQueryOrFilter ? t('emptySearch') : t('empty')}</p>
							{hasQueryOrFilter ? (
								<p className="mt-1 text-xs text-gray-400">
									{t('emptyFilterHint')}
								</p>
							) : canWrite ? (
								<div className="mt-3 flex justify-center">
									<Button
										controlSize="compact"
										tone="primary"
										onClick={state.openImportModal}
									>
										<PlusIcon className="h-4 w-4" aria-hidden />
										{t('addCard.title')}
									</Button>
								</div>
							) : null}
						</div>
					) : null}
				</div>
			</div>

			<ProviderSyncModal sync={sync} />

			<ProviderImportModal
				open={state.showImportModal}
				catalogRows={state.importCatalogRows}
				filteredCatalogRows={state.filteredImportCatalogRows}
				configuredKinds={state.configuredProviderKinds}
				catalogSearch={state.importCatalogSearch}
				catalogProtocol={state.importCatalogProtocol}
				catalogCategory={state.importCatalogCategory}
				catalogCategoryCounts={state.importCatalogCategoryCounts}
				catalogPlanOnly={state.importCatalogPlanOnly}
				catalogPlanCount={state.importCatalogPlanCount}
				catalogLoading={state.importCatalogLoading}
				catalogError={state.importCatalogError}
				selected={state.importSelected}
				selectedCount={state.importSelectedCount}
				submitting={state.importSubmitting}
				onClose={() => state.setShowImportModal(false)}
				onCatalogSearchChange={state.setImportCatalogSearch}
				onCatalogProtocolChange={state.setImportCatalogProtocol}
				onCatalogCategoryChange={state.setImportCatalogCategory}
				onCatalogPlanOnlyChange={state.setImportCatalogPlanOnly}
				onReload={state.reloadImportCatalog}
				onManualCreate={handleManualCreate}
				onSelectAll={state.selectAllImportPresets}
				onClearSelection={state.clearImportPresetSelection}
				onTogglePreset={state.toggleImportPreset}
				onImport={state.runImportSelectedPresets}
			/>

			<ProviderModal
				catalogRows={state.importCatalogRows}
				catalogLoading={state.importCatalogLoading}
				catalogError={state.importCatalogError}
				open={state.showModal}
				initialTab={initialTab}
				editingProvider={state.editingProvider}
				duplicateSourceId={state.duplicateSourceId}
				formData={state.formData}
				saveError={state.saveError}
				isSaving={state.isSaving}
				isApiKeyLoading={state.isApiKeyLoading}
				isDeleting={state.isDeleting}
				onClose={state.closeProviderModal}
				onFormChange={state.handleFormChange}
				onSave={state.handleSave}
				onDelete={state.handleDelete}
				onDuplicate={state.handleDuplicate}
				onRoutesChanged={state.refreshProviders}
			/>
		</div>
	);
}

export default function GatewayProvidersPage() {
	const tCommon = useTranslations('common');

	return (
		<Suspense
			fallback={
				<div className="flex h-full items-center justify-center">
					<div className="text-gray-600">{tCommon('loading')}</div>
				</div>
			}
		>
			<ProvidersContent />
		</Suspense>
	);
}
