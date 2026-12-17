'use client';

import { useLayoutEffect, useRef, type KeyboardEvent } from 'react';

export function dropdownPlacement(
	anchor: Pick<DOMRect, 'left' | 'top' | 'bottom'>,
	bounds: Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom'>,
	width: number,
	desiredHeight: number
) {
	const below = bounds.bottom - anchor.bottom - 12;
	const above = anchor.top - bounds.top - 12;
	const up = below < desiredHeight && above > below;
	const left = Math.max(bounds.left + 8, Math.min(anchor.left, bounds.right - width - 8));
	return { up, left: left - anchor.left, maxHeight: Math.max(0, up ? above : below) };
}

export function isComposing(event: KeyboardEvent) {
	return event.nativeEvent.isComposing || event.keyCode === 229;
}

/** The popup stays inside its trigger's relative wrapper, including inside a scrolling dialog. */
export function useDropdown(open: boolean, close: () => void, desiredHeight: number) {
	const panel = useRef<HTMLDivElement>(null);
	const closeRef = useRef(close);
	useLayoutEffect(() => {
		closeRef.current = close;
	});
	useLayoutEffect(() => {
		const popup = panel.current;
		const anchor = popup?.parentElement;
		if (!open || !popup || !anchor) return;
		const containers: HTMLElement[] = [];
		for (let node = anchor.parentElement; node; node = node.parentElement) {
			if (getComputedStyle(node).overflowY !== 'visible') containers.push(node);
		}
		const place = () => {
			const bounds = { top: 0, left: 0, bottom: window.innerHeight, right: document.documentElement.clientWidth };
			for (const container of containers) {
				const rect = container.getBoundingClientRect();
				bounds.top = Math.max(bounds.top, rect.top);
				bounds.bottom = Math.min(bounds.bottom, rect.bottom);
				bounds.left = Math.max(bounds.left, rect.left);
				bounds.right = Math.min(bounds.right, rect.right);
			}
			const { up, left, maxHeight } = dropdownPlacement(
				anchor.getBoundingClientRect(),
				bounds,
				popup.offsetWidth,
				desiredHeight
			);
			popup.style.left = `${left}px`;
			popup.style.maxHeight = `${maxHeight}px`;
			popup.style.top = up ? 'auto' : '100%';
			popup.style.bottom = up ? 'calc(100% + 6px)' : 'auto';
		};
		const outside = (event: Event) => {
			if (event.target instanceof Node && !anchor.contains(event.target)) closeRef.current();
		};
		place();
		window.addEventListener('resize', place);
		window.addEventListener('scroll', place, true);
		document.addEventListener('pointerdown', outside);
		document.addEventListener('focusin', outside);
		return () => {
			window.removeEventListener('resize', place);
			window.removeEventListener('scroll', place, true);
			document.removeEventListener('pointerdown', outside);
			document.removeEventListener('focusin', outside);
		};
	}, [open, desiredHeight]);
	return panel;
}
