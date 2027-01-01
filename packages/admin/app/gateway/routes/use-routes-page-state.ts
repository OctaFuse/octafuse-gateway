'use client';

import { deferQuery } from '@/lib/defer-query';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useTranslations, useLocale } from 'next-intl';
import { useFeedback } from '@/components/feedback';
import { resolveModelKind } from '@octafuse/core/db/model-kind';
import {
	modelMatchesModalityFilter,
	parseModelInputModalitiesFilter,
	parseModelOutputModalitiesFilter,
	type ModelInputModality,
	type ModelOutputModality,
} from '@octafuse/core/db/model-modalities';
import { DEFAULT_STICKY_IDLE_TTL_SECONDS } from '@octafuse/core/db/route-pool-sticky-types';
import { useBusinessTimezone } from '@/components/BusinessTimezoneProvider';
import { useAdminPagePermissions } from '@/lib/admin-page-permissions';
import { getCatalogAudioPricingDisplay } from '@/lib/audio-transcriptions';
import { getCatalogImagePricingDisplay, getCatalogPricingTierRows } from '@/lib/pricing-ui';
import { normalizeModelVendorInput } from '@/lib/model-vendor';
import { EMPTY_GROUPED_SELECTION, isEmptyGroupedSelection, type GroupedSelection } from '@/lib/grouped-selection';
import type { GroupedFilterGroup } from '@/components/grouped-filter-picker';
import { readRouteCatalogFilters, writeRouteCatalogFilters } from './route-filter-query';
import { normalizeRouteGroup } from '@/lib/route-group-ui';
import {
	providerKindDisplayLabel,
	UNCLASSIFIED_PROVIDER_KIND_FILTER,
	providerKindFilterKey,
	sortProvidersByKindThenName,
} from '@/lib/provider-kind';
import { useBillingCurrency } from '@/lib/use-billing-currency';
import { useReplaceListPageQuery } from '@/lib/use-replace-list-query';
import {
	UPSTREAM_PROTOCOLS,
	type UpstreamProtocol,
} from '@/lib/upstream-protocol';
import type { RouteModelOption, RouteProviderOption } from './types';
import {
	DEFAULT_ROUTE_KIND_FILTER,
	parseRouteKindFilterParam,
	type RouteKindFilter,
} from './types';
import { useModelEditModal } from '../models/use-model-edit-modal';
import {
	deleteRoute,
	fetchRoutesPageData,
	patchRoutePoolPolicy,
	saveRoute,
	toggleRouteStatus,
} from './route-api';
import {
	alignRouteFormAdapter,
	alignRouteScheduleWindowsToCatalog,
	buildFormDataFromRoute,
	catalogScheduleWindowsFromModel,
	buildRouteCardVendorGroups,
	buildTierStrategyPatch,
	buildRoutesByModel,
	buildVendorFilterOptions,
	compatibleAdaptersForRoute,
	createInitialRouteForm,
	sortRouteCards,
	upstreamOperationsForProviderModel,
} from './route-utils';
import {
	EMPTY_ROUTE_FORM,
	type ProviderStickyDialogState,
	type ProviderStickyFormState,
	type RouteEditorTab,
	type RouteFormData,
	type RouteListRow,
	type RoutePolicyDialogState,
} from './types';

export function useRoutesPageState() {
	const tModal = useTranslations('routes.modal');
	const tCommon = useTranslations('common');
	const tKind = useTranslations('providers.kind');
	const canReadProviders = useAdminPagePermissions().includes('providers.read');
	const locale = useLocale();
	const { notify, confirm } = useFeedback();
	const searchParams = useSearchParams();
	const [routes, setRoutes] = useState<RouteListRow[]>([]);
	const [models, setModels] = useState<RouteModelOption[]>([]);
	const [providers, setProviders] = useState<RouteProviderOption[]>([]);
	const [globalRouteStrategy, setGlobalRouteStrategy] = useState<string | null>(null);
	const [isLoading, setIsLoading] = useState(true);
	const [showModal, setShowModal] = useState(false);
	const [routeInitialTab, setRouteInitialTab] = useState<RouteEditorTab>('mapping');
	const [editingRoute, setEditingRoute] = useState<RouteListRow | null>(null);
	const [duplicateSourceRouteId, setDuplicateSourceRouteId] = useState<string | null>(null);
	const [formData, setFormData] = useState<RouteFormData>(EMPTY_ROUTE_FORM);
	const [filterModels, setFilterModels] = useState<GroupedSelection>(EMPTY_GROUPED_SELECTION);
	const [filterProviders, setFilterProviders] = useState<GroupedSelection>(EMPTY_GROUPED_SELECTION);
	const filterVendor = filterModels.groups.length === 1 && filterModels.items.length === 0 ? filterModels.groups[0] : '';
	const [searchQuery, setSearchQuery] = useState('');
	const [filterRouteGroup, setFilterRouteGroup] = useState('');
	const [filterStatus, setFilterStatus] = useState('');
	const [filterKind, setFilterKind] = useState<RouteKindFilter>(DEFAULT_ROUTE_KIND_FILTER);
	const [filterInputModalities, setFilterInputModalities] = useState<ModelInputModality[]>([]);
	const [filterOutputModalities, setFilterOutputModalities] = useState<ModelOutputModality[]>([]);
	const [saveError, setSaveError] = useState('');
	const [isSaving, setIsSaving] = useState(false);
	const [isDeleting, setIsDeleting] = useState(false);
	const [togglingId, setTogglingId] = useState<string | null>(null);
	const [copiedModelId, setCopiedModelId] = useState<string | null>(null);
	const [strategyDialog, setStrategyDialog] = useState<RoutePolicyDialogState | null>(null);
	const [tierStrategy, setTierStrategy] = useState('');
	const [strategySaving, setStrategySaving] = useState(false);
	const [strategyError, setStrategyError] = useState('');
	const [stickyDialog, setStickyDialog] = useState<ProviderStickyDialogState | null>(null);
	const [stickyForm, setStickyForm] = useState<ProviderStickyFormState>({
		enabled: false,
		idleTtlSeconds: DEFAULT_STICKY_IDLE_TTL_SECONDS,
	});
	const [stickySaving, setStickySaving] = useState(false);
	const [stickyError, setStickyError] = useState('');
	const { currency: billingCurrency } = useBillingCurrency();
	const businessTimezone = useBusinessTimezone();

	useEffect(() => {
		const catalogFilters = readRouteCatalogFilters(searchParams);
		const status = searchParams.get('status');
		const routeGroup = searchParams.get('route_group');
		const kind = searchParams.get('kind');
		setFilterModels(prev => JSON.stringify(prev) === JSON.stringify(catalogFilters.models) ? prev : catalogFilters.models);
		setFilterProviders(prev => JSON.stringify(prev) === JSON.stringify(catalogFilters.providers) ? prev : catalogFilters.providers);
		setFilterStatus(status ?? '');
		setFilterRouteGroup(routeGroup ?? '');
		setFilterKind(parseRouteKindFilterParam(kind));
		const nextInput = parseModelInputModalitiesFilter(searchParams.getAll('input_modality'));
		const nextOutput = parseModelOutputModalitiesFilter(searchParams.getAll('output_modality'));
		setFilterInputModalities((prev) => (prev.join(',') === nextInput.join(',') ? prev : nextInput));
		setFilterOutputModalities((prev) => (prev.join(',') === nextOutput.join(',') ? prev : nextOutput));
		setSearchQuery(searchParams.get('q') ?? '');
	}, [searchParams]);

	const buildFilterParams = useCallback(() => {
		const params = new URLSearchParams();
		if (searchQuery) params.set('q', searchQuery);
		writeRouteCatalogFilters(params, filterModels, filterProviders);
		if (filterRouteGroup) params.set('route_group', filterRouteGroup);
		if (filterStatus) params.set('status', filterStatus);
		params.set('kind', filterKind);
		if (filterInputModalities.length > 0) params.set('input_modality', filterInputModalities.join(','));
		if (filterOutputModalities.length > 0) params.set('output_modality', filterOutputModalities.join(','));
		return params;
	}, [
		filterModels,
		filterProviders,
		filterRouteGroup,
		filterStatus,
		filterKind,
		filterInputModalities,
		filterOutputModalities,
		searchQuery,
	]);
	useReplaceListPageQuery(buildFilterParams);

	const refreshRoutesPage = useCallback(async () => {
		try {
			const data = await fetchRoutesPageData();
			setRoutes(data.routes);
			setModels(data.models);
			setProviders(data.providers);
			setGlobalRouteStrategy(data.globalRouteStrategy);
		} catch (error) {
			console.error('Fetch data error:', error);
		} finally {
			setIsLoading(false);
		}
	}, [canReadProviders]);

	const modelEdit = useModelEditModal({ onChanged: refreshRoutesPage });

	useEffect(() => deferQuery(refreshRoutesPage), [refreshRoutesPage]);

	const modelMeta = useMemo(() => {
		const map = new Map<string, RouteModelOption>();
		for (const m of models) {
			map.set(m.id, m);
		}
		return map;
	}, [models]);

	const providerMeta = useMemo(() => {
		const map = new Map<string, RouteProviderOption>();
		for (const provider of providers) map.set(provider.id, provider);
		return map;
	}, [providers]);

	const distinctRouteGroups = useMemo(() => {
		const set = new Set<string>();
		for (const r of routes) {
			set.add(normalizeRouteGroup(r.route_group));
		}
		return [...set].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
	}, [routes]);

	const routeGroupFilterOptions = useMemo(() => {
		const list = [...distinctRouteGroups];
		if (filterRouteGroup && !list.includes(filterRouteGroup)) {
			list.push(filterRouteGroup);
		}
		return list.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
	}, [distinctRouteGroups, filterRouteGroup]);

	const customKindLabel = tKind('custom');
	const unclassifiedKindLabel = tKind('unclassified');

	const modelFilterGroups = useMemo<GroupedFilterGroup[]>(() => {
		const catalog = new Map(models.map(model => [model.id, {
			id: model.id, label: model.display_name?.trim() || model.id,
			vendor: normalizeModelVendorInput(model.vendor), kind: resolveModelKind(model),
		}]));
		for (const route of routes) {
			if (!catalog.has(route.model_id)) {
				catalog.set(route.model_id, { id: route.model_id, label: route.model_name?.trim() || route.model_id, vendor: 'other', kind: 'llm' });
			}
		}
		return buildVendorFilterOptions({ models, routes, modelMeta }).map(vendor => ({
			id: vendor.key,
			label: vendor.label,
			items: [...catalog.values()]
				.filter(model =>
					model.vendor === vendor.key &&
					(filterKind === 'all' || model.kind === filterKind) &&
					modelMatchesModalityFilter(modelMeta.get(model.id), {
						input: filterInputModalities,
						output: filterOutputModalities,
					})
				)
				.map(model => ({ id: model.id, label: model.label, title: model.id }))
				.sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base' })),
		})).filter(group => group.items.length > 0);
	}, [models, routes, modelMeta, filterKind, filterInputModalities, filterOutputModalities]);

	const providerFilterGroups = useMemo(() => {
		const groups = new Map<string, GroupedFilterGroup>();
		for (const provider of sortProvidersByKindThenName(providers, locale, customKindLabel)) {
			const key = providerKindFilterKey(provider.kind);
			const group = groups.get(key) ?? {
				id: key,
				label: key === UNCLASSIFIED_PROVIDER_KIND_FILTER ? unclassifiedKindLabel : providerKindDisplayLabel(provider, locale, customKindLabel) || key,
				items: [],
			};
			group.items.push({ id: provider.id, label: provider.name?.trim() || provider.id, title: provider.id });
			groups.set(key, group);
		}
		return [...groups.values()];
	}, [providers, locale, customKindLabel, unclassifiedKindLabel]);

	const routeGroupCounts = useMemo(() => {
		const counts = new Map<string, number>();
		for (const r of routes) {
			const g = normalizeRouteGroup(r.route_group);
			counts.set(g, (counts.get(g) ?? 0) + 1);
		}
		return counts;
	}, [routes]);

	const statusCounts = useMemo(() => {
		let active = 0;
		let inactive = 0;
		for (const r of routes) {
			if (r.status === 'active') active += 1;
			else inactive += 1;
		}
		return { all: routes.length, active, inactive };
	}, [routes]);

	const modalityFilteredModels = useMemo(
		() =>
			models.filter((m) =>
				modelMatchesModalityFilter(m, {
					input: filterInputModalities,
					output: filterOutputModalities,
				})
			),
		[models, filterInputModalities, filterOutputModalities]
	);

	const kindCounts = useMemo(() => {
		const counts = { all: modalityFilteredModels.length, llm: 0, image: 0, asr: 0, tts: 0, embedding: 0 };
		for (const m of modalityFilteredModels) {
			counts[resolveModelKind(m)] += 1;
		}
		return counts;
	}, [modalityFilteredModels]);

	const routesByModel = useMemo(
		() =>
			buildRoutesByModel({
				routes,
				models,
				modelMeta,
				filterModels,
				filterProviders,
				providers,
				locale,
				customKindLabel: tKind('custom'),
				filterRouteGroup,
				filterStatus,
				filterKind,
				filterInputModalities,
				filterOutputModalities,
				searchQuery,
			}),
		[
			routes,
			models,
			modelMeta,
			filterModels,
			filterProviders,
			providers,
			locale,
			tKind,
			filterRouteGroup,
			filterStatus,
			filterKind,
			filterInputModalities,
			filterOutputModalities,
			searchQuery,
		]
	);

	const routeCards = useMemo(
		() => sortRouteCards(routesByModel, modelMeta),
		[routesByModel, modelMeta]
	);

	const routeCardVendorGroups = useMemo(
		() => buildRouteCardVendorGroups(routeCards, filterVendor),
		[routeCards, filterVendor]
	);

	const hasActiveFilters = Boolean(
		searchQuery ||
		!isEmptyGroupedSelection(filterModels) ||
		!isEmptyGroupedSelection(filterProviders) ||
		filterRouteGroup ||
		filterStatus ||
		filterKind !== DEFAULT_ROUTE_KIND_FILTER ||
		filterInputModalities.length > 0 ||
		filterOutputModalities.length > 0
	);

	const selectedProvider = useMemo(
		() => providers.find((p) => p.id === formData.provider_id),
		[providers, formData.provider_id]
	);

	const selectedModel = useMemo(
		() => models.find((m) => m.id === formData.model_id),
		[models, formData.model_id]
	);

	const selectedModelKind = useMemo(
		() => (selectedModel ? resolveModelKind(selectedModel) : 'llm'),
		[selectedModel]
	);
	const selectedModelIsImage = selectedModelKind === 'image';
	const selectedModelIsAudio = selectedModelKind === 'asr' || selectedModelKind === 'tts';

	const catalogStandardTierRows = useMemo(() => {
		if (!selectedModel || selectedModelIsImage || selectedModelIsAudio) return [];
		return getCatalogPricingTierRows(selectedModel, billingCurrency);
	}, [selectedModel, selectedModelIsImage, selectedModelIsAudio, billingCurrency]);

	const catalogImagePricingDisplay = useMemo(() => {
		if (!selectedModel || !selectedModelIsImage) return null;
		return getCatalogImagePricingDisplay(selectedModel, billingCurrency);
	}, [selectedModel, selectedModelIsImage, billingCurrency]);

	const catalogAudioPricingDisplay = useMemo(() => {
		if (!selectedModel || !selectedModelIsAudio) return null;
		return getCatalogAudioPricingDisplay(selectedModel, billingCurrency);
	}, [selectedModel, selectedModelIsAudio, billingCurrency]);

	const allowedProtocolsForProvider = useMemo((): UpstreamProtocol[] => {
		if (!selectedProvider) return [];
		const supported = UPSTREAM_PROTOCOLS.filter(
			(proto) =>
				upstreamOperationsForProviderModel(
					selectedProvider,
					selectedModel,
					proto,
					formData.provider_model_name,
				).length > 0
		);
		return supported;
	}, [selectedProvider, selectedModel, formData.provider_model_name]);

	useEffect(() => {
		if (!showModal || !selectedProvider || allowedProtocolsForProvider.length === 0) return;
		setFormData((fd) => {
			let next = fd;
			if (!allowedProtocolsForProvider.includes(fd.upstream_protocol)) {
				const upstreamProtocol = allowedProtocolsForProvider[0]!;
				const upstreamOperations = upstreamOperationsForProviderModel(
					selectedProvider,
					selectedModel,
					upstreamProtocol,
					fd.provider_model_name,
				);
				next = {
					...fd,
					upstream_protocol: upstreamProtocol,
					upstream_operation: upstreamOperations[0] ?? fd.upstream_operation,
				};
			}
			const aligned = alignRouteFormAdapter(next, selectedModel, selectedProvider);
			if (
				aligned.request_protocol === fd.request_protocol &&
				aligned.request_operation === fd.request_operation &&
				aligned.upstream_protocol === fd.upstream_protocol &&
				aligned.upstream_operation === fd.upstream_operation &&
				aligned.adapter === fd.adapter
			) {
				return fd;
			}
			return aligned;
		});
	}, [
		showModal,
		formData.provider_id,
		formData.provider_model_name,
		selectedProvider,
		selectedModel,
		allowedProtocolsForProvider,
	]);

	useEffect(() => {
		if (!showModal) return;
		setFormData((fd) => {
			const adapters = compatibleAdaptersForRoute(fd);
			if (adapters.length === 0 || adapters.includes(fd.adapter)) return fd;
			// 只在当前 adapter 失效时自动选择，保留用户对 Qwen/MiniMax 的明确选择。
			return { ...fd, adapter: adapters[0]! };
		});
	}, [
		showModal,
		formData.request_protocol,
		formData.request_operation,
		formData.upstream_protocol,
		formData.upstream_operation,
	]);

	const clearAllFilters = useCallback(() => {
		setSearchQuery('');
		setFilterKind(DEFAULT_ROUTE_KIND_FILTER);
		setFilterInputModalities([]);
		setFilterOutputModalities([]);
		setFilterModels(EMPTY_GROUPED_SELECTION);
		setFilterProviders(EMPTY_GROUPED_SELECTION);
		setFilterRouteGroup('');
		setFilterStatus('');
	}, []);

	const handleCreate = useCallback(
		(presetModelId?: string, preset?: { protocol?: string; operation?: string; group?: string }) => {
			setRouteInitialTab('mapping');
			setEditingRoute(null);
			setDuplicateSourceRouteId(null);
			const initial = createInitialRouteForm(models, presetModelId);
			setFormData({
				...initial,
				upstream_protocol:
					preset?.protocol && UPSTREAM_PROTOCOLS.includes(preset.protocol as UpstreamProtocol)
						? (preset.protocol as UpstreamProtocol)
						: initial.upstream_protocol,
				request_protocol:
					preset?.protocol && UPSTREAM_PROTOCOLS.includes(preset.protocol as UpstreamProtocol)
						? (preset.protocol as UpstreamProtocol)
						: initial.request_protocol,
				request_operation: preset?.operation ?? initial.request_operation,
				upstream_operation: preset?.operation ?? initial.upstream_operation,
				route_group: preset?.group ?? initial.route_group,
			});
			setShowModal(true);
			setSaveError('');
		},
		[models]
	);

	const handleEdit = useCallback(
		(route: RouteListRow, initialTab: RouteEditorTab = 'mapping') => {
			setRouteInitialTab(initialTab);
			setEditingRoute(route);
			setDuplicateSourceRouteId(null);
			setFormData(buildFormDataFromRoute(route, models));
			setShowModal(true);
			setSaveError('');
		},
		[models]
	);

	const handleDuplicate = useCallback(
		(route: RouteListRow) => {
			setRouteInitialTab('mapping');
			setEditingRoute(null);
			setDuplicateSourceRouteId(route.id);
			setFormData(buildFormDataFromRoute(route, models));
			setShowModal(true);
			setSaveError('');
		},
		[models]
	);

	const handleDelete = useCallback(
		async (id: string) => {
			const ok = await confirm({
				title: tModal('deleteRoute'),
				message: tModal('confirmDelete'),
				confirmLabel: tCommon('delete'),
				danger: true,
			});
			if (!ok) return;

			setIsDeleting(true);
			try {
				const result = await deleteRoute(id);
				if (result.success) {
					setShowModal(false);
					setEditingRoute(null);
					setDuplicateSourceRouteId(null);
					await refreshRoutesPage();
				} else {
					notify('error', result.message || tCommon('failed'));
				}
			} catch (error) {
				console.error('Delete error:', error);
				notify('error', tCommon('failed'));
			} finally {
				setIsDeleting(false);
			}
		},
		[confirm, notify, refreshRoutesPage, tCommon, tModal]
	);

	const handleToggleStatus = useCallback(async (route: RouteListRow) => {
		const newStatus = route.status === 'active' ? 'inactive' : 'active';
		setTogglingId(route.id);
		try {
			const result = await toggleRouteStatus(route.id, newStatus);
			if (result.success) {
				setRoutes((prev) =>
					prev.map((r) => (r.id === route.id ? { ...r, status: newStatus } : r))
				);
			} else {
				notify('error', result.message || tCommon('updateFailed'));
			}
		} catch (error) {
			console.error('Toggle status error:', error);
			notify('error', tCommon('updateFailed'));
		} finally {
			setTogglingId(null);
		}
	}, [notify, tCommon]);

	const copyModelId = useCallback(async (modelId: string) => {
		try {
			await navigator.clipboard.writeText(modelId);
			setCopiedModelId(modelId);
			setTimeout(() => setCopiedModelId((current) => (current === modelId ? null : current)), 2000);
		} catch (error) {
			console.error('Copy model id failed:', error);
		}
	}, []);

	const handleSave = useCallback(async () => {
		setSaveError('');
		setIsSaving(true);
		try {
			const catalog = catalogScheduleWindowsFromModel(
				models.find((m) => m.id === formData.model_id)
			);
			const result = await saveRoute(
				{
					...formData,
					schedule_windows: alignRouteScheduleWindowsToCatalog(catalog, formData.schedule_windows),
				},
				editingRoute
			);
			if (result.success) {
				setShowModal(false);
				setEditingRoute(null);
				setDuplicateSourceRouteId(null);
				await refreshRoutesPage();
			} else {
				setSaveError(result.message);
			}
		} catch (error) {
			console.error('Save error:', error);
			setSaveError(error instanceof Error ? error.message : 'Save failed, please try again');
		} finally {
			setIsSaving(false);
		}
	}, [editingRoute, formData, models, refreshRoutesPage]);

	const handleOpenStrategyDialog = useCallback((dialog: RoutePolicyDialogState) => {
		setTierStrategy(dialog.savedOverride);
		setStrategyError('');
		setStrategyDialog(dialog);
	}, []);

	const handleSaveStrategy = useCallback(async () => {
		if (!strategyDialog?.poolId) return;
		setStrategySaving(true);
		setStrategyError('');
		try {
			const result = await patchRoutePoolPolicy(
				strategyDialog.poolId,
				buildTierStrategyPatch(strategyDialog, tierStrategy)
			);
			if (!result.success) {
				setStrategyError(result.message);
				return;
			}
			setStrategyDialog(null);
			await refreshRoutesPage();
		} catch (error) {
			setStrategyError(error instanceof Error ? error.message : 'Save failed, please try again');
		} finally {
			setStrategySaving(false);
		}
	}, [refreshRoutesPage, strategyDialog, tierStrategy]);

	const handleOpenProviderStickyDialog = useCallback(
		(
			modelId: string,
			modelTitle: string,
			protocol: string,
			protocolLabel: string,
			group: string,
			requestOperation: string,
			poolId: string | null,
			enabled: boolean,
			idleTtlSeconds: number,
			targets: Array<{ id: string; providerName: string; priority: number; weight: number }> = [],
			initialTargetId?: string
		) => {
			setStickyForm({
				enabled,
				idleTtlSeconds: Number.isFinite(idleTtlSeconds)
					? idleTtlSeconds
					: DEFAULT_STICKY_IDLE_TTL_SECONDS,
			});
			setStickyError('');
			setStickyDialog({
				modelId,
				modelTitle,
				protocol,
				protocolLabel,
				group,
				requestOperation,
				poolId,
				enabled,
				idleTtlSeconds: Number.isFinite(idleTtlSeconds)
					? idleTtlSeconds
					: DEFAULT_STICKY_IDLE_TTL_SECONDS,
				targets,
				initialTargetId,
			});
		},
		[]
	);

	const handleSaveProviderSticky = useCallback(async () => {
		if (!stickyDialog?.poolId) return;
		setStickySaving(true);
		setStickyError('');
		try {
			const result = await patchRoutePoolPolicy(stickyDialog.poolId, {
				sticky_routing: {
					enabled: stickyForm.enabled,
					idle_ttl_seconds: stickyForm.idleTtlSeconds,
				},
			});
			if (!result.success) {
				setStickyError(result.message);
				return;
			}
			setStickyDialog(null);
			await refreshRoutesPage();
		} catch (error) {
			setStickyError(error instanceof Error ? error.message : 'Save failed, please try again');
		} finally {
			setStickySaving(false);
		}
	}, [refreshRoutesPage, stickyDialog, stickyForm]);

	const closeRouteModal = useCallback(() => {
		if (isSaving || isDeleting) return;
		setShowModal(false);
	}, [isDeleting, isSaving]);

	const closeStrategyDialog = useCallback(() => {
		if (strategySaving) return;
		setStrategyDialog(null);
	}, [strategySaving]);

	const closeStickyDialog = useCallback(() => {
		if (stickySaving) return;
		setStickyDialog(null);
	}, [stickySaving]);

	return {
		isLoading,
		routes,
		models,
		providers,
		globalRouteStrategy,
		modelMeta,
		providerMeta,
		billingCurrency,
		filterVendor,
		filterModels,
		setFilterModels,
		modelFilterGroups,
		providerFilterGroups,
		searchQuery,
		setSearchQuery,
		filterProviders,
		setFilterProviders,
		filterRouteGroup,
		setFilterRouteGroup,
		filterStatus,
		setFilterStatus,
		filterKind,
		setFilterKind,
		filterInputModalities,
		setFilterInputModalities,
		filterOutputModalities,
		setFilterOutputModalities,
		hasActiveFilters,
		clearAllFilters,
		statusCounts,
		kindCounts,
		routeGroupFilterOptions,
		routeGroupCounts,
		routesByModel,
		routeCards,
		routeCardVendorGroups,
		showModal,
		routeInitialTab,
		setShowModal,
		editingRoute,
		duplicateSourceRouteId,
		formData,
		setFormData,
		saveError,
		isSaving,
		isDeleting,
		togglingId,
		copiedModelId,
		selectedProvider,
		selectedModel,
		catalogStandardTierRows,
		catalogImagePricingDisplay,
		catalogAudioPricingDisplay,
		selectedModelIsImage,
		selectedModelIsAudio,
		allowedProtocolsForProvider,
		businessTimezone,
		strategyDialog,
		setStrategyDialog,
		tierStrategy,
		setTierStrategy,
		strategySaving,
		strategyError,
		stickyDialog,
		stickyForm,
		setStickyForm,
		stickySaving,
		stickyError,
		handleCreate,
		handleEdit,
		handleDuplicate,
		handleDelete,
		handleToggleStatus,
		copyModelId,
		handleSave,
		handleOpenStrategyDialog,
		handleSaveStrategy,
		handleOpenProviderStickyDialog,
		handleSaveProviderSticky,
		closeRouteModal,
		closeStrategyDialog,
		closeStickyDialog,
		refreshRoutesPage,
		modelEdit,
	};
}
