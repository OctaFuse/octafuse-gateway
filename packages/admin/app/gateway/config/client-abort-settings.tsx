'use client';

import { NativeSelect, UnitInput } from '@/components/ui/controls';
import { useTranslations } from 'next-intl';
import { GatewayErrorCode } from '@octafuse/core/lib/gateway-error-codes';
import {
	CLIENT_ABORT_POLICIES,
	MAX_DRAIN_SECONDS,
	type BeforeFirstEvent,
} from '@octafuse/core/lib/client-abort-policy';
import { ConfigToggleSwitch } from './config-toggle-switch';

type Props = {
	beforeEvent: BeforeFirstEvent;
	seconds: string;
	valid: boolean;
	disabled: boolean;
	onBeforeEventChange: (value: BeforeFirstEvent) => void;
	onSecondsChange: (value: string) => void;
};

export function ClientAbortSettings({
	beforeEvent,
	seconds,
	valid,
	disabled,
	onBeforeEventChange,
	onSecondsChange,
}: Props) {
	const t = useTranslations('config.clientAbort');
	const rules = useTranslations('config.circuitBreaker');
	return (
		<div
			id="config-client-abort"
			className="grid grid-cols-1 gap-3 px-4 py-3.5 transition-colors hover:bg-gray-50/50 lg:min-h-[92px] lg:grid-cols-[288px_1fr] lg:items-center lg:gap-6"
		>
			<div className="min-w-0">
				<div className="text-sm font-medium leading-snug text-gray-900">{t('title')}</div>
				<code className="mt-1 inline-block rounded bg-gray-100 px-1.5 py-0.5 font-mono text-[11px] text-gray-500">
					{GatewayErrorCode.clientCancelled}
				</code>
				<p className="mt-1 text-xs leading-relaxed text-gray-500">{t('description')}</p>
			</div>
			<div className="min-w-0 space-y-2">
				{(['toggleFailoverLabel', 'circuitRowLabel'] as const).map((key) => (
					<div key={key} className="flex items-start gap-3">
						<div className="flex h-8 w-28 shrink-0 items-center gap-2 sm:w-32">
							<ConfigToggleSwitch
								checked={false}
								disabled
								onChange={() => {}}
								ariaLabel={t('title') + ' - ' + rules(key)}
							/>
							<span className="whitespace-nowrap text-xs font-medium text-gray-400">{rules(key)}</span>
						</div>
						<div className="flex min-h-8 items-center text-xs text-gray-400">
							{key === 'toggleFailoverLabel' ? t('noFailover') : t('noCircuit')}
						</div>
					</div>
				))}
				<div className="flex flex-col gap-x-3 gap-y-1 sm:flex-row">
					<div className="flex h-8 w-28 shrink-0 items-center text-xs font-medium text-gray-900 sm:w-32">
						{t('billing')}
					</div>
					<div className="min-w-0 space-y-1.5 text-xs text-gray-500">
						<div className="flex flex-wrap items-center gap-x-4 gap-y-2">
							<label className="inline-flex max-w-full flex-wrap items-center gap-2">
								{t('before')}
								<NativeSelect
									controlSize="dense"
									className="w-auto"
									disabled={disabled}
									value={beforeEvent}
									onChange={(e) => onBeforeEventChange(e.target.value as BeforeFirstEvent)}
								>
									{CLIENT_ABORT_POLICIES.map((mode) => (
										<option key={mode} value={mode}>{t('options.' + mode + '.label')}</option>
									))}
								</NativeSelect>
							</label>
							<label className="inline-flex flex-wrap items-center gap-2">
								{t('timeout')}
								<UnitInput
									unit={rules('secondsUnit')}
									className="w-28"
									type="number"
									min={1}
									max={MAX_DRAIN_SECONDS}
									step={1}
									disabled={disabled}
									value={seconds}
									aria-invalid={!valid}
									aria-describedby="client-abort-timeout-hint"
									onChange={(e) => onSecondsChange(e.target.value)}
								/>
							</label>
						</div>
						<p id="client-abort-timeout-hint" className={valid ? 'leading-relaxed' : 'text-red-600'}>
							{valid ? t('commonNote') : t('range', { max: MAX_DRAIN_SECONDS })}
						</p>
						{beforeEvent === 'cancel' && (
							<p className="rounded-md bg-amber-50/80 px-2.5 py-1 text-amber-800">{t('cancelBillingWarning')}</p>
						)}
					</div>
				</div>
			</div>
		</div>
	);
}
