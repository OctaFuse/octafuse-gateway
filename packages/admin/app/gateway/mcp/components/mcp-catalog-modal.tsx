'use client';

import { Button, IconButton, NativeSelect, SearchInput } from '@/components/ui/controls';
import { readApiJson } from '@/lib/api-json';
import { deferQuery } from '@/lib/defer-query';
import {
	isMcpCatalogPresetConfigured,
	MCP_CATALOG_AUTH_TYPES,
	MCP_CATALOG_CATEGORIES,
	mcpCatalogCopy,
	type McpCatalogAuthType,
	type McpCatalogCategory,
	type StaticMcpServerPresetRow,
} from '@/lib/mcp-catalog';
import {
	ArrowPathIcon,
	ArrowTopRightOnSquareIcon,
	CheckCircleIcon,
	PlusIcon,
} from '@heroicons/react/24/outline';
import { useLocale, useTranslations } from 'next-intl';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ServerSummary } from '../mcp-types';
import { McpDialog } from './mcp-dialog';

const AUTH_BADGE_CLASSES: Record<McpCatalogAuthType, string> = {
	none: 'bg-emerald-50 text-emerald-700',
	oauth: 'bg-sky-50 text-sky-700',
	headers: 'bg-amber-50 text-amber-800',
	query: 'bg-amber-50 text-amber-800',
};

export function McpCatalogModal({
	open,
	servers,
	onSelect,
	onManualCreate,
	onClose,
}: {
	open: boolean;
	servers: readonly ServerSummary[];
	onSelect: (preset: StaticMcpServerPresetRow) => void;
	onManualCreate: () => void;
	onClose: () => void;
}) {
	const t = useTranslations('mcp');
	const common = useTranslations('common');
	const locale = useLocale();

	const [rows, setRows] = useState<StaticMcpServerPresetRow[]>([]);
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [search, setSearch] = useState('');
	const [category, setCategory] = useState<'all' | McpCatalogCategory>('all');
	const [authFilter, setAuthFilter] = useState<'all' | McpCatalogAuthType>('all');
	const [reloadNonce, setReloadNonce] = useState(0);

	const loadCatalog = useCallback(
		async (signal: AbortSignal) => {
			setLoading(true);
			setError(null);
			try {
				const response = await fetch('/api/admin/mcp-servers/import/catalog', {
					cache: 'no-store',
					signal,
				});
				const payload = await readApiJson<StaticMcpServerPresetRow[]>(response);
				if (signal.aborted) return;
				if (!response.ok || !payload.success || !Array.isArray(payload.data)) {
					throw new Error(payload.message || t('presets.loadFailed'));
				}
				setRows(payload.data);
			} catch (err) {
				if (signal.aborted) return;
				setError(err instanceof Error && err.message ? err.message : t('presets.loadFailed'));
			} finally {
				if (!signal.aborted) setLoading(false);
			}
		},
		[t],
	);

	useEffect(() => {
		if (!open) return;
		const controller = new AbortController();
		const cancel = deferQuery(() => {
			void loadCatalog(controller.signal);
		});
		return () => {
			cancel();
			controller.abort();
		};
	}, [open, reloadNonce, loadCatalog]);

	const filtered = useMemo(() => {
		const keyword = search.trim().toLocaleLowerCase();
		return rows.filter((row) => {
			if (category !== 'all' && row.category !== category) return false;
			if (authFilter !== 'all' && row.auth.type !== authFilter) return false;
			if (!keyword) return true;
			const copy = mcpCatalogCopy(row, locale);
			const haystack = [
				row.id,
				row.slug,
				row.url ?? '',
				copy.name,
				copy.description,
				copy.setup_hint ?? '',
				...Object.values(row.i18n).flatMap((entry) => (entry ? [entry.name, entry.description] : [])),
			];
			return haystack.some((text) => text.toLocaleLowerCase().includes(keyword));
		});
	}, [rows, category, authFilter, search, locale]);

	const hasFilters = Boolean(search.trim()) || category !== 'all' || authFilter !== 'all';

	const toolbar = (
		<div className="flex flex-col gap-2 sm:flex-row sm:items-center">
			<div className="min-w-0 flex-1">
				<SearchInput
					controlSize="compact"
					value={search}
					onChange={(event) => setSearch(event.target.value)}
					clear={{ label: t('presets.clearSearch'), onClear: () => setSearch('') }}
					placeholder={t('presets.searchPlaceholder')}
					aria-label={t('presets.searchPlaceholder')}
					autoComplete="off"
				/>
			</div>
			<div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
				<NativeSelect
					controlSize="compact"
					className="w-auto min-w-[6.75rem] flex-1 sm:flex-none"
					aria-label={t('presets.filterCategory')}
					value={category}
					onChange={(event) => setCategory(event.target.value as 'all' | McpCatalogCategory)}
				>
					<option value="all">{t('presets.allCategories')}</option>
					{MCP_CATALOG_CATEGORIES.map((item) => (
						<option key={item} value={item}>
							{t(`presets.categories.${item}`)}
						</option>
					))}
				</NativeSelect>
				<NativeSelect
					controlSize="compact"
					className="w-auto min-w-[8.5rem] flex-1 sm:flex-none"
					aria-label={t('presets.filterAuth')}
					value={authFilter}
					onChange={(event) => setAuthFilter(event.target.value as 'all' | McpCatalogAuthType)}
				>
					<option value="all">{t('presets.allAuthTypes')}</option>
					{MCP_CATALOG_AUTH_TYPES.map((item) => (
						<option key={item} value={item}>
							{t(`presets.auth.${item}`)}
						</option>
					))}
				</NativeSelect>
				<IconButton
					controlSize="compact"
					disabled={loading}
					aria-label={t('refresh')}
					title={t('refresh')}
					onClick={() => setReloadNonce((n) => n + 1)}
				>
					<ArrowPathIcon className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
				</IconButton>
			</div>
		</div>
	);

	return (
		<McpDialog
			open={open}
			width="wide"
			className="h-[min(760px,88dvh)]"
			title={t('presets.title')}
			subtitle={t('presets.subtitle')}
			navigation={toolbar}
			busy={false}
			onClose={onClose}
			footer={
				<div className="flex flex-wrap items-center justify-between gap-3">
					<p className="text-xs text-gray-500 tabular-nums">
						{loading
							? common('loading')
							: hasFilters
							? t('presets.countFiltered', { filtered: filtered.length, total: rows.length })
							: t('presets.countTotal', { total: rows.length })}
					</p>
					<div className="flex flex-wrap items-center gap-2">
						<Button onClick={onManualCreate}>
							<PlusIcon className="h-4 w-4" aria-hidden="true" />
							{t('presets.manualFallback')}
						</Button>
						<Button onClick={onClose}>{common('cancel')}</Button>
					</div>
				</div>
			}
		>
			{loading && rows.length === 0 ? (
				<div role="status" className="ui-dialog-card flex items-center justify-center gap-2 py-20 text-sm text-gray-500">
					<ArrowPathIcon className="h-5 w-5 animate-spin text-gray-400" aria-hidden="true" />
					<span>{t('presets.loading')}</span>
				</div>
			) : null}

			{!loading && error ? (
				<div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-5 text-sm text-red-700">
					<p className="font-medium">{t('presets.loadFailed')}</p>
					<p className="mt-1 text-xs leading-5 text-red-700/90">{error}</p>
					<div className="mt-4 flex flex-wrap gap-2">
						<Button controlSize="compact" onClick={() => setReloadNonce((n) => n + 1)}>
							{t('retry')}
						</Button>
						<Button controlSize="compact" tone="primary" onClick={onManualCreate}>
							{t('presets.manualFallback')}
						</Button>
					</div>
				</div>
			) : null}

			{!loading && !error && rows.length === 0 ? (
				<div className="ui-dialog-card py-20 text-center text-sm text-gray-500">
					{t('presets.empty')}
				</div>
			) : null}

			{!loading && !error && rows.length > 0 && filtered.length === 0 ? (
				<div className="ui-dialog-card py-20 text-center text-sm text-gray-500">
					<p>{t('presets.noMatch')}</p>
					{hasFilters ? (
						<button
							type="button"
							onClick={() => {
								setSearch('');
								setCategory('all');
								setAuthFilter('all');
							}}
							className="mt-3 text-xs font-medium text-gray-900 underline"
						>
							{t('clearFilters')}
						</button>
					) : null}
				</div>
			) : null}

			{!error && filtered.length > 0 ? (
				<ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
					{filtered.map((preset) => {
						const copy = mcpCatalogCopy(preset, locale);
						const configured = isMcpCatalogPresetConfigured(preset, servers);
						const linkEntries = (
							[
								['docs', preset.links?.docs],
								['api_keys', preset.links?.api_keys],
								['homepage', preset.links?.homepage],
							] as const
						).filter((entry): entry is readonly ['docs' | 'api_keys' | 'homepage', string] => Boolean(entry[1]));

						return (
							<li
								key={preset.id}
								className={`group flex min-w-0 flex-col rounded-xl border bg-white p-3.5 transition-all ${
									configured
										? 'border-gray-200/80 hover:border-gray-300'
										: 'border-gray-200/90 hover:border-teal-400/70 hover:shadow-xs'
								}`}
							>
								<div className="flex items-start justify-between gap-2">
									<div className="flex min-w-0 flex-wrap items-center gap-1.5">
										<h3 className="truncate text-sm font-semibold text-gray-900" title={copy.name}>
											{copy.name}
										</h3>
										{configured ? (
											<span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-teal-50 px-2 py-0.5 text-[11px] font-medium text-teal-700">
												<CheckCircleIcon className="h-3 w-3" aria-hidden="true" />
												{t('presets.configured')}
											</span>
										) : null}
									</div>
									<div className="flex shrink-0 items-center gap-1">
										<span className="rounded-md bg-gray-100 px-1.5 py-0.5 text-[11px] font-medium text-gray-600">
											{t(`presets.categories.${preset.category}`)}
										</span>
										<span
											className={`rounded-md px-1.5 py-0.5 text-[11px] font-medium ${AUTH_BADGE_CLASSES[preset.auth.type]}`}
										>
											{t(`presets.auth.${preset.auth.type}`)}
										</span>
									</div>
								</div>

								<p className="mt-2 line-clamp-2 text-xs leading-5 text-gray-600" title={copy.description}>
									{copy.description}
								</p>

								<p
									className="mb-3 mt-1.5 truncate font-mono text-[11px] text-gray-400"
									title={preset.url ?? t('presets.consoleEndpoint')}
								>
									{preset.url ?? t('presets.consoleEndpoint')}
								</p>

								<div className="mt-auto flex items-center justify-between gap-2 border-t border-gray-100 pt-2.5">
									<div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs">
										{linkEntries.map(([kind, href]) => (
											<a
												key={kind}
												href={href}
												target="_blank"
												rel="noopener noreferrer"
												className="ui-focus inline-flex items-center gap-1 rounded text-gray-500 hover:text-gray-900 hover:underline"
											>
												{t(`presets.links.${kind}`)}
												<ArrowTopRightOnSquareIcon className="h-3 w-3" aria-hidden="true" />
											</a>
										))}
									</div>
									<button
										type="button"
										onClick={() => onSelect(preset)}
										className={`ui-focus inline-flex h-7 shrink-0 items-center rounded-lg border px-2.5 text-xs font-medium transition-colors ${
											configured
												? 'border-gray-200 bg-gray-50 text-gray-600 hover:border-gray-300 hover:bg-white hover:text-gray-900'
												: 'border-gray-200 bg-white text-gray-800 hover:border-teal-600 hover:bg-teal-600 hover:text-white'
										}`}
									>
										{t(configured ? 'presets.addAnother' : 'presets.usePreset')}
									</button>
								</div>
							</li>
						);
					})}
				</ul>
			) : null}
		</McpDialog>
	);
}
