'use client';

import { Field, NativeSelect, SearchInput } from '@/components/ui/controls';
import { ModalityFilterPicker } from '@/components/modality-filter-picker';
import type { ModelInputModality, ModelOutputModality } from '@octafuse/core/db/model-modalities';
import { XMarkIcon } from '@heroicons/react/24/outline';
import { useTranslations } from 'next-intl';
import { useId } from 'react';
import { GroupedFilterPicker, groupedFilterCatalog, groupedFilterLabeler, type GroupedFilterGroup } from '@/components/grouped-filter-picker';
import { groupedSelectionNodes, isEmptyGroupedSelection, toggleGroupedGroup, toggleGroupedItem, type GroupedSelection } from '@/lib/grouped-selection';
import type { RouteKindFilter } from '../types';

type Props = {
	searchQuery: string;
	onSearchChange: (query: string) => void;
	filterStatus: string;
	filterKind: RouteKindFilter;
	filterInputModalities: ModelInputModality[];
	filterOutputModalities: ModelOutputModality[];
	filterRouteGroup: string;
	filterModels: GroupedSelection;
	filterProviders: GroupedSelection;
	modelGroups: GroupedFilterGroup[];
	providerGroups: GroupedFilterGroup[];
	statusCounts: { all: number; active: number; inactive: number };
	kindCounts: { all: number; llm: number; image: number; asr: number; tts: number; embedding: number };
	routeGroupFilterOptions: string[];
	routeGroupCounts: Map<string, number>;
	onFilterStatusChange: (status: string) => void;
	onFilterKindChange: (kind: RouteKindFilter) => void;
	onFilterInputModalitiesChange: (modalities: ModelInputModality[]) => void;
	onFilterOutputModalitiesChange: (modalities: ModelOutputModality[]) => void;
	onFilterRouteGroupChange: (group: string) => void;
	onModelsChange: (selection: GroupedSelection) => void;
	onProvidersChange: (selection: GroupedSelection) => void;
	onClearAllFilters: () => void;
};

export function RouteFilterSidebar(props: Props) {
	const searchId = useId();
	const statusId = useId();
	const groupId = useId();
	const t = useTranslations('filter');
	const tw = useTranslations('routes.workspace');
	const tc = useTranslations('common');
	const tl = useTranslations('requestLogs');
	const staleLabel = (value: string) => tl('ui.notInCatalog', { value });
	const pickers = [
		{
			key: 'model', label: tc('model'), emptyLabel: tl('ui.allModels'), messages: 'modelFilter',
			groups: props.modelGroups, value: props.filterModels, onChange: props.onModelsChange,
		},
		{
			key: 'provider', label: tc('provider'), emptyLabel: tl('providerFilter.all'), messages: 'providerFilter',
			groups: props.providerGroups, value: props.filterProviders, onChange: props.onProvidersChange,
		},
	];
	const chips = pickers.flatMap(picker => {
		const catalog = groupedFilterCatalog(picker.groups);
		const labelOf = groupedFilterLabeler(picker.groups, staleLabel);
		const nodes = groupedSelectionNodes(picker.value, catalog);
		return (nodes.length > 1 ? nodes : []).map(node => ({
			key: `${picker.key}:${node.type}:${node.id}`,
			label: picker.label,
			display: labelOf(node),
			clear: () => picker.onChange(node.type === 'group'
				? toggleGroupedGroup(picker.value, node.id, false, catalog)
				: toggleGroupedItem(picker.value, node.id, false, catalog)),
		}));
	});
	const kindOptions = [
		{ value: 'all', label: t('all'), count: props.kindCounts.all },
		{ value: 'llm', label: t('kindLlm'), count: props.kindCounts.llm },
		{ value: 'image', label: t('kindImage'), count: props.kindCounts.image },
		{ value: 'asr', label: t('kindAsr'), count: props.kindCounts.asr },
		{ value: 'tts', label: t('kindTts'), count: props.kindCounts.tts },
		{ value: 'embedding', label: t('kindEmbedding'), count: props.kindCounts.embedding },
	];
	const hasActiveFilters = Boolean(
		props.searchQuery ||
		props.filterStatus ||
		props.filterKind !== 'all' ||
		props.filterInputModalities.length > 0 ||
		props.filterOutputModalities.length > 0 ||
		props.filterRouteGroup ||
		!isEmptyGroupedSelection(props.filterModels) ||
		!isEmptyGroupedSelection(props.filterProviders)
	);
	return (
		<section className="route-filters mb-5 space-y-4" aria-label={t('title')}>
			<div className="grid min-w-0 grid-cols-1 items-end gap-3 sm:grid-cols-2 xl:grid-cols-[minmax(14rem,1.8fr)_minmax(9rem,auto)_repeat(2,minmax(9rem,1fr))_minmax(8rem,0.8fr)]">
				<Field htmlFor={searchId} label={tw('searchLabel')} className="sm:col-span-2 xl:col-span-1">
					<SearchInput
						id={searchId}
						value={props.searchQuery}
						onChange={(event) => props.onSearchChange(event.target.value)}
						placeholder={tw('searchPlaceholder')}
						aria-label={tw('searchPlaceholder')}
						clear={{ label: tw('clearSearch'), onClear: () => props.onSearchChange('') }}
					/>
				</Field>
				<Field htmlFor={statusId} label={t('status')}>
					<NativeSelect
						id={statusId}
						aria-label={t('status')}
						value={props.filterStatus}
						onChange={(event) => props.onFilterStatusChange(event.target.value)}
					>
						<option value="">
							{tw('allStatuses')} ({props.statusCounts.all})
						</option>
						<option value="active">
							{tc('active')} ({props.statusCounts.active})
						</option>
						<option value="inactive">
							{tc('inactive')} ({props.statusCounts.inactive})
						</option>
					</NativeSelect>
				</Field>
				{pickers.map(picker => (
					<GroupedFilterPicker
						key={picker.key}
						label={picker.label}
						emptyLabel={picker.emptyLabel}
						clearLabel={tl(`${picker.messages}.clear`)}
						hint={tl(`${picker.messages}.hint`)}
						search={{ placeholder: tl(`${picker.messages}.search`), empty: tl(`${picker.messages}.empty`) }}
						groups={picker.groups}
						value={picker.value}
						onChange={picker.onChange}
						staleLabel={staleLabel}
					/>
				))}
				<Field htmlFor={groupId} label={t('routeGroup')}>
					<NativeSelect id={groupId} aria-label={t('routeGroup')} value={props.filterRouteGroup} onChange={event => props.onFilterRouteGroupChange(event.target.value)}>
						<option value="">{tw('allRouteGroups')}</option>
						{props.routeGroupFilterOptions.map(value => <option key={value} value={value}>{value} ({props.routeGroupCounts.get(value) ?? 0})</option>)}
					</NativeSelect>
				</Field>
			</div>
			{chips.length > 0 && (
				<div className="flex flex-wrap gap-2">
					{chips.map(chip => (
						<button
							key={chip.key}
							type="button"
							onClick={chip.clear}
							aria-label={tl('ui.removeFilter', { name: `${chip.label}: ${chip.display}` })}
							title={`${chip.label}: ${chip.display}`}
							className="ui-focus inline-flex max-w-full items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-2 py-1 text-xs text-gray-500"
						>
							<span className="max-w-64 truncate">{chip.label}: {chip.display}</span>
							<XMarkIcon className="h-3 w-3 shrink-0" aria-hidden />
						</button>
					))}
				</div>
			)}

			<div
				className="flex flex-wrap items-center gap-1 border-b border-gray-200 pb-3"
				role="group"
				aria-label={t('kind')}
			>
				{kindOptions.map((option) => (
					<button
						key={option.value}
						type="button"
						aria-pressed={props.filterKind === option.value}
						onClick={() => props.onFilterKindChange(option.value as RouteKindFilter)}
						className={`ui-focus inline-flex min-h-9 items-center gap-2 rounded-lg px-3 py-2 text-xs transition-colors ${
							props.filterKind === option.value
								? 'bg-gray-950 font-medium text-white'
								: 'text-gray-600 hover:bg-gray-100 hover:text-gray-950'
						}`}
					>
						{option.label}
						<span
							className={`font-mono tabular-nums ${
								props.filterKind === option.value ? 'text-white/70' : 'text-gray-400'
							}`}
						>
							{option.count}
						</span>
					</button>
				))}
				<span className="mx-1 hidden h-5 w-px bg-gray-200 sm:inline-block" aria-hidden />
				<ModalityFilterPicker
					direction="input"
					controlSize="compact"
					value={props.filterInputModalities}
					onChange={props.onFilterInputModalitiesChange}
					className="w-36"
				/>
				<ModalityFilterPicker
					direction="output"
					controlSize="compact"
					value={props.filterOutputModalities}
					onChange={props.onFilterOutputModalitiesChange}
					className="w-36"
				/>
				{hasActiveFilters && (
					<button
						type="button"
						onClick={props.onClearAllFilters}
						className="ui-focus ml-auto rounded-lg px-3 py-2 text-xs text-gray-500 hover:bg-gray-100 hover:text-gray-950"
					>
						{tc('clearAllFilters')}
					</button>
				)}
			</div>
		</section>
	);
}
