'use client';

import { NativeSelect, SearchInput } from '@/components/ui/controls';
import { useTranslations } from 'next-intl';
import {
	CatalogViewToggle,
	type CatalogView,
} from '../../components/catalog-view-toggle';
import { getModelVendorLabel } from '@/lib/model-vendor';
import {
	ALL_VENDORS_KEY,
	type ModelLifecycleFilter,
	type ModelListKindFilter,
	type RateLimitFilter,
} from '../types';

type Props = {
	view: CatalogView;
	onViewChange: (view: CatalogView) => void;
	search: string;
	onSearchChange: (value: string) => void;
	filteredCount: number;
	modelCount: number;
	hasActiveFilter: boolean;
	isAllVendors: boolean;
	selectedVendor: string;
	modelsByVendor: [string, unknown[]][];
	selectedKind: ModelListKindFilter;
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
	selectedRateLimit: RateLimitFilter;
	rateLimitedCount: number;
	onSelectLifecycle: (lifecycle: ModelLifecycleFilter) => void;
	onSelectRateLimit: (filter: RateLimitFilter) => void;
	onSelectVendor: (vendor: string) => void;
	onSelectKind: (kind: ModelListKindFilter) => void;
	onClearFilter: () => void;
};

export function ModelFilterSidebar({
	view,
	onViewChange,
	search,
	onSearchChange,
	filteredCount,
	modelCount,
	hasActiveFilter,
	selectedVendor,
	modelsByVendor,
	selectedKind,
	kindCounts,
	kindAllCount,
	selectedLifecycle,
	lifecycleCounts,
	selectedRateLimit,
	rateLimitedCount,
	onSelectLifecycle,
	onSelectRateLimit,
	onSelectVendor,
	onSelectKind,
	onClearFilter,
}: Props) {
	const t = useTranslations('models.filter');
	const f = useTranslations('filter');
	const c = useTranslations('common');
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
	return (
		<section aria-label={t('title')} className="admin-filter-surface mb-5 space-y-4">
			<div className="flex flex-wrap items-center gap-3">
				<div className="relative min-w-0 flex-1 basis-64 sm:max-w-sm">
					<SearchInput
						clear={{ label: t('clearSearch'), onClear: () => onSearchChange('') }}
						value={search}
						onChange={(event) => onSearchChange(event.target.value)}
						aria-label={t('searchPlaceholder')}
						placeholder={t('searchPlaceholder')}
						autoComplete="off"
					/>
				</div>
				<NativeSelect
					className="w-40 sm:w-44"
					aria-label={f('vendor')}
					value={selectedVendor}
					onChange={(event) => onSelectVendor(event.target.value)}
				>
					<option value={ALL_VENDORS_KEY}>{t('allVendors')}</option>
					{modelsByVendor.map(([key, items]) => (
						<option key={key} value={key}>
							{getModelVendorLabel(key)} ({items.length})
						</option>
					))}
				</NativeSelect>
				<div
					className="inline-flex h-10 items-center rounded-lg bg-gray-200/70 p-1"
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
								className={`inline-flex h-full items-center gap-1 whitespace-nowrap rounded-md px-2.5 text-xs transition-colors ${
									active
										? 'bg-white font-medium text-gray-900 shadow-xs'
										: 'text-gray-600 hover:text-gray-900'
								}`}
							>
								<span>{item.label}</span>
								<span className={`tabular-nums ${active ? 'text-gray-500' : 'text-gray-400'}`}>
									{item.count}
								</span>
							</button>
						);
					})}
				</div>
				<div
					className="inline-flex h-10 items-center rounded-lg bg-gray-200/70 p-1"
					role="group"
					aria-label={t('rateLimit')}
				>
					{(
						[
							{ key: 'all', label: f('all') },
							{ key: 'limited', label: t('rateLimited') },
						] as const
					).map((item) => {
						const active = selectedRateLimit === item.key;
						return (
							<button
								key={item.key}
								type="button"
								aria-pressed={active}
								onClick={() => onSelectRateLimit(item.key)}
								className={`inline-flex h-full items-center gap-1 whitespace-nowrap rounded-md px-2.5 text-xs transition-colors ${
									active
										? 'bg-white font-medium text-gray-900 shadow-xs'
										: 'text-gray-600 hover:text-gray-900'
								}`}
							>
								<span>{item.label}</span>
								<span className={`tabular-nums ${active ? 'text-gray-500' : 'text-gray-400'}`}>
									{item.key === 'limited' ? rateLimitedCount : modelCount}
								</span>
							</button>
						);
					})}
				</div>
				<span className="text-xs tabular-nums text-gray-500" aria-live="polite">
					{c('showing', { filtered: filteredCount, total: modelCount })}
				</span>
				<div className="ml-auto [&>div>span]:sr-only">
					<CatalogViewToggle value={view} onChange={onViewChange} />
				</div>
			</div>
			<div
				className="flex flex-wrap items-center gap-1 border-b border-gray-200 pb-3"
				role="group"
				aria-label={t('kind')}
			>
				{kinds.map((kind) => (
					<button
						type="button"
						key={kind.key}
						aria-pressed={selectedKind === kind.key}
						onClick={() => onSelectKind(kind.key as ModelListKindFilter)}
						className={`inline-flex min-h-9 items-center gap-2 rounded-lg px-3 py-2 text-xs transition-colors ${
							selectedKind === kind.key
								? 'bg-gray-950 font-medium text-white'
								: 'text-gray-600 hover:bg-gray-100 hover:text-gray-950'
						}`}
					>
						{kind.label}
						<span
							className={`font-mono tabular-nums ${
								selectedKind === kind.key ? 'text-white/70' : 'text-gray-400'
							}`}
						>
							{kind.count}
						</span>
					</button>
				))}
				{hasActiveFilter && (
					<button
						type="button"
						onClick={onClearFilter}
						className="ml-auto rounded-lg px-3 py-2 text-xs text-gray-500 hover:bg-gray-100 hover:text-gray-950"
					>
						{f('clear')}
					</button>
				)}
			</div>
		</section>
	);
}
