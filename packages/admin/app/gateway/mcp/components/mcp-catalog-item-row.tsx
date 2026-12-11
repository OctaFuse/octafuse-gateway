'use client';

import { useId, useMemo, useState } from 'react';
import {
	CheckIcon,
	ChevronRightIcon,
	ClipboardDocumentIcon,
	CodeBracketIcon,
} from '@heroicons/react/24/outline';
import { getGatewayCurrencySymbol } from '@/lib/format-gateway-currency';
import { useTranslations } from 'next-intl';
import { DEFAULT_PRICING_DRAFT, pricingDraftFromRule, pricingRuleFromDraft } from '../mcp-pricing-draft';
import type { CatalogDefinition, CatalogItem, ServerDetail } from '../mcp-types';
import { McpPricingEditor, McpPricingInline } from './mcp-pricing-editor';

type ToolParamSummary = {
	name: string;
	required: boolean;
	type: string;
	description?: string;
};

function extractToolParams(definition: CatalogDefinition | null | undefined): ToolParamSummary[] {
	if (!definition || typeof definition !== 'object') return [];
	const schema = definition.inputSchema;
	if (!schema || typeof schema !== 'object') return [];
	const properties = (schema as { properties?: unknown }).properties;
	if (!properties || typeof properties !== 'object' || Array.isArray(properties)) return [];
	const requiredRaw = (schema as { required?: unknown }).required;
	const requiredSet = new Set(
		Array.isArray(requiredRaw) ? requiredRaw.filter((k): k is string => typeof k === 'string') : []
	);
	return Object.entries(properties as Record<string, unknown>).map(([name, rawSpec]) => {
		const spec = rawSpec && typeof rawSpec === 'object' ? (rawSpec as Record<string, unknown>) : {};
		const type = typeof spec.type === 'string' ? spec.type : '';
		const description = typeof spec.description === 'string' ? spec.description : undefined;
		return { name, required: requiredSet.has(name), type, description };
	});
}

function isReadOnlyTool(definition: CatalogDefinition | null | undefined): boolean {
	if (!definition || typeof definition !== 'object') return false;
	const annotations = definition.annotations;
	if (!annotations || typeof annotations !== 'object') return false;
	return (annotations as { readOnlyHint?: unknown }).readOnlyHint === true;
}

function splitExposedName(exposedName: string, serverSlug: string): { prefix: string; name: string } {
	const expectedPrefix = `${serverSlug}__`;
	if (serverSlug && exposedName.startsWith(expectedPrefix) && exposedName.length > expectedPrefix.length) {
		return { prefix: expectedPrefix, name: exposedName.slice(expectedPrefix.length) };
	}
	return { prefix: '', name: exposedName };
}

export function McpCatalogItemRow({
	currency,
	item,
	server,
	busy,
	selected,
	onSelect,
	onToggle,
	onReview,
	onSavePricing,
}: {
	currency: string;
	item: CatalogItem;
	server: ServerDetail['server'];
	busy: boolean;
	selected: boolean;
	onSelect: (selected: boolean) => void;
	onToggle: (enabled: boolean) => void;
	onReview: () => void;
	onSavePricing: (item: CatalogItem, pricing: Record<string, unknown> | null) => Promise<boolean>;
}) {
	const t = useTranslations('mcp');
	const common = useTranslations('common');
	const priceId = useId();
	const defId = useId();
	const [pricing, setPricing] = useState(false);
	const [definitionOpen, setDefinitionOpen] = useState(false);
	const [copied, setCopied] = useState(false);
	const [draft, setDraft] = useState(DEFAULT_PRICING_DRAFT);
	const [priceError, setPriceError] = useState<string | null>(null);
	const [expandedDescription, setExpandedDescription] = useState(false);

	const title = typeof item.definition?.title === 'string' ? item.definition.title.trim() : '';
	const rawDescription = typeof item.definition?.description === 'string' ? item.definition.description.trim() : '';
	const description = rawDescription || title || t('noDescription');
	const showTitle = Boolean(title && rawDescription && title !== rawDescription);
	const longDescription = description.length > 160 || description.split('\n').length > 2;
	const effective = item.pricing ?? server.pricing;
	const custom = item.pricing != null;
	const { prefix, name: shortName } = splitExposedName(item.exposedName, server.slug);
	const params = useMemo(
		() => (item.kind === 'tool' ? extractToolParams(item.definition) : []),
		[item.kind, item.definition]
	);
	const readOnly = item.kind === 'tool' && isReadOnlyTool(item.definition);
	const formattedDefinition = useMemo(
		() => (definitionOpen ? JSON.stringify(item.definition, null, 2) : ''),
		[definitionOpen, item.definition]
	);

	const copyDefinition = async () => {
		try {
			await navigator.clipboard.writeText(JSON.stringify(item.definition, null, 2));
			setCopied(true);
			window.setTimeout(() => setCopied(false), 1800);
		} catch {
			// Ignore clipboard failures in restricted contexts.
		}
	};

	return (
		<li
			className={`px-4 py-4 transition-colors ${
				selected ? 'bg-gray-50/90' : 'bg-white hover:bg-gray-50/40'
			} ${item.status === 'removed' ? 'opacity-60' : ''}`}
		>
			<div className="flex items-start gap-3">
				<input
					type="checkbox"
					checked={selected}
					disabled={busy || item.status === 'removed'}
					onChange={(e) => onSelect(e.target.checked)}
					aria-label={t('selectItem', { name: item.exposedName })}
					className="mt-1 h-4 w-4 shrink-0 rounded border-gray-300 accent-gray-950"
				/>
				<div className="min-w-0 flex-1">
					{/* Top row: tool name + readable title + badges + enable switch */}
					<div className="flex items-start justify-between gap-4">
						<div className="min-w-0 flex-1">
							<div className="flex flex-wrap items-center gap-x-2 gap-y-1">
								<span
									className="break-all font-mono text-sm leading-6"
									title={item.upstreamKey}
								>
									{prefix ? <span className="text-gray-400">{prefix}</span> : null}
									<span className="font-semibold text-gray-900">{shortName}</span>
								</span>
								{showTitle ? (
									<span className="text-xs font-medium text-gray-500">{title}</span>
								) : null}
								{readOnly ? (
									<span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600">
										{t('readOnly')}
									</span>
								) : null}
								{item.reviewState === 'new' && item.status !== 'removed' ? (
									<span className="rounded-md bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-700">
										{t('reviewNew')}
									</span>
								) : null}
								{item.reviewState === 'changed' && item.status !== 'removed' ? (
									<span className="rounded-md bg-sky-50 px-2 py-0.5 text-xs font-medium text-sky-700">
										{t('reviewChanged')}
									</span>
								) : null}
							</div>
						</div>
						<div className="flex shrink-0 items-center gap-2 pt-0.5">
							<span
								className={`text-xs font-medium ${
									item.status === 'enabled' ? 'text-emerald-600' : 'text-gray-400'
								}`}
							>
								{t(
									item.status === 'enabled'
										? 'enabled'
										: item.status === 'removed'
										? 'removed'
										: 'disabled'
								)}
							</span>
							{item.status !== 'removed' ? (
								<button
									type="button"
									role="switch"
									aria-label={t('toggleItem', { name: item.exposedName })}
									aria-checked={item.status === 'enabled'}
									disabled={busy}
									onClick={() => onToggle(item.status !== 'enabled')}
									className={`relative h-5 w-9 rounded-full transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-500 focus-visible:ring-offset-2 ${
										item.status === 'enabled' ? 'bg-gray-900' : 'bg-gray-300'
									} disabled:opacity-50`}
								>
									<span
										className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-transform ${
											item.status === 'enabled' ? 'left-0.5 translate-x-4' : 'left-0.5'
										}`}
									/>
								</button>
							) : null}
						</div>
					</div>

					{/* Description */}
					<p
						className={`mt-1.5 max-w-3xl whitespace-pre-wrap break-words text-[13px] leading-6 text-gray-600 ${
							expandedDescription ? '' : 'line-clamp-2'
						}`}
					>
						{description}
					</p>
					{longDescription ? (
						<button
							type="button"
							aria-expanded={expandedDescription}
							onClick={() => setExpandedDescription(!expandedDescription)}
							className="mt-1 text-xs font-medium text-gray-400 hover:text-gray-700"
						>
							{t(expandedDescription ? 'collapseDescription' : 'expandDescription')}
						</button>
					) : null}

					{/* Compact parameter pills */}
					{params.length > 0 ? (
						<div className="mt-2.5 flex flex-wrap items-center gap-1.5">
							<span className="text-[11px] font-medium text-gray-400">{t('paramsLabel')}</span>
							{params.map((param) => (
								<span
									key={param.name}
									title={
										[param.type, param.description].filter(Boolean).join(' — ') || param.name
									}
									className="inline-flex items-center gap-0.5 rounded-md border border-gray-200/80 bg-gray-50 px-1.5 py-0.5 font-mono text-[11px] text-gray-700"
								>
									{param.name}
									{param.required ? (
										<span className="text-amber-600" aria-hidden="true">
											*
										</span>
									) : null}
								</span>
							))}
						</div>
					) : null}

					{/* Inline review notice */}
					{item.reviewState === 'changed' && item.pendingDefinition && item.status !== 'removed' ? (
						<div className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-lg border border-sky-100 bg-sky-50/60 px-3 py-2">
							<p className="min-w-0 flex-1 text-xs leading-5 text-sky-800">{t('reviewChangedInline')}</p>
							<button
								type="button"
								disabled={busy}
								onClick={onReview}
								className="rounded-lg border border-sky-200 bg-white px-3 py-1 text-xs font-medium text-sky-800 hover:bg-sky-50 disabled:opacity-50"
							>
								{t('reviewItem')}
							</button>
						</div>
					) : null}

					{/* Footer action bar: aligned cleanly with content column, no layout jump */}
					<div className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-gray-100 pt-2.5">
						<button
							type="button"
							aria-expanded={definitionOpen}
							aria-controls={defId}
							onClick={() => setDefinitionOpen((open) => !open)}
							className="inline-flex items-center gap-1.5 rounded-md px-1.5 py-1 text-xs font-medium text-gray-500 transition hover:bg-gray-100 hover:text-gray-900"
						>
							<CodeBracketIcon className="h-3.5 w-3.5" aria-hidden="true" />
							<span>{t(definitionOpen ? 'hideDefinition' : 'viewDefinition')}</span>
							<ChevronRightIcon
								className={`h-3 w-3 transition-transform ${definitionOpen ? 'rotate-90' : ''}`}
								aria-hidden="true"
							/>
						</button>

						{item.kind === 'tool' && item.status !== 'removed' ? (
							<div className="flex flex-wrap items-center gap-2.5 text-xs text-gray-500">
								{custom && effective ? (
									<McpPricingInline rule={effective} currency={currency} />
								) : custom ? (
									<span className="text-red-600">{t('pricing.invalidStored')}</span>
								) : null}
								{custom ? (
									<span className="rounded-md bg-gray-100 px-1.5 py-0.5 text-[11px] font-medium text-gray-600">
										{t('custom')}
									</span>
								) : null}
								<button
									type="button"
									disabled={busy}
									aria-expanded={pricing}
									aria-controls={priceId}
									onClick={() => {
										if (!pricing) {
											setDraft(pricingDraftFromRule(effective));
											setPriceError(null);
										}
										setPricing(!pricing);
									}}
									className="rounded-md border border-gray-200 bg-white px-2.5 py-1 text-xs font-medium text-gray-700 transition hover:bg-gray-50 disabled:opacity-50"
								>
									{t(pricing ? 'collapsePrice' : 'customPrice')}
								</button>
							</div>
						) : null}
					</div>

					{/* Expanded JSON Definition */}
					{definitionOpen ? (
						<div
							id={defId}
							className="mt-2.5 overflow-hidden rounded-lg border border-gray-200 bg-slate-50/70"
						>
							<div className="flex items-center justify-between border-b border-gray-200/70 px-3 py-1.5">
								<span className="font-mono text-[11px] font-medium text-gray-400">JSON</span>
								<button
									type="button"
									onClick={() => void copyDefinition()}
									className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-gray-500 hover:bg-gray-200/60 hover:text-gray-800"
								>
									{copied ? (
										<>
											<CheckIcon className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
											<span className="text-emerald-700">{common('copied')}</span>
										</>
									) : (
										<>
											<ClipboardDocumentIcon className="h-3.5 w-3.5" aria-hidden="true" />
											<span>{common('copy')}</span>
										</>
									)}
								</button>
							</div>
							<pre className="max-h-72 max-w-full overflow-auto p-3 font-mono text-xs leading-5 text-slate-700">
								{formattedDefinition}
							</pre>
						</div>
					) : null}

					{/* Expanded Pricing Editor */}
					{pricing ? (
						<form
							id={priceId}
							className="mt-2.5 rounded-lg border border-gray-200 bg-gray-50/60 p-4"
							onSubmit={async (e) => {
								e.preventDefault();
								const rule = pricingRuleFromDraft(draft);
								if (!rule.ok) {
									setPriceError(t(`pricing.${rule.error}`));
									return;
								}
								setPriceError(null);
								if (await onSavePricing(item, rule.rule)) setPricing(false);
							}}
						>
							<fieldset disabled={busy}>
								<p className="text-xs font-medium text-gray-700">
									{t('effectivePrice')} · {getGatewayCurrencySymbol(currency)}
								</p>
								<p className="mb-3 mt-1 text-xs text-gray-400">{t('priceDraftHint')}</p>
								<McpPricingEditor value={draft} currency={currency} onChange={setDraft} />
								{priceError ? (
									<p role="alert" className="mt-3 text-xs text-red-600">
										{priceError}
									</p>
								) : null}
								<div className="mt-3 flex flex-wrap gap-2">
									<button
										type="submit"
										className="rounded-lg bg-gray-900 px-3 py-2 text-xs font-medium text-white hover:bg-gray-800"
									>
										{t('priceOverride')}
									</button>
									<button
										type="button"
										onClick={async () => {
											if (await onSavePricing(item, null)) setPricing(false);
										}}
										disabled={!custom}
										className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
									>
										{t('clearPrice')}
									</button>
									<button
										type="button"
										onClick={() => setPricing(false)}
										className="rounded-lg px-3 py-2 text-xs text-gray-500 hover:text-gray-900"
									>
										{common('cancel')}
									</button>
								</div>
							</fieldset>
						</form>
					) : null}
				</div>
			</div>
		</li>
	);
}
