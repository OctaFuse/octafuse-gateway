'use client';

export function ConfigToggleSwitch({
	checked,
	disabled,
	onChange,
	ariaLabel,
}: {
	checked: boolean;
	disabled?: boolean;
	onChange: (next: boolean) => void;
	ariaLabel: string;
}) {
	return (
		<button
			type="button"
			role="switch"
			aria-checked={checked}
			aria-label={ariaLabel}
			disabled={disabled}
			onClick={() => onChange(!checked)}
			className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-gray-500 disabled:cursor-not-allowed disabled:opacity-50 ${
				checked ? 'bg-gray-900' : 'bg-gray-200'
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
