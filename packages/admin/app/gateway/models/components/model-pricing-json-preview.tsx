'use client';

import { JsonViewer } from '@/components/json-viewer';
import { useTranslations } from 'next-intl';
import type { formatCatalogPricingProfilePreview } from '@/lib/pricing-tiers-draft';

export function ModelPricingJsonPreview({
	preview,
}: {
	preview: ReturnType<typeof formatCatalogPricingProfilePreview>;
}) {
	const t = useTranslations('models.modal');
	return (
		<div className="flex min-h-80 flex-1 flex-col">
			<JsonViewer
				value={preview.text}
				pretty={false}
				label={t('viewPricingProfileJson')}
				copyable={preview.ok}
				tone={preview.ok ? 'surface' : 'error'}
				className="flex min-h-0 flex-1 flex-col rounded-xl"
				codeClassName="min-h-0 flex-1 p-4"
				headerLabel={
					<div className="py-1">
						<h3 className="text-sm font-medium text-gray-800">
							{t('viewPricingProfileJson')}
						</h3>
						<p className="mt-1 text-xs font-normal leading-5 text-gray-500">
							{t('pricingJsonHint')}
						</p>
					</div>
				}
			/>
		</div>
	);
}
