'use client';

import { Button } from '@/components/ui/controls';
import { highlightCode, type CodeToken } from '@/lib/code-highlight';
import type { ShjToken } from '@speed-highlight/core';
import { formatJsonForDisplay, shouldHighlightJson } from '@/lib/json-ui';
import { CheckIcon, ClipboardDocumentIcon } from '@heroicons/react/24/outline';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';

const TOKEN_CLASSES: Partial<Record<ShjToken, string>> = {
	var: 'text-blue-700',
	str: 'text-emerald-700',
	insert: 'text-emerald-700',
	num: 'text-amber-700',
	bool: 'text-violet-600',
	kwd: 'text-violet-700',
	section: 'text-violet-700',
	type: 'text-violet-700',
	class: 'text-violet-700',
	func: 'text-sky-700',
	cmnt: 'text-zinc-500',
	oper: 'text-zinc-600',
	esc: 'text-zinc-600',
	err: 'text-red-600',
	deleted: 'text-red-600',
};

export type JsonViewerTone = 'muted' | 'surface' | 'error';

export type JsonViewerProps = {
	value: unknown;
	label?: string;
	describedBy?: string;
	/** Pretty-print valid JSON strings to 2-space indentation. Defaults to true. */
	pretty?: boolean;
	emptyText?: string;
	tone?: JsonViewerTone;
	/** Show a header bar with a one-click copy button. */
	copyable?: boolean;
	/** Optional left-side label in the header bar. */
	headerLabel?: ReactNode;
	/** Wrap long lines (default true). */
	wrap?: boolean;
	/** Render only the <pre> without outer border or background. */
	bare?: boolean;
	className?: string;
	codeClassName?: string;
};

const TONE_SURFACE: Record<JsonViewerTone, string> = {
	muted: 'border-gray-200 bg-gray-50',
	surface: 'border-gray-200 bg-white',
	error: 'border-red-200 bg-red-50/40',
};

export function JsonViewer({
	value,
	label,
	describedBy,
	pretty = true,
	emptyText = '',
	tone = 'muted',
	copyable = false,
	headerLabel,
	wrap = true,
	bare = false,
	className = '',
	codeClassName = '',
}: JsonViewerProps) {
	const tCommon = useTranslations('common');
	const tJson = useTranslations('common.json');
	const preRef = useRef<HTMLPreElement>(null);
	const copyTimerRef = useRef<number | null>(null);
	const [copyFeedback, setCopyFeedback] = useState<{ text: string; state: 'copied' | 'failed' } | null>(null);

	const formatted = useMemo(
		() => formatJsonForDisplay(value, { emptyText, pretty }),
		[value, emptyText, pretty],
	);
	const copyState = copyFeedback?.text === formatted.text ? copyFeedback.state : 'idle';
	const canHighlight = formatted.isJson && tone !== 'error' && shouldHighlightJson(formatted.text);

	const [highlighted, setHighlighted] = useState<{ text: string; tokens: CodeToken[] } | null>(null);

	useEffect(() => {
		if (!canHighlight) return;
		let active = true;
		void highlightCode(formatted.text, 'json').then(
			(tokens) => {
				if (active) setHighlighted({ text: formatted.text, tokens });
			},
			() => {
				/* Keep raw text readable if highlighting fails. */
			},
		);
		return () => {
			active = false;
		};
	}, [canHighlight, formatted.text]);

	useEffect(() => {
		return () => {
			if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
		};
	}, []);

	const tokens = canHighlight && highlighted?.text === formatted.text ? highlighted.tokens : null;

	const handleCopy = async () => {
		if (!formatted.text) return;
		try {
			if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
			await navigator.clipboard.writeText(formatted.text);
			setCopyFeedback({ text: formatted.text, state: 'copied' });
			if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
			copyTimerRef.current = window.setTimeout(() => setCopyFeedback(null), 1500);
		} catch {
			const pre = preRef.current;
			if (pre && typeof window !== 'undefined') {
				const selection = window.getSelection();
				const range = document.createRange();
				range.selectNodeContents(pre);
				selection?.removeAllRanges();
				selection?.addRange(range);
			}
			setCopyFeedback({ text: formatted.text, state: 'failed' });
		}
	};

	const wrapClass = wrap ? 'whitespace-pre-wrap break-words' : 'whitespace-pre';
	const textToneClass = tone === 'error' ? 'text-red-700' : 'text-zinc-600';

	const preElement = (
		<pre
			ref={preRef}
			tabIndex={0}
			role={label ? 'region' : undefined}
			aria-label={label}
			aria-describedby={describedBy}
			className={`m-0 min-w-0 font-mono [tab-size:2] ui-focus ui-focus-inset overflow-auto text-xs leading-6 ${wrapClass} ${textToneClass} ${bare ? '' : 'p-3'} ${codeClassName}`}
		>
			<code className={formatted.isJson ? 'language-json' : undefined}>
				{tokens
					? tokens.map((token, index) => {
							const tokenClass = token.kind ? TOKEN_CLASSES[token.kind] : undefined;
							return tokenClass ? (
								<span key={index} className={tokenClass}>
									{token.text}
								</span>
							) : (
								token.text
							);
						})
					: formatted.text}
			</code>
		</pre>
	);

	if (bare) {
		return preElement;
	}

	const showHeader = Boolean(headerLabel) || copyable;
	return (
		<div className={`min-w-0 overflow-hidden rounded-lg border ${TONE_SURFACE[tone]} ${className}`}>
			{showHeader ? (
				<div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-200/80 bg-white/70 px-3 py-1.5">
					<div className="min-w-0 text-xs font-medium text-gray-500">
						{headerLabel ?? <span className="font-mono text-[11px]">JSON</span>}
					</div>
					{copyable ? (
						<Button
							tone="quiet"
							controlSize="dense"
							className="h-7 px-2 text-xs"
							disabled={!formatted.text || tone === 'error'}
							onClick={() => void handleCopy()}
						>
							{copyState === 'copied' ? (
								<CheckIcon className="h-3.5 w-3.5 text-emerald-600" aria-hidden />
							) : (
								<ClipboardDocumentIcon className="h-3.5 w-3.5" aria-hidden />
							)}
							{copyState === 'copied' ? tCommon('copied') : tCommon('copy')}
						</Button>
					) : null}
				</div>
			) : null}
			{copyState === 'failed' ? (
				<p role="status" className="border-b border-amber-200/70 bg-amber-50/70 px-3 py-1.5 text-xs text-amber-800">
					{tJson('copyFailed')}
				</p>
			) : null}
			{preElement}
		</div>
	);
}
