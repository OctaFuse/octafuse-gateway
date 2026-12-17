'use client';

import { Button, IconButton } from '@/components/ui/controls';
import { useAdminDialog } from '@/components/use-admin-dialog';
import { ArrowsRightLeftIcon, XMarkIcon } from '@heroicons/react/24/outline';

import { useTranslations } from 'next-intl';
import type { RoutePolicyDialogState } from '../types';
import { RouteStrategyPicker } from './route-strategy-picker';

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
	const dialogRef = useAdminDialog(true, saving, onClose);

	return (
		<div
			className="fixed inset-0 z-50 flex items-center justify-center bg-gray-950/40 p-3 sm:p-6"
			onMouseDown={(event) => {
				if (event.target === event.currentTarget && !saving) onClose();
			}}
		>
			<div
				className="route-design-dialog flex max-h-[90dvh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl bg-white shadow-panel outline-none ring-1 ring-black/5"
				ref={dialogRef}
				tabIndex={-1}
				role="dialog"
				aria-modal="true"
				aria-labelledby="route-policy-dialog-title"
			>
				<div className="flex shrink-0 items-center justify-between border-b border-gray-200 px-6 py-4">
					<div>
						<h2 id="route-policy-dialog-title" className="flex items-center gap-2 text-base font-medium text-gray-900">
							<span className="route-dialog-symbol" aria-hidden><ArrowsRightLeftIcon className="h-4 w-4" /></span>
							{t('tierLevel')}
						</h2>
						<p className="mt-1 text-xs text-gray-500">
							{dialog.modelTitle} · {dialog.protocolLabel} ·{' '}
							<span className="font-mono">{dialog.requestOperation}</span>{' '}
							· <span className="font-medium text-gray-700">P{dialog.priority}</span>
						</p>
					</div>
					<IconButton
						onClick={onClose}
						disabled={saving}
						aria-label={tCommon('close')}
					>
						<XMarkIcon className="h-4 w-4" aria-hidden />
					</IconButton>
				</div>
				<div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 py-5">
					{error && (
						<div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-700">
							{error}
						</div>
					)}
					{!dialog.poolId ? (
						<div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-sm text-amber-800">
							{t('tierRequiresPool')}
						</div>
					) : null}
					<div>
						<div className="mb-1">
							<p className="mt-0.5 text-xs text-gray-500">{t('tierLevelHint')}</p>
						</div>
						<RouteStrategyPicker
							compact
							value={value}
							onChange={onChange}
							allowInherit
							inheritedStrategy={dialog.inheritedStrategy}
							disabled={saving || !dialog.poolId}
							className="mt-3"
						/>
					</div>
					<div
						role="note"
						className="rounded-lg border border-sky-200 bg-sky-50/70 px-4 py-3"
					>
						<p className="text-sm font-medium text-sky-900">{t('cacheHitGuideTitle')}</p>
						<p className="mt-1 text-xs leading-relaxed text-sky-800">
							{t('cacheHitGuideBody')}
						</p>
					</div>
				</div>
				<div className="flex shrink-0 justify-end gap-2 border-t border-gray-200 bg-gray-50/60 px-6 py-3.5">
					<Button
						onClick={onClose}
						disabled={saving}
					>
						{tCommon('cancel')}
					</Button>
					<Button tone="primary"
						onClick={onSave}
						disabled={saving || !dialog.poolId}
					>
						{saving ? tCommon('savingDots') : tCommon('save')}
					</Button>
				</div>
			</div>
		</div>
	);
}
