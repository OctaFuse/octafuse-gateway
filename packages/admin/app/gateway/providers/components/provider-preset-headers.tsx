'use client';

import { useTranslations } from 'next-intl';
import type { ProviderImportCatalogRow } from '../types';

export function ProviderPresetHeaders({ row }: { row: Pick<ProviderImportCatalogRow, 'protocols' | 'custom_params'> }) {
	const t = useTranslations('providers.import');
	const upstream = useTranslations('upstream');
	const groups = new Map<string, string[]>();
	for (const protocol of row.protocols) {
		for (const [name, value] of Object.entries(row.custom_params?.[protocol]?.headers ?? {})) {
			const header = `${name}: ${value}`;
			const labels = groups.get(header) ?? [];
			labels.push(upstream(protocol));
			groups.set(header, labels);
		}
	}
	return [...groups].map(([header, labels]) => (
		<p key={header} className="mt-1 text-xs leading-5 text-gray-500">
			{labels.length === row.protocols.length ? t('presetHeader') : labels.join(' · ')}{' '}
			<code className="break-all text-gray-700">{header}</code>
		</p>
	));
}
