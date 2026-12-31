'use client';

import { IconButton, NativeSelect, SearchInput } from '@/components/ui/controls';
import { useState } from 'react';
import {
	ArrowPathIcon,
	AdjustmentsHorizontalIcon,
	ExclamationTriangleIcon,
	PlusIcon,
} from '@heroicons/react/24/outline';
import { useTranslations } from 'next-intl';
import { useProxyBaseUrl } from '@/components/proxy-connection-provider';
import { mcpConnectEndpoint } from '../mcp-connect-guide-utils';
import type { ServerSummary } from '../mcp-types';
import { mcpServiceStep } from '../mcp-service-progress';

function statusDotClass(server: ServerSummary, step: ReturnType<typeof mcpServiceStep>, live: boolean): string {
	if (server.status === 'disabled') return 'bg-gray-300';
	if (step === 'repair') return 'bg-red-500';
	if (step === 'authorize' || step === 'review') return 'bg-amber-500';
	if (live) return 'bg-emerald-500';
	return 'bg-gray-300';
}

export function McpServerDirectory({
	servers,
	selectedId,
	busy,
	loading,
	error,
	canWrite = false,
	onAdd,
	onSelect,
	onRefresh,
}: {
	servers: ServerSummary[];
	selectedId: string | null;
	busy: boolean;
	loading: boolean;
	error: boolean;
	canWrite?: boolean;
	onAdd?: () => void;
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
				{canWrite && onAdd ? (
					<IconButton
						disabled={busy || loading}
						aria-label={t('add')}
						title={t('add')}
						onClick={() => {
							setExpanded(false);
							onAdd();
						}}
					>
						<PlusIcon className="h-4 w-4" aria-hidden="true" />
					</IconButton>
				) : null}
			</div>
			<div className={`space-y-2.5 ${expanded || error ? '' : 'hidden lg:block'}`}>
				<div className="flex items-center justify-between gap-2 px-0.5">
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
				{canWrite && onAdd ? (
					<button
						type="button"
						disabled={busy || loading}
						onClick={() => {
							setExpanded(false);
							onAdd();
						}}
						title={t('presets.addCardHint')}
						className="group flex w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-gray-300/90 bg-transparent px-3 py-2.5 text-sm font-medium text-gray-600 transition-colors ui-focus hover:border-teal-500/70 hover:bg-white hover:text-teal-800 hover:shadow-xs disabled:opacity-50"
					>
						<PlusIcon
							className="h-4 w-4 shrink-0 text-gray-400 transition-colors group-hover:text-teal-700"
							aria-hidden="true"
						/>
						<span>{t('add')}</span>
					</button>
				) : null}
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
						const active = selectedId === server.id;
						const dotClass = statusDotClass(server, step, live);
						return (
							<button
								key={server.id}
								type="button"
								disabled={busy}
								aria-pressed={active}
								onClick={() => {
									onSelect(server.id);
									setExpanded(false);
								}}
								className={`relative flex min-w-0 flex-col gap-1.5 rounded-xl border px-3 py-2.5 text-left transition-all ui-focus disabled:opacity-50 ${
									active
										? 'border-teal-500/45 bg-white shadow-sm ring-1 ring-teal-500/15'
										: 'border-gray-200/80 bg-white/70 hover:border-gray-300 hover:bg-white'
								}`}
							>
								{active ? (
									<span
										className="absolute inset-y-2.5 left-0 w-[3px] rounded-r-full bg-teal-600"
										aria-hidden="true"
									/>
								) : null}
								<span className="flex min-w-0 items-center gap-2">
									<span className={`h-2 w-2 shrink-0 rounded-full ${dotClass}`} aria-hidden="true" />
									<span
										className={`min-w-0 flex-1 truncate text-sm leading-5 ${
											active ? 'font-semibold text-gray-950' : 'font-medium text-gray-800'
										}`}
										title={server.name}
									>
										{server.name}
									</span>
								</span>
								<span className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 pl-4">
									<span className="min-w-0 truncate font-mono text-[11px] leading-4 text-gray-400" title={server.slug}>
										{server.slug}
									</span>
									<span className="flex flex-wrap items-center gap-1 text-[11px] leading-4">
										{server.status === 'disabled' && (
											<span className="rounded-md bg-gray-100 px-1.5 py-0.5 font-medium text-gray-600">
												{t('disabled')}
											</span>
										)}
										{live && (
											<span
												className={`rounded-md px-1.5 py-0.5 font-medium ${
													step === 'connect' ? 'bg-teal-50 text-teal-700' : 'bg-gray-100 text-gray-600'
												}`}
											>
												{t('setup.listLive', { count: server.enabledCount })}
											</span>
										)}
										{step === 'authorize' && (
											<span className="rounded-md bg-amber-50 px-1.5 py-0.5 font-medium text-amber-700">
												{t(
													server.upstreamOAuth?.status === 'reauthorize'
														? 'upstreamOAuth.status.reauthorize'
														: 'upstreamOAuth.status.required'
												)}
											</span>
										)}
										{step === 'repair' && (
											<span className="inline-flex items-center gap-1 rounded-md bg-red-50 px-1.5 py-0.5 font-medium text-red-700">
												<ExclamationTriangleIcon className="h-3 w-3" aria-hidden="true" />
												{t('syncError')}
											</span>
										)}
										{step === 'review' && (
											<span className="rounded-md bg-amber-50 px-1.5 py-0.5 font-medium text-amber-700">
												{t('pendingBadge', { count: server.pendingCount })}
											</span>
										)}
										{step === 'sync' && (
											<span className="rounded-md bg-gray-100 px-1.5 py-0.5 text-gray-500">
												{t('neverSynced')}
											</span>
										)}
										{step === 'enable' && (
											<span className="rounded-md bg-gray-100 px-1.5 py-0.5 text-gray-500">
												{t('setup.unpublished')}
											</span>
										)}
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
