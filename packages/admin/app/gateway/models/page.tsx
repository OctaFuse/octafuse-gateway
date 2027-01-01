'use client';

import { Button } from '@/components/ui/controls';
import { AdminPageTitle } from '@/components/admin-page-title';
import { useAdminPagePermissions } from '@/lib/admin-page-permissions';

/**
 * 模型目录：CRUD、标签、定价字段；数据来自 `/api/admin/models`。
 * 页面筛选条 Kind（All | LLM | Image | ASR | TTS | Embedding）+ Lifecycle（All | Active | Retired）+ Vendor；下方支持卡片与列表切换；`?kind=` / `?vendor=` / `?lifecycle=` 持久化（`useSearchParams` + Suspense）。
 * `?edit=<model_id>` 可从 Routes 等入口深链直接打开编辑弹窗（消费后从 URL 清除）。
 */
import { Suspense, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useModelsPageState } from './use-models-page-state';
import { PlusIcon } from '@heroicons/react/24/outline';
import { useCatalogView } from '../components/use-catalog-view';
import { MODEL_LIST_COLUMNS, ModelCard } from './components/model-card';
import { ModelFilterSidebar } from './components/model-filter-sidebar';
import { ModelImportModal } from './components/model-import-modal';
import { ModelModal } from './components/model-modal';
import { ModelSyncBanner } from './components/model-sync-banner';
import { ModelSyncCheckButton } from './components/model-sync-check-button';
import { ModelSyncModal } from './components/model-sync-modal';
import { useModelSync } from './use-model-sync';
import { normalizeModelVendorInput } from '@/lib/model-vendor';

function ModelsContent() {
	const t = useTranslations('models');
	const permissions = useAdminPagePermissions();
	const canWrite = permissions.includes('models.write');
	const tCommon = useTranslations('common');
	const state = useModelsPageState();
	const [initialTab, setInitialTab] = useState<'basic' | 'pricing' | 'routes'>(
		'basic'
	);
	const [view, setView] = useCatalogView('octafuse.admin.models.view');
	const sync = useModelSync({
		onChanged: state.reloadModelsQuietly,
		onReport: state.setOfficialReport,
	});

	if (state.isLoading) {
		return (
			<div className="flex h-full min-h-full items-center justify-center bg-gray-50">
				<div className="text-gray-600">{tCommon('loading')}</div>
			</div>
		);
	}

	const officialGroups = state.officialReport?.groups ?? [];
	const officialUpdateCount = officialGroups.reduce((count, group) => count + group.models.length, 0);
	const officialUpdateVendorCount = officialGroups.length;

	const handleManualCreate = () => {
		state.closeImportCatalogModal();
		setInitialTab('basic');
		const vendorKey =
			state.importCatalogVendor ||
			(state.isAllVendors ? undefined : state.activeVendorKey);
		state.handleCreate(vendorKey, state.importCatalogKind);
	};

	return (
		<div className="admin-content-workspace content-tone-inference min-h-full min-w-0 overflow-x-hidden bg-gray-50 p-4 pb-6 sm:p-6 lg:p-8">
			<div className="mb-6 flex flex-wrap items-start justify-between gap-3">
				<div className="min-w-0">
					<AdminPageTitle>
						{t('title')}
					</AdminPageTitle>
					<p className="mt-1 text-sm text-gray-500">{t('overviewSubtitle')}</p>
				</div>
				<div className="flex flex-wrap items-start gap-2">
					<ModelSyncCheckButton
						checking={sync.loading || sync.checking}
						onCheck={() => sync.openSync()}
					/>
					<Button
						title={t('addCard.title')}
						disabled={state.importSubmitting || !canWrite}
						onClick={state.openImportCatalogModal}
						tone="primary"
					>
						<PlusIcon className="h-4 w-4" aria-hidden />
						{tCommon('add')}
					</Button>
				</div>
			</div>

			<ModelSyncBanner
				updateCount={officialUpdateCount}
				vendorCount={officialUpdateVendorCount}
				onOpen={() => sync.openSync()}
			/>

			<ModelFilterSidebar
				view={view}
				search={state.modelSearch}
				onSearchChange={state.setModelSearch}
				onViewChange={setView}
				filteredCount={state.selectedVendorItems.length}
				modelCount={state.models.length}
				hasActiveFilter={state.hasActiveFilter}
				isAllVendors={state.isAllVendors}
				selectedVendor={state.selectedVendor}
				modelsByVendor={state.modelsByVendor}
				selectedKind={state.selectedKind}
				kindCounts={state.kindCounts}
				kindAllCount={state.lifecycleFilteredCount}
				selectedLifecycle={state.selectedLifecycle}
				lifecycleCounts={state.lifecycleCounts}
				onSelectLifecycle={state.setSelectedLifecycle}
				onSelectVendor={state.setSelectedVendor}
				onSelectKind={state.setSelectedKind}
				onClearFilter={state.clearFilters}
			/>

			<div
				className={
					view === 'list'
						? 'admin-collection-canvas overflow-hidden rounded-2xl'
						: 'admin-collection-canvas admin-catalog-grid'
				}
			>
				{view === 'list' && (
					<div
						className={`hidden gap-4 px-4 pb-3 pt-1 text-xs font-medium text-slate-500 xl:grid ${MODEL_LIST_COLUMNS}`}
						aria-hidden
					>
						<span>{t('list.model')}</span>
						<span>{t('list.kindAndSpecs')}</span>
						<span>{t('list.pricing')}</span>
						<span>{t('list.routes')}</span>
						<span />
					</div>
				)}
				<div
					className={view === 'list' ? 'admin-model-list' : 'contents'}
					role={view === 'list' ? 'list' : undefined}
					aria-label={view === 'list' ? t('title') : undefined}
				>
					{state.selectedVendorItems.map((model) => (
						<ModelCard
							key={model.id}
							view={view}
							model={model}
							billingCurrency={state.billingCurrency}
							onEdit={(model) => {
								setInitialTab('basic');
								void state.handleEdit(model);
							}}
							onViewPricing={(model) => {
								setInitialTab('pricing');
								void state.handleEdit(model);
							}}
							onViewRoutes={(model) => {
								setInitialTab('routes');
								void state.handleEdit(model);
							}}
							onReviewOfficialUpdate={(m) =>
								sync.openSync(normalizeModelVendorInput(m.vendor))
							}
						/>
					))}
					{view === 'list' && state.selectedVendorItems.length === 0 ? (
						<div
							role="listitem"
							className="p-8 text-center text-sm text-slate-500"
						>
							<p>{t('empty')}</p>
							<p className="mt-1 text-xs text-slate-400">{t(state.hasActiveFilter ? 'emptyFilterHint' : 'emptyHint')}</p>
							{!state.hasActiveFilter && canWrite ? (
								<div className="mt-3 flex justify-center">
									<Button
										controlSize="compact"
										tone="primary"
										disabled={state.importSubmitting}
										onClick={state.openImportCatalogModal}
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
			{view === 'cards' && state.selectedVendorItems.length === 0 ? (
				<div className="mt-4 text-center text-sm text-gray-500">
					<p>{t('empty')}</p>
					<p className="mt-1 text-xs text-gray-400">
						{t(state.hasActiveFilter ? 'emptyFilterHint' : 'emptyHint')}
					</p>
					{!state.hasActiveFilter && canWrite ? (
						<div className="mt-3 flex justify-center">
							<Button
								controlSize="compact"
								tone="primary"
								disabled={state.importSubmitting}
								onClick={state.openImportCatalogModal}
							>
								<PlusIcon className="h-4 w-4" aria-hidden />
								{t('addCard.title')}
							</Button>
						</div>
					) : null}
				</div>
			) : null}

			<ModelSyncModal sync={sync} />

			<ModelModal
				onRoutesChanged={state.reloadModelsQuietly}
				open={state.showModal}
				initialTab={initialTab}
				editingModel={state.editingModel}
				duplicateSourceModelId={state.duplicateSourceModelId}
				formData={state.formData}
				formKind={state.formKind}
				pricingTierRows={state.pricingTierRows}
				catalogScheduleWindows={state.catalogScheduleWindows}
				onCatalogScheduleWindowsChange={state.setCatalogScheduleWindows}
				imageBillingMode={state.imageBillingMode}
				onImageBillingModeChange={state.setImageBillingMode}
				imagePerImageDraft={state.imagePerImageDraft}
				onImagePerImageDraftChange={state.setImagePerImageDraft}
				audioPricingDraft={state.audioPricingDraft}
				onAudioPricingDraftChange={state.setAudioPricingDraft}
				tagInput={state.tagInput}
				saveError={state.saveError}
				isSaving={state.isSaving}
				isDeleting={state.isDeleting}
				billingCurrency={state.billingCurrency}
				onClose={state.closeModal}
				onFormChange={state.setFormData}
				onPricingTierRowsChange={state.setPricingTierRows}
				onTagInputChange={state.setTagInput}
				onAddTag={state.handleAddTag}
				onRemoveTag={state.handleRemoveTag}
				onToggleModality={state.toggleFormModality}
				onKindChange={state.applyFormKind}
				onSave={state.handleSave}
				onDelete={state.handleDelete}
				onDuplicate={state.handleDuplicate}
			/>

			<ModelImportModal
				open={state.showImportCatalogModal}
				catalogRows={state.importCatalogRows}
				filteredCatalogRows={state.filteredImportCatalogRows}
				catalogSearch={state.importCatalogSearch}
				catalogKind={state.importCatalogKind}
				catalogVendor={state.importCatalogVendor}
				catalogVendors={state.importCatalogVendors}
				kindCounts={state.importCatalogKindCounts}
				catalogLifecycle={state.importCatalogLifecycle}
				lifecycleCounts={state.importCatalogLifecycleCounts}
				onCatalogLifecycleChange={state.setImportCatalogLifecycle}
				catalogLoading={state.importCatalogLoading}
				catalogError={state.importCatalogError}
				selected={state.importSelected}
				selectedCount={state.importSelectedCount}
				importableCount={state.importableCatalogCount}
				submitting={state.importSubmitting}
				billingCurrency={state.billingCurrency}
				existingModelIds={state.existingModelIds}
				onClose={state.closeImportCatalogModal}
				onCatalogSearchChange={state.setImportCatalogSearch}
				onCatalogKindChange={state.setImportCatalogKind}
				onCatalogVendorChange={state.changeImportCatalogVendor}
				onSelectAll={state.selectAllImportPresets}
				onClearSelection={state.clearImportPresetSelection}
				onReload={() => void state.loadImportCatalog(state.importCatalogVendor)}
				onManualCreate={handleManualCreate}
				onTogglePreset={state.toggleImportPreset}
				onImport={() => void state.runImportSelectedPresets()}
			/>
		</div>
	);
}

export default function GatewayModelsPage() {
	const tCommon = useTranslations('common');

	return (
		<Suspense
			fallback={
				<div className="flex h-full min-h-full items-center justify-center bg-gray-50">
					<div className="text-gray-600">{tCommon('loading')}</div>
				</div>
			}
		>
			<ModelsContent />
		</Suspense>
	);
}
