'use client';

import { InformationCircleIcon } from '@heroicons/react/24/outline';
import { useTranslations } from 'next-intl';
import { AdminDialog } from '@/components/admin-dialog';
import { Button } from '@/components/ui/controls';
import { RouteStrategyPicker } from '../../components/route-strategy/route-strategy-picker';
import type { RoutePolicyDialogState } from '../types';

type Props = {
	dialog: RoutePolicyDialogState;
	value: string;
	error: string;
	saving: boolean;
	onClose: () => void;
	onChange: (value: string) => void;
	onSave: () => void;
};

export function RoutePolicyDialog(props: Props) {
	const { dialog, value, error, saving, onClose, onChange, onSave } = props;
	const t = useTranslations('routes.strategy');
	const tCommon = useTranslations('common');
	const tUx = useTranslations('config.ux');
	const disabled = saving || !dialog.poolId;
	const dirty = value !== dialog.savedOverride;

	return (
		<AdminDialog
			open
			wide
			title={`${t('tierLevel')} | ${dialog.modelTitle}`}
			hint={`${dialog.protocolLabel} · ${dialog.requestOperation} · P${dialog.priority}`}
			busy={saving}
			onClose={onClose}
			footer={
				<div className="flex items-center justify-end gap-2">
					{dirty && (
						<span role="status" className="mr-auto text-xs text-amber-700">
							{tUx('unsaved')}
						</span>
					)}
					<Button onClick={onClose} disabled={saving}>
						{tCommon('cancel')}
					</Button>
					<Button tone="primary" onClick={onSave} disabled={disabled || !dirty}>
						{saving ? tCommon('savingDots') : tCommon('save')}
					</Button>
				</div>
			}
		>
			<div className="space-y-4">
				{error && (
					<div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-700">
						{error}
					</div>
				)}
				{!dialog.poolId && (
					<div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-sm text-amber-800">
						{t('tierRequiresPool')}
					</div>
				)}
				<div className="ui-dialog-card space-y-4 max-sm:-mx-2 max-sm:p-2.5">
					<div className="flex flex-wrap items-center gap-x-4 gap-y-2">
						<div className="ui-pill-tabs">
							<button
								type="button"
								className="ui-pill-tab ui-focus"
								aria-pressed={!value}
								disabled={disabled}
								onClick={() => onChange('')}
							>
								{t('inherit')}
							</button>
							<button
								type="button"
								className="ui-pill-tab ui-focus"
								aria-pressed={Boolean(value)}
								disabled={disabled}
								onClick={() => onChange(value || dialog.savedOverride || dialog.inheritedStrategy)}
							>
								{t('source.tier')}
							</button>
						</div>
						<div className="text-xs leading-5 text-gray-500">
							<p className="flex flex-wrap items-center gap-x-2">
								<span>{t('inheritedResult')}</span>
								<span className="font-medium text-gray-800">
									{t(`source.${dialog.inheritedSource}`)} · {t(`display.${dialog.inheritedStrategy}`)}
								</span>
							</p>
							{dialog.poolId && <p>{t('tierLevelHint')}</p>}
						</div>
					</div>
					<RouteStrategyPicker
						value={value || dialog.inheritedStrategy}
						savedValue={dialog.savedOverride || dialog.inheritedStrategy}
						pendingLabel={dirty ? tUx('unsaved') : undefined}
						onChange={onChange}
						disabled={disabled}
					/>
				</div>
				<div role="note" className="flex items-start gap-2 px-1 text-xs leading-5 text-gray-500">
					<InformationCircleIcon aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
					<p>
						<span className="font-medium text-gray-700">{t('cacheHitGuideTitle')}</span>{' '}
						{t('cacheHitGuideBody')}
					</p>
				</div>
			</div>
		</AdminDialog>
	);
}
