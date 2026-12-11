'use client';

import { useEffect, useState } from 'react';
import type { RouteStrategyName } from '@octafuse/core';
import { isRouteStrategyName } from '@octafuse/core/db/model-route-policy';
import { useTranslations } from 'next-intl';
import { useAdminPagePermissions } from '@/lib/admin-page-permissions';
import { getRouteStrategyMeta } from '../routes/route-strategy-meta';
import { RouteStrategyPicker } from '../routes/components/route-strategy-picker';

type Props = {
	value: string;
	saving: boolean;
	onSave: (value: string) => Promise<boolean>;
	onDirtyChange?: (dirty: boolean) => void;
};

export function GlobalRouteStrategySection({ value, saving, onSave, onDirtyChange }: Props) {
	const t = useTranslations('config.routeStrategy');
	const tStrategy = useTranslations('routes.strategy');
	const tCommon = useTranslations('common');
	const tUx = useTranslations('config.ux');
	const canWrite = useAdminPagePermissions().includes('config.write');
	const [draft, setDraft] = useState(value);

	useEffect(() => {
		setDraft(value);
	}, [value]);

	const dirty = draft !== value;

	useEffect(() => {
		onDirtyChange?.(dirty);
	}, [dirty, onDirtyChange]);

	const activeMeta = getRouteStrategyMeta(value);
	const activeTitle = isRouteStrategyName(value)
		? tStrategy(`display.${value as RouteStrategyName}`)
		: value;

	return (
		<div className="flex flex-1 flex-col space-y-4">
			<div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-gray-200 bg-gray-50/70 px-4 py-2.5">
				<div className="flex flex-wrap items-center gap-2">
					<span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-800">
						{tStrategy('effective')}
					</span>
					<span className="text-sm font-medium text-gray-900">{activeTitle}</span>
					{activeMeta ? (
						<code className="rounded bg-gray-200/70 px-1.5 py-0.5 font-mono text-xs text-gray-600">
							{activeMeta.machineId}
						</code>
					) : null}
				</div>
				<span className="text-xs text-gray-500">{t('dialogHint')}</span>
			</div>

			<RouteStrategyPicker
				value={draft}
				onChange={setDraft}
				disabled={!canWrite || saving}
				dense
			/>

			<div className="mt-2 flex flex-wrap items-center justify-between gap-3 border-t border-gray-100 pt-4">
				<span className={`text-xs ${dirty ? 'text-amber-700' : 'text-gray-400'}`} role="status">
					{dirty ? tUx('unsaved') : tUx('saved')}
				</span>
				<div className="flex items-center gap-2">
					{canWrite && dirty && (
						<button
							type="button"
							disabled={saving}
							onClick={() => setDraft(value)}
							className="rounded-lg border border-gray-200 px-3 py-2 text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50"
						>
							{tUx('discard')}
						</button>
					)}
					<button
						type="button"
						disabled={!canWrite || saving || !dirty}
						onClick={() => void onSave(draft)}
						aria-label={t('change')}
						className="rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white hover:bg-gray-800 disabled:cursor-not-allowed disabled:opacity-40"
					>
						{saving ? tCommon('saving') : tCommon('save')}
					</button>
				</div>
			</div>
		</div>
	);
}
