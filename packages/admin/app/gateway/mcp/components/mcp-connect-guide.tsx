'use client';

import { type ReactNode, useId, useState } from 'react';
import Link from 'next/link';
import {
	ArrowTopRightOnSquareIcon,
	ChevronDownIcon,
	CheckCircleIcon,
	KeyIcon,
	PencilSquareIcon,
	ShieldCheckIcon,
	ClipboardDocumentIcon,
	CodeBracketIcon,
} from '@heroicons/react/24/outline';
import { useTranslations } from 'next-intl';
import { useFeedback } from '@/components/feedback';
import { HighlightedCode } from '@/components/highlighted-code';
import { ProxyConnectionHint } from '@/components/proxy-connection-hint';
import { useProxyBaseUrlInput } from '@/components/proxy-connection-provider';
import { Button, Field, IconButton, Input, NativeSelect } from '@/components/ui/controls';
import { useAdminPagePermissions } from '@/lib/admin-page-permissions';
import type { ServerSummary } from '../mcp-types';
import { mcpProxyBaseUrl } from '../mcp-catalog-test-utils';
import {
	MCP_CONNECT_CLIENTS,
	MCP_KEY_ENV_NAME,
	MCP_KEY_PLACEHOLDER,
	MCP_OAUTH_CONNECT_CLIENTS,
	buildMcpConnectSnippets,
	buildMcpOAuthSnippets,
	mcpConnectEndpoint,
	mcpConnectServerName,
	type McpConnectClient,
	type McpConnectSnippet,
} from '../mcp-connect-guide-utils';
import type { McpConnectAuth } from '../mcp-workspace-location';

import styles from '../mcp-client-workspace.module.css';

function inlineCode(value: ReactNode) {
	return <code className="rounded bg-gray-100 px-1 py-0.5 text-xs font-medium text-gray-950">{value}</code>;
}

function Step({ number, title }: { number: number; title: string }) {
	return (
		<h3 className="ui-section-title">
			<span className="inline-grid h-6 w-6 shrink-0 place-items-center rounded-full bg-teal-50 text-xs font-semibold text-teal-800">
				{number}
			</span>
			{title}
		</h3>
	);
}

function ClientCode({ active, onCopy }: { active: McpConnectSnippet; onCopy: (code: string) => Promise<void> }) {
	const t = useTranslations('mcp.connectGuide');
	return (
		<div className="min-w-0 overflow-hidden rounded-lg border border-zinc-700 bg-zinc-900">
			<div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-700/80 bg-zinc-800 px-3 py-2 text-xs text-zinc-200">
				<span className="min-w-0 break-words">
					{active.target === 'terminal'
						? t('runInTerminal')
						: active.target === 'ui'
						? t('openInUi')
						: t('saveTo', { path: active.target })}
				</span>
				<button
					type="button"
					onClick={() => void onCopy(active.code)}
					className="ui-focus inline-flex shrink-0 items-center gap-1.5 rounded-md bg-white/10 px-2.5 py-1.5 font-medium text-white hover:bg-white/20"
				>
					<ClipboardDocumentIcon aria-hidden className="h-4 w-4" />
					{t(
						active.target === 'terminal'
							? 'steps.copyCommand'
							: active.target === 'ui'
							? 'steps.copyAddress'
							: 'steps.copyConfig'
					)}
				</button>
			</div>
			<div className="min-w-0 [&_pre]:rounded-none [&_pre]:border-0">
				{active.language === 'json' || active.language === 'bash' ? (
					<HighlightedCode code={active.code} language={active.language} label={t(`client.${active.client}`)} />
				) : (
					<pre
						tabIndex={0}
						aria-label={t(`client.${active.client}`)}
						className="overflow-auto whitespace-pre bg-zinc-900 p-3 font-mono text-xs leading-5 text-slate-100"
					>
						{active.code}
					</pre>
				)}
			</div>
		</div>
	);
}

export function McpConnectGuide({
	servers,
	scope: slug,
	onScopeChange,
	auth,
	onAuthChange,
	oauthUnavailable,
	onManageServices,
	onTest,
	testDisabled,
}: {
	servers: ServerSummary[];
	scope: string;
	onScopeChange: (scope: string) => void;
	auth: McpConnectAuth;
	onAuthChange: (auth: McpConnectAuth) => void;
	oauthUnavailable: string | null;
	onManageServices: () => void;
	onTest: () => void;
	testDisabled: boolean;
}) {
	const t = useTranslations('mcp.connectGuide');
	const mcp = useTranslations('mcp');
	const ui = useTranslations('mcp.ui');
	const test = useTranslations('mcp.catalogTest');
	const { notify } = useFeedback();
	const canViewKeys = useAdminPagePermissions().includes('user_keys.read');
	const guideId = useId();
	const proxy = useProxyBaseUrlInput();
	const [client, setClient] = useState<McpConnectClient>('cursor');
	const [editProxy, setEditProxy] = useState(false);

	const normalized = mcpProxyBaseUrl(proxy.value);
	const urlInvalid = proxy.value.trim() !== '' && !normalized;
	const showProxy = editProxy || !normalized;
	const selected = servers.find((server) => server.slug === slug);
	const missing = Boolean(slug && !selected);
	const enabled = servers.filter((server) => server.status === 'active' && (!slug || server.slug === slug));
	const published = enabled.filter((server) => server.enabledCount > 0);
	const items = published.reduce((sum, server) => sum + server.enabledCount, 0);
	const scopeHint = missing
		? t('steps.missing')
		: !enabled.length
		? t(slug ? 'steps.inactive' : 'steps.none')
		: !items
		? t('steps.empty')
		: t(slug ? 'steps.single' : 'steps.aggregate', { services: published.length, count: items });

	// Only use known service slugs in executable client examples, even for a bookmarked URL.
	const input = { baseUrl: normalized ?? '', slug: selected?.slug ?? '' };
	const endpoint = normalized && !missing ? mcpConnectEndpoint(normalized, slug) : null;
	const oauthMode = auth === 'oauth';
	const snippets = oauthMode ? buildMcpOAuthSnippets(input) : buildMcpConnectSnippets(input);
	const clients = oauthMode ? MCP_OAUTH_CONNECT_CLIENTS : MCP_CONNECT_CLIENTS;
	const active = snippets.find((s) => s.client === client) ?? snippets[0];

	async function copy(value: string) {
		try {
			await navigator.clipboard.writeText(value);
			notify('success', t('copied'));
		} catch {
			notify('error', t('copyFailed'));
		}
	}

	const testButton = (
		<Button controlSize="dense" onClick={onTest} disabled={testDisabled || !endpoint}>
			<CodeBracketIcon aria-hidden className="h-4 w-4" />
			{test('title')}
		</Button>
	);

	return (
		<div className={styles.guide}>
			<section className="admin-content-panel min-w-0 space-y-5 rounded-xl border border-gray-200 bg-white p-4 sm:p-5">
				<Step number={1} title={t('steps.settings')} />
				<div>
					<Field htmlFor={`${guideId}-scope`} label={t('scope')}>
						<NativeSelect id={`${guideId}-scope`} value={slug} onChange={(event) => onScopeChange(event.target.value)}>
							<option value="">{t('steps.all')}</option>
							{missing && <option value={slug}>{slug}</option>}
							{servers.map((server) => (
								<option key={server.id} value={server.slug}>
									{server.name === server.slug ? server.name : `${server.name} (${server.slug})`}
									{server.status !== 'active' ? ` · ${t('disabled')}` : ''}
								</option>
							))}
						</NativeSelect>
					</Field>
					{!slug && items > 0 ? (
						<details className="group mt-2">
							<summary className="ui-focus inline-flex cursor-pointer list-none items-center gap-1 rounded text-xs leading-5 text-teal-700 hover:underline [&::-webkit-details-marker]:hidden">
								{scopeHint}
								<ChevronDownIcon aria-hidden className="h-3.5 w-3.5 shrink-0 group-open:rotate-180" />
							</summary>
							<ul aria-label={t('steps.included')} className="mt-1 max-h-40 divide-y divide-gray-100 overflow-y-auto">
								{published.map((server) => (
									<li key={server.id} className="flex min-w-0 items-center justify-between gap-2 py-2 text-sm">
										<span className="truncate text-gray-800" title={server.name}>
											{server.name}
										</span>
										<span className="shrink-0 text-xs text-gray-500">
											{t('steps.count', { count: server.enabledCount })}
										</span>
									</li>
								))}
							</ul>
						</details>
					) : (
						<p
							role="status"
							className={`mt-2 text-xs leading-5 ${
								items ? 'text-gray-500' : 'rounded-lg bg-amber-50 px-3 py-2 text-amber-900'
							}`}
						>
							{scopeHint}{' '}
							{!items && (
								<button type="button" className="ui-focus rounded font-medium underline" onClick={onManageServices}>
									{mcp('setup.back')}
								</button>
							)}
						</p>
					)}
				</div>
				<div>
					<div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-xs font-medium">
						<span className="text-gray-600">{mcp('clientAccess.authCategories')}</span>
						{!oauthMode && canViewKeys && (
							<Link
								href="/gateway/keys"
								target="_blank"
								rel="noopener noreferrer"
								className="ui-focus inline-flex items-center gap-1 rounded text-teal-700 hover:underline"
							>
								{t('steps.keys')}
								<ArrowTopRightOnSquareIcon aria-hidden className="h-3 w-3" />
							</Link>
						)}
						{oauthMode && !oauthUnavailable && (
							<span className="inline-flex items-center gap-1 text-teal-700">
								<CheckCircleIcon className="h-3.5 w-3.5" aria-hidden />
								{mcp('clientAccess.enabled')}
							</span>
						)}
					</div>
					<div role="tablist" aria-label={mcp('clientAccess.authCategories')} className="ui-pill-tabs w-full">
						{(['key', 'oauth'] as const).map((method) => {
							const Icon = method === 'key' ? KeyIcon : ShieldCheckIcon;
							return (
								<button
									key={method}
									type="button"
									id={`mcp-auth-${method}`}
									role="tab"
									aria-selected={auth === method}
									aria-controls="mcp-auth-panel"
									tabIndex={auth === method ? 0 : -1}
									className="ui-pill-tab ui-focus flex-1 justify-center"
									onClick={() => onAuthChange(method)}
									onKeyDown={(event) => {
										if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
										event.preventDefault();
										const next =
											event.key === 'Home' ? 'key' : event.key === 'End' ? 'oauth' : oauthMode ? 'key' : 'oauth';
										onAuthChange(next);
										document.getElementById(`mcp-auth-${next}`)?.focus();
									}}
								>
									<Icon className="h-4 w-4" aria-hidden />
									{mcp(`clientAccess.${method}Title`)}
								</button>
							);
						})}
					</div>
					<p className="ui-field-hint">
						{mcp(oauthMode ? 'setup.oauthHint' : 'setup.keyHint')} {!oauthMode && !canViewKeys && t('steps.ask')}
					</p>
				</div>
				<div className="space-y-2 border-t border-gray-100 pt-4">
					<div className="flex flex-wrap items-center justify-between gap-2 text-xs font-medium">
						<span className="text-gray-600">{t('steps.endpoint')}</span>
						{normalized && (
							<button
								type="button"
								className="ui-focus inline-flex items-center gap-1 rounded text-gray-600 hover:text-gray-950"
								aria-expanded={showProxy}
								aria-controls={`${guideId}-proxy`}
								onClick={() => setEditProxy(!editProxy)}
							>
								<PencilSquareIcon aria-hidden className="h-3.5 w-3.5" />
								{t('steps.editProxy')}
							</button>
						)}
					</div>
					{endpoint && (
						<div className="flex min-w-0 items-center justify-between gap-2 rounded-lg border border-gray-200 bg-gray-50 py-1.5 pl-3 pr-1.5">
							<code className="min-w-0 text-[13px] leading-5 text-gray-900 [overflow-wrap:anywhere]">{endpoint}</code>
							<IconButton
								aria-label={t('steps.copyAddress')}
								title={t('steps.copyAddress')}
								onClick={() => void copy(endpoint)}
							>
								<ClipboardDocumentIcon aria-hidden className="h-4 w-4" />
							</IconButton>
						</div>
					)}
					{missing && !showProxy && <span className="block text-sm text-gray-400">—</span>}
					<div hidden={!showProxy} id={`${guideId}-proxy`}>
						<Field htmlFor={`${guideId}-url`} label={t('proxyUrl')}>
							<Input
								id={`${guideId}-url`}
								type="url"
								value={proxy.value}
								placeholder="https://proxy.example.com"
								aria-invalid={urlInvalid}
								aria-describedby={`${guideId}-help`}
								onChange={(event) => {
									setEditProxy(true);
									proxy.setValue(event.target.value);
								}}
								onBlur={proxy.commit}
							/>
							<p id={`${guideId}-help`} className={`ui-field-hint ${urlInvalid ? 'text-red-600' : ''}`}>
								{urlInvalid ? t('proxyInvalid') : !normalized ? t('steps.proxyRequired') : t('proxyHint')}
							</p>
						</Field>
						<ProxyConnectionHint source={proxy.source} canReset={proxy.canReset} onReset={proxy.reset} />
					</div>
				</div>
			</section>
			<section
				id="mcp-auth-panel"
				role="tabpanel"
				aria-labelledby={`mcp-auth-${auth}`}
				className="admin-content-panel min-w-0 rounded-xl border border-gray-200 bg-white"
			>
				<div className="min-w-0 space-y-4 p-4 sm:p-5">
					<Step number={2} title={t('steps.configure')} />
					{oauthMode && oauthUnavailable ? (
						<div className="space-y-3 rounded-lg bg-gray-50 p-4 text-sm leading-6 text-gray-600">
							<p role="status">{oauthUnavailable}</p>
							<Button
								controlSize="compact"
								onClick={() => {
									onAuthChange('key');
									document.getElementById('mcp-auth-key')?.focus();
								}}
							>
								{mcp('clientAccess.useKey')}
							</Button>
						</div>
					) : (
						<>
							<div role="tablist" aria-label={t('clients')} className="ui-pill-tabs max-w-full">
								{clients.map((id) => (
									<button
										key={id}
										type="button"
										role="tab"
										id={`${guideId}-client-${id}`}
										aria-controls={`${guideId}-snippet`}
										tabIndex={active.client === id ? 0 : -1}
										onKeyDown={(event) => {
											const index = clients.indexOf(id);
											const next =
												event.key === 'Home'
													? 0
													: event.key === 'End'
													? clients.length - 1
													: event.key === 'ArrowRight'
													? (index + 1) % clients.length
													: event.key === 'ArrowLeft'
													? (index + clients.length - 1) % clients.length
													: null;
											if (next == null) return;
											event.preventDefault();
											setClient(clients[next]);
											document.getElementById(`${guideId}-client-${clients[next]}`)?.focus();
										}}
										aria-selected={active.client === id}
										onClick={() => setClient(id)}
										className="ui-pill-tab ui-focus"
									>
										{t(`client.${id}`)}
									</button>
								))}
							</div>

							<div
								id={`${guideId}-snippet`}
								role="tabpanel"
								aria-labelledby={`${guideId}-client-${active.client}`}
								className="min-w-0 space-y-3"
							>
								{!endpoint ? (
									<p className="rounded-lg bg-gray-50 p-4 text-sm text-gray-600">{t('steps.needAddress')}</p>
								) : (
									<>
										<ClientCode active={active} onCopy={copy} />
										{!oauthMode && (
											<p className="flex items-start gap-2 text-sm leading-5 text-gray-700 [overflow-wrap:anywhere]">
												<KeyIcon aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-gray-500" />
												<span>
													{active.client === 'codex'
														? t.rich('steps.envKey', { name: MCP_KEY_ENV_NAME, code: inlineCode })
														: t.rich('steps.replaceKey', { placeholder: MCP_KEY_PLACEHOLDER, code: inlineCode })}
												</span>
											</p>
										)}
										{active.client === 'chatgpt' && (
											<p
												className={
													endpoint.startsWith('https://')
														? 'ui-field-hint'
														: 'rounded-lg bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-900'
												}
											>
												{t('oauthTipPublic')}
											</p>
										)}
									</>
								)}
							</div>
						</>
					)}
				</div>
				{endpoint && !(oauthMode && oauthUnavailable) && (
					<div className="space-y-2 border-t border-gray-100 px-4 py-4 sm:px-5">
						<div className="flex flex-wrap items-center justify-between gap-3">
							<Step number={3} title={t('steps.verify')} />
							{!oauthMode && testButton}
						</div>
						<p className="break-words text-sm leading-6 text-gray-700">
							{oauthMode
								? t(`oauthNote.${active.client}`, { name: mcpConnectServerName(slug) })
								: t(`note.${active.client}`)}
						</p>
						<details className="group text-xs leading-5 text-gray-500">
							<summary className="ui-focus inline-flex cursor-pointer list-none items-center gap-1 rounded text-gray-600 hover:underline [&::-webkit-details-marker]:hidden">
								{ui('connectionNotes')}
								<ChevronDownIcon className="h-3.5 w-3.5 group-open:rotate-180" aria-hidden />
							</summary>
							<ul className="mt-2 list-disc space-y-1 pl-5">
								<li>{t(oauthMode ? 'steps.verifyOAuth' : 'steps.verifyKey')}</li>
								<li>{t('tipTools', { pattern: '{slug}__{name}' })}</li>
								<li>{t('tipEnable')}</li>
								<li>{t('tipTransport')}</li>
								{oauthMode && (
									<>
										<li>{t('oauthTipScope')}</li>
										<li>{t('oauthTipBoth')}</li>
										{active.client !== 'chatgpt' && <li>{t('oauthTipPublic')}</li>}
									</>
								)}
							</ul>
							{oauthMode && <div className="mt-3">{testButton}</div>}
						</details>
					</div>
				)}
			</section>
		</div>
	);
}
