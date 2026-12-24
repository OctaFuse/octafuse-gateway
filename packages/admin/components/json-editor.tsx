'use client';

import { Button, Textarea } from '@/components/ui/controls';
import { inspectJsonText, type JsonExpectation, type JsonInspection } from '@/lib/json-ui';
import { Bars3BottomLeftIcon } from '@heroicons/react/24/outline';
import {
	forwardRef,
	useId,
	useMemo,
	type ComponentPropsWithoutRef,
	type ReactNode,
} from 'react';
import { useTranslations } from 'next-intl';

export type JsonEditorState = {
	inspection: JsonInspection;
	errorMessage: string | null;
	canFormat: boolean;
	formattedValue: string | null;
};

export function useJsonEditor(
	value: string,
	expect: JsonExpectation = 'object',
	externalState?: JsonEditorState,
): JsonEditorState {
	const tJson = useTranslations('common.json');
	const inspection = useMemo(
		() => (externalState ? externalState.inspection : inspectJsonText(value, expect)),
		[externalState, value, expect],
	);
	if (externalState) return externalState;
	const errorMessage =
		inspection.status === 'not_object'
			? tJson('errorNotObject')
			: inspection.status === 'invalid'
				? inspection.detail
					? tJson('errorInvalid', { detail: inspection.detail })
					: tJson('errorInvalidFallback')
				: null;
	const canFormat = inspection.status === 'valid' && !inspection.alreadyFormatted;
	const formattedValue = inspection.status === 'valid' ? inspection.formatted : null;
	return { inspection, errorMessage, canFormat, formattedValue };
}

export function JsonFormatButton({
	canFormat,
	onFormat,
	disabled,
	className = '',
}: {
	canFormat: boolean;
	onFormat: () => void;
	disabled?: boolean;
	className?: string;
}) {
	const tJson = useTranslations('common.json');
	return (
		<Button
			tone="quiet"
			controlSize="dense"
			disabled={disabled || !canFormat}
			onClick={onFormat}
			className={className}
		>
			<Bars3BottomLeftIcon className="h-3.5 w-3.5" aria-hidden />
			{tJson('format')}
		</Button>
	);
}

export type JsonEditorProps = Omit<ComponentPropsWithoutRef<'textarea'>, 'value'> & {
	value: string;
	onValueChange?: (next: string) => void;
	/** Whether the JSON root must be a plain object (default) or any valid JSON value. */
	expect?: JsonExpectation;
	/** Render a compact header row with the Format JSON button (and optional label). */
	showFormatButton?: boolean;
	/** Optional label rendered on the left of the format toolbar. */
	label?: ReactNode;
	/** Optional helper element next to the label (e.g. an info popover or optional badge). */
	labelExtra?: ReactNode;
	/** Optional precomputed state from useJsonEditor to avoid duplicate parsing with an external toolbar. */
	editorState?: JsonEditorState;
	/** Suppress the inline syntax/shape error text when the caller displays its own error. */
	hideError?: boolean;
	containerClassName?: string;
	textareaClassName?: string;
};

export const JsonEditor = forwardRef<HTMLTextAreaElement, JsonEditorProps>(function JsonEditor(
	{
		id: providedId,
		value,
		onChange,
		onValueChange,
		expect = 'object',
		editorState,
		showFormatButton = false,
		label,
		labelExtra,
		hideError = false,
		disabled,
		className = '',
		containerClassName = '',
		textareaClassName = '',
		'aria-describedby': ariaDescribedBy,
		'aria-invalid': ariaInvalid,
		...rest
	},
	ref,
) {
	const generatedId = useId();
	const errorId = useId();
	const id = providedId ?? generatedId;
	const { errorMessage, canFormat, formattedValue } = useJsonEditor(value, expect, editorState);
	const showError = !hideError && Boolean(errorMessage);
	const describedBy = [ariaDescribedBy, showError ? errorId : null].filter(Boolean).join(' ') || undefined;
	const isInvalid = ariaInvalid ?? (errorMessage ? true : undefined);
	const hasFormatAction = showFormatButton && Boolean(onValueChange);

	const handleFormat = () => {
		if (!canFormat || formattedValue == null || disabled) return;
		onValueChange?.(formattedValue);
	};

	return (
		<div className={`flex min-w-0 flex-col gap-1.5 ${containerClassName}`}>
			{hasFormatAction || label || labelExtra ? (
				<div className="flex flex-wrap items-center justify-between gap-2">
					<div className="flex min-w-0 flex-wrap items-center gap-1.5">
						{label ? (
							<label htmlFor={id} className="text-xs font-medium text-gray-700">
								{label}
							</label>
						) : null}
						{labelExtra}
					</div>
					{hasFormatAction ? (
						<JsonFormatButton
							canFormat={canFormat}
							disabled={disabled}
							onFormat={handleFormat}
							className="h-7 px-2 text-xs"
						/>
					) : null}
				</div>
			) : null}
			<Textarea
				{...rest}
				ref={ref}
				id={id}
				value={value}
				disabled={disabled}
				spellCheck={false}
				aria-invalid={isInvalid}
				aria-describedby={describedBy}
				onChange={(event) => {
					onChange?.(event);
					onValueChange?.(event.target.value);
				}}
				className={`font-mono leading-6 placeholder:text-zinc-400 ${className} ${textareaClassName}`}
			/>
			{showError ? (
				<p id={errorId} role="alert" className="shrink-0 break-words text-xs leading-5 text-red-600">
					{errorMessage}
				</p>
			) : null}
		</div>
	);
});
