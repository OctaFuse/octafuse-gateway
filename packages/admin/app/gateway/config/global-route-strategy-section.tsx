'use client';

import { Button } from '@/components/ui/controls';
import { useEffect, useState } from 'react';
import { isRouteStrategyName } from '@octafuse/core/db/model-route-policy';
import { useTranslations } from 'next-intl';
import { useAdminPagePermissions } from '@/lib/admin-page-permissions';
import { RouteStrategyPicker } from '../components/route-strategy/route-strategy-picker';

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

	return (
		<div className="flex flex-1 flex-col space-y-4">
			{value && !isRouteStrategyName(value) ? (
				<div className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-200 bg-amber-50/70 px-3.5 py-2 text-xs text-amber-800">
					<span className="font-medium">{tStrategy('effective')}</span>
					<code className="rounded bg-white px-1.5 py-0.5 font-mono text-amber-900">
						{value}
					</code>
				</div>
			) : null}

			<RouteStrategyPicker
				value={draft}
				savedValue={value}
				pendingLabel={dirty ? tUx('unsaved') : undefined}
				onChange={setDraft}
				disabled={!canWrite || saving}
			/>

			<div className="flex flex-wrap items-center justify-between gap-3 border-t border-gray-100 pt-3.5">
				<span className={`text-xs ${dirty ? 'text-amber-700' : 'text-gray-400'}`} role="status">
					{dirty ? tUx('unsaved') : tUx('saved')}
				</span>
				<div className="flex items-center gap-2">
					{canWrite && dirty && (
						<Button
							disabled={saving}
							onClick={() => setDraft(value)}
						>
							{tUx('discard')}
						</Button>
					)}
					<Button
						disabled={!canWrite || saving || !dirty}
						onClick={() => void onSave(draft)}
						aria-label={t('change')}
						tone="primary"
					>
						{saving ? tCommon('saving') : tCommon('save')}
					</Button>
				</div>
			</div>
		</div>
	);
}
