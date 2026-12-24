'use client';

import { InformationCircleIcon } from '@heroicons/react/24/outline';
import { useId, useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { liveProviderAccountLabel } from '@/lib/provider-kind';
import { AdminDialog } from '@/components/admin-dialog';
import { Button, Field, NativeSelect } from '@/components/ui/controls';
import { RouteStrategyPicker } from '../../components/route-strategy/route-strategy-picker';
import { buildTierPreviews } from '../route-utils';
import type { RouteListRow, RouteModelOption, RoutePolicyDialogState, RouteProviderOption } from '../types';

type Props = {
	dialog: RoutePolicyDialogState;
	model?: RouteModelOption;
	routes: readonly RouteListRow[];
	providerMeta: ReadonlyMap<string, RouteProviderOption>;
	value: string;
	error: string;
	saving: boolean;
	onClose: () => void;
	onChange: (value: string) => void;
	onSave: () => void;
};

export function RoutePolicyDialog(props: Props) {
	const { dialog, model, routes, providerMeta, value, error, saving, onClose, onChange, onSave } = props;
	const operationId = useId();
	const [selectedOperation, setSelectedOperation] = useState('');
	const previews = useMemo(() => buildTierPreviews(dialog, routes, providerMeta, model), [dialog, routes, providerMeta, model]);
	const { operation, tier, inherited } = previews.find(item => item.operation === selectedOperation) ?? previews[0];
	const locale = useLocale();
	const customLabel = useTranslations('providers.kind')('custom');
	const displayTier = useMemo(() => ({
		...tier,
		targets: tier.targets.map(target => {
			const duplicate = tier.targets.some(other => other.name === target.name && other.providerId !== target.providerId);
			if (!duplicate) return target;
			const name = liveProviderAccountLabel(providerMeta.get(target.providerId), locale, customLabel, target.name);
			return { ...target, name };
		}),
	}), [tier, providerMeta, locale, customLabel]);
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
			hint={`${dialog.protocolLabel} · ${previews.length > 1 ? dialog.requestOperation : operation} · P${dialog.priority}`}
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
								onClick={() => onChange(value || dialog.savedOverride || inherited.strategy)}
							>
								{t('source.tier')}
							</button>
						</div>
						<div className="min-w-0 text-xs leading-5 text-gray-500 sm:flex-1">
							<p className="flex flex-wrap items-center gap-x-2">
								<span>{t('inheritedResult')}</span>
								<span className="font-medium text-gray-800">
									{t(`source.${inherited.source}`)} · {t(`display.${inherited.strategy}`)}
								</span>
							</p>
							{dialog.poolId && <p>{t('tierLevelHint')}</p>}
						</div>
					</div>
					{previews.length > 1 && (
						<Field htmlFor={operationId} label={t('previewOperation')}>
							<div className="flex flex-wrap items-center gap-2">
								<NativeSelect
									id={operationId}
									className="max-w-full sm:w-auto"
									controlSize="compact"
									value={operation}
									onChange={event => setSelectedOperation(event.target.value)}
								>
									{previews.map(item => <option key={item.operation} value={item.operation}>{item.operation}</option>)}
								</NativeSelect>
								<p className="ui-field-hint">{t('previewOperationHint')}</p>
							</div>
						</Field>
					)}
					<RouteStrategyPicker
						tier={displayTier}
						value={value || inherited.strategy}
						savedValue={dialog.savedOverride || inherited.strategy}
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
