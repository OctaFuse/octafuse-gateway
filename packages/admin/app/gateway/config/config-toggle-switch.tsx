'use client';

export type ConfigToggleTone = 'neutral' | 'emerald' | 'amber' | 'indigo';

const TONE_CLASS_MAP: Record<ConfigToggleTone, { checked: string; ring: string }> = {
	neutral: {
		checked: 'bg-gray-900',
		ring: 'focus-visible:ring-gray-500',
	},
	emerald: {
		checked: 'bg-emerald-600',
		ring: 'focus-visible:ring-emerald-500',
	},
	amber: {
		checked: 'bg-amber-500',
		ring: 'focus-visible:ring-amber-500',
	},
	indigo: {
		checked: 'bg-indigo-600',
		ring: 'focus-visible:ring-indigo-500',
	},
};

export function ConfigToggleSwitch({
	checked,
	disabled,
	onChange,
	ariaLabel,
	tone = 'neutral',
}: {
	checked: boolean;
	disabled?: boolean;
	onChange: (next: boolean) => void;
	ariaLabel: string;
	tone?: ConfigToggleTone;
}) {
	const toneClasses = TONE_CLASS_MAP[tone];
	return (
		<button
			type="button"
			role="switch"
			aria-checked={checked}
			aria-label={ariaLabel}
			disabled={disabled}
			onClick={() => onChange(!checked)}
			className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent transition-colors focus:outline-none focus-visible:ring-2 ${toneClasses.ring} disabled:cursor-not-allowed disabled:opacity-50 ${
				checked ? toneClasses.checked : 'bg-gray-200'
			}`}
		>
			<span
				aria-hidden="true"
				className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow-sm transition ${
					checked ? 'translate-x-4' : 'translate-x-0'
				}`}
			/>
		</button>
	);
}
