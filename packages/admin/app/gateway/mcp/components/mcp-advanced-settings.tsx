'use client';
import { Input } from '@/components/ui/controls';
import { useTranslations } from 'next-intl';
import type { ServerForm } from '../mcp-types';
export function McpAdvancedSettings({
	form,
	onChange,
}: {
	form: ServerForm;
	onChange: (form: ServerForm) => void;
}) {
	const t = useTranslations('mcp');
	return (
		<section className="ui-dialog-card space-y-4">
			<p className="text-xs leading-5 text-gray-500">{t('advancedHint')}</p>
			<div className="grid gap-4 sm:grid-cols-2">
				<label className="block">
					<span className="ui-label">{t('timeout')}</span>
					<Input
						type="number"
						required
						min={1000}
						max={120000}
						step={1}
						value={form.timeoutMs}
						onChange={(e) => onChange({ ...form, timeoutMs: e.target.value })}
					/>
					<span className="ui-field-hint block">{t('timeoutHint')}</span>
				</label>
				<label className="block">
					<span className="ui-label">{t('maxBytes')}</span>
					<Input
						type="number"
						required
						min={1000}
						max={8000000}
						step={1}
						value={form.maxResponseBytes}
						onChange={(e) => onChange({ ...form, maxResponseBytes: e.target.value })}
					/>
					<span className="ui-field-hint block">{t('maxBytesHint')}</span>
				</label>
			</div>
		</section>
	);
}
