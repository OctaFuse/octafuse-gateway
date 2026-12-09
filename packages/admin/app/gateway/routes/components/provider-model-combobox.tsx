'use client';

import { ChevronDownIcon } from '@heroicons/react/24/outline';
import { useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import type { RouteProviderModelOption } from '../types';

const ROW_HEIGHT = 48;
const LIST_HEIGHT = 216;
const OVERSCAN = 4;

export function filterAndSortProviderModelOptions(
	options: readonly RouteProviderModelOption[],
	operation: string,
	search: string,
	selectedModelId?: string,
): RouteProviderModelOption[] {
	const query = search.trim().toLocaleLowerCase();
	const filtered = options.filter(
		(option) =>
			(!option.operations?.length || option.operations.includes(operation)) &&
			(!query || option.id.toLocaleLowerCase().includes(query) || option.label.toLocaleLowerCase().includes(query))
	);
	if (!selectedModelId) return filtered;
	return [...filtered].sort((left, right) => {
		const leftMatch = left.model_id === selectedModelId ? 0 : 1;
		const rightMatch = right.model_id === selectedModelId ? 0 : 1;
		return leftMatch - rightMatch;
	});
}

type Props = {
	id: string;
	value: string;
	onChange: (value: string) => void;
	options: readonly RouteProviderModelOption[];
	selectedModelId?: string;
	operation: string;
	className: string;
	placeholder: string;
	labels: {
		noMatches: string;
		search: string;
		recommended: string;
	};
};

export function ProviderModelCombobox({
	id,
	value,
	onChange,
	options,
	selectedModelId,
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

	const visible = useMemo(
		() => filterAndSortProviderModelOptions(options, operation, search, selectedModelId),
		[options, operation, search, selectedModelId]
	);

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
	};
	const select = (option: RouteProviderModelOption) => {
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
			if (visible.length) {
				moveTo(wasOpen ? Math.max(0, Math.min(visible.length - 1, highlighted + (event.key === 'ArrowDown' ? 1 : -1))) : event.key === 'ArrowDown' ? 0 : visible.length - 1);
			}
			return;
		}
		if (event.key === 'Enter' && open) {
			if (visible[highlighted]) {
				event.preventDefault();
				select(visible[highlighted]);
			} else if (event.currentTarget !== input.current) {
				event.preventDefault();
			}
		}
	};

	if (options.length === 0) {
		return <input id={id} type="text" required autoComplete="off" value={value} className={className} placeholder={placeholder}
			onChange={(event) => onChange(event.target.value)} />;
	}

	return <div className="relative" onBlur={(event) => {
		const root = event.currentTarget;
		window.setTimeout(() => { if (!root.contains(document.activeElement)) setOpen(false); }, 0);
	}}>
		<div className="relative">
			<input ref={input} id={id} role="combobox" aria-expanded={open} aria-controls={`${id}-options`} aria-activedescendant={open && highlighted >= start && highlighted < end ? `${id}-option-${highlighted}` : undefined} aria-autocomplete="list" autoComplete="off" type="text" required value={value} className={`${className} pr-9`} placeholder={placeholder}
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
				<ChevronDownIcon className={`h-4 w-4 transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden />
			</button>
		</div>
		{open && <div className="absolute z-30 mt-1 w-full rounded-lg border border-gray-200 bg-white p-1.5 shadow-lg dark:border-gray-700 dark:bg-gray-900">
			<input type="search" role="combobox" aria-label={labels.search} aria-expanded={open} aria-controls={`${id}-options`} aria-activedescendant={highlighted >= start && highlighted < end ? `${id}-option-${highlighted}` : undefined} aria-autocomplete="list" placeholder={labels.search} autoComplete="off" value={search}
				className="mb-1 w-full rounded-md border border-gray-200 bg-white px-3 py-1.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:border-gray-700 dark:bg-gray-900"
				onChange={(event) => { setSearch(event.target.value); setActive(0); resetScroll(); }}
				onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }}
				onKeyDown={handleKeyDown} />
			{visible.length ? <div id={`${id}-options`} role="listbox" ref={list} className="overflow-y-auto" style={{ height: viewportHeight }} onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}>
				<div className="relative" style={{ height: visible.length * ROW_HEIGHT }}>
					{visible.slice(start, end).map((option, offset) => {
						const index = start + offset;
						const isRecommended = Boolean(selectedModelId && option.model_id === selectedModelId);
						return <button id={`${id}-option-${index}`} type="button" role="option" aria-selected={highlighted === index} aria-posinset={index + 1} aria-setsize={visible.length} tabIndex={-1} key={`${option.id}:${index}`} onMouseDown={(event) => event.preventDefault()} onClick={() => select(option)}
							className={`absolute left-0 flex w-full flex-col justify-center rounded px-3 text-left text-sm focus-visible:ring-2 focus-visible:ring-blue-500 hover:bg-gray-100 dark:hover:bg-gray-800 ${highlighted === index ? 'bg-gray-100 dark:bg-gray-800' : ''}`}
							style={{ top: index * ROW_HEIGHT, height: ROW_HEIGHT }}>
							<div className="flex w-full items-center justify-between gap-2">
								<span className="min-w-0 truncate">{option.id}</span>
								{isRecommended && <span className="shrink-0 rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-medium text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">{labels.recommended}</span>}
							</div>
							{option.label !== option.id && <span className="block w-full truncate text-xs text-gray-500">{option.label}</span>}
						</button>;
					})}
				</div>
			</div> : <p id={`${id}-options`} role="listbox" className="px-2 py-2 text-xs text-gray-500">{labels.noMatches}</p>}
		</div>}
	</div>;
}
