'use client';

import { Input } from '@/components/ui/controls';
import { ProxyConnectionHint } from '@/components/proxy-connection-hint';
import type { useProxyBaseUrlInput } from '@/components/proxy-connection-provider';
import { useTranslations } from 'next-intl';
import { labelClass } from '../simulator-utils';

type Props = {
	disabled: boolean;
	proxyBaseUrl: string;
	proxyConnection: ReturnType<typeof useProxyBaseUrlInput>;
	onProxyBaseUrlChange: (v: string) => void;
	apiKey: string;
	onApiKeyChange: (value: string) => void;
};

export function SimulatorSetupPanel({
	disabled,
	proxyBaseUrl,
	proxyConnection,
	onProxyBaseUrlChange,
	apiKey,
	onApiKeyChange,
}: Props) {
	const t = useTranslations('simulator');
	return (
		<section
			aria-label={t('connection')}
			className="admin-editor-panel admin-content-panel shrink-0 rounded-xl border border-gray-200 bg-white p-4"
		>
			<div className="flex flex-wrap items-end gap-3">
				<div className="min-w-0 flex-1 basis-64">
					<label htmlFor="simulator-proxy" className={labelClass}>
						{t('proxyBaseUrl')}
					</label>
					<Input
						id="simulator-proxy"
						type="url"
						disabled={disabled}
						placeholder="http://127.0.0.1:8787"
						value={proxyBaseUrl}
						onChange={(event) => onProxyBaseUrlChange(event.target.value)}
						onBlur={proxyConnection.commit}
						autoComplete="off"
						title={t('localDevHint')}
					/>
				</div>
				<div className="min-w-0 flex-1 basis-72">
					<label htmlFor="simulator-key" className={labelClass}>{t('apiKey')}</label>
					<Input id="simulator-key" type="password" autoComplete="off" spellCheck={false}
						disabled={disabled} value={apiKey} onChange={(event) => onApiKeyChange(event.target.value.trim())} />
				</div>
			</div>

			<ProxyConnectionHint
				source={proxyConnection.source}
				canReset={proxyConnection.canReset}
				onReset={proxyConnection.reset}
				disabled={disabled}
			/>

		</section>
	);
}
