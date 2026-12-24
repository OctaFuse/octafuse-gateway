'use client';

import { Button, Checkbox, IconButton, Input } from '@/components/ui/controls';
import { JsonEditor, JsonFormatButton, useJsonEditor } from '@/components/json-editor';
import {
	CodeBracketIcon,
	DocumentTextIcon,
	PlusIcon,
	TrashIcon,
} from '@heroicons/react/24/outline';
import { useTranslations } from 'next-intl';
import { editorPanelClass, RouteEditorSectionHeader } from './route-editor-ui';
import type { RouteModalProps } from './route-modal-types';

type Props = Pick<RouteModalProps, 'formData' | 'onFormChange'>;

export function RouteRequestFields({ formData, onFormChange }: Props) {
	const t = useTranslations('routes.modal');
	const bodyEditor = useJsonEditor(formData.custom_params_json, 'object');

	return (
		<div id="route-custom-params" className="grid min-h-full items-stretch gap-4 lg:h-full lg:min-h-0 lg:grid-cols-2">
			<section className={`${editorPanelClass} flex flex-col overflow-hidden lg:min-h-0`}>
				<RouteEditorSectionHeader icon={CodeBracketIcon}
					title={t('customHeaders')}
					description={t('editor.headersDescription')}
					className="min-h-20 shrink-0"
					action={
						<Button tone="quiet" controlSize="dense"
							onClick={() =>
								onFormChange({
									...formData,
									custom_headers: [...formData.custom_headers, { name: '', value: '' }],
								})
							}
						>
							<PlusIcon className="h-3.5 w-3.5" aria-hidden />
							{t('customHeadersAdd')}
						</Button>
					}
				/>
				<div className="flex min-h-24 flex-1 flex-col p-5 lg:min-h-0 lg:overflow-y-auto">
					{formData.custom_headers.length ? (
						<div className="space-y-2">
							<div
								aria-hidden
								className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_2.25rem] gap-2 px-1 pb-1 text-xs font-medium text-gray-500"
							>
								<span>{t('customHeadersName')}</span>
								<span>{t('customHeadersValue')}</span>
							</div>
							{formData.custom_headers.map((row, index) => (
								<div
									key={index}
									className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_2.25rem] items-center gap-2"
								>
									<Input
										type="text"
										value={row.name}
										onChange={(e) =>
											onFormChange({
												...formData,
												custom_headers: formData.custom_headers.map((item, i) =>
													i === index ? { ...item, name: e.target.value } : item
												),
											})
										}
										controlSize="compact" className="font-mono placeholder:text-zinc-400"
										placeholder={t('customHeadersNamePlaceholder')}
										aria-label={t('customHeadersName')}
										autoComplete="off"
										spellCheck={false}
									/>
									<Input
										type="text"
										value={row.value}
										onChange={(e) =>
											onFormChange({
												...formData,
												custom_headers: formData.custom_headers.map((item, i) =>
													i === index ? { ...item, value: e.target.value } : item
												),
											})
										}
										controlSize="compact" className="font-mono placeholder:text-zinc-400"
										placeholder={t('customHeadersValuePlaceholder')}
										aria-label={t('customHeadersValue')}
										autoComplete="off"
										spellCheck={false}
									/>
									<IconButton controlSize="compact" tone="danger"
										onClick={() =>
											onFormChange({
												...formData,
												custom_headers: formData.custom_headers.filter((_, i) => i !== index),
											})
										}
										aria-label={t('customHeadersRemove')}
										title={t('customHeadersRemove')}
									>
										<TrashIcon className="h-4 w-4" aria-hidden />
									</IconButton>
								</div>
							))}
						</div>
					) : (
						<div className="flex min-h-36 flex-1 items-center justify-center px-5 text-center text-xs leading-5 text-gray-400 lg:min-h-52">
							{t('editor.headersEmpty')}
						</div>
					)}
				</div>
				<OverrideOption
					label={t('customBodyForceOverride')}
					checked={formData.custom_params_force_override_headers}
					onChange={(checked) => onFormChange({ ...formData, custom_params_force_override_headers: checked })}
					hint={
						formData.custom_params_force_override_headers
							? t('customHeadersHintForceOverride')
							: t('customHeadersHint')
					}
				/>
			</section>
			<section className={`${editorPanelClass} flex flex-col overflow-hidden lg:min-h-0`}>
				<RouteEditorSectionHeader icon={DocumentTextIcon}
					title={t('customBody')}
					description={t('editor.bodyDescription')}
					className="min-h-20 shrink-0"
					action={
						<JsonFormatButton
							canFormat={bodyEditor.canFormat}
							onFormat={() => {
								if (bodyEditor.formattedValue != null) {
									onFormChange({ ...formData, custom_params_json: bodyEditor.formattedValue });
								}
							}}
						/>
					}
				/>
				<div className="flex min-h-64 flex-1 flex-col p-5 lg:min-h-0">
					<JsonEditor
						rows={8}
						value={formData.custom_params_json}
						onValueChange={(next) => onFormChange({ ...formData, custom_params_json: next })}
						expect="object"
						editorState={bodyEditor}
						containerClassName="min-h-60 flex-1 lg:min-h-0"
						textareaClassName="min-h-60 flex-1 resize-y lg:min-h-0 lg:resize-none"
						placeholder={t('customParamsPlaceholder')}
						aria-label={t('customBody')}
					/>
				</div>
				<OverrideOption
					label={t('customBodyForceOverride')}
					checked={formData.custom_params_force_override_body}
					onChange={(checked) => onFormChange({ ...formData, custom_params_force_override_body: checked })}
					hint={
						formData.custom_params_force_override_body
							? t('customBodyHintForceOverride')
							: t('customBodyHint')
					}
				/>
			</section>
		</div>
	);
}

function OverrideOption({
	label,
	checked,
	onChange,
	hint,
}: {
	label: string;
	checked: boolean;
	onChange: (checked: boolean) => void;
	hint: string;
}) {
	return (
		<div
			className={`min-h-24 shrink-0 border-t px-5 py-4 ${
				checked ? 'border-amber-200 bg-amber-50/60' : 'border-slate-200 bg-slate-50'
			}`}
		>
			<label
				className={`inline-flex cursor-pointer items-center gap-2 text-xs font-medium ${
					checked ? 'text-amber-800' : 'text-gray-700'
				}`}
			>
				<Checkbox
					checked={checked}
					onChange={(e) => onChange(e.target.checked)}
				/>
				{label}
			</label>
			<p className="mt-1.5 text-xs leading-5 text-gray-500">{hint}</p>
		</div>
	);
}
