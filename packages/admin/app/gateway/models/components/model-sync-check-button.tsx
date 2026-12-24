'use client';

import { Button } from '@/components/ui/controls';
import { ArrowPathIcon } from '@heroicons/react/24/outline';
import { useTranslations } from 'next-intl';

type ModelSyncCheckButtonProps = {
	checking: boolean;
	onCheck: () => void;
};

/** Checking feedback lives here; results are shown by the banner or notification. */
export function ModelSyncCheckButton({
	checking,
	onCheck,
}: ModelSyncCheckButtonProps) {
	const t = useTranslations('models.sync.check');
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
