'use client';

import { ArrowPathIcon, ChevronDownIcon } from '@heroicons/react/24/outline';
import { useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import type { ModelOption } from '@/lib/provider-model-discovery';

const ROW_HEIGHT = 64;
const LIST_HEIGHT = 320;
const OVERSCAN = 4;

export type ProviderModelPanelMode = 'hidden' | 'loading' | 'no_key' | 'endpoint_not_allowed' | 'failed' | 'empty' | 'list';

export function resolveProviderModelPanelMode(input: {
	discoverySupported: boolean;
	checked: boolean;
	available: boolean;
	reason: string;
	loading: boolean;
	failed: boolean;
	hasRefreshed: boolean;
	optionCount: number;
}): ProviderModelPanelMode {
	if (!input.discoverySupported || (input.checked && !input.available)) return 'hidden';
	if (input.loading) return 'loading';
	if (input.checked && input.reason === 'no_key') return 'no_key';
	if (input.checked && input.reason === 'endpoint_not_allowed') return 'endpoint_not_allowed';
	if (input.failed) return 'failed';
	if (input.optionCount > 0) return 'list';
	if (input.hasRefreshed) return 'empty';
	return 'loading';
}

type Props = {
	id: string;
	value: string;
	onChange: (value: string) => void;
	onOpen?: () => void;
	onRefresh?: () => void;
	options: ModelOption[];
	discoverySupported?: boolean;
	checked?: boolean;
	available?: boolean;
	reason?: string;
	loading?: boolean;
	failed?: boolean;
	hasRefreshed?: boolean;
	truncated?: boolean;
	retryDisabled?: boolean;
	notice?: string;
	operation: string;
	className: string;
	placeholder: string;
	labels: {
		noMatches: string;
		loading: string;
		search: string;
		refresh: string;
		retry: string;
		failed: string;
		empty: string;
		noKey: string;
		endpointNotAllowed: string;
		truncated: string;
	};
};

export function ProviderModelCombobox({
	id,
	value,
	onChange,
	onOpen,
	onRefresh,
	options,
	discoverySupported = true,
	checked = false,
	available = false,
	reason = 'unsupported',
	loading = false,
	failed = false,
	hasRefreshed = false,
	truncated = false,
	retryDisabled = false,
	notice,
	operation,
	className,
	placeholder,
	labels,
}: Props) {
	const [open, setOpen] = useState(false);
	const [active, setActive] = useState(0);
	const [search, setSearch] = useState('');
	const [scrollTop, setScrollTop] = useState(0);
	const composing = useRef(false);
	const suppressFocus = useRef(false);
	const input = useRef<HTMLInputElement>(null);
	const list = useRef<HTMLDivElement>(null);

	const panelMode = resolveProviderModelPanelMode({
		discoverySupported,
		checked,
		available,
		reason,
		loading,
		failed,
		hasRefreshed,
		optionCount: options.length,
	});
	const canDiscover = panelMode !== 'hidden';

	const visible = useMemo(() => {
		const query = search.trim().toLocaleLowerCase();
		return options.filter((option) => (!option.operations?.length || option.operations.includes(operation)) && (!query || option.id.toLocaleLowerCase().includes(query) || option.label.toLocaleLowerCase().includes(query)));
	}, [options, operation, search]);

	const highlighted = visible.length ? Math.min(active, visible.length - 1) : -1;
	const viewportHeight = Math.min(LIST_HEIGHT, visible.length * ROW_HEIGHT);
	const effectiveScrollTop = Math.min(scrollTop, Math.max(0, visible.length * ROW_HEIGHT - viewportHeight));
	const start = Math.max(0, Math.floor(effectiveScrollTop / ROW_HEIGHT) - OVERSCAN);
	const end = Math.min(visible.length, start + Math.ceil(LIST_HEIGHT / ROW_HEIGHT) + OVERSCAN * 2);

	const resetScroll = () => {
		if (list.current) list.current.scrollTop = 0;
		setScrollTop(0);
	};
	const moveTo = (index: number) => {
		setActive(index);
		const viewport = list.current;
		if (!viewport) return;
		const top = index * ROW_HEIGHT;
		if (top < viewport.scrollTop) viewport.scrollTop = top;
		else if (top + ROW_HEIGHT > viewport.scrollTop + viewport.clientHeight) viewport.scrollTop = top + ROW_HEIGHT - viewport.clientHeight;
		setScrollTop(viewport.scrollTop);
	};
	const focusWithoutOpen = () => {
		suppressFocus.current = true;
		input.current?.focus();
		suppressFocus.current = false;
	};
	const closeAndFocus = () => {
		setOpen(false);
		focusWithoutOpen();
	};
	const openPopover = () => {
		if (!open) {
			setSearch('');
			setActive(0);
			resetScroll();
			setOpen(true);
		}
		onOpen?.();
	};
	const select = (option: ModelOption) => {
		onChange(option.id);
		setSearch('');
		closeAndFocus();
	};
	const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
		if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
		if (event.key === 'Escape') {
			if (open) {
				event.preventDefault();
				closeAndFocus();
			}
			return;
		}
		if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
			event.preventDefault();
			const wasOpen = open;
			openPopover();
			if (panelMode === 'list' && visible.length) {
				moveTo(wasOpen ? Math.max(0, Math.min(visible.length - 1, highlighted + (event.key === 'ArrowDown' ? 1 : -1))) : event.key === 'ArrowDown' ? 0 : visible.length - 1);
			}
			return;
		}
		if (event.key === 'Enter' && open && panelMode === 'list') {
			if (visible[highlighted]) {
				event.preventDefault();
				select(visible[highlighted]);
			} else if (event.currentTarget !== input.current) {
				event.preventDefault();
			}
		}
	};

	if (!canDiscover) {
		return <input id={id} type="text" required autoComplete="off" value={value} className={className} placeholder={placeholder}
			onChange={(event) => onChange(event.target.value)} />;
	}

	return <div className="relative" onBlur={(event) => {
		const root = event.currentTarget;
		window.setTimeout(() => { if (!root.contains(document.activeElement)) setOpen(false); }, 0);
	}}>
		<div className="relative">
			<input ref={input} id={id} role="combobox" aria-expanded={open} aria-controls={`${id}-options`} aria-activedescendant={open && panelMode === 'list' && highlighted >= start && highlighted < end ? `${id}-option-${highlighted}` : undefined} aria-autocomplete="list" autoComplete="off" type="text" required value={value} className={`${className} pr-9`} placeholder={placeholder}
				onFocus={() => { if (suppressFocus.current) return; openPopover(); }}
				onClick={() => openPopover()}
				onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }}
				onChange={(event) => { onChange(event.target.value); openPopover(); }}
				onKeyDown={handleKeyDown} />
			<button type="button" tabIndex={-1} aria-label={labels.search} aria-expanded={open}
				onMouseDown={(event) => event.preventDefault()}
				onClick={() => {
					if (open) {
						closeAndFocus();
					} else {
						openPopover();
						focusWithoutOpen();
					}
				}}
				className="absolute inset-y-0 right-0 flex items-center pr-2.5 text-gray-400 hover:text-gray-600 dark:hover:text-gray-300">
				{loading
					? <ArrowPathIcon className="h-4 w-4 animate-spin" aria-hidden />
					: <ChevronDownIcon className={`h-4 w-4 transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden />}
			</button>
		</div>
		{open && <div className="absolute z-30 mt-1 w-full rounded-lg border border-gray-200 bg-white p-1.5 shadow-lg dark:border-gray-700 dark:bg-gray-900">
			{panelMode === 'loading' && <div id={`${id}-options`} role="status" className="flex items-center gap-2 px-2 py-2 text-xs text-gray-500">
				<ArrowPathIcon className="h-3.5 w-3.5 shrink-0 animate-spin" aria-hidden />
				<span>{labels.loading}</span>
			</div>}
			{panelMode === 'no_key' && <p id={`${id}-options`} className="px-2 py-2 text-xs text-gray-500">{labels.noKey}</p>}
			{panelMode === 'endpoint_not_allowed' && <p id={`${id}-options`} className="px-2 py-2 text-xs text-gray-500">{labels.endpointNotAllowed}</p>}
			{panelMode === 'failed' && <div id={`${id}-options`} className="flex items-center justify-between gap-3 px-2 py-1.5 text-xs text-gray-500">
				<span>{labels.failed}</span>
				{onRefresh && <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={onRefresh} disabled={retryDisabled}
					className="inline-flex shrink-0 items-center gap-1 rounded border border-gray-300 px-2 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50 focus-visible:ring-2 focus-visible:ring-blue-500 disabled:opacity-50 dark:border-gray-700 dark:text-gray-200 dark:hover:bg-gray-800">
					<ArrowPathIcon className="h-3 w-3" aria-hidden />
					{labels.retry}
				</button>}
			</div>}
			{panelMode === 'empty' && <div id={`${id}-options`} className="flex items-center justify-between gap-3 px-2 py-1.5 text-xs text-gray-500">
				<span>{labels.empty}</span>
				{onRefresh && <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={onRefresh} disabled={retryDisabled}
					className="inline-flex shrink-0 items-center gap-1 rounded border border-gray-300 px-2 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50 focus-visible:ring-2 focus-visible:ring-blue-500 disabled:opacity-50 dark:border-gray-700 dark:text-gray-200 dark:hover:bg-gray-800">
					<ArrowPathIcon className="h-3 w-3" aria-hidden />
					{labels.refresh}
				</button>}
			</div>}
			{panelMode === 'list' && <>
				<div className="mb-1 flex items-center gap-1.5">
					<input type="search" role="combobox" aria-label={labels.search} aria-expanded={open} aria-controls={`${id}-options`} aria-activedescendant={highlighted >= start && highlighted < end ? `${id}-option-${highlighted}` : undefined} aria-autocomplete="list" placeholder={labels.search} autoComplete="off" value={search}
						className="min-w-0 flex-1 rounded-md border border-gray-200 bg-white px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:border-gray-700 dark:bg-gray-900"
						onChange={(event) => { setSearch(event.target.value); setActive(0); resetScroll(); }}
						onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }}
						onKeyDown={handleKeyDown} />
					{onRefresh && <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={onRefresh} disabled={retryDisabled} title={labels.refresh} aria-label={labels.refresh}
						className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-gray-200 text-gray-500 hover:bg-gray-50 hover:text-gray-700 focus-visible:ring-2 focus-visible:ring-blue-500 disabled:opacity-50 dark:border-gray-700 dark:text-gray-400 dark:hover:bg-gray-800 dark:hover:text-gray-200">
						<ArrowPathIcon className="h-4 w-4" aria-hidden />
					</button>}
				</div>
				{visible.length ? <div id={`${id}-options`} role="listbox" ref={list} className="overflow-y-auto" style={{ height: viewportHeight }} onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}>
					<div className="relative" style={{ height: visible.length * ROW_HEIGHT }}>
						{visible.slice(start, end).map((option, offset) => {
							const index = start + offset;
							return <button id={`${id}-option-${index}`} type="button" role="option" aria-selected={highlighted === index} aria-posinset={index + 1} aria-setsize={visible.length} tabIndex={-1} key={`${option.id}:${index}`} onMouseDown={(event) => event.preventDefault()} onClick={() => select(option)}
								className={`absolute left-0 flex w-full flex-col justify-center rounded px-3 text-left text-sm focus-visible:ring-2 focus-visible:ring-blue-500 hover:bg-gray-100 dark:hover:bg-gray-800 ${highlighted === index ? 'bg-gray-100 dark:bg-gray-800' : ''}`}
								style={{ top: index * ROW_HEIGHT, height: ROW_HEIGHT }}>
								<span className="block w-full truncate">{option.id}</span>{option.label !== option.id && <span className="block w-full truncate text-xs text-gray-500">{option.label}</span>}
							</button>;
						})}
					</div>
				</div> : <p id={`${id}-options`} role="listbox" className="px-2 py-2 text-xs text-gray-500">{labels.noMatches}</p>}
				{(truncated || notice) && <div className="mt-1 space-y-1 border-t border-gray-100 px-2 pt-1.5 text-xs dark:border-gray-800">
					{truncated && <p className="text-gray-500">{labels.truncated}</p>}
					{notice && <p className="text-amber-700 dark:text-amber-400">{notice}</p>}
				</div>}
			</>}
		</div>}
	</div>;
}
