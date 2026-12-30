'use client';

import { Button, NativeSelect } from '@/components/ui/controls';
import { JsonEditor } from '@/components/json-editor';
import { useId, useState, type FormEvent } from 'react';
import { ChevronDownIcon, CurrencyDollarIcon, AdjustmentsHorizontalIcon } from '@heroicons/react/24/outline';
import { useTranslations } from 'next-intl';
import {
	applyMcpImport,
	parseMcpClientConfig,
	type McpImportCandidate,
	type McpImportFailure,
} from '@/lib/mcp-config-import';
import { useFeedback } from '@/components/feedback';
import type { ServerForm } from '../mcp-types';
import { McpDialog } from './mcp-dialog';
import { McpPricingEditor } from './mcp-pricing-editor';
import { McpConnectionEditor } from './mcp-connection-editor';
import { McpAdvancedSettings } from './mcp-advanced-settings';
import { pricingRuleFromDraft } from '../mcp-pricing-draft';
const SECTIONS = ['connection', 'pricing', 'advanced'] as const;
export type McpFormSection = (typeof SECTIONS)[number];
type Section = McpFormSection;

export function McpServerFormModal({
	currency,
	mode,
	initialSection = 'connection',
	form,
	busy,
	detecting,
	urlMasked,
	savedHeaderNames,
	hasUpstreamOAuth,
	onChange: onFormChange,
	onClose,
	onSubmit,
}: {
	currency: string;
	mode: 'create' | 'edit';
	initialSection?: McpFormSection;
	form: ServerForm;
	busy: boolean;
	detecting: boolean;
	urlMasked?: string;
	savedHeaderNames: string[];
	hasUpstreamOAuth: boolean;
	onChange: (form: ServerForm) => void;
	onClose: () => void;
	onSubmit: () => void;
}) {
	const t = useTranslations('mcp');
	const common = useTranslations('common');
	const formId = useId();
	const [entry, setEntry] = useState<'manual' | 'import'>('manual');
	const [headersOpen, setHeadersOpen] = useState(!hasUpstreamOAuth && savedHeaderNames.length > 0);
	const [paste, setPaste] = useState('');
	const pastingUrl = /^https?:\/\//i.test(paste.trim());
	const [choices, setChoices] = useState<McpImportCandidate[] | null>(null);
	const [choiceIndex, setChoiceIndex] = useState(0);
	const [message, setMessage] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
	const [section, setSection] = useState<Section>(initialSection);
	const [validation, setValidation] = useState<string | null>(null);
	const [initialForm] = useState(() => JSON.stringify(form));
	const { confirm } = useFeedback();
	function onChange(nextForm: ServerForm) {
		setValidation(null);
		onFormChange(nextForm);
	}
	async function requestClose() {
		if (busy) return;
		if (
			(JSON.stringify(form) !== initialForm || paste.trim()) &&
			!(await confirm({
				title: t('discardTitle'),
				message: t('discardMessage'),
				confirmLabel: t('discard'),
				cancelLabel: t('keepEditing'),
			}))
		)
			return;
		onClose();
	}

	function failureText(reason: McpImportFailure): string {
		return t(
			reason === 'empty'
				? 'importEmpty'
				: reason === 'stdio'
				? 'importStdio'
				: reason === 'sse'
				? 'importSse'
				: reason === 'oauth'
				? 'importOauth'
				: 'importInvalid'
		);
	}
	function fillFromPaste() {
		const parsed = parseMcpClientConfig(paste);
		if (!parsed.ok) {
			setChoices(null);
			setMessage({ tone: 'err', text: failureText(parsed.reason) });
			return;
		}
		if (parsed.servers.length > 1 && choices === null) {
			setChoices(parsed.servers);
			setChoiceIndex(0);
			setMessage(null);
			return;
		}
		const selected = parsed.servers[Math.min(choiceIndex, parsed.servers.length - 1)];
		if (!selected) return;
		onChange(applyMcpImport(form, selected, mode));
		setHeadersOpen(selected.headers.length > 0 || savedHeaderNames.length > 0);
		setMessage({ tone: 'ok', text: t('importApplied') });
		setEntry('manual');
		setValidation(null);
	}
	function revealField(field: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement) {
		const panel = field.closest<HTMLElement>('[data-section]');
		if (mode === 'edit' && panel) setSection(panel.dataset.section as Section);
		setEntry('manual');
		if (field.closest('[data-mcp-headers]')) setHeadersOpen(true);
		for (let node = field.parentElement; node; node = node.parentElement) {
			if (node instanceof HTMLDetailsElement) node.open = true;
		}
		requestAnimationFrame(() => {
			field.focus();
			field.reportValidity();
		});
	}
	function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const element = event.currentTarget;
		setValidation(null);
		for (const field of Array.from(element.elements)) {
			if (
				(field instanceof HTMLInputElement ||
					field instanceof HTMLTextAreaElement ||
					field instanceof HTMLSelectElement) &&
				!field.checkValidity()
			) {
				revealField(field);
				return;
			}
		}
		const keys = form.headers.map((h) => h.key.trim().toLowerCase()).filter(Boolean);
		let connectionError: string | null = null;
		if (form.slug.trim() === 'builtin') connectionError = t('slugReserved');
		else if (hasUpstreamOAuth && !form.url.trim() && keys.includes('authorization'))
			connectionError = t('upstreamOAuth.disconnectFirst');
		else if (new Set(keys).size !== keys.length) connectionError = t('duplicateHeaders');
		else if (
			form.headers.some(
				(row) =>
					(row.value && !row.key.trim()) ||
					(row.key.trim() && !row.value && (mode === 'create' || !savedHeaderNames.includes(row.key.trim())))
			)
		)
			connectionError = t('headerRequired');
		if (connectionError) {
			setSection('connection');
			setEntry('manual');
			setValidation(connectionError);
			const field = element.querySelector<HTMLInputElement>(
				form.slug.trim() === 'builtin' ? 'input[name="slug"]' : '[data-mcp-headers] input'
			);
			if (field) revealField(field);
			return;
		}
		const pricing = pricingRuleFromDraft(form.pricing);
		if (!pricing.ok) {
			setValidation(t(`pricing.${pricing.error}`));
			const key =
				(['standard', 'chargedFactor', 'meteredFactor'] as const).find(
					(key) =>
						!form.pricing[key].trim() || !Number.isFinite(Number(form.pricing[key])) || Number(form.pricing[key]) < 0
				) ?? 'standard';
			const field = element.querySelector<HTMLInputElement>(`[data-pricing-field="${key}"]`);
			if (field) {
				revealField(field);
			}
			return;
		}
		onSubmit();
	}

	function panelProps(key: Section) {
		if (mode === 'create') return {};
		return {
			id: `${formId}-${key}-panel`,
			role: 'tabpanel',
			'aria-labelledby': `${formId}-${key}-tab`,
			hidden: section !== key,
		};
	}

	const settings = (
		<>
			<section {...panelProps('pricing')} data-section="pricing" className="ui-dialog-card">
				<div className="mb-4">
					<h3 className="ui-section-title">
						<span className="flex h-7 w-7 items-center justify-center rounded-lg bg-amber-50 text-amber-700">
							<CurrencyDollarIcon className="h-4 w-4" aria-hidden="true" />
						</span>
						{t('defaultPrices')}
					</h3>
					<p className="ui-field-hint">{t('pricing.simpleDefaultHint')}</p>
				</div>
				<McpPricingEditor
					layout="rows"
					value={form.pricing}
					currency={currency}
					onChange={(pricing) => onChange({ ...form, pricing })}
				/>
			</section>
			<div {...panelProps('advanced')} data-section="advanced">
				<McpAdvancedSettings form={form} onChange={onChange} />
			</div>
		</>
	);
	return (
		<McpDialog
			width="form"
			navigation={
				mode === 'edit' &&
				entry === 'manual' && (
					<div className="ui-pill-tabs" role="tablist" aria-label={t('settingsSections')}>
						{SECTIONS.map((key, index) => (
							<button
								key={key}
								id={`${formId}-${key}-tab`}
								type="button"
								role="tab"
								aria-selected={section === key}
								aria-controls={`${formId}-${key}-panel`}
								tabIndex={section === key ? 0 : -1}
								disabled={busy}
								onClick={() => setSection(key)}
								onKeyDown={(event) => {
									const offset = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
									const target =
										event.key === 'Home'
											? 0
											: event.key === 'End'
											? SECTIONS.length - 1
											: offset
											? (index + offset + SECTIONS.length) % SECTIONS.length
											: null;
									if (target === null) return;
									event.preventDefault();
									document.getElementById(`${formId}-${SECTIONS[target]}-tab`)?.focus();
									setSection(SECTIONS[target]);
								}}
								className="ui-pill-tab ui-focus"
							>
								{t(`formTabs.${key}`)}
							</button>
						))}
					</div>
				)
			}
			title={mode === 'create' ? t('add') : `${t('editSettings')} · ${form.name}`}
			subtitle={mode === 'create' ? t('createSubtitle') : t('editSubtitle')}
			busy={busy}
			onClose={() => void requestClose()}
			footer={
				entry === 'import' ? (
					<div className="flex flex-wrap justify-end gap-2">
						<Button
							disabled={busy}
							onClick={() => {
								setEntry('manual');
								setMessage(null);
							}}
						>
							{t('createFlow.return')}
						</Button>
						<Button disabled={busy || !paste.trim()} onClick={fillFromPaste} tone="primary">
							{t('importApply')}
						</Button>
					</div>
				) : (
					<div className="flex items-center justify-between gap-3">
						<div className="hidden min-w-0 sm:block">
							<p className="mt-1 text-xs text-gray-500">{t('saveHint')}</p>
						</div>
						<div className="ml-auto flex gap-2">
							<Button disabled={busy} onClick={() => void requestClose()}>
								{common('cancel')}
							</Button>
							<Button type="submit" form={formId} disabled={busy} tone="primary">
								{detecting
									? t('detect.checking')
									: busy
									? common('saving')
									: mode === 'create'
									? t('createServer')
									: common('save')}
							</Button>
						</div>
					</div>
				)
			}
		>
			<div hidden={mode === 'edit' && section !== 'connection'}>
				{message && entry === 'manual' ? (
					<p role="status" className="mb-4 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-700">
						{message.text}
					</p>
				) : null}
				{entry === 'import' ? (
					<div className="ui-dialog-card space-y-4">
						<div>
							<h3 className="ui-section-title">{t('importTitle')}</h3>
							<p className="ui-field-hint">{t('importHint')}</p>
						</div>
						<JsonEditor
							value={paste}
							onValueChange={(next) => {
								setPaste(next);
								setChoices(null);
								setMessage(null);
								setChoiceIndex(0);
							}}
							expect="object"
							hideError={pastingUrl}
							aria-invalid={pastingUrl ? false : undefined}
							showFormatButton={!pastingUrl}
							label={<span className="ui-label mb-0">{t('importConfig')}</span>}
							rows={8}
							placeholder={t('importPlaceholder')}
						/>
						{choices && choices.length > 1 ? (
							<label className="block">
								<span className="ui-label">{t('importPick')}</span>
								<NativeSelect value={choiceIndex} onChange={(e) => setChoiceIndex(Number(e.target.value))}>
									{choices.map((choice, index) => (
										<option key={`${choice.slug}-${index}`} value={index}>
											{choice.name || choice.url}
										</option>
									))}
								</NativeSelect>
							</label>
						) : null}
						{message?.tone === 'err' ? (
							<p role="alert" className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-700">
								{message.text}
							</p>
						) : null}
						<p className="ui-field-hint">{t('importReviewHint')}</p>
					</div>
				) : null}
			</div>
			<form
				id={formId}
				noValidate
				onInput={(event) => {
					const field = event.target;
					if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) field.setCustomValidity('');
					setValidation(null);
				}}
				onSubmit={submit}
			>
				<fieldset hidden={entry === 'import'} disabled={busy || entry === 'import'} className="min-w-0">
					<div {...panelProps('connection')} data-section="connection">
						<McpConnectionEditor
							form={form}
							mode={mode}
							urlMasked={urlMasked}
							savedHeaderNames={savedHeaderNames}
							usingOAuth={hasUpstreamOAuth && !form.url.trim()}
							headersOpen={headersOpen}
							onToggleHeaders={() => setHeadersOpen(!headersOpen)}
							onImport={() => {
								setMessage(null);
								setValidation(null);
								setEntry('import');
							}}
							onChange={onChange}
						/>
					</div>
					{mode === 'edit' ? (
						settings
					) : (
						<details className="group mt-4">
							<summary className="ui-focus flex cursor-pointer list-none items-center gap-2 rounded-xl border border-gray-200 bg-white px-5 py-4 text-sm font-medium text-gray-800 [&::-webkit-details-marker]:hidden">
								<AdjustmentsHorizontalIcon className="h-4 w-4 shrink-0 text-gray-500" aria-hidden="true" />
								{t('createFlow.options')}
								<ChevronDownIcon className="ml-auto h-4 w-4 shrink-0 group-open:rotate-180" aria-hidden="true" />
							</summary>
							<div className="mt-3 space-y-3">{settings}</div>
						</details>
					)}
					{validation ? (
						<p role="alert" className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-700">
							{validation}
						</p>
					) : null}
				</fieldset>
			</form>
		</McpDialog>
	);
}
