'use client';

import { Switch } from '@/components/ui/controls';
import type { SwitchTone } from '@/components/status-switch-track';

export type ConfigToggleTone = SwitchTone;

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
	return <Switch tone={tone} checked={checked} aria-label={ariaLabel} disabled={disabled} onClick={() => onChange(!checked)} />;
}
