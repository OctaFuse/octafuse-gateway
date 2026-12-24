'use client';

import { Input } from '@/components/ui/controls';
import { FinancialInput } from './financial-value';

import { TrashIcon } from '@heroicons/react/24/outline';
import {
	ISO_WEEKDAYS,
	ISO_WEEKDAYS_MON_FRI,
	ISO_WEEKDAYS_SAT_SUN,
	isEveryIsoWeekday,
} from '@octafuse/core/db/pricing-schedule';

export type ScheduleDayLabels = {
	days: string;
	everyday: string;
	weekdays: string;
	weekend: string;
	weekdayShort: [string, string, string, string, string, string, string];
};

export type SingleScheduleFormWindow = {
	start: string;
	end: string;
	factor: string;
	days: number[];
};

type Props = {
	windows: SingleScheduleFormWindow[];
	onChange: (windows: SingleScheduleFormWindow[]) => void;
	factorLabel: string;
	emptyLabel: string;
	startLabel: string;
	endLabel: string;
	removeLabel: string;
	dayLabels: ScheduleDayLabels;
};

function sameDays(a: readonly number[], b: readonly number[]): boolean {
	if (a.length !== b.length) {
		return false;
	}
	const as = [...a].sort((x, y) => x - y);
	const bs = [...b].sort((x, y) => x - y);
	return as.every((n, i) => n === bs[i]);
}

function toggleDay(days: number[], day: number): number[] {
	const set = new Set(isEveryIsoWeekday(days) ? ISO_WEEKDAYS : days);
	if (set.has(day)) {
		set.delete(day);
	} else {
		set.add(day);
	}
	const next = [...set].sort((a, b) => a - b);
	return next.length === 7 ? [] : next;
}

export function DailyScheduleEditor(props: Props) {
	const {
		windows,
		onChange,
		emptyLabel,
		startLabel,
		endLabel,
		removeLabel,
		dayLabels,
	} = props;

	const updateRow = (index: number, patch: Partial<SingleScheduleFormWindow>) => {
		onChange(windows.map((w, i) => (i === index ? { ...w, ...patch } : w)));
	};

	return (
		<div className="space-y-2">
			{windows.length === 0 ? (
				<p className="text-xs text-gray-500">{emptyLabel}</p>
			) : (
				<ul className="divide-y divide-slate-200">
					{windows.map((w, i) => {
						const selected = isEveryIsoWeekday(w.days) ? [...ISO_WEEKDAYS] : w.days;
						const everyday = isEveryIsoWeekday(w.days);
						const weekdays = sameDays(w.days, ISO_WEEKDAYS_MON_FRI);
						const weekend = sameDays(w.days, ISO_WEEKDAYS_SAT_SUN);
						return (
							<li key={i} className="space-y-4 py-4 first:pt-0 last:pb-0">
								<div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
									<span className="mr-0.5 text-xs font-medium text-gray-500">{dayLabels.days}</span>
									<button
										type="button"
										aria-pressed={everyday}
										onClick={() => updateRow(i, { days: [] })}
										className={`rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ui-focus ${
											everyday
												? 'border-gray-900 bg-gray-900 text-white'
												: 'border-gray-200 bg-white text-gray-600 hover:bg-gray-50 hover:text-gray-900'
										}`}
									>
										{dayLabels.everyday}
									</button>
									<button
										type="button"
										aria-pressed={weekdays}
										onClick={() => updateRow(i, { days: [...ISO_WEEKDAYS_MON_FRI] })}
										className={`rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ui-focus ${
											weekdays
												? 'border-gray-900 bg-gray-900 text-white'
												: 'border-gray-200 bg-white text-gray-600 hover:bg-gray-50 hover:text-gray-900'
										}`}
									>
										{dayLabels.weekdays}
									</button>
									<button
										type="button"
										aria-pressed={weekend}
										onClick={() => updateRow(i, { days: [...ISO_WEEKDAYS_SAT_SUN] })}
										className={`rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ui-focus ${
											weekend
												? 'border-gray-900 bg-gray-900 text-white'
												: 'border-gray-200 bg-white text-gray-600 hover:bg-gray-50 hover:text-gray-900'
										}`}
									>
										{dayLabels.weekend}
									</button>
									<span className="mx-1 h-3.5 w-px bg-gray-200" aria-hidden />
									{ISO_WEEKDAYS.map((day) => {
										const on = selected.includes(day);
										return (
											<button
												key={day}
												type="button"
												onClick={() => updateRow(i, { days: toggleDay(w.days, day) })}
												aria-pressed={on}
												className={`min-w-7 rounded-md px-1.5 py-1.5 text-xs font-medium tabular-nums transition-colors ui-focus ${
													on
														? 'bg-gray-900 text-white shadow-sm'
														: 'bg-gray-100 text-gray-500 hover:bg-gray-200 hover:text-gray-800'
												}`}
											>
												{dayLabels.weekdayShort[day - 1]}
											</button>
										);
									})}
								</div>
								<div className="grid grid-cols-2 items-end gap-3 sm:grid-cols-[repeat(3,minmax(0,1fr))_auto]">
									{(['start', 'end'] as const).map((field) => (
										<div key={field} className="min-w-0 flex-1">
											<label className="mb-2 block text-xs font-medium text-gray-500">{field === 'start' ? startLabel : endLabel}</label>
											<Input
												className="font-mono tabular-nums"
												type="text"
												aria-label={field === 'start' ? startLabel : endLabel}
												inputMode="numeric"
												placeholder={field === 'start' ? '00:00' : '08:00'}
												value={w[field]}
												onChange={(e) => updateRow(i, { [field]: e.target.value })}
											/>
										</div>
									))}
									<div className="min-w-0 flex-[0.85]">
										<label className="mb-2 block text-xs font-medium text-gray-500">{props.factorLabel}</label>
										<FinancialInput
											kind="factor"
											type="text"
											aria-label={props.factorLabel}
											inputMode="decimal"
											placeholder="1"
											value={w.factor}
											onChange={(e) => updateRow(i, { factor: e.target.value })}
										/>
									</div>
									<button
										type="button"
										onClick={() => onChange(windows.filter((_, j) => j !== i))}
										className="mb-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-gray-400 transition hover:bg-red-50 hover:text-red-600 ui-focus"
										aria-label={removeLabel}
										title={removeLabel}
									>
										<TrashIcon className="h-4 w-4" aria-hidden />
									</button>
								</div>
							</li>
						);
					})}
				</ul>
			)}
		</div>
	);
}
