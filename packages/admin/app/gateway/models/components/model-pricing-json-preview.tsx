'use client';

import { Button, Textarea } from '@/components/ui/controls';
import { ClipboardDocumentIcon, CheckIcon } from '@heroicons/react/24/outline';
import { useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import type { formatCatalogPricingProfilePreview } from '@/lib/pricing-tiers-draft';

export function ModelPricingJsonPreview({
	preview,
}: {
	preview: ReturnType<typeof formatCatalogPricingProfilePreview>;
}) {
	const t = useTranslations('models.modal');
	const tCommon = useTranslations('common');
	const textRef = useRef<HTMLTextAreaElement>(null);
	const [result, setResult] = useState<{
		text: string;
		state: 'copied' | 'failed';
	} | null>(null);
	const state = result?.text === preview.text ? result.state : 'idle';
	const copy = async () => {
		try {
			await navigator.clipboard.writeText(preview.text);
			setResult({ text: preview.text, state: 'copied' });
		} catch {
			textRef.current?.focus();
			textRef.current?.select();
			setResult({ text: preview.text, state: 'failed' });
		}
	};
	return (
		<div className="flex min-h-80 flex-1 flex-col gap-4">
			<div className="flex items-start justify-between gap-4">
				<div>
					<h3 className="text-sm font-medium text-gray-800">
						{t('viewPricingProfileJson')}
					</h3>
					<p className="mt-1 text-xs leading-5 text-gray-500">
						{t('pricingJsonHint')}
					</p>
				</div>
				<Button
					onClick={() => void copy()}
					disabled={!preview.ok}
					controlSize="compact"
				>
					{state === 'copied' ? (
						<CheckIcon className="h-3.5 w-3.5 text-emerald-600" aria-hidden />
					) : (
						<ClipboardDocumentIcon className="h-3.5 w-3.5" aria-hidden />
					)}
					{state === 'copied' ? tCommon('copied') : tCommon('copy')}
				</Button>
			</div>
			{state === 'failed' ? (
				<p role="status" className="text-xs text-amber-700">
					{t('jsonCopyFailed')}
				</p>
			) : null}
			<Textarea
				className={`min-h-80 flex-1 resize-y font-mono text-xs leading-6 ${
					preview.ok ? 'text-gray-800' : 'text-red-600'
				}`}
				ref={textRef}
				readOnly
				spellCheck={false}
				aria-label={t('viewPricingProfileJson')}
				value={preview.text}
			/>
		</div>
	);
}
