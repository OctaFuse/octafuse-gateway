'use client';

import { IconButton, NativeSelect, SearchInput } from '@/components/ui/controls';
import { useState } from 'react';
import {
	ArrowPathIcon,
	AdjustmentsHorizontalIcon,
	ExclamationTriangleIcon,
	ServerStackIcon,
} from '@heroicons/react/24/outline';
import { useTranslations } from 'next-intl';
import { useProxyBaseUrl } from '@/components/proxy-connection-provider';
import { mcpConnectEndpoint } from '../mcp-connect-guide-utils';
import type { ServerSummary } from '../mcp-types';
import { mcpServiceStep } from '../mcp-service-progress';

export function McpServerDirectory({
	servers,
	selectedId,
	busy,
	loading,
	error,
	onSelect,
	onRefresh,
}: {
	servers: ServerSummary[];
	selectedId: string | null;
	busy: boolean;
	loading: boolean;
	error: boolean;
	onSelect: (id: string) => void;
	onRefresh: () => void;
}) {
	const t = useTranslations('mcp');
	const proxyBaseUrl = useProxyBaseUrl().url;
	const common = useTranslations('common');
	const [expanded, setExpanded] = useState(false);
	const [query, setQuery] = useState('');
	const [filter, setFilter] = useState('all');
	const search = query.trim().toLocaleLowerCase();
	const visible = servers.filter(
		(server) =>
			(!search ||
				[
					server.name,
					server.slug,
					server.description,
					server.urlMasked,
					mcpConnectEndpoint(proxyBaseUrl, server.slug),
				].some((text) => text?.toLocaleLowerCase().includes(search))) &&
			(filter === 'all' ||
				(filter === 'pending'
					? server.pendingCount > 0
					: filter === 'authorize'
					? mcpServiceStep(server) === 'authorize'
					: filter === 'error'
					? !!server.lastSyncError
					: server.status === filter))
	);
	return (
		<aside className="min-w-0 space-y-3 lg:sticky lg:top-0" aria-label={t('workspace.directory')}>
			<div className="flex items-center gap-2 lg:hidden">
				<NativeSelect
					aria-label={t('workspace.selectService')}
					value={selectedId ?? ''}
					disabled={busy || !servers.length}
					onChange={(e) => {
						onSelect(e.target.value);
						setExpanded(false);
					}}
				>
					{!selectedId && (
						<option value="" disabled>
							{t('workspace.selectService')}
						</option>
					)}
					{servers.map((server) => (
						<option key={server.id} value={server.id}>
							{server.name} · {server.slug}
						</option>
					))}
				</NativeSelect>
				<IconButton
					aria-label={t('filterServers')}
					title={t('filterServers')}
					aria-expanded={expanded}
					onClick={() => setExpanded(!expanded)}
				>
					<AdjustmentsHorizontalIcon className="h-4 w-4" aria-hidden="true" />
				</IconButton>
			</div>
			<div className={`space-y-3 ${expanded || error ? '' : 'hidden lg:block'}`}>
				<div className="flex items-center justify-between gap-2">
					<h2 className="text-sm font-medium text-gray-900">{t('workspace.directory')}</h2>
					<div className="flex items-center gap-2">
						<span className="font-mono text-xs text-gray-400">{servers.length}</span>
						<IconButton disabled={busy || loading} onClick={onRefresh} aria-label={t('refresh')} title={t('refresh')}>
							<ArrowPathIcon className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
						</IconButton>
					</div>
				</div>
				<div className="relative">
					<SearchInput
						value={query}
						onChange={(e) => setQuery(e.target.value)}
						placeholder={t('workspace.search')}
						aria-label={t('searchServers')}
					/>
				</div>
				<NativeSelect value={filter} onChange={(e) => setFilter(e.target.value)} aria-label={t('filterServers')}>
					{(['all', 'active', 'authorize', 'pending', 'error', 'disabled'] as const).map((key) => (
						<option key={key} value={key}>
							{t(
								key === 'all'
									? 'allServers'
									: key === 'authorize'
									? 'upstreamOAuth.status.required'
									: key === 'pending'
									? 'pendingCount'
									: key === 'error'
									? 'syncError'
									: key
							)}
						</option>
					))}
				</NativeSelect>
				{error ? (
					<div role="alert" className="rounded-lg bg-red-50 p-3 text-xs text-red-700">
						<p>{t('loadFailed')}</p>
						<button type="button" disabled={loading} onClick={onRefresh} className="mt-2 underline">
							{t('retry')}
						</button>
					</div>
				) : null}
				<div
					role="group"
					aria-label={t('workspace.selectService')}
					className="grid max-h-96 grid-cols-1 gap-2 overflow-y-auto sm:grid-cols-2 lg:max-h-[max(16rem,calc(100dvh-340px))] lg:grid-cols-1"
				>
					{loading && !servers.length ? (
						<p role="status" className="py-6 text-xs text-gray-500">
							{common('loading')}
						</p>
					) : null}
					{visible.map((server) => {
						const step = mcpServiceStep(server);
						const live = server.status === 'active' && server.enabledCount > 0;
						return (
							<button
								key={server.id}
								type="button"
								disabled={busy}
								aria-pressed={selectedId === server.id}
								onClick={() => {
									onSelect(server.id);
									setExpanded(false);
								}}
								className={`flex min-w-0 items-start gap-2 rounded-xl border p-3 text-left transition-colors ui-focus disabled:opacity-50 ${
									selectedId === server.id
										? 'border-teal-200 bg-white shadow-sm'
										: 'border-transparent hover:bg-white/70'
								}`}
							>
								<span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-teal-50 text-teal-700">
									<ServerStackIcon className="h-4 w-4" aria-hidden="true" />
								</span>
								<span className="min-w-0 flex-1">
									<span className="block truncate text-sm font-medium text-gray-900" title={server.name}>
										{server.name}
									</span>
									{server.name !== server.slug ? (
										<span className="mt-0.5 block truncate font-mono text-xs text-gray-400">{server.slug}</span>
									) : null}
									<span className="mt-1.5 flex flex-wrap gap-x-2 gap-y-1 text-xs leading-5">
										{server.status === 'disabled' && <span className="text-gray-500">{t('disabled')}</span>}
										{live && (
											<span className={step === 'connect' ? 'text-teal-700' : 'text-gray-500'}>
												{t('setup.listLive', { count: server.enabledCount })}
											</span>
										)}
										{step === 'authorize' && (
											<span className="text-amber-700">
												{t(
													server.upstreamOAuth?.status === 'reauthorize'
														? 'upstreamOAuth.status.reauthorize'
														: 'upstreamOAuth.status.required'
												)}
											</span>
										)}
										{step === 'repair' && (
											<span className="inline-flex items-center gap-1 text-red-700">
												<ExclamationTriangleIcon className="h-3.5 w-3.5" aria-hidden="true" />
												{t('syncError')}
											</span>
										)}
										{step === 'review' && (
											<span className="text-amber-700">{t('pendingBadge', { count: server.pendingCount })}</span>
										)}
										{step === 'sync' && <span className="text-gray-500">{t('neverSynced')}</span>}
										{step === 'enable' && <span className="text-gray-500">{t('setup.unpublished')}</span>}
									</span>
								</span>
							</button>
						);
					})}
				</div>
				{!visible.length && !loading && !error ? (
					<div className="py-5 text-xs text-gray-500">
						<p>{t(servers.length ? 'noResults' : 'empty')}</p>
						{servers.length ? (
							<button
								type="button"
								onClick={() => {
									setQuery('');
									setFilter('all');
								}}
								className="mt-2 text-gray-900 underline"
							>
								{t('clearFilters')}
							</button>
						) : null}
					</div>
				) : null}
			</div>
		</aside>
	);
}
