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
		<section className="space-y-5">
			<div>
				<p className="mt-1 text-xs leading-5 text-gray-500">{t('advancedHint')}</p>
			</div>
			<div className="grid gap-4 sm:grid-cols-2">
				<label className="text-sm text-gray-700">
					{t('timeout')}
					<Input
						className="mt-2"
						type="number"
						required
						min={1000}
						max={120000}
						step={1}
						value={form.timeoutMs}
						onChange={(e) => onChange({ ...form, timeoutMs: e.target.value })}
					/>
					<span className="mt-1 block text-xs text-gray-400">{t('timeoutHint')}</span>
				</label>
				<label className="text-sm text-gray-700">
					{t('maxBytes')}
					<Input
						className="mt-2"
						type="number"
						required
						min={1000}
						max={8000000}
						step={1}
						value={form.maxResponseBytes}
						onChange={(e) => onChange({ ...form, maxResponseBytes: e.target.value })}
					/>
					<span className="mt-1 block text-xs text-gray-400">{t('maxBytesHint')}</span>
				</label>
			</div>
		</section>
	);
}
