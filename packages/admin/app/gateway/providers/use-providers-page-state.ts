'use client';

import { deferQuery } from '@/lib/defer-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { CUSTOM_PROVIDER_KIND, sortProvidersByKindThenName } from '@/lib/provider-kind';
import { generateCustomProviderId } from '@/lib/custom-provider-icon';
import type { ProviderSyncReport } from '@/lib/provider-sync-diff';
import { useFeedback } from '@/components/feedback';
import { useReplaceListPageQuery } from '@/lib/use-replace-list-query';
import { useAdminPagePermissions } from '@/lib/admin-page-permissions';
import {
	deleteProvider,
	fetchImportCatalog,
	fetchProviderApiKeyPlaintext,
	fetchProvidersList,
	importProviderPresets,
	saveProvider,
	toggleProviderStatus,
} from './provider-api';
import {
	filterProviderImportCatalogRows,
	providerMatchesCategoryFilter,
	providerMatchesListFilter,
	providerMatchesPlanFilter,
	providerMatchesSearch,
	providerToFormData,
	resolveProviderCategory,
} from './provider-utils';
import type { UpstreamProtocol } from '@octafuse/core/upstream-protocol';
import { normalizeProviderCategory } from '@/lib/provider-catalog-pure';
import type {
	GatewayProvider,
	ProviderFormData,
	ProviderImportCatalogRow,
	ProviderListCategoryFilter,
	ProviderListFilter,
} from './types';
import {
	DEFAULT_PROVIDER_CATEGORY_FILTER,
	DEFAULT_PROVIDER_LIST_FILTER,
	EMPTY_PROTOCOL_FORM,
	EMPTY_PROVIDER_FORM,
	PROVIDER_LIST_FILTERS,
	PROVIDER_PROTOCOL_FILTERS,
	parseProviderCategoryFilterParam,
	parseProviderListFilters,
	parseProviderPlanOnlyParam,
} from './types';

function emptyCategoryCounts(): Record<ProviderListCategoryFilter, number> {
	return {
		all: 0,
		model_vendor: 0,
		cloud: 0,
		aggregator: 0,
		other: 0,
	};
}

function emptyFilterCounts(): Record<ProviderListFilter, number> {
	return {
		all: 0,
		active: 0,
		disabled: 0,
		pending: 0,
		no_key: 0,
		outdated: 0,
		openai: 0,
		anthropic: 0,
		gemini: 0,
		dashscope: 0,
		minimax: 0,
		volcengine: 0,
		elevenlabs: 0,
	};
}

export function useProvidersPageState() {
	const permissions = useAdminPagePermissions();
	const canReadSecret = permissions.includes('providers.secrets.read');
	const canReadCatalog = permissions.includes('providers.read');
	const locale = useLocale();
	const tKind = useTranslations('providers.kind');
	const tImport = useTranslations('providers.import');
	const tModal = useTranslations('providers.modal');
	const tCommon = useTranslations('common');
	const { notify, confirm } = useFeedback();
	const searchParams = useSearchParams();
	const [rawProviders, setProviders] = useState<GatewayProvider[]>([]);
	/** 管理员手动「检查官方更新」的结果；null = 还没检查过。 */
	const [officialReport, setOfficialReport] = useState<ProviderSyncReport | null>(null);
	const [isLoading, setIsLoading] = useState(true);
	const [providerSearch, setProviderSearch] = useState('');
	const [selectedFilter, setSelectedFilter] = useState<ProviderListFilter>(
		DEFAULT_PROVIDER_LIST_FILTER
	);
	const [selectedProtocol, setSelectedProtocol] = useState<ProviderListFilter>('all');
	const [selectedCategory, setSelectedCategory] = useState<ProviderListCategoryFilter>(
		DEFAULT_PROVIDER_CATEGORY_FILTER
	);
	const [planOnly, setPlanOnly] = useState(false);
	const [showModal, setShowModal] = useState(false);
	const [editingProvider, setEditingProvider] = useState<GatewayProvider | null>(null);
	const [duplicateSourceId, setDuplicateSourceId] = useState<string | null>(null);
	const [formData, setFormData] = useState<ProviderFormData>(EMPTY_PROVIDER_FORM);
	const [saveError, setSaveError] = useState('');
	const [isSaving, setIsSaving] = useState(false);
	const [isApiKeyLoading, setIsApiKeyLoading] = useState(false);
	const [isDeleting, setIsDeleting] = useState(false);
	const [copiedId, setCopiedId] = useState<string | null>(null);
	const [showImportModal, setShowImportModal] = useState(false);
	const [importCatalogRows, setImportCatalogRows] = useState<ProviderImportCatalogRow[]>([]);
	const [importCatalogSearch, setImportCatalogSearch] = useState('');
	const [importCatalogProtocol, setImportCatalogProtocol] = useState<'all' | UpstreamProtocol>('all');
	const [importCatalogCategory, setImportCatalogCategory] = useState<ProviderListCategoryFilter>(
		DEFAULT_PROVIDER_CATEGORY_FILTER
	);
	const [importCatalogPlanOnly, setImportCatalogPlanOnly] = useState(false);
	const [importCatalogLoading, setImportCatalogLoading] = useState(false);
	const [importCatalogError, setImportCatalogError] = useState('');
	const [importSelected, setImportSelected] = useState<Record<string, boolean>>({});
	const [importSubmitting, setImportSubmitting] = useState(false);
	const [statusTogglingId, setStatusTogglingId] = useState<string | null>(null);
	const catalogLoadingRef = useRef(false);
	const apiKeyTouchedRef = useRef(false);
	const apiKeyLoadGenRef = useRef(0);

	useEffect(() => {
		const q = searchParams.get('q');
		setProviderSearch(q ?? '');
		const filters = parseProviderListFilters(searchParams.get('filter'), searchParams.get('protocol'));
		setSelectedFilter(filters.status);
		setSelectedProtocol(filters.protocol);
		setSelectedCategory(parseProviderCategoryFilterParam(searchParams.get('category')));
		setPlanOnly(parseProviderPlanOnlyParam(searchParams.get('plan')));
	}, [searchParams]);

	const buildFilterParams = useCallback(() => {
		const params = new URLSearchParams();
		const q = providerSearch.trim();
		if (q) params.set('q', q);
		if (selectedFilter !== DEFAULT_PROVIDER_LIST_FILTER) {
			params.set('filter', selectedFilter);
		}
		if (selectedProtocol !== 'all') params.set('protocol', selectedProtocol);
		if (selectedCategory !== DEFAULT_PROVIDER_CATEGORY_FILTER) {
			params.set('category', selectedCategory);
		}
		if (planOnly) params.set('plan', '1');
		return params;
	}, [providerSearch, selectedFilter, selectedProtocol, selectedCategory, planOnly]);
	useReplaceListPageQuery(buildFilterParams);

	const clearFilters = useCallback(() => {
		setProviderSearch('');
		setSelectedFilter(DEFAULT_PROVIDER_LIST_FILTER);
		setSelectedProtocol('all');
		setSelectedCategory(DEFAULT_PROVIDER_CATEGORY_FILTER);
		setPlanOnly(false);
	}, []);

	// 差异只在手动检查后才有；把结果合并到卡片，供徽标和「有更新」筛选使用。
	const providers = useMemo(() => {
		if (!officialReport) return rawProviders;
		const counts = new Map<string, number>();
		for (const group of officialReport.groups) {
			for (const entry of group.providers) counts.set(entry.provider_id, entry.fields.length);
		}
		const orphaned = new Set(officialReport.orphans.map((o) => o.provider_id));
		return rawProviders.map((provider) => ({
			...provider,
			official_update_count: counts.get(provider.id) ?? 0,
			kind_orphaned: orphaned.has(provider.id),
		}));
	}, [rawProviders, officialReport]);

	const customKindLabel = tKind('custom');
	const orderedProviders = useMemo(
		() => sortProvidersByKindThenName(providers, locale, customKindLabel),
		[providers, locale, customKindLabel],
	);
	const searchMatchedProviders = useMemo(
		() => orderedProviders.filter((provider) => providerMatchesSearch(provider, providerSearch)),
		[providerSearch, orderedProviders]
	);

	// 分类计数：反映除「分类」外的其他筛选条件
	const categoryCounts = useMemo(() => {
		const counts = emptyCategoryCounts();
		for (const provider of searchMatchedProviders) {
			if (!providerMatchesPlanFilter(provider, planOnly)) continue;
			if (!providerMatchesListFilter(provider, selectedFilter)) continue;
			if (!providerMatchesListFilter(provider, selectedProtocol)) continue;
			counts.all += 1;
			counts[resolveProviderCategory(provider)] += 1;
		}
		return counts;
	}, [searchMatchedProviders, planOnly, selectedFilter, selectedProtocol]);

	// 仅看套餐计数：反映除「仅看套餐」外的其他筛选条件
	const planCount = useMemo(() => {
		let count = 0;
		for (const provider of searchMatchedProviders) {
			if (!providerMatchesCategoryFilter(provider, selectedCategory)) continue;
			if (!providerMatchesListFilter(provider, selectedFilter)) continue;
			if (!providerMatchesListFilter(provider, selectedProtocol)) continue;
			if (provider.is_plan) count += 1;
		}
		return count;
	}, [searchMatchedProviders, selectedCategory, selectedFilter, selectedProtocol]);

	// 状态与协议计数：各自反映其他维度的筛选条件
	const filterCounts = useMemo(() => {
		const counts = emptyFilterCounts();
		const statusFilters = PROVIDER_LIST_FILTERS.filter(
			(filter) => filter !== 'all' && !PROVIDER_PROTOCOL_FILTERS.includes(filter)
		);
		for (const provider of searchMatchedProviders) {
			if (!providerMatchesCategoryFilter(provider, selectedCategory)) continue;
			if (!providerMatchesPlanFilter(provider, planOnly)) continue;
			if (providerMatchesListFilter(provider, selectedProtocol)) {
				counts.all += 1;
				for (const filter of statusFilters) {
					if (providerMatchesListFilter(provider, filter)) {
						counts[filter] += 1;
					}
				}
			}
			if (providerMatchesListFilter(provider, selectedFilter)) {
				for (const protocol of PROVIDER_PROTOCOL_FILTERS) {
					if (providerMatchesListFilter(provider, protocol)) {
						counts[protocol] += 1;
					}
				}
			}
		}
		return counts;
	}, [searchMatchedProviders, selectedCategory, planOnly, selectedFilter, selectedProtocol]);

	const filteredProviders = useMemo(
		() =>
			searchMatchedProviders.filter(
				(provider) =>
					providerMatchesCategoryFilter(provider, selectedCategory) &&
					providerMatchesPlanFilter(provider, planOnly) &&
					providerMatchesListFilter(provider, selectedFilter) &&
					providerMatchesListFilter(provider, selectedProtocol)
			),
		[searchMatchedProviders, selectedCategory, planOnly, selectedFilter, selectedProtocol]
	);

	const importSelectedCount = useMemo(
		() => Object.values(importSelected).filter(Boolean).length,
		[importSelected]
	);
	const configuredProviderKinds = useMemo(
		() => new Set(rawProviders.map((provider) => provider.kind).filter((kind): kind is string => Boolean(kind))),
		[rawProviders]
	);
	const importCatalogCategoryCounts = useMemo(() => {
		const counts = emptyCategoryCounts();
		const base = filterProviderImportCatalogRows(
			importCatalogRows,
			importCatalogSearch,
			importCatalogProtocol,
			'all',
			importCatalogPlanOnly
		);
		counts.all = base.length;
		for (const row of base) {
			counts[normalizeProviderCategory(row.category)] += 1;
		}
		return counts;
	}, [importCatalogRows, importCatalogSearch, importCatalogProtocol, importCatalogPlanOnly]);
	const importCatalogPlanCount = useMemo(
		() =>
			filterProviderImportCatalogRows(
				importCatalogRows,
				importCatalogSearch,
				importCatalogProtocol,
				importCatalogCategory,
				true
			).length,
		[importCatalogRows, importCatalogSearch, importCatalogProtocol, importCatalogCategory]
	);
	const filteredImportCatalogRows = useMemo(
		() =>
			filterProviderImportCatalogRows(
				importCatalogRows,
				importCatalogSearch,
				importCatalogProtocol,
				importCatalogCategory,
				importCatalogPlanOnly
			),
		[
			importCatalogRows,
			importCatalogSearch,
			importCatalogProtocol,
			importCatalogCategory,
			importCatalogPlanOnly,
		]
	);

	const refreshProviders = useCallback(async () => {
		try {
			const rows = await fetchProvidersList();
			setProviders(rows);
		} catch (error) {
			console.error('Fetch providers error:', error);
		} finally {
			setIsLoading(false);
		}
	}, []);

	useEffect(() => deferQuery(refreshProviders), [refreshProviders]);

	const handleCopyApiKey = useCallback(
		async (provider: GatewayProvider) => {
			if (!canReadSecret) return;
			try {
				const apiKey = await fetchProviderApiKeyPlaintext(provider.id);
				await navigator.clipboard.writeText(apiKey);
				setCopiedId(`provider-api-key:${provider.id}`);
				setTimeout(() => setCopiedId(null), 2000);
			} catch (error) {
				console.error('Copy provider API key error:', error);
				notify('error', error instanceof Error ? error.message : tImport('copyFailed'));
			}
		},
		[canReadSecret, notify, tImport]
	);

	const handleToggleStatus = useCallback(
		async (provider: GatewayProvider) => {
			const nextStatus = provider.status === 'disabled' ? 'active' : 'disabled';
			setStatusTogglingId(provider.id);
			try {
				const result = await toggleProviderStatus(provider.id, nextStatus);
				if (result.success) {
					void refreshProviders();
				} else {
					notify('error', result.message || tCommon('updateFailed'));
				}
			} catch (error) {
				console.error('Toggle provider status error:', error);
				notify('error', tCommon('updateFailed'));
			} finally {
				setStatusTogglingId(null);
			}
		},
		[notify, refreshProviders, tCommon]
	);

	const handleFormChange = useCallback((next: ProviderFormData) => {
		if (next.api_key !== formData.api_key) apiKeyTouchedRef.current = true;
		setFormData(next);
	}, [formData.api_key]);

	const handleCreate = useCallback(() => {
		setIsApiKeyLoading(false);
		apiKeyTouchedRef.current = false;
		apiKeyLoadGenRef.current += 1;
		setEditingProvider(null);
		setDuplicateSourceId(null);
		setFormData({
			...EMPTY_PROVIDER_FORM,
			id: '',
			api_key: '',
			status: 'disabled',
			openai: { ...EMPTY_PROTOCOL_FORM },
			anthropic: { ...EMPTY_PROTOCOL_FORM },
			gemini: { ...EMPTY_PROTOCOL_FORM },
		});
		setShowModal(true);
		setSaveError('');
	}, []);

	const handleEdit = useCallback((provider: GatewayProvider) => {
		setIsApiKeyLoading(canReadSecret);
		const loadGen = ++apiKeyLoadGenRef.current;
		apiKeyTouchedRef.current = false;
		setEditingProvider(provider);
		setDuplicateSourceId(null);
		setFormData({
			id: provider.id,
			name: provider.name,
			...providerToFormData(provider),
			note: provider.note ?? '',
		});
		setShowModal(true);
		setSaveError('');
		if (!canReadSecret) return;
		void fetchProviderApiKeyPlaintext(provider.id)
			.then((apiKey) => {
				if (apiKeyLoadGenRef.current !== loadGen || apiKeyTouchedRef.current) return;
				setFormData((current) => {
					if (current.id !== provider.id || apiKeyTouchedRef.current) return current;
					return { ...current, api_key: apiKey };
				});
			})
			.catch((error) => {
				if (apiKeyLoadGenRef.current !== loadGen) return;
				console.error('Load provider API key error:', error);
			})
			.finally(() => {
				if (apiKeyLoadGenRef.current === loadGen) setIsApiKeyLoading(false);
			});
	}, [canReadSecret]);

	const handleDuplicate = useCallback(
		(provider: GatewayProvider) => {
			setIsApiKeyLoading(false);
			apiKeyTouchedRef.current = false;
			apiKeyLoadGenRef.current += 1;
			setEditingProvider(null);
			setDuplicateSourceId(provider.id);
			setFormData({
				...providerToFormData(provider),
				id: provider.kind === CUSTOM_PROVIDER_KIND ? generateCustomProviderId() : '',
				name: `${provider.name} (copy)`,
				api_key: '',
				status: 'disabled',
				note: provider.note ?? '',
			});
			setShowModal(true);
			setSaveError('');
		},
		[]
	);

	const handleDelete = useCallback(
		async (id: string) => {
			const ok = await confirm({
				title: tModal('deleteProvider'),
				message: tModal('confirmDelete'),
				confirmLabel: tCommon('delete'),
				danger: true,
			});
			if (!ok) return;

			setIsDeleting(true);
			try {
				const result = await deleteProvider(id);
				if (result.success) {
					setShowModal(false);
					setEditingProvider(null);
					void refreshProviders();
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
		[confirm, notify, refreshProviders, tCommon, tModal]
	);

	const loadImportCatalog = useCallback(async () => {
		if (!canReadCatalog || catalogLoadingRef.current) return;
		catalogLoadingRef.current = true;
		setImportCatalogLoading(true);
		setImportCatalogError('');
		try {
			const rows = await fetchImportCatalog();
			setImportCatalogRows(rows);
		} catch (error) {
			console.error('Load provider import catalog error:', error);
			setImportCatalogError(error instanceof Error ? error.message : 'Failed to load catalog');
		} finally {
			catalogLoadingRef.current = false;
			setImportCatalogLoading(false);
		}
	}, [canReadCatalog]);

	useEffect(() => {
		if (showModal && importCatalogRows.length === 0 && !importCatalogError) {
			void loadImportCatalog();
		}
	}, [showModal, importCatalogRows.length, importCatalogError, loadImportCatalog]);

	const openImportModal = useCallback(() => {
		setShowImportModal(true);
		setImportCatalogError('');
		setImportCatalogSearch('');
		setImportCatalogProtocol('all');
		setImportCatalogCategory(DEFAULT_PROVIDER_CATEGORY_FILTER);
		setImportCatalogPlanOnly(false);
		setImportSelected({});
		void loadImportCatalog();
	}, [loadImportCatalog]);

	const toggleImportPreset = useCallback((id: string) => {
		setImportSelected((prev) => ({ ...prev, [id]: !prev[id] }));
	}, []);

	const selectAllImportPresets = useCallback(() => {
		setImportSelected((prev) => {
			const next = { ...prev };
			for (const row of filteredImportCatalogRows) {
				next[row.id] = true;
			}
			return next;
		});
	}, [filteredImportCatalogRows]);

	const clearImportPresetSelection = useCallback(() => {
		setImportSelected({});
	}, []);

	const runImportSelectedPresets = useCallback(async () => {
		const ids = Object.entries(importSelected)
			.filter(([, v]) => v)
			.map(([k]) => k);
		if (ids.length === 0) {
			notify('error', tImport('selectNone'));
			return;
		}
		setImportSubmitting(true);
		try {
			const result = await importProviderPresets(ids, locale);
			if (result.success) {
				const { created, failed } = result.data;
				const failN = failed.length;
				const detail = failN > 0 ? failed.map((f) => `${f.id}: ${f.message}`).join('\n') : undefined;
				notify(
					failN > 0 ? 'error' : 'success',
					failN > 0
						? tImport('finishedWithFail', { created, failed: failN })
						: tImport('finished', { created }),
					detail
				);
				setShowImportModal(false);
				void refreshProviders();
			} else {
				notify('error', result.message || tImport('failed'));
			}
		} catch (error) {
			console.error('Import providers error:', error);
			notify('error', tImport('failed'));
		} finally {
			setImportSubmitting(false);
		}
	}, [importSelected, locale, notify, refreshProviders, tImport]);

	const handleSave = useCallback(async () => {
		if (!editingProvider && !formData.api_key.trim()) {
			setSaveError(tModal('apiKeyRequiredError'));
			return;
		}
		if (!editingProvider && !formData.kind.trim()) {
			setSaveError(tModal('kindRequiredError'));
			return;
		}
		setSaveError('');
		setIsSaving(true);
		try {
			const result = await saveProvider(formData, editingProvider?.id ?? null, {
				// An untouched field may still be waiting for the reveal request, or its load may have failed.
				// Omit it in that case; an explicit user edit sends the actual value, including an empty string.
				updateApiKey: !editingProvider || apiKeyTouchedRef.current,
			});
			if (result.success) {
				setShowModal(false);
				void refreshProviders();
			} else {
				setSaveError(result.message);
			}
		} catch (error) {
			console.error('Save error:', error);
			setSaveError(tCommon('saveFailed'));
		} finally {
			setIsSaving(false);
		}
	}, [editingProvider, formData, refreshProviders, tModal, tCommon]);

	const closeProviderModal = useCallback(() => {
		if (isSaving || isDeleting) return;
		setShowModal(false);
	}, [isDeleting, isSaving]);

	return {
		isLoading,
		providers,
		providerSearch,
		setProviderSearch,
		selectedFilter,
		setSelectedFilter,
		selectedProtocol,
		setSelectedProtocol,
		selectedCategory,
		setSelectedCategory,
		planOnly,
		setPlanOnly,
		clearFilters,
		categoryCounts,
		planCount,
		filterCounts,
		filteredProviders,
		copiedId,
		statusTogglingId,
		showModal,
		editingProvider,
		duplicateSourceId,
		formData,
		handleFormChange,
		saveError,
		isSaving,
		isApiKeyLoading,
		isDeleting,
		showImportModal,
		setShowImportModal,
		importCatalogRows,
		importCatalogSearch,
		setImportCatalogSearch,
		importCatalogProtocol,
		setImportCatalogProtocol,
		importCatalogCategory,
		setImportCatalogCategory,
		importCatalogCategoryCounts,
		importCatalogPlanOnly,
		setImportCatalogPlanOnly,
		importCatalogPlanCount,
		configuredProviderKinds,
		filteredImportCatalogRows,
		importCatalogLoading,
		importCatalogError,
		importSelected,
		importSelectedCount,
		importSubmitting,
		handleCreate,
		handleEdit,
		handleDuplicate,
		handleDelete,
		handleSave,
		closeProviderModal,
		openImportModal,
		reloadImportCatalog: loadImportCatalog,
		toggleImportPreset,
		selectAllImportPresets,
		clearImportPresetSelection,
		runImportSelectedPresets,
		handleCopyApiKey,
		handleToggleStatus,
		refreshProviders,
		officialReport,
		setOfficialReport,
	};
}
