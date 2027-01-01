'use client';

/**
 * 输入 / 输出模态多选筛选下拉器。
 * 同一维度多选采用 AND 语义（模型需同时支持所有已选模态），什么都不勾表示不限。
 */
import { ChevronDownIcon } from '@heroicons/react/24/outline';
import {
	MODEL_INPUT_MODALITIES,
	MODEL_OUTPUT_MODALITIES,
	type ModelInputModality,
	type ModelOutputModality,
} from '@octafuse/core/db/model-modalities';
import { useTranslations } from 'next-intl';
import { useId, useRef, useState } from 'react';
import { Checkbox, SelectTrigger } from './ui/controls';
import { isComposing, useDropdown } from './ui/use-dropdown';

type ModalityOption = ModelInputModality | ModelOutputModality;

export type ModalityFilterPickerProps = (
	| {
			direction: 'input';
			value: readonly ModelInputModality[];
			onChange: (next: ModelInputModality[]) => void;
	  }
	| {
			direction: 'output';
			value: readonly ModelOutputModality[];
			onChange: (next: ModelOutputModality[]) => void;
	  }
) & {
	/** 是否在触发器上方显示 `.ui-label` 标签（对齐 Field / GroupedFilterPicker）。 */
	showLabel?: boolean;
	controlSize?: 'dense' | 'compact' | 'standard';
	disabled?: boolean;
	className?: string;
};

export function ModalityFilterPicker(props: ModalityFilterPickerProps) {
	const {
		direction,
		showLabel = false,
		controlSize = 'standard',
		disabled = false,
		className = '',
	} = props;
	const tf = useTranslations('filter');
	const tm = useTranslations('modalities');
	const [open, setOpen] = useState(false);
	const trigger = useRef<HTMLButtonElement>(null);
	const labelId = useId();
	const valueId = useId();
	const panelId = useId();
	const shown = open && !disabled;

	const panel = useDropdown(shown, () => setOpen(false), 280);

	const label = direction === 'input' ? tf('inputModality') : tf('outputModality');
	const shortLabel = direction === 'input' ? tf('inputModalityShort') : tf('outputModalityShort');
	const options: readonly ModalityOption[] =
		direction === 'input' ? MODEL_INPUT_MODALITIES : MODEL_OUTPUT_MODALITIES;
	const selectedSet = new Set<string>(props.value);
	const selectedLabels = options
		.filter((modality) => selectedSet.has(modality))
		.map((modality) => tm(modality));

	const toggleOption = (modality: ModalityOption) => {
		const nextSet = new Set<string>(props.value);
		if (nextSet.has(modality)) nextSet.delete(modality);
		else nextSet.add(modality);
		if (props.direction === 'input') {
			props.onChange(MODEL_INPUT_MODALITIES.filter((item) => nextSet.has(item)));
		} else {
			props.onChange(MODEL_OUTPUT_MODALITIES.filter((item) => nextSet.has(item)));
		}
	};

	const clearSelection = () => {
		if (props.direction === 'input') {
			props.onChange([]);
		} else {
			props.onChange([]);
		}
	};

	const triggerDisplay =
		selectedLabels.length === 0
			? showLabel
				? tf('all')
				: label
			: showLabel
				? selectedLabels[0]
				: `${shortLabel}: ${selectedLabels[0]}`;

	const triggerTitle =
		selectedLabels.length > 0 ? `${label}: ${selectedLabels.join(' · ')}` : label;

	return (
		<div className={`min-w-0 ${className}`}>
			{showLabel ? (
				<span id={labelId} className="ui-label">
					{label}
				</span>
			) : null}
			<div
				className="relative"
				onKeyDown={(event) => {
					if (!shown || event.key !== 'Escape' || isComposing(event)) return;
					event.preventDefault();
					event.stopPropagation();
					setOpen(false);
					trigger.current?.focus();
				}}
			>
				<SelectTrigger
					ref={trigger}
					controlSize={controlSize}
					aria-label={showLabel ? undefined : label}
					aria-labelledby={showLabel ? `${labelId} ${valueId}` : undefined}
					aria-expanded={shown}
					aria-controls={shown ? panelId : undefined}
					disabled={disabled}
					title={triggerTitle}
					onClick={() => setOpen((prev) => !prev)}
					className={
						!showLabel && selectedLabels.length > 0
							? 'border-gray-400 text-gray-900'
							: !showLabel
								? 'text-gray-600'
								: ''
					}
				>
					<span id={valueId} className="min-w-0 flex-1 truncate">
						{triggerDisplay}
					</span>
					{selectedLabels.length > 1 ? (
						<span className="shrink-0 rounded bg-gray-100 px-1.5 py-0.5 text-xs tabular-nums text-gray-600">
							+{selectedLabels.length - 1}
						</span>
					) : null}
					<ChevronDownIcon
						className={`h-4 w-4 shrink-0 text-gray-400 transition-transform ${shown ? 'rotate-180' : ''}`}
						aria-hidden
					/>
				</SelectTrigger>
				{shown ? (
					<div
						ref={panel}
						id={panelId}
						role="group"
						aria-label={showLabel ? undefined : label}
						aria-labelledby={showLabel ? labelId : undefined}
						className="ui-dropdown min-w-[13.5rem] max-w-[calc(100vw-2rem)] overflow-y-auto"
					>
						<div className="py-1">
							{options.map((modality) => {
								const checked = selectedSet.has(modality);
								return (
									<label
										key={modality}
										className="flex cursor-pointer items-center gap-2 px-3 py-1.5 text-sm hover:bg-gray-50"
									>
										<Checkbox
											checked={checked}
											onChange={() => toggleOption(modality)}
										/>
										<span className="min-w-0 flex-1 truncate text-gray-800">
											{tm(modality)}
										</span>
										<span className="font-mono text-xs text-gray-400">
											{modality}
										</span>
									</label>
								);
							})}
						</div>
						<div className="flex shrink-0 items-center justify-between gap-3 border-t border-gray-100 px-3 py-2 text-xs text-gray-500">
							<span className="min-w-0">{tf('modalityFilterHint')}</span>
							<button
								type="button"
								disabled={selectedLabels.length === 0}
								onClick={() => {
									clearSelection();
									trigger.current?.focus();
								}}
								className="ui-focus shrink-0 text-gray-700 hover:text-gray-950 disabled:cursor-default disabled:text-gray-300"
							>
								{tf('clear')}
							</button>
						</div>
					</div>
				) : null}
			</div>
		</div>
	);
}
