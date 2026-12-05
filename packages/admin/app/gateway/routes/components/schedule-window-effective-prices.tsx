'use client';

import { getGatewayCurrencySymbol } from '@/lib/format-gateway-currency';
import { PricingInfoHint } from '@/components/PricingInfoHint';
import { useTranslations } from 'next-intl';
import { getUserChargedCatalogTierRows, type CatalogPricingTierDisplayRow } from '@/lib/pricing-ui';
import type { RouteModelOption } from '../types';
import {
	isProviderFactorActive,
	resolveProviderFactorValidity,
	type ProviderFactorValidity,
} from '@octafuse/core/db/pricing-schedule';

function parseNonNegativeFactor(text: string): number | null {
	const n = Number(text.trim());
	return Number.isFinite(n) && n >= 0 ? n : null;
}

function splitPricePair(line: string | null | undefined, dash: string): [string, string] {
	const [left = dash, right = dash] = (line ?? `${dash} / ${dash}`).split('/').map((part) => part.trim());
	return [left, right];
}

function PriceCell({ value, dash }: { value: string; dash: string }) {
	if (value === dash) {
		return <span className="text-gray-400">{dash}</span>;
	}
	return <>{value}</>;
}

function SideRows({
	sideLabel,
	sideClass,
	rows,
	dash,
	showRange,
}: {
	sideLabel: string;
	sideClass: string;
	rows: CatalogPricingTierDisplayRow[];
	dash: string;
	showRange: boolean;
}) {
	if (rows.length === 0) {
		return (
			<tr>
				<td className={`whitespace-nowrap px-2 py-1 font-medium ${sideClass}`}>{sideLabel}</td>
				{showRange ? <td className="px-2 py-1 text-gray-400">{dash}</td> : null}
				<td className="px-2 py-1 text-right text-gray-400">{dash}</td>
				<td className="px-2 py-1 text-right text-gray-400">{dash}</td>
				<td className="px-2 py-1 text-right text-gray-400">{dash}</td>
				<td className="px-2 py-1 text-right text-gray-400">{dash}</td>
			</tr>
		);
	}
	return (
		<>
			{rows.map((r, i) => {
				const [inputPrice, outputPrice] = splitPricePair(r.inputOutputLine, dash);
				const [cacheRead, cacheWrite] = splitPricePair(r.cacheLine, dash);
				return (
					<tr key={`${sideLabel}-${r.rangeLine}-${i}`} className="align-top">
						<td className={`whitespace-nowrap px-2 py-1 font-medium ${sideClass}`}>
							{i === 0 ? sideLabel : ''}
						</td>
						{showRange ? (
							<td className="whitespace-nowrap px-2 py-1 font-mono tabular-nums text-gray-700">
								{r.rangeLine}
							</td>
						) : null}
						<td className="whitespace-nowrap px-2 py-1 text-right font-mono font-medium tabular-nums text-gray-900">
							<PriceCell dash={dash} value={inputPrice} />
						</td>
						<td className="whitespace-nowrap px-2 py-1 text-right font-mono font-medium tabular-nums text-gray-900">
							<PriceCell dash={dash} value={outputPrice} />
						</td>
						<td className="whitespace-nowrap px-2 py-1 text-right font-mono font-medium tabular-nums text-gray-900">
							<PriceCell dash={dash} value={cacheRead} />
						</td>
						<td className="whitespace-nowrap px-2 py-1 text-right font-mono font-medium tabular-nums text-gray-900">
							<PriceCell dash={dash} value={cacheWrite} />
						</td>
					</tr>
				);
			})}
		</>
	);
}

export function ScheduleWindowEffectivePrices({
	model,
	catalogFactor,
	chargedFactorText,
	meteredFactorText,
	providerFactorText,
	providerValidity,
	billingCurrency,
}: {
	model: RouteModelOption;
	catalogFactor: number;
	chargedFactorText: string;
	meteredFactorText: string;
	providerFactorText?: string;
	providerValidity?: ProviderFactorValidity;
	billingCurrency: string;
}) {
	const t = useTranslations('routes.modal');
	const tTable = useTranslations('pricing.readOnlyTable');
	const tCommon = useTranslations('common');
	const dash = tCommon('noData');
	const official = Number.isFinite(catalogFactor) && catalogFactor > 0 ? catalogFactor : 1;
	const charged = parseNonNegativeFactor(chargedFactorText);
	const metered = parseNonNegativeFactor(meteredFactorText);
	const validity = resolveProviderFactorValidity(
		{ providerStartsAt: null, providerExpiresAt: null, providerWindowInvalid: false },
		{ start: '00:00', end: '24:00', factor: 1, validity: providerValidity ?? {} }
	);
	const provider = isProviderFactorActive(validity, new Date())
		? parseNonNegativeFactor(providerFactorText ?? '') ?? 1
		: 1;
	const chargedRows = getUserChargedCatalogTierRows(
		model,
		charged == null ? null : official * charged * provider,
		billingCurrency
	);
	const meteredRows = getUserChargedCatalogTierRows(
		model,
		metered == null ? null : official * metered * provider,
		billingCurrency
	);
	const showRange = chargedRows.length > 1 || meteredRows.length > 1;

	return (
		<div className="overflow-x-auto rounded border border-gray-200 bg-white">
			<table className="min-w-full text-left text-xs">
				<thead className="bg-gray-50 text-xs font-medium tracking-normal text-gray-500">
					<tr>
						<th className="whitespace-nowrap px-2 py-1">
							<span className="inline-flex items-center gap-1">
								{t('scheduleWindowPricesSide')}
								<PricingInfoHint kind="unitPrices" align="start" />
							</span>
						</th>
						{showRange ? <th className="whitespace-nowrap px-2 py-1">{tTable('inputRange')}</th> : null}
						<th className="whitespace-nowrap px-2 py-1 text-right">{tTable('input')}</th>
						<th className="whitespace-nowrap px-2 py-1 text-right">{tTable('output')}</th>
						<th className="whitespace-nowrap px-2 py-1 text-right">{tTable('cacheRead')}</th>
						<th className="whitespace-nowrap px-2 py-1 text-right">{tTable('cacheWrite')}</th>
					</tr>
				</thead>
				<tbody className="divide-y divide-gray-100">
					<SideRows
						dash={dash}
						rows={chargedRows}
						showRange={showRange}
						sideClass="text-gray-900"
						sideLabel={t('chargedCost')}
					/>
					<SideRows
						dash={dash}
						rows={meteredRows}
						showRange={showRange}
						sideClass="text-emerald-800"
						sideLabel={t('meteredCost')}
					/>
				</tbody>
			</table>
			<p className="border-t border-gray-100 bg-gray-50/90 px-2 py-1 text-xs leading-snug text-gray-500">
				{tTable('unitFooter', {
					unit: tTable('unitPerMillion', { symbol: getGatewayCurrencySymbol(billingCurrency) }),
				})}
				<br />
				{t('scheduleWindowPricesHint')}
			</p>
		</div>
	);
}
