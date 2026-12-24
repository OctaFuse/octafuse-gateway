'use client';

import { Input } from '@/components/ui/controls';
import type { InputHTMLAttributes, ReactNode } from 'react';
import { getGatewayCurrencySymbol } from '@/lib/format-gateway-currency';

/** Keep the caller's precision and pricing semantics; this component only styles the value. */
export function MultiplierBadge({
	children,
	title,
	compact = false,
}: {
	children: ReactNode;
	title?: string;
	compact?: boolean;
}) {
	return (
		<span
			title={title}
			className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-md bg-blue-50 px-1.5 font-mono font-medium tabular-nums text-blue-700 ${
				compact ? 'text-[10px] leading-4' : 'text-xs leading-5'
			}`}
		>
			{children}
		</span>
	);
}

/** Currency and multipliers have distinct prefixes, without changing input validation or values. */
export function FinancialInput({
	kind = 'amount',
	currency,
	compact = false,
	className = '',
	...props
}: InputHTMLAttributes<HTMLInputElement> & {
	kind?: 'amount' | 'factor';
	currency?: string;
	compact?: boolean;
}) {
	const factor = kind === 'factor';
	const muted = props.disabled || props.readOnly;
	return (
		<div className="relative min-w-0">
			<span
				aria-hidden
				className={`pointer-events-none absolute left-1 top-1/2 -translate-y-1/2 flex items-center justify-center rounded-md font-mono font-medium ${
					compact ? 'h-6 w-6 text-sm' : 'h-8 w-8 text-base'
				} ${factor && !muted ? 'bg-blue-50 text-blue-700' : 'bg-gray-100 text-gray-600'}`}
			>
				{factor ? '×' : currency ? getGatewayCurrencySymbol(currency) : ''}
			</span>
			<Input
				controlSize={compact ? 'compact' : 'standard'}
				type="text"
				inputMode="decimal"
				{...props}
				className={`font-mono font-medium tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none ${compact ? 'pl-9' : 'pl-12'} ${factor ? 'text-blue-700' : ''} ${className}`}
			/>
		</div>
	);
}
