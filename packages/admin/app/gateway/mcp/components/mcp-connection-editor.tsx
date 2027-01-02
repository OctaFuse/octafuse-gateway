'use client';

import { Button, Field, Input, Textarea } from '@/components/ui/controls';
import { slugFromMcpName } from '@/lib/mcp-config-import';
import { useId, useState } from 'react';
import {
	ArrowDownTrayIcon,
	ChevronDownIcon,
	EyeIcon,
	EyeSlashIcon,
	KeyIcon,
	PlusIcon,
	Squares2X2Icon,
	TrashIcon,
} from '@heroicons/react/24/outline';
import { useTranslations } from 'next-intl';
import type { ServerForm } from '../mcp-types';

export function McpConnectionEditor({
	form,
	mode,
	urlMasked,
	savedHeaderNames,
	usingOAuth,
	headersOpen,
	onToggleHeaders,
	onImport,
	onOpenCatalog,
	onChange,
}: {
	form: ServerForm;
	mode: 'create' | 'edit';
	urlMasked?: string;
	savedHeaderNames: string[];
	usingOAuth: boolean;
	headersOpen: boolean;
	onToggleHeaders: () => void;
	onImport: () => void;
	onOpenCatalog?: () => void;
	onChange: (form: ServerForm) => void;
}) {
	const t = useTranslations('mcp');
	const id = useId();
	const creating = mode === 'create';
	const [visible, setVisible] = useState(false);
	const [slugEdited, setSlugEdited] = useState(Boolean(form.slug));
	const headerCount = form.headers.filter((row) => row.key.trim()).length;
	const removedHeaders = savedHeaderNames.filter((key) => !form.headers.some((row) => row.key.trim() === key));
	const urlHint = !creating
		? t('urlKeep')
		: headerCount
		? t('createFlow.staticHint')
		: /[?#]/.test(form.url)
		? t('createFlow.oauthUrlHint')
		: t('createFlow.urlHint');
	const required = (
		<span className="text-red-500" aria-hidden="true">
			*
		</span>
	);
	return (
		<section className="ui-dialog-card space-y-4">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h3 className="ui-section-title">{t('connectionSettings')}</h3>
				<div className="flex flex-wrap items-center gap-2">
					{creating && onOpenCatalog ? (
						<Button
							controlSize="dense"
							onClick={() => {
								setVisible(false);
								onOpenCatalog();
							}}
						>
							<Squares2X2Icon className="h-4 w-4" aria-hidden="true" />
							{t('presets.pickFromCatalog')}
						</Button>
					) : null}
					<Button
						controlSize="dense"
						onClick={() => {
							setVisible(false);
							onImport();
						}}
					>
						<ArrowDownTrayIcon className="h-4 w-4" aria-hidden="true" />
						{t('importTitle')}
					</Button>
				</div>
			</div>
			<Field
				label={
					<>
						{t('url')} {creating && required}
					</>
				}
				htmlFor={`${id}-url`}
			>
				<Input
					id={`${id}-url`}
					className="font-mono"
					type="url"
					pattern="https?://.+"
					maxLength={2048}
					required={creating}
					value={form.url}
					placeholder={creating ? 'https://example.com/mcp' : urlMasked}
					aria-describedby={`${id}-url-hint`}
					onChange={(e) => onChange({ ...form, url: e.target.value })}
				/>
				<p id={`${id}-url-hint`} className="ui-field-hint">
					{urlHint}
				</p>
			</Field>
			<div className="grid gap-4 sm:grid-cols-2">
				<Field
					label={
						<>
							{t('name')} {required}
						</>
					}
					htmlFor={`${id}-name`}
				>
					<Input
						id={`${id}-name`}
						required
						maxLength={120}
						value={form.name}
						placeholder={t('namePlaceholder')}
						onChange={(event) => {
							const name = event.target.value;
							onChange({ ...form, name, slug: creating && !slugEdited ? slugFromMcpName(name) : form.slug });
						}}
					/>
				</Field>
				<Field
					label={
						<>
							{t('slug')} {required}
						</>
					}
					htmlFor={`${id}-slug`}
				>
					<Input
						id={`${id}-slug`}
						name="slug"
						className="font-mono"
						required
						pattern={'[a-z0-9]([a-z0-9\\-]{0,38}[a-z0-9])?'}
						maxLength={40}
						readOnly={!creating}
						value={form.slug}
						placeholder="my-mcp"
						title={t('slugHint')}
						aria-describedby={`${id}-slug-hint`}
						onChange={(event) => {
							setSlugEdited(true);
							onChange({ ...form, slug: event.target.value });
						}}
					/>
					<p id={`${id}-slug-hint`} className="ui-field-hint break-words">
						{creating && (!form.slug || form.slug !== slugFromMcpName(form.slug))
							? t('slugHint')
							: t('createFlow.path', { path: `/mcp/${form.slug}` })}
					</p>
				</Field>
			</div>
			<Field label={t('description')} htmlFor={`${id}-description`}>
				<Textarea
					id={`${id}-description`}
					maxLength={2000}
					value={form.description}
					placeholder={t('descriptionPlaceholder')}
					onChange={(e) => onChange({ ...form, description: e.target.value })}
					rows={2}
				/>
			</Field>
			<div className="border-t border-gray-100 pt-4">
				<button
					type="button"
					aria-expanded={headersOpen}
					aria-controls={`${id}-headers`}
					className="ui-focus flex w-full items-center gap-2 rounded-md text-left text-sm font-medium text-gray-800"
					onClick={() => {
						setVisible(false);
						onToggleHeaders();
					}}
				>
					<KeyIcon className="h-4 w-4 shrink-0 text-gray-500" aria-hidden="true" />
					{t(usingOAuth ? 'workspace.extraHeaders' : 'createFlow.headers')}
					{headerCount > 0 && <span className="text-xs text-gray-500">{headerCount}</span>}
					<ChevronDownIcon
						className={`ml-auto h-4 w-4 shrink-0 ${headersOpen ? 'rotate-180' : ''}`}
						aria-hidden="true"
					/>
				</button>
				<div id={`${id}-headers`} data-mcp-headers hidden={!headersOpen} className="mt-4">
					<div className="mb-1.5 flex items-center justify-between gap-2">
						<h4 className="ui-label mb-0">{t(usingOAuth ? 'workspace.extraHeaders' : 'headers')}</h4>
						<button
							type="button"
							onClick={() => setVisible(!visible)}
							aria-label={t(visible ? 'hide' : 'reveal')}
							className="inline-flex items-center gap-1.5 text-xs text-gray-500 hover:text-gray-900"
						>
							{visible ? (
								<EyeSlashIcon className="h-4 w-4" aria-hidden="true" />
							) : (
								<EyeIcon className="h-4 w-4" aria-hidden="true" />
							)}
							{t(visible ? 'hide' : 'showValues')}
						</button>
					</div>
					<p className="mb-3 text-xs leading-5 text-gray-500">
						{t(usingOAuth ? 'workspace.extraHeadersHint' : mode === 'edit' ? 'headerEditHint' : 'headerHint')}
					</p>
					<div className="space-y-2">
						{form.headers.map((row, index) => (
							<div key={index} className="flex items-start gap-2">
								<div className="grid min-w-0 flex-1 gap-2 sm:grid-cols-[minmax(141px,2fr)_minmax(0,3fr)]">
									<Input
										className="font-mono"
										aria-label={t('headerKey')}
										value={row.key}
										placeholder={usingOAuth ? 'X-Workspace' : 'Authorization'}
										onChange={(e) =>
											onChange({
												...form,
												headers: form.headers.map((item, i) => (i === index ? { ...item, key: e.target.value } : item)),
											})
										}
									/>
									<Input
										className="font-mono"
										aria-label={t('headerValue')}
										type={visible ? 'text' : 'password'}
										autoComplete="off"
										maxLength={4096}
										value={row.value}
										placeholder={
											mode === 'edit' && savedHeaderNames.includes(row.key) ? t('headerKeep') : t('headerValue')
										}
										onChange={(e) =>
											onChange({
												...form,
												headers: form.headers.map((item, i) =>
													i === index ? { ...item, value: e.target.value } : item
												),
											})
										}
									/>
								</div>
								<button
									type="button"
									aria-label={t('removeHeader')}
									title={t('removeHeader')}
									onClick={() => onChange({ ...form, headers: form.headers.filter((_, i) => i !== index) })}
									className="mt-1 rounded-lg p-2 text-gray-400 hover:bg-red-50 hover:text-red-600"
								>
									<TrashIcon className="h-4 w-4" aria-hidden="true" />
								</button>
							</div>
						))}
					</div>
					<button
						type="button"
						disabled={form.headers.length >= 20}
						onClick={() => onChange({ ...form, headers: [...form.headers, { key: '', value: '' }] })}
						className="mt-3 inline-flex items-center gap-1.5 text-xs font-medium text-gray-800 hover:underline disabled:opacity-50"
					>
						<PlusIcon className="h-4 w-4" aria-hidden="true" />
						{t('addHeader')}
					</button>
				</div>
				{removedHeaders.length ? (
					<p role="status" className="mt-3 rounded-lg bg-amber-50 p-3 text-xs leading-5 text-amber-800">
						{t('removedHeadersWarning', { names: removedHeaders.join(', ') })}
					</p>
				) : null}
			</div>
		</section>
	);
}
