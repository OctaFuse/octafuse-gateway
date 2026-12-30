'use client';

import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import {
	CheckIcon,
	ChevronDownIcon,
	ClipboardDocumentIcon,
	ExclamationTriangleIcon,
	LinkIcon,
	PlusIcon,
} from '@heroicons/react/24/outline';
import { Button } from '@/components/ui/controls';
import { useFeedback } from '@/components/feedback';
import { mcpConnectEndpoint } from '../mcp-connect-guide-utils';

const steps = ['configure', 'sync', 'review', 'connect'] as const;

export function McpSetupStart({ canWrite, onCreate }: { canWrite: boolean; onCreate: () => void }) {
	const t = useTranslations('mcp');
	return (
		<section className="admin-content-panel rounded-xl border border-gray-200 bg-white p-5 sm:p-8">
			<div className="flex flex-wrap items-center justify-between gap-4">
				<div>
					<h2 className="text-lg font-semibold text-gray-950">{t('setup.first')}</h2>
					<p className="mt-1.5 text-sm leading-6 text-gray-500">{t(canWrite ? 'setup.intro' : 'setup.readOnly')}</p>
				</div>
				{canWrite && (
					<Button tone="primary" onClick={onCreate}>
						<PlusIcon className="h-4 w-4" aria-hidden="true" />
						{t('add')}
					</Button>
				)}
			</div>
			<ol className="mt-6 grid gap-5 border-t border-gray-100 pt-6 sm:grid-cols-2 xl:grid-cols-4">
				{steps.map((key, index) => (
					<li key={key} className="flex items-start gap-3">
						<span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-teal-50 text-xs font-semibold text-teal-700">
							{index + 1}
						</span>
						<div>
							<h3 className="ui-section-title">{t(`setup.${key}`)}</h3>
							<p className="mt-1 text-sm leading-6 text-gray-500">{t(`setup.${key}Hint`)}</p>
						</div>
					</li>
				))}
			</ol>
		</section>
	);
}

export function McpSetupSteps({ current }: { current: 0 | 1 | 2 }) {
	const t = useTranslations('mcp.setup');
	return (
		<ol className="grid grid-cols-2 gap-x-3 gap-y-2 text-xs sm:flex sm:flex-wrap sm:gap-x-4" aria-label={t('steps')}>
			{steps.map((key, index) => (
				<li
					key={key}
					aria-current={index === current ? 'step' : undefined}
					className={`flex items-center gap-2 ${index === current ? 'font-semibold text-teal-800' : 'text-gray-500'}`}
				>
					<span
						className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full ${
							index < current
								? 'bg-teal-50 text-teal-700'
								: index === current
								? 'bg-teal-700 text-white'
								: 'bg-gray-100'
						}`}
					>
						{index < current ? <CheckIcon aria-hidden="true" className="h-3.5 w-3.5" /> : index + 1}
					</span>
					{t(key)}
				</li>
			))}
		</ol>
	);
}

export function McpFailure({
	title,
	hint,
	error,
	time,
	action,
}: {
	title: string;
	hint: string;
	error: string;
	time?: string;
	action?: ReactNode;
}) {
	const t = useTranslations('mcp.workspace');
	return (
		<div className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-red-200 bg-red-50/70 p-3">
			<div className="flex min-w-0 flex-1 basis-64 gap-2.5">
				<ExclamationTriangleIcon className="mt-0.5 h-4 w-4 shrink-0 text-red-700" aria-hidden="true" />
				<div className="min-w-0">
					<div role="alert">
						<div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
							<h4 className="text-sm font-semibold text-red-800">{title}</h4>
							{time && <span className="text-xs text-gray-600">{time}</span>}
						</div>
						<p className="mt-1 text-sm leading-5 text-gray-700">{hint}</p>
					</div>
					<details className="group mt-2 text-xs">
						<summary className="ui-focus inline-flex cursor-pointer list-none items-center gap-1 rounded font-medium text-red-800 hover:underline [&::-webkit-details-marker]:hidden">
							{t('errorDetails')}
							<ChevronDownIcon className="h-3.5 w-3.5 group-open:rotate-180" aria-hidden="true" />
						</summary>
						<p className="mt-1 whitespace-pre-wrap font-mono leading-5 text-gray-700 [overflow-wrap:anywhere]">
							{error}
						</p>
					</details>
				</div>
			</div>
			{action}
		</div>
	);
}

export function McpPublishedAccess({
	slug,
	proxyBaseUrl,
	count,
	primary,
	onConnect,
	onTest,
	busy,
}: {
	slug: string;
	proxyBaseUrl: string;
	count: number;
	primary: boolean;
	onConnect: (scope: string) => void;
	onTest: () => void;
	busy: boolean;
}) {
	const t = useTranslations('mcp');
	const { notify } = useFeedback();
	async function copy(url: string) {
		try {
			await navigator.clipboard.writeText(url);
			notify('success', t('connectGuide.copied'));
		} catch {
			notify('error', t('connectGuide.copyFailed'));
		}
	}
	return (
		<details className="group border-t border-gray-100 px-4 py-3 sm:px-5">
			<summary className="ui-focus flex cursor-pointer list-none flex-wrap items-center gap-2 rounded text-sm font-medium text-teal-800 [&::-webkit-details-marker]:hidden">
				<LinkIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
				{t('setup.connect')}
				<span className="text-xs font-normal text-gray-600">{t('setup.listLive', { count })}</span>
				<ChevronDownIcon className="h-4 w-4 group-open:rotate-180" aria-hidden="true" />
			</summary>
			<div className="mt-3 grid gap-3 xl:grid-cols-2">
				{['', slug].map((scope) => {
					const url = proxyBaseUrl ? mcpConnectEndpoint(proxyBaseUrl, scope) : '';
					const label = t(scope ? 'setup.only' : 'setup.all');
					return (
						<div key={scope} className="flex min-w-0 items-center justify-between gap-2 rounded-lg bg-gray-50 p-2.5">
							{url && (
								<div className="flex min-w-0 items-center gap-1">
									<code className="min-w-0 font-mono text-xs leading-5 text-gray-700 [overflow-wrap:anywhere]">
										{proxyBaseUrl}
										<wbr />
										{mcpConnectEndpoint('', scope)}
									</code>
									<button
										type="button"
										onClick={() => void copy(url)}
										aria-label={t('workspace.copyEndpoint') + ' · ' + label}
										title={t('workspace.copyEndpoint')}
										className="ui-focus shrink-0 rounded-md p-1 text-gray-500 hover:bg-gray-200"
									>
										<ClipboardDocumentIcon className="h-4 w-4" aria-hidden="true" />
									</button>
								</div>
							)}
							<Button
								controlSize="dense"
								className="max-w-full shrink-0"
								tone={!scope && primary ? 'primary' : 'secondary'}
								onClick={() => onConnect(scope)}
							>
								{label}
							</Button>
						</div>
					);
				})}
			</div>
			<div className="mt-3 flex flex-wrap items-center justify-between gap-2">
				<p className="text-xs leading-5 text-gray-500">{t('setup.connectHint')}</p>
				<button
					type="button"
					disabled={busy}
					onClick={onTest}
					className="ui-focus text-xs font-medium text-teal-700 hover:underline"
				>
					{t('catalogTest.title')}
				</button>
			</div>
		</details>
	);
}
