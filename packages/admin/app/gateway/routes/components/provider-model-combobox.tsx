'use client';

import { Input, SearchInput } from '@/components/ui/controls';
import { isComposing, useDropdown } from '@/components/ui/use-dropdown';
import { CheckIcon, ChevronDownIcon } from '@heroicons/react/24/outline';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import type { RouteProviderModelOption } from '../types';

const ROW_HEIGHT = 48;
const LIST_HEIGHT = 216;
const OVERSCAN = 4;

export function filterAndSortProviderModelOptions(
	options: readonly RouteProviderModelOption[],
	operation: string,
	search: string,
	selectedModelId?: string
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

	const query = open ? search : '';
	const visible = useMemo(
		() => filterAndSortProviderModelOptions(options, operation, query, selectedModelId),
		[options, operation, query, selectedModelId]
	);

	const highlighted = visible.length ? Math.min(active, visible.length - 1) : -1;
	const viewportHeight = Math.min(LIST_HEIGHT, visible.length * ROW_HEIGHT);
	const panel = useDropdown(open && options.length > 0, () => setOpen(false), LIST_HEIGHT + 60);
	const effectiveScrollTop = Math.min(scrollTop, Math.max(0, visible.length * ROW_HEIGHT - viewportHeight));
	const start = Math.max(0, Math.floor(effectiveScrollTop / ROW_HEIGHT) - OVERSCAN);
	const end = Math.min(visible.length, start + Math.ceil(LIST_HEIGHT / ROW_HEIGHT) + OVERSCAN * 2);

	const resetScroll = () => {
		if (list.current) list.current.scrollTop = 0;
		setScrollTop(0);
	};
	// ArrowUp can open the list at its last row before the viewport exists.
	useLayoutEffect(() => {
		const viewport = list.current;
		if (!open || !viewport || highlighted < 0) return;
		const top = highlighted * ROW_HEIGHT;
		if (top < viewport.scrollTop) viewport.scrollTop = top;
		else if (top + ROW_HEIGHT > viewport.scrollTop + viewport.clientHeight)
			viewport.scrollTop = top + ROW_HEIGHT - viewport.clientHeight;
		setScrollTop(viewport.scrollTop);
	}, [open, highlighted]);
	const focusWithoutOpen = () => {
		suppressFocus.current = true;
		input.current?.focus();
		suppressFocus.current = false;
	};
	const closeAndFocus = () => {
		setOpen(false);
		focusWithoutOpen();
	};
	const openPopover = (index = 0) => {
		if (!open) {
			setSearch('');
			setActive(index);
			resetScroll();
			setOpen(true);
		}
	};
	const select = (option: RouteProviderModelOption) => {
		onChange(option.id);
		setSearch('');
		closeAndFocus();
	};
	const handleEscape = (event: KeyboardEvent<HTMLDivElement>) => {
		if (event.key !== 'Escape') return;
		if (composing.current || isComposing(event)) {
			event.stopPropagation();
			return;
		}
		if (open) {
			event.preventDefault();
			event.stopPropagation();
			closeAndFocus();
		}
	};
	const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
		if (composing.current || isComposing(event)) return;
		if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
			event.preventDefault();
			const down = event.key === 'ArrowDown';
			if (!open) {
				openPopover(down ? 0 : Math.max(0, visible.length - 1));
			} else if (visible.length) {
				setActive(Math.max(0, Math.min(visible.length - 1, highlighted + (down ? 1 : -1))));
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
		return (
			<Input
				id={id}
				type="text"
				required
				autoComplete="off"
				value={value}
				placeholder={placeholder}
				onChange={(event) => onChange(event.target.value)}
			/>
		);
	}

	return (
		<div className="relative" onKeyDown={handleEscape}>
			<div className="relative">
				<Input
					ref={input}
					id={id}
					role="combobox"
					aria-expanded={open}
					aria-controls={open ? `${id}-options` : undefined}
					aria-activedescendant={
						open && highlighted >= start && highlighted < end ? `${id}-option-${highlighted}` : undefined
					}
					aria-autocomplete="list"
					autoComplete="off"
					type="text"
					required
					value={value}
					className="pr-9"
					placeholder={placeholder}
					onFocus={() => {
						if (suppressFocus.current) return;
						openPopover();
					}}
					onClick={() => openPopover()}
					onCompositionStart={() => {
						composing.current = true;
					}}
					onCompositionEnd={() => {
						composing.current = false;
					}}
					onChange={(event) => {
						onChange(event.target.value);
						openPopover();
					}}
					onKeyDown={handleKeyDown}
				/>
				<button
					type="button"
					tabIndex={-1}
					aria-label={labels.search}
					aria-expanded={open}
					onMouseDown={(event) => event.preventDefault()}
					onClick={() => {
						if (open) {
							closeAndFocus();
						} else {
							openPopover();
							focusWithoutOpen();
						}
					}}
					className="absolute inset-y-0 right-0 flex w-10 items-center justify-center text-gray-500 hover:text-gray-800"
				>
					<ChevronDownIcon className={`h-4 w-4 transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden />
				</button>
			</div>
			{open && (
				<div ref={panel} className="ui-dropdown w-full gap-2 overflow-y-auto p-2">
					<SearchInput
						controlSize="compact"
						role="combobox"
						aria-label={labels.search}
						aria-expanded={open}
						aria-controls={`${id}-options`}
						aria-activedescendant={
							highlighted >= start && highlighted < end ? `${id}-option-${highlighted}` : undefined
						}
						aria-autocomplete="list"
						placeholder={labels.search}
						autoComplete="off"
						value={search}
						onChange={(event) => {
							setSearch(event.target.value);
							setActive(0);
							resetScroll();
						}}
						onCompositionStart={() => {
							composing.current = true;
						}}
						onCompositionEnd={() => {
							composing.current = false;
						}}
						onKeyDown={handleKeyDown}
					/>
					{visible.length ? (
						<div
							id={`${id}-options`}
							role="listbox"
							ref={list}
							className="min-h-12 overflow-y-auto overscroll-contain"
							style={{ height: viewportHeight }}
							onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
						>
							<div className="relative" style={{ height: visible.length * ROW_HEIGHT }}>
								{visible.slice(start, end).map((option, offset) => {
									const index = start + offset;
									const isRecommended = Boolean(selectedModelId && option.model_id === selectedModelId);
									return (
										<button
											id={`${id}-option-${index}`}
											type="button"
											role="option"
											aria-selected={option.id === value}
											aria-posinset={index + 1}
											aria-setsize={visible.length}
											tabIndex={-1}
											key={`${option.id}:${index}`}
											onMouseDown={(event) => event.preventDefault()}
											onClick={() => select(option)}
											className={`absolute left-0 flex w-full flex-col justify-center rounded px-3 text-left text-sm hover:bg-gray-100 ${
												highlighted === index ? 'bg-gray-100' : ''
											}`}
											style={{ top: index * ROW_HEIGHT, height: ROW_HEIGHT }}
										>
											<div className="flex w-full items-center justify-between gap-2">
												<span className="min-w-0 flex-1 truncate" title={option.id}>
													{option.id}
												</span>
												{option.id === value && <CheckIcon aria-hidden className="h-4 w-4 shrink-0 text-blue-700" />}
												{isRecommended && (
													<span className="shrink-0 rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-medium text-blue-700">
														{labels.recommended}
													</span>
												)}
											</div>
											{option.label !== option.id && (
												<span className="block w-full truncate text-xs text-gray-600">{option.label}</span>
											)}
										</button>
									);
								})}
							</div>
						</div>
					) : (
						<p id={`${id}-options`} role="listbox" className="px-2 py-2 text-xs text-gray-500">
							{labels.noMatches}
						</p>
					)}
				</div>
			)}
		</div>
	);
}
