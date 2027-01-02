'use client';

import { Button, Checkbox, IconButton, NativeSelect, SearchInput, Switch } from '@/components/ui/controls';
import { isComposing, useDropdown } from '@/components/ui/use-dropdown';
import { useId, useRef, useState } from 'react';
import Link from 'next/link';
import {
	ArrowPathIcon,
	ChevronDownIcon,
	EllipsisHorizontalIcon,
	TrashIcon,
	PencilSquareIcon,
	ClockIcon,
	ServerStackIcon,
	SignalIcon,
} from '@heroicons/react/24/outline';
import { useTranslations } from 'next-intl';
import { invocationLogsHref } from '@/lib/request-log-kind';
import { useAdminPagePermissions } from '@/lib/admin-page-permissions';
import { useGatewayDateTime } from '@/lib/use-gateway-datetime';
import type { CatalogItem, ServerDetail } from '../mcp-types';
import { McpCatalogItemRow } from './mcp-catalog-item-row';
import type { McpFormSection } from './mcp-server-form-modal';
import { McpPricingDetails } from './mcp-pricing-editor';
import { McpFailure, McpPublishedAccess, McpSetupSteps } from './mcp-setup';
import { mcpServiceStep } from '../mcp-service-progress';
import { McpConnectionSummary } from './mcp-connection-summary';
import { needsUpstreamAuthorization } from '../mcp-upstream-oauth';
import { McpReviewDialog } from './mcp-review-dialog';

const TABS = ['tool', 'prompt', 'resource'] as const;
const BUTTON =
	'inline-flex items-center justify-center gap-2 rounded-lg border border-gray-200 bg-white px-3 py-2 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50';

function ServerActions({
	busy,
	testing,
	canTest,
	logsHref,
	onTest,
	onDelete,
}: {
	busy: boolean;
	testing: boolean;
	canTest: boolean;
	logsHref: string | null;
	onTest: () => void;
	onDelete: () => void;
}) {
	const t = useTranslations('mcp');
	const [open, setOpen] = useState(false);
	const trigger = useRef<HTMLButtonElement>(null);
	const menuId = useId();
	const menu = useDropdown(open, () => setOpen(false), 56);
	const hasPrimaryItems = canTest || Boolean(logsHref);
	function close() {
		setOpen(false);
		trigger.current?.focus();
	}
	return (
		<div
			className="relative"
			onKeyDown={(event) => {
				if (event.key !== 'Escape' || !open || isComposing(event)) return;
				event.preventDefault();
				close();
			}}
		>
			<button
				type="button"
				ref={trigger}
				disabled={busy}
				aria-label={t('moreActions')}
				title={t('moreActions')}
				className="ui-focus inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-900 disabled:cursor-not-allowed disabled:opacity-50"
				aria-haspopup="menu"
				aria-expanded={open}
				aria-controls={open ? menuId : undefined}
				onClick={() => setOpen(!open)}
				onKeyDown={(event) => {
					if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
						event.preventDefault();
						setOpen(true);
					}
				}}
			>
				<EllipsisHorizontalIcon className="h-4 w-4" aria-hidden="true" />
			</button>
			{open && (
				<div
					ref={menu}
					id={menuId}
					role="menu"
					aria-label={t('moreActions')}
					className="absolute right-0 z-30 mt-1 w-44 overflow-y-auto rounded-xl border border-gray-200 bg-white p-1 shadow-lg"
				>
					{canTest ? (
						<button
							autoFocus
							type="button"
							role="menuitem"
							disabled={busy}
							onClick={() => {
								close();
								onTest();
							}}
							className="ui-focus-inset flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-gray-700 hover:bg-gray-50 focus-visible:bg-gray-50 disabled:opacity-50"
						>
							<SignalIcon className="h-4 w-4 text-gray-500" aria-hidden="true" />
							{t(testing ? 'testing' : 'test')}
						</button>
					) : null}
					{logsHref ? (
						<Link
							autoFocus={!canTest}
							href={logsHref}
							role="menuitem"
							onClick={() => setOpen(false)}
							className="ui-focus-inset flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-gray-700 hover:bg-gray-50 focus-visible:bg-gray-50"
						>
							<ClockIcon className="h-4 w-4 text-gray-500" aria-hidden="true" />
							{t('ui.invocations')}
						</Link>
					) : null}
					{hasPrimaryItems ? <div role="separator" className="my-1 border-t border-gray-100" /> : null}
					<button
						autoFocus={!hasPrimaryItems}
						type="button"
						role="menuitem"
						disabled={busy}
						onClick={() => {
							close();
							onDelete();
						}}
						className="ui-focus-inset flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-red-600 hover:bg-red-50 focus-visible:bg-red-50"
					>
						<TrashIcon className="h-4 w-4" aria-hidden="true" />
						{t('deleteServer')}
					</button>
				</div>
			)}
		</div>
	);
}

export function McpServerWorkspace({
	proxyBaseUrl,
	currency,
	detail,
	loading,
	error,
	tab,
	busy,
	action,
	revealed,
	testResult,
	onTab,
	onRetry,
	onEdit,
	onToggleServer,
	onTest,
	onAuthorize,
	onDisconnect,
	onCatalogTest,
	onConnectGuide,
	onSync,
	onReveal,
	onSetItemStatus,
	onAccept,
	onAcceptMany,
	onSavePricing,
	onDelete,
}: {
	proxyBaseUrl: string;
	currency: string;
	detail: ServerDetail | null;
	loading: boolean;
	error: boolean;
	tab: CatalogItem['kind'];
	busy: boolean;
	action: string | null;
	revealed: { url: string; authHeaders: Record<string, string> } | null;
	testResult: { ok: boolean; message: string } | null;
	onTab: (tab: CatalogItem['kind']) => void;
	onRetry: () => void;
	onEdit: (section?: McpFormSection) => void;
	onToggleServer: () => void;
	onTest: () => void;
	onAuthorize: () => void;
	onDisconnect: () => void;
	onCatalogTest: () => void;
	onConnectGuide: (slug: string) => void;
	onSync: () => Promise<'review' | 'done' | 'failed'>;
	onReveal: () => void;
	onSetItemStatus: (ids: string[], status: 'enabled' | 'disabled') => Promise<boolean>;
	onAccept: (id: string) => Promise<boolean>;
	onAcceptMany: (ids: string[], options?: { confirmFirst?: boolean }) => Promise<boolean>;
	onSavePricing: (item: CatalogItem, pricing: Record<string, unknown> | null) => Promise<boolean>;
	onDelete: () => void;
}) {
	const t = useTranslations('mcp');
	const common = useTranslations('common');
	const { formatDateTime } = useGatewayDateTime();
	const catalogTitle = useId();
	const [query, setQuery] = useState('');
	const [filter, setFilter] = useState('all');
	const [selection, setSelection] = useState<Set<string>>(new Set());
	const [review, setReview] = useState<{ startId: string | null } | null>(null);
	const server = detail?.server;
	const needsAuth = needsUpstreamAuthorization(server?.upstreamOAuth);
	const permissions = useAdminPagePermissions();
	const canWrite = permissions.includes('mcp.write');
	const items = detail?.items.filter((item) => item.kind === tab) ?? [];
	const search = query.trim().toLocaleLowerCase();
	const visible = items.filter((item) => {
		const matches =
			!search ||
			[item.upstreamKey, item.exposedName, item.definition?.description, item.definition?.title].some((text) =>
				text?.toLocaleLowerCase().includes(search)
			);
		return (
			matches &&
			(filter === 'all'
				? item.status !== 'removed'
				: filter === 'pending'
				? item.reviewState !== 'none' && item.status !== 'removed'
				: item.status === filter)
		);
	});
	const selectable = visible.filter((item) => item.status !== 'removed');
	const selectedItems = selectable.filter((item) => selection.has(item.id));
	// Review queue spans every catalog type: changed definitions first (they affect live traffic), then new items.
	const pendingItems = (detail?.items ?? [])
		.filter((item) => item.reviewState !== 'none' && item.status !== 'removed')
		.sort((a, b) => Number(b.reviewState === 'changed') - Number(a.reviewState === 'changed'));
	const pendingCount = pendingItems.length;
	const changedIds = pendingItems.filter((item) => item.reviewState === 'changed').map((item) => item.id);
	const enabledCount = detail?.items.filter((item) => item.status === 'enabled').length ?? 0;
	const published = server?.status === 'active' && enabledCount > 0;
	const step = server ? mcpServiceStep({ ...server, enabledCount, pendingCount }) : 'sync';
	const firstCurrent = detail?.items.find((item) => item.status !== 'removed');
	const stepLabel = step === 'enable' && !firstCurrent ? 'empty' : step;
	const syncPrimary = step === 'sync' || step === 'repair' || stepLabel === 'empty';
	const syncing = action?.startsWith('sync:');
	const currentItemCount = detail?.items.filter((item) => item.status !== 'removed').length ?? 0;
	const kindCounts = TABS.map((kind) => ({
		kind,
		count: detail?.items.filter((item) => item.kind === kind && item.status !== 'removed').length ?? 0,
	}));
	const populatedKinds = kindCounts.filter((entry) => entry.count > 0);
	const showKindTabs = populatedKinds.length > 1 || (populatedKinds.length === 1 && populatedKinds[0]!.kind !== tab);
	const showCatalogFilters =
		items.length > 5 || Boolean(query) || filter !== 'all' || items.some((item) => item.status === 'removed');
	const collapseInitialReviewCatalog = !published && step === 'review' && detail != null && detail.items.length > 0;
	const logsHref = server && permissions.includes('logs.read') ? invocationLogsHref({ source: 'mcp', server: server.slug }) : null;
	const catalog = useRef<HTMLDivElement>(null);
	function showCatalog() {
		onTab(firstCurrent?.kind ?? 'tool');
		setQuery('');
		setFilter('all');
		setSelection(new Set());
		requestAnimationFrame(() => {
			catalog.current?.focus({ preventScroll: true });
			catalog.current?.scrollIntoView({ block: 'start' });
		});
	}
	const allSelected = selectable.length > 0 && selectedItems.length === selectable.length;
	async function applyStatus(ids: string[], status: 'enabled' | 'disabled') {
		if (await onSetItemStatus(ids, status)) setSelection(new Set());
	}
	async function handleSync() {
		if ((await onSync()) === 'review' && canWrite) {
			setReview({ startId: null });
		}
	}

	const syncButton = canWrite && !needsAuth && (
		<Button
			controlSize="compact"
			tone={syncPrimary && step !== 'repair' ? 'primary' : 'secondary'}
			disabled={busy}
			onClick={() => void handleSync()}
		>
			<ArrowPathIcon className={`h-4 w-4 ${syncing ? 'animate-spin' : ''}`} aria-hidden="true" />
			{t(syncing ? 'syncing' : step === 'repair' ? 'workspace.retrySync' : 'syncCatalog')}
		</Button>
	);
	const catalogStep = step === 'review' || stepLabel === 'enable' || step === 'resume';
	const nextAction = catalogStep && (
		<div className="flex flex-wrap items-center justify-between gap-3 border-t border-gray-100 px-4 py-4 sm:px-5">
			<div className="min-w-0 flex-1 basis-64">
				<h4 className="text-sm font-semibold text-gray-950">
					{step === 'review' ? t('reviewBannerTitle', { count: pendingCount }) : t(`setup.${stepLabel}Title`)}
				</h4>
				<p className="mt-1 text-sm leading-5 text-gray-600">
					{!canWrite
						? t('setup.readOnly')
						: step === 'review' && changedIds.length
						? t('reviewBannerHint')
						: t(`setup.${stepLabel}Hint`)}
				</p>
			</div>
			{canWrite && (
				<div className="flex flex-wrap items-center gap-2">
					{step === 'review' && (
						<Button controlSize="compact" tone="primary" disabled={busy} onClick={() => setReview({ startId: null })}>
							{t('reviewStart')}
						</Button>
					)}
					{stepLabel === 'enable' && (
						<Button controlSize="compact" tone="primary" disabled={busy} onClick={showCatalog}>
							{t('setup.pick')}
						</Button>
					)}
					{step === 'resume' && (
						<Button controlSize="compact" tone="primary" disabled={busy} onClick={onToggleServer}>
							{t('setup.resumeTitle')}
						</Button>
					)}
				</div>
			)}
		</div>
	);

	return (
		<div className="min-w-0 space-y-4" aria-busy={loading || busy}>
			{loading && !detail ? (
				<div role="status" className="flex items-center justify-center gap-2 py-24 text-sm text-gray-500">
					<ArrowPathIcon className="h-5 w-5 animate-spin" aria-hidden="true" />
					{common('loading')}
				</div>
			) : null}
			{error ? (
				<div role="alert" className="mb-4 rounded-lg border border-red-100 bg-red-50 p-4 text-sm text-red-700">
					<p>{t('loadFailed')}</p>
					<button
						type="button"
						disabled={loading || busy}
						onClick={onRetry}
						className="mt-2 font-medium underline disabled:opacity-50"
					>
						{t('retry')}
					</button>
				</div>
			) : null}
			{server && detail ? (
				<div className="min-w-0 space-y-4">
					<header className="admin-content-panel min-w-0 rounded-xl border border-gray-200 bg-white">
						<div className="space-y-3 p-4 sm:p-5">
							<div className="flex flex-wrap items-start justify-between gap-3">
								<div className="flex min-w-0 items-center gap-3">
									<span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-teal-50 text-teal-700">
										<ServerStackIcon className="h-4 w-4" aria-hidden="true" />
									</span>
									<div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
										<div className="min-w-0">
											<h2 className="break-words text-base font-semibold text-gray-950">{server.name}</h2>
											{server.name !== server.slug && (
												<p className="break-all font-mono text-xs text-gray-500">{server.slug}</p>
											)}
										</div>
										<div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-gray-500">
											<Switch
												aria-label={t('toggleServer')}
												checked={server.status === 'active'}
												disabled={busy || !canWrite}
												onClick={onToggleServer}
											>
												{t(server.status === 'active' ? 'active' : 'disabled')}
											</Switch>
											{!published && enabledCount > 0 && (
												<span>
													{t('enabledCount')} {enabledCount}
												</span>
											)}
										</div>
									</div>
								</div>
								<div className="flex flex-wrap items-center gap-1">
									{!canWrite && logsHref && (
										<Link href={logsHref} className={BUTTON}>
											<ClockIcon className="h-4 w-4" aria-hidden="true" />
											{t('ui.invocations')}
										</Link>
									)}

									{canWrite && (
										<>
											<IconButton
												disabled={busy}
												onClick={() => onEdit('connection')}
												aria-label={t('edit')}
												title={t('edit')}
											>
												<PencilSquareIcon className="h-4 w-4" aria-hidden="true" />
											</IconButton>
											<ServerActions
												busy={busy}
												testing={Boolean(action?.startsWith('test:'))}
												canTest={!needsAuth}
												logsHref={logsHref}
												onTest={onTest}
												onDelete={onDelete}
											/>
										</>
									)}
								</div>
							</div>
							{server.description && (
								<p className="whitespace-pre-wrap break-words text-sm leading-6 text-gray-500">{server.description}</p>
							)}
							{server.status === 'disabled' && <p className="text-xs leading-5 text-amber-800">{t('disabledHint')}</p>}
						</div>
						{!published && (
							<div className="border-t border-gray-100 px-4 py-3 sm:px-5">
								<McpSetupSteps current={needsAuth || testResult?.ok === false ? 0 : syncPrimary ? 1 : 2} />
							</div>
						)}
						<McpConnectionSummary
							server={server}
							busy={busy}
							action={action}
							revealed={revealed}
							testResult={testResult}
							onTest={onTest}
							onAuthorize={onAuthorize}
							onDisconnect={onDisconnect}
							onReveal={onReveal}
						/>
					</header>
					<section
						aria-labelledby={catalogTitle}
						className="admin-content-panel min-w-0 overflow-hidden rounded-xl border border-gray-200 bg-white"
					>
						<div className="space-y-3 px-4 py-4 sm:px-5">
							<div className="flex flex-wrap items-center justify-between gap-3">
								<div className="min-w-0 flex-1 basis-48">
									<div className="flex flex-wrap items-center gap-x-3 gap-y-1">
										<h3 id={catalogTitle} className="ui-section-title">
											{t('workspace.catalogPricing')}
										</h3>
										{!server.lastSyncError && server.lastSyncedAt && (
											<span className="text-xs text-gray-500">
												{t('lastSync')} · {formatDateTime(server.lastSyncedAt)}
											</span>
										)}
										{pendingCount > 0 && step !== 'review' && canWrite && (
											<button
												type="button"
												disabled={busy}
												onClick={() => setReview({ startId: null })}
												className="ui-focus text-xs font-medium text-amber-700 hover:underline"
											>
												{t('pendingBadge', { count: pendingCount })}
											</button>
										)}
									</div>
									{!server.lastSyncError && (needsAuth || step === 'sync' || stepLabel === 'empty') && (
										<p className="mt-1 text-sm leading-5 text-gray-600">
											{!canWrite ? (
												t('setup.readOnly')
											) : needsAuth ? (
												t('upstreamOAuth.beforeSync')
											) : stepLabel === 'empty' ? (
												<>
													{t('setup.emptyTitle')} · {t('setup.emptyHint')}
												</>
											) : (
												t('setup.syncHint')
											)}
										</p>
									)}
								</div>
								{!server.lastSyncError && syncButton}
							</div>
							{server.lastSyncError && (
								<McpFailure
									title={t('setup.repairTitle')}
									time={server.lastSyncedAt ? formatDateTime(server.lastSyncedAt) : undefined}
									hint={t(
										!canWrite
											? 'setup.readOnly'
											: needsAuth
											? 'upstreamOAuth.beforeSync'
											: testResult?.ok
											? 'workspace.retryAfterTest'
											: published
											? 'workspace.publishedError'
											: 'setup.repairHint'
									)}
									error={server.lastSyncError}
									action={syncButton}
								/>
							)}
						</div>
						{nextAction}
						{published && (
							<McpPublishedAccess
								slug={server.slug}
								proxyBaseUrl={proxyBaseUrl}
								count={enabledCount}
								primary={step === 'connect'}
								onConnect={onConnectGuide}
								onTest={onCatalogTest}
								busy={busy}
							/>
						)}
						{detail.items.length > 0 && (() => {
							const catalogBody = (
								<div
									ref={catalog}
									tabIndex={-1}
									className={`scroll-mt-4 focus:outline-none ${
										collapseInitialReviewCatalog ? 'px-4 pb-4 pt-3 sm:px-5 sm:pb-5' : 'border-t border-gray-100 p-4 sm:p-5'
									}`}
								>
									{showKindTabs ? (
										<div className="mb-4 flex flex-wrap gap-2" role="group" aria-label={t('catalogKinds')}>
											{kindCounts.map(({ kind, count }) => (
												<button
													key={kind}
													type="button"
													aria-pressed={tab === kind}
													onClick={() => {
														onTab(kind);
														setQuery('');
														setFilter('all');
														setSelection(new Set());
													}}
													className={`inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium ${
														tab === kind
															? 'bg-gray-900 text-white'
															: count === 0
															? 'bg-gray-50 text-gray-400 hover:bg-gray-100 hover:text-gray-600'
															: 'bg-gray-100 text-gray-600 hover:bg-gray-200'
													}`}
												>
													{t(kind === 'tool' ? 'tools' : kind === 'prompt' ? 'prompts' : 'resources')}
													<span className="text-xs tabular-nums opacity-70">{count}</span>
												</button>
											))}
										</div>
									) : null}
									{tab === 'tool' ? (
										<section className="mb-4 rounded-xl border border-gray-200/80 bg-gray-50/70 px-4 py-3">
											<div className="flex flex-wrap items-center justify-between gap-2">
												<div className="flex flex-wrap items-center gap-x-4 gap-y-1" title={t('defaultPriceHint')}>
													<h3 className="text-sm font-medium text-gray-900">{t('defaultPrices')}</h3>
													{server.pricing && <McpPricingDetails rule={server.pricing} currency={currency} />}
												</div>
												<Button
													disabled={busy || !canWrite}
													onClick={() => onEdit('pricing')}
													aria-label={t('workspace.editDefaultPricing')}
													controlSize="dense"
												>
													<PencilSquareIcon className="h-3.5 w-3.5" aria-hidden="true" />
													{t('edit')}
												</Button>
											</div>
											{!server.pricing && (
												<p role="alert" className="mt-3 rounded-lg bg-red-50 p-3 text-xs text-red-700">
													{t('pricing.invalidStored')}
												</p>
											)}
										</section>
									) : null}
									{showCatalogFilters ? (
										<div className="mb-3 flex gap-2">
											<div className="relative min-w-0 flex-1">
												<SearchInput
													aria-label={t('searchItems')}
													placeholder={t('searchItems')}
													value={query}
													onChange={(e) => {
														setQuery(e.target.value);
														setSelection(new Set());
													}}
												/>
											</div>
											<NativeSelect
												className="max-w-[45%] w-auto"
												value={filter}
												aria-label={t('filterItems')}
												onChange={(e) => {
													setFilter(e.target.value);
													setSelection(new Set());
												}}
											>
												{['all', 'pending', 'enabled', 'disabled', 'removed'].map((key) => (
													<option key={key} value={key}>
														{t(key === 'all' ? 'currentItems' : key === 'pending' ? 'pendingCount' : key)}
													</option>
												))}
											</NativeSelect>
										</div>
									) : null}
									{visible.length ? (
										<div className="overflow-hidden rounded-xl border border-gray-200 bg-white">
											<div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 bg-gray-50/70 px-4 py-2.5">
												<label className="inline-flex cursor-pointer items-center gap-3 text-xs text-gray-600">
													<Checkbox
														checked={allSelected}
														ref={(node) => {
															if (node) node.indeterminate = selectedItems.length > 0 && !allSelected;
														}}
														disabled={!canWrite || busy || selectable.length === 0}
														onChange={(e) =>
															setSelection(e.target.checked ? new Set(selectable.map((item) => item.id)) : new Set())
														}
													/>
													{selectedItems.length
														? t('selectedCount', { count: selectedItems.length })
														: t('selectVisible')}
												</label>
												{selectedItems.length ? (
													<div className="flex items-center gap-3">
														<button
															type="button"
															disabled={busy || !selectedItems.some((i) => i.status === 'disabled')}
															onClick={() =>
																void applyStatus(
																	selectedItems.filter((i) => i.status === 'disabled').map((i) => i.id),
																	'enabled'
																)
															}
															className="text-xs font-medium text-gray-800 hover:underline disabled:text-gray-400"
														>
															{t('enable')}
														</button>
														<button
															type="button"
															disabled={busy || !selectedItems.some((i) => i.status === 'enabled')}
															onClick={() =>
																void applyStatus(
																	selectedItems.filter((i) => i.status === 'enabled').map((i) => i.id),
																	'disabled'
																)
															}
															className="text-xs font-medium text-gray-600 hover:underline disabled:text-gray-400"
														>
															{t('disable')}
														</button>
													</div>
												) : (
													<span className="text-xs tabular-nums text-gray-500">
														{t('itemCount', { count: visible.length })}
													</span>
												)}
											</div>
											<ul className="divide-y divide-gray-100">
												{visible.map((item) => (
													<McpCatalogItemRow
														currency={currency}
														key={item.id}
														item={item}
														server={server}
														busy={busy || !canWrite}
														selected={selection.has(item.id)}
														onSelect={(checked) =>
															setSelection((current) => {
																const next = new Set(current);
																if (checked) next.add(item.id);
																else next.delete(item.id);
																return next;
															})
														}
														onToggle={(enabled) => void applyStatus([item.id], enabled ? 'enabled' : 'disabled')}
														onReview={() => setReview({ startId: item.id })}
														onSavePricing={onSavePricing}
													/>
												))}
											</ul>
										</div>
									) : (
										<div className="rounded-xl border border-dashed border-gray-200 px-4 py-12 text-center">
											<p className="text-sm text-gray-500">{t(items.length ? 'noMatchingItems' : 'setup.emptyKind')}</p>
											{items.length > 0 && (
												<button
													type="button"
													onClick={() => {
														setQuery('');
														setFilter('all');
													}}
													className="mt-3 text-xs font-medium text-gray-800 hover:underline"
												>
													{t('clearFilters')}
												</button>
											)}
										</div>
									)}
								</div>
							);
							if (!collapseInitialReviewCatalog) return catalogBody;
							return (
								<details className="group border-t border-gray-100">
									<summary className="ui-focus flex cursor-pointer list-none items-center justify-between gap-2 px-4 py-3 text-xs font-medium text-gray-600 hover:bg-gray-50/70 hover:text-gray-900 sm:px-5 [&::-webkit-details-marker]:hidden">
										<span>{t('workspace.expandReviewCatalog', { count: currentItemCount })}</span>
										<ChevronDownIcon className="h-4 w-4 shrink-0 text-gray-400 group-open:rotate-180" aria-hidden="true" />
									</summary>
									{catalogBody}
								</details>
							);
						})()}
					</section>
				</div>
			) : null}
			{review && detail && canWrite ? (
				<McpReviewDialog
					serverSlug={detail.server.slug}
					items={pendingItems}
					startId={review.startId}
					busy={busy}
					onClose={() => setReview(null)}
					onAccept={onAccept}
					onEnable={(id) => onSetItemStatus([id], 'enabled')}
					onAcceptAll={(ids) => onAcceptMany(ids, { confirmFirst: true })}
					onEnableAll={(ids) => onSetItemStatus(ids, 'enabled')}
				/>
			) : null}
		</div>
	);
}
