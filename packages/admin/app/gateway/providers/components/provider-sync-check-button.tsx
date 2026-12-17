'use client';

import { Button } from '@/components/ui/controls';
import { ArrowPathIcon } from '@heroicons/react/24/outline';
import { useTranslations } from 'next-intl';

type ProviderSyncCheckButtonProps = {
	checking: boolean;
	onCheck: () => void;
};

/** Open the comparison panel before applying any catalog changes. */
export function ProviderSyncCheckButton({
	checking,
	onCheck,
}: ProviderSyncCheckButtonProps) {
	const t = useTranslations('providers.sync.check');
	return (
		<Button
			onClick={onCheck}
			title={t('tooltip')}
			disabled={checking}
			className="disabled:cursor-wait"
		>
			<ArrowPathIcon
				className={`h-4 w-4 ${checking ? 'animate-spin' : ''}`}
				aria-hidden
			/>
			{checking ? t('checking') : t('button')}
		</Button>
	);
}
