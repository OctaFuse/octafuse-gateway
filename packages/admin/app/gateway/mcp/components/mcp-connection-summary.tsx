'use client';

import { useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import {
	CheckCircleIcon,
	ChevronDownIcon,
	EyeIcon,
	EyeSlashIcon,
	KeyIcon,
	SignalIcon,
} from '@heroicons/react/24/outline';
import { Button } from '@/components/ui/controls';
import { JsonViewer } from '@/components/json-viewer';
import { useAdminPagePermissions } from '@/lib/admin-page-permissions';
import type { ServerSummary } from '../mcp-types';
import { hasStaticAuthorization, needsUpstreamAuthorization } from '../mcp-upstream-oauth';
import { McpFailure } from './mcp-setup';
import { McpUpstreamOAuth } from './mcp-upstream-oauth';

export function McpConnectionSummary({
	server,
	busy,
	action,
	revealed,
	testResult,
	onTest,
	onAuthorize,
	onDisconnect,
	onReveal,
}: {
	server: ServerSummary;
	busy: boolean;
	action: string | null;
	revealed: { url: string; authHeaders: Record<string, string> } | null;
	testResult: { ok: boolean; message: string } | null;
	onTest: () => void;
	onAuthorize: () => void;
	onDisconnect: () => void;
	onReveal: () => void;
}) {
	const t = useTranslations('mcp');
	const title = useId();
	const oauthInfo = useId();
	const [oauthOpen, setOauthOpen] = useState(false);
	const permissions = useAdminPagePermissions();
	const canWrite = permissions.includes('mcp.write');
	const canReveal = permissions.includes('mcp.secrets.read');
	const auth = server.upstreamOAuth;
	const status = auth?.status ?? 'disconnected';
	const needsAuth = needsUpstreamAuthorization(auth);
	const hasHeaders = server.authHeaderNames.length > 0;
	const hasOAuth = status !== 'disconnected';
	const showOAuthInfo = hasOAuth && status !== 'required';
	const urlHasParameters = /[?#]/.test(server.urlMasked);
	const canAuthorize = canWrite && !hasStaticAuthorization(server) && !urlHasParameters;
	const offerOAuth = !hasOAuth && !hasHeaders && (server.lastSyncError || testResult?.ok === false);
	const testFailed = testResult?.ok === false;
	const showInlineTest = canWrite && (status === 'required' || Boolean(server.lastSyncError) || testFailed);
	const testLabel =
		action === 'oauth:detect'
			? 'detect.checking'
			: status === 'required'
			? 'detect.retry'
			: action?.startsWith('test:')
			? 'testing'
			: 'test';
	const authorize = canAuthorize && (
		<Button controlSize="compact" disabled={busy} tone={needsAuth ? 'primary' : 'secondary'} onClick={onAuthorize}>
			<KeyIcon className="h-4 w-4" aria-hidden="true" />
			{t(status === 'reauthorize' ? 'upstreamOAuth.reauthorize' : 'upstreamOAuth.action')}
		</Button>
	);
	const reveal = canReveal && (
		<button
			type="button"
			disabled={busy}
			onClick={onReveal}
			className="ui-focus inline-flex shrink-0 items-center gap-1 rounded text-xs font-medium text-gray-600 hover:underline disabled:opacity-50"
		>
			{revealed ? (
				<EyeSlashIcon className="h-4 w-4" aria-hidden="true" />
			) : (
				<EyeIcon className="h-4 w-4" aria-hidden="true" />
			)}
			{t(revealed ? 'hide' : 'reveal')}
		</button>
	);
	const headers = hasHeaders && (
		<div className="min-w-0 space-y-2">
			<div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
				<span className="min-w-[4em] text-gray-500">{t(hasOAuth ? 'workspace.extraHeaders' : 'headers')}</span>
				<span className="break-all font-mono text-gray-900">{server.authHeaderNames.join(', ')}</span>
				{reveal}
			</div>
			{canReveal && revealed && <JsonViewer value={revealed.authHeaders} copyable codeClassName="max-h-64" />}
		</div>
	);
	return (
		<section aria-labelledby={title} className="space-y-3 border-t border-gray-100 px-4 py-4 sm:px-5">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="flex flex-wrap items-center gap-3">
					<h3 className="ui-section-title" id={title}>
						{t('connectionSettings')}
					</h3>
					{showOAuthInfo && (
						<button
							type="button"
							aria-expanded={oauthOpen}
							aria-controls={oauthInfo}
							className={`ui-focus inline-flex items-center gap-1 rounded-full px-2 py-1 text-xs font-medium hover:underline ${
								status === 'connected' ? 'bg-teal-50 text-teal-800' : 'bg-amber-50 text-amber-800'
							}`}
							onClick={() => setOauthOpen(!oauthOpen)}
						>
							{status === 'connected' && <CheckCircleIcon className="h-4 w-4" aria-hidden="true" />}
							{t(
								status === 'connected'
									? 'upstreamOAuth.connected'
									: status === 'pending'
									? 'upstreamOAuth.status.pending'
									: 'upstreamOAuth.title'
							)}
							<ChevronDownIcon aria-hidden="true" className={`h-3.5 w-3.5 ${oauthOpen ? 'rotate-180' : ''}`} />
						</button>
					)}
				</div>
				<div className="flex flex-wrap items-center gap-2">
					{offerOAuth && authorize}
					{showInlineTest && (
						<Button controlSize="compact" disabled={busy} onClick={onTest}>
							<SignalIcon className="h-4 w-4" aria-hidden="true" />
							{t(testLabel)}
						</Button>
					)}
				</div>
			</div>
			<div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
				<span className="text-gray-500">{t('url')}</span>
				<code className="min-w-0 break-all leading-5 text-gray-900">
					{canReveal && revealed ? revealed.url : server.urlMasked}
				</code>
				{!hasHeaders && server.urlMasked.includes('***') && reveal}
			</div>
			{!hasOAuth && headers}
			{showOAuthInfo && (
				<div id={oauthInfo} hidden={!oauthOpen}>
					<McpUpstreamOAuth server={server} busy={busy} onAuthorize={onAuthorize} onDisconnect={onDisconnect} />
				</div>
			)}
			<details className="group text-xs">
				<summary className="ui-focus inline-flex cursor-pointer list-none items-center gap-1 rounded font-medium text-gray-600 hover:text-gray-950 [&::-webkit-details-marker]:hidden">
					{t('advancedSettings')}
					<ChevronDownIcon aria-hidden="true" className="h-3.5 w-3.5 group-open:rotate-180" />
				</summary>
				<div className="mt-2 space-y-3 rounded-lg bg-gray-50 p-3">
					<dl className="flex flex-wrap gap-x-6 gap-y-2 text-gray-500">
						<div className="flex flex-wrap gap-2">
							<dt>{t('timeout')}</dt>
							<dd className="font-mono text-gray-900">{server.timeoutMs.toLocaleString()}</dd>
						</div>
						<div className="flex flex-wrap gap-2">
							<dt>{t('maxBytes')}</dt>
							<dd className="font-mono text-gray-900">{server.maxResponseBytes.toLocaleString()}</dd>
						</div>
					</dl>
					{hasOAuth && headers}
					{!hasOAuth && !hasHeaders && urlHasParameters && (
						<p className="ui-field-hint">{t('createFlow.oauthUrlHint')}</p>
					)}
				</div>
			</details>
			{needsAuth && !testFailed && (
				<div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 p-3">
					<div className="min-w-0 flex-1 basis-64">
						<h4 className="text-sm font-semibold text-amber-950">
							{t(status === 'reauthorize' ? 'upstreamOAuth.status.reauthorize' : 'setup.authorizeTitle')}
						</h4>
						<p className="mt-1 text-xs leading-5 text-amber-900">
							{t(canAuthorize ? 'setup.authorizeHint' : 'setup.readOnly')}
						</p>
					</div>
					{authorize}
				</div>
			)}
			{testResult &&
				(testResult.ok ? (
					<p role="status" className="flex items-start gap-2 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">
						<CheckCircleIcon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
						{testResult.message}
					</p>
				) : (
					<McpFailure
						title={t('workspace.testFailed')}
						hint={t(needsAuth ? 'workspace.testAuth' : 'workspace.testHint')}
						error={testResult.message}
						action={needsAuth && authorize}
					/>
				))}
		</section>
	);
}
