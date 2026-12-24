'use client';

import { useId } from 'react';
import { CheckIcon } from '@heroicons/react/24/outline';
import { useTranslations } from 'next-intl';
import type { RouteStrategyName } from '@octafuse/core';
import { getRouteStrategyMeta, ROUTE_STRATEGY_META_LIST } from './route-strategy-meta';
import { RouteStrategyDiagram } from './route-strategy-diagram';
import type { TierPreview } from './route-strategy-preview';

type Props = {
	tier?: TierPreview;
	value: string;
	savedValue: string;
	/** A change in inheritance can be pending even when the strategy id stays the same. */
	pendingLabel?: string;
	onChange: (value: RouteStrategyName) => void;
	disabled?: boolean;
};

export function RouteStrategyPicker({ tier, value, savedValue, pendingLabel, onChange, disabled }: Props) {
	const t = useTranslations('routes.strategy');
	const groupId = useId();
	const activeMeta = getRouteStrategyMeta(value) ?? ROUTE_STRATEGY_META_LIST[0];
	const summary = (id: RouteStrategyName) => tier && (id === 'weighted_round_robin' || id === 'weighted_random')
		? t(`effect.${id}`)
		: t(`description.${id}.summary`);

	const cards = (
		<div
			role="radiogroup"
			aria-labelledby={`${groupId}-label`}
			className="grid grid-cols-2 gap-2.5"
		>
			<span id={`${groupId}-label`} className="sr-only">
				{t('guideTitle')}
			</span>
			{ROUTE_STRATEGY_META_LIST.map((meta) => {
				const selected = value === meta.id;
				const isEffective = savedValue === meta.id;
				return (
					<button
						key={meta.id}
						type="button"
						role="radio"
						aria-checked={selected}
						disabled={disabled}
						onClick={() => onChange(meta.id)}
						className={`flex h-full min-w-0 flex-col items-stretch justify-center gap-2 rounded-xl border p-2.5 text-left transition ui-focus disabled:cursor-not-allowed disabled:opacity-50 sm:justify-start sm:px-3.5 sm:py-5 ${
							selected
								? 'border-gray-900 bg-gray-900/[0.025] ring-1 ring-inset ring-gray-900'
								: 'border-gray-200 bg-white hover:border-gray-300 hover:bg-gray-50/70'
						}`}
					>
						<div>
							<div className="flex items-start justify-between gap-2">
								<div className="flex min-w-0 flex-wrap items-center gap-1.5 [overflow-wrap:anywhere]">
									<span className="text-sm font-medium leading-5 text-gray-900">
										{t(`display.${meta.id}`)}
									</span>
									{isEffective ? (
										<span className="inline-flex shrink-0 items-center rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium leading-4 text-emerald-700 ring-1 ring-inset ring-emerald-200/80">
											{t('effective')}
										</span>
									) : null}
								</div>
								<span
									aria-hidden
									className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border transition-colors ${
										selected
											? 'border-gray-900 bg-gray-900 text-white'
											: 'border-gray-300 bg-white'
									}`}
								>
									{selected ? <CheckIcon className="h-3 w-3 stroke-[2.5]" /> : null}
								</span>
							</div>
							<div className="mt-0.5 hidden break-words font-mono text-[11px] leading-4 text-gray-400 sm:block">
								{meta.machineId}
							</div>
						</div>

						<p className="hidden text-xs leading-5 text-gray-600 sm:block">
							{summary(meta.id)}
						</p>
					</button>
				);
			})}
		</div>
	);

	return (
		<div className="grid gap-4 lg:grid-cols-[minmax(0,1.15fr)_minmax(min(50%,28rem),1fr)] lg:items-stretch">
			{cards}
			{activeMeta ? (
				<div
					className="flex min-w-0 flex-col justify-between gap-3 rounded-xl border border-gray-200 bg-gray-50/70 p-3 sm:p-4"
					aria-live="polite"
				>
					<div className="flex flex-wrap items-center justify-between gap-2">
						<div className="flex min-w-0 flex-wrap items-center gap-2">
							<span className="text-sm font-medium text-gray-900">
								{t(`display.${activeMeta.id}`)}
							</span>
							<code className="hidden rounded bg-white px-1.5 py-0.5 font-mono text-[11px] text-gray-500 ring-1 ring-inset ring-gray-200 sm:inline">
								{activeMeta.machineId}
							</code>
						</div>
						{pendingLabel ? (
							<span className="inline-flex shrink-0 items-center rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium leading-4 text-amber-700 ring-1 ring-inset ring-amber-200/80">
								{pendingLabel}
							</span>
						) : savedValue === activeMeta.id ? (
							<span className="inline-flex shrink-0 items-center rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium leading-4 text-emerald-700 ring-1 ring-inset ring-emerald-200/80">
								{t('effective')}
							</span>
						) : null}
					</div>

					<RouteStrategyDiagram kind={activeMeta.diagram} tier={tier} />

					<div className="space-y-1.5 text-xs leading-5">
						<p className="text-gray-700 sm:hidden">
							{summary(activeMeta.id)}
						</p>
						<p className="text-gray-500">
							<span className="font-medium text-gray-700">
								{t('bestFor')}
								{t('labelSeparator')}
							</span>
							{t(`description.${activeMeta.id}.bestFor`)}
						</p>
						<p className="text-gray-500">
							<span className="font-medium text-gray-700">
								{t('tradeoff')}
								{t('labelSeparator')}
							</span>
							{t(`description.${activeMeta.id}.tradeoff`)}
						</p>
					</div>
				</div>
			) : null}
		</div>
	);
}
