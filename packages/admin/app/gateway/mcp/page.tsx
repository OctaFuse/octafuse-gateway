'use client';

import { Button } from '@/components/ui/controls';
import { useAdminPagePermissions } from '@/lib/admin-page-permissions';
import { useHasOpened } from '@/lib/use-has-opened';
import { useProxyBaseUrl } from '@/components/proxy-connection-provider';
import { AdminPageTitle } from '@/components/admin-page-title';

import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import {
	ClockIcon,
	ServerStackIcon,
	LinkIcon,
	ChevronDownIcon,
	ShieldCheckIcon,
} from '@heroicons/react/24/outline';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import type { StaticMcpServerPresetRow } from '@/lib/mcp-catalog';
import { invocationLogsHref } from '@/lib/request-log-kind';
import { useBillingCurrency } from '@/lib/use-billing-currency';
import { McpServerWorkspace } from './components/mcp-server-workspace';
import { McpSetupStart } from './components/mcp-setup';
import { McpServerDirectory } from './components/mcp-server-directory';
import { mcpWorkspaceSearch, readMcpWorkspaceLocation, type McpConnectAuth } from './mcp-workspace-location';
import { McpServerFormModal, type McpFormSection } from './components/mcp-server-form-modal';
import { hasStaticAuthorization } from './mcp-upstream-oauth';
import { McpAuthorizeDialog } from './components/mcp-upstream-oauth';
import { useMcpServersState } from './use-mcp-servers-state';
import { McpCatalogTestModal } from './components/mcp-catalog-test-modal';
import { McpCatalogModal } from './components/mcp-catalog-modal';
import { McpConnectGuide } from './components/mcp-connect-guide';
import { McpOAuthSettings } from './components/mcp-oauth-settings';
import { OAuthAccessTokensPanel } from './components/oauth-access-tokens-panel';
import styles from './mcp-client-workspace.module.css';

function McpServersWorkspace() {
	const searchParams = useSearchParams();
	const t = useTranslations('mcp');
	const locale = useLocale();
	const billing = useBillingCurrency();
	const [formSection, setFormSection] = useState<McpFormSection>('connection');
	const [catalogOpen, setCatalogOpen] = useState(false);
	const [catalogScope, setCatalogScope] = useState<string | null>(null);
	const [guideScope, setGuideScope] = useState('');
	const [guideAuth, setGuideAuth] = useState<McpConnectAuth>('key');
	const [oauthServer, setOauthServer] = useState<string | null>();
	const [manageOAuth, setManageOAuth] = useState(false);
	// Keep the settings and save confirmation visible when OAuth is first enabled.
	const handleOAuthServer = useCallback((server: string | null) => {
		setOauthServer(server);
		if (server === '') setManageOAuth(true);
	}, []);
	const [oauthDraftOff, setOauthDraftOff] = useState(false);
	const oauthEnabled = Boolean(oauthServer?.trim()) && !oauthDraftOff;
	const proxyBaseUrl = useProxyBaseUrl().url;
	const [section, setSection] = useState<'services' | 'clients'>('services');
	const state = useMcpServersState(section === 'services');
	const permissions = useAdminPagePermissions();
	const canWrite = permissions.includes('mcp.write');
	const canReadConfig = permissions.includes('config.read');
	const tAuth = useTranslations('auth');
	const common = useTranslations('common');
	const showAdministration =
		guideAuth === 'oauth' && canReadConfig && (manageOAuth || (oauthServer !== undefined && !oauthEnabled));
	const oauthUnavailable = !canReadConfig
		? tAuth('permissionUnavailable')
		: oauthServer === undefined
		? common('loading')
		: oauthServer === null
		? t('clientAccess.loadFailed')
		: !oauthServer
		? t(permissions.includes('config.write') ? 'clientAccess.off' : 'clientAccess.offReadOnly')
		: oauthDraftOff
		? t('clientAccess.draftOff')
		: null;
	const oauthOpened = useHasOpened(section === 'clients' && guideAuth === 'oauth');
	const [requestedLocation, setRequestedLocation] = useState<ReturnType<typeof readMcpWorkspaceLocation> | null>(null);
	const appliedLocation = useRef<typeof requestedLocation>(null);
	const pendingLocation = useRef<typeof requestedLocation>(null);
	const observedUrl = useRef<string | null>(null);

	// Ignore our own URL updates, but restore state for Next Link navigation as well as browser history.
	function replaceLocation(search: string, hash: string) {
		observedUrl.current = `${search}${hash}`;
		window.history.replaceState(null, '', `${window.location.pathname}${search}${hash}`);
	}
	const sections = [
		{ id: 'services', icon: ServerStackIcon, label: t('sections.services') },
		{ id: 'clients', icon: LinkIcon, label: t('sections.clients') },
	] as const;

	// Pass app-owned history data so Next also updates its cached navigation URL.
	function selectSection(next: 'services' | 'clients') {
		setSection(next);
		replaceLocation(window.location.search, next === 'clients' ? '#mcp-panel-clients' : '');
	}

	useEffect(() => {
		const restoreLocation = () => {
			const url = `${window.location.search}${window.location.hash}`;
			if (observedUrl.current === url) return;
			observedUrl.current = url;
			const location = readMcpWorkspaceLocation(window.location.search, window.location.hash);
			pendingLocation.current = location;
			setRequestedLocation(location);
			setSection(location.section);
			setGuideScope(location.scope);
			setGuideAuth(location.auth);
			setManageOAuth(['#mcp-oauth', '#oauth-access-tokens'].includes(window.location.hash));
		};
		restoreLocation();
		window.addEventListener('hashchange', restoreLocation);
		window.addEventListener('popstate', restoreLocation);
		return () => {
			window.removeEventListener('hashchange', restoreLocation);
			window.removeEventListener('popstate', restoreLocation);
		};
	}, [searchParams]);

	const { servers, selectedId, selectServer, listLoading, listError, busy, formMode } = state;
	const selectedSlug = servers.find((server) => server.id === selectedId)?.slug ?? null;
	useEffect(() => {
		if (
			!requestedLocation ||
			pendingLocation.current !== requestedLocation ||
			listLoading ||
			listError ||
			busy ||
			formMode
		)
			return;
		const requested =
			appliedLocation.current !== requestedLocation
				? servers.find((server) => server.slug === requestedLocation.server)
				: undefined;
		const selected = servers.find((server) => server.id === selectedId);
		const next = requested ?? selected ?? servers[0];
		if (next?.id !== (selectedId ?? undefined)) {
			selectServer(next?.id ?? null);
			return;
		}
		appliedLocation.current = requestedLocation;
	}, [servers, selectedId, selectServer, requestedLocation, listLoading, listError, busy, formMode]);

	useEffect(() => {
		if (
			!requestedLocation ||
			pendingLocation.current !== requestedLocation ||
			appliedLocation.current !== requestedLocation ||
			listLoading ||
			listError
		)
			return;
		const server = servers.find((entry) => entry.id === selectedId);
		if (selectedId && !server) return;
		const hash =
			section === 'clients'
				? ['#mcp-panel-clients', '#mcp-client-guide', '#mcp-oauth', '#oauth-access-tokens'].includes(
						window.location.hash
				  )
					? window.location.hash
					: '#mcp-panel-clients'
				: '';
		replaceLocation(mcpWorkspaceSearch(window.location.search, server?.slug ?? null, guideScope, guideAuth), hash);
	}, [servers, selectedId, section, guideScope, guideAuth, requestedLocation, listLoading, listError]);

	useEffect(() => {
		if (
			section === 'clients' &&
			['#mcp-client-guide', '#mcp-oauth', '#oauth-access-tokens'].includes(window.location.hash)
		) {
			const target =
				window.location.hash === '#mcp-client-guide'
					? 'mcp-client-guide'
					: !oauthEnabled
					? 'mcp-oauth'
					: window.location.hash.slice(1);
			document.getElementById(target)?.scrollIntoView({ block: 'start' });
		}
	}, [section, requestedLocation, guideAuth, oauthEnabled, oauthServer]);

	function selectClientAuth(auth: McpConnectAuth) {
		setGuideAuth(auth);
		// Do not retain an OAuth-only anchor when switching to the API Key guide.
		replaceLocation(mcpWorkspaceSearch(window.location.search, selectedSlug, guideScope, auth), '#mcp-panel-clients');
	}

	function showClientGuide(scope: string, auth: McpConnectAuth = 'key') {
		setGuideScope(scope);
		setManageOAuth(false);
		setGuideAuth(auth);
		setSection('clients');
		replaceLocation(mcpWorkspaceSearch(window.location.search, selectedSlug, scope, auth), '#mcp-client-guide');
		requestAnimationFrame(() => {
			const guide = document.getElementById('mcp-client-guide');
			guide?.focus({ preventScroll: true });
			guide?.scrollIntoView({ block: 'start' });
		});
	}

	function openCreate() {
		setCatalogOpen(false);
		setFormSection('connection');
		state.openCreate();
	}

	function openCreateFromPreset(preset: StaticMcpServerPresetRow) {
		setCatalogOpen(false);
		setFormSection('connection');
		state.openCreateFromPreset(preset, locale);
	}

	const firstService = !servers.length && !listLoading && !listError;
	const currency = billing.loading ? '—' : billing.currency;
	return (
		<div className="admin-content-workspace content-tone-tools min-w-0 p-4 sm:p-6 lg:p-8">
			<div className="mb-4 flex flex-wrap items-center justify-between gap-3">
				<div>
					<AdminPageTitle>{t('title')}</AdminPageTitle>
					<p className="mt-1 text-sm text-gray-500">{t('setup.subtitle')}</p>
				</div>
				<div className="flex flex-wrap items-center gap-2">
					{permissions.includes('logs.read') && (
						<Link
							href={invocationLogsHref({ source: 'mcp' })}
							className="inline-flex h-9 items-center gap-2 rounded-lg border border-gray-200 bg-white px-3 text-sm text-gray-700 hover:bg-gray-50"
						>
							<ClockIcon className="h-4 w-4" aria-hidden="true" />
							{t('ui.invocations')}
						</Link>
					)}
				</div>
			</div>
			<div role="tablist" aria-label={t('sections.label')} className="admin-detail-tabs mb-4 flex flex-wrap gap-1">
				{sections.map(({ id, label, icon: Icon }, index) => (
					<button
						key={id}
						id={`mcp-tab-${id}`}
						type="button"
						role="tab"
						aria-selected={section === id}
						aria-controls={`mcp-panel-${id}`}
						tabIndex={section === id ? 0 : -1}
						onClick={() => selectSection(id)}
						onKeyDown={(event) => {
							let nextIndex: number;
							switch (event.key) {
								case 'ArrowRight':
									nextIndex = (index + 1) % sections.length;
									break;
								case 'ArrowLeft':
									nextIndex = (index + sections.length - 1) % sections.length;
									break;
								case 'Home':
									nextIndex = 0;
									break;
								case 'End':
									nextIndex = sections.length - 1;
									break;
								default:
									return;
							}
							event.preventDefault();
							const next = sections[nextIndex].id;
							selectSection(next);
							document.getElementById(`mcp-tab-${next}`)?.focus();
						}}
						className={`inline-flex items-center gap-2 border-b-2 px-1 pb-3 text-sm font-medium transition-colors ui-focus ${
							section === id
								? 'border-gray-900 text-gray-900'
								: 'border-transparent text-gray-500 hover:border-gray-300 hover:text-gray-700'
						}`}
					>
						<Icon className="h-4 w-4" aria-hidden="true" />
						{label}
					</button>
				))}
			</div>
			<div
				id="mcp-panel-services"
				role="tabpanel"
				aria-labelledby="mcp-tab-services"
				hidden={section !== 'services'}
				tabIndex={0}
			>
				{firstService ? (
					<McpSetupStart
						canWrite={canWrite}
						onCreate={() => setCatalogOpen(true)}
					/>
				) : (
					<div className="grid min-w-0 items-start gap-4 lg:grid-cols-[212px_minmax(0,1fr)] xl:grid-cols-[232px_minmax(0,1fr)]">
						<McpServerDirectory
							servers={state.servers}
							selectedId={state.selectedId}
							busy={state.busy}
							loading={state.listLoading}
							error={state.listError}
							canWrite={canWrite}
							onAdd={() => setCatalogOpen(true)}
							onSelect={state.selectServer}
							onRefresh={() => {
								void state.loadList();
								if (state.selectedId) void state.loadDetail(state.selectedId);
							}}
						/>
						<div className="min-w-0">
							{state.selectedId ? (
								<McpServerWorkspace
									proxyBaseUrl={proxyBaseUrl}
									currency={currency}
									key={state.selectedId ?? 'empty'}
									detail={state.detail}
									loading={state.detailLoading}
									error={state.detailError}
									tab={state.tab}
									busy={state.busy}
									action={state.action}
									revealed={state.revealed}
									testResult={state.testResult}
									onTab={state.setTab}
									onRetry={() => {
										if (state.selectedId) void state.loadDetail(state.selectedId);
									}}
									onEdit={(section = 'connection') => {
										setFormSection(section);
										const server = state.detail?.server;
										if (server) state.openEdit(server);
									}}
									onToggleServer={() => void state.toggleServer()}
									onTest={() => void state.test()}
									onAuthorize={() => state.setAuthorizationId(state.selectedId)}
									onDisconnect={state.disconnect}
									onCatalogTest={() => {
										const server = state.servers.find((s) => s.id === state.selectedId);
										if (server) setCatalogScope(server.slug);
									}}
									onConnectGuide={showClientGuide}
									onSync={() => state.sync()}
									onReveal={() => void state.reveal()}
									onSetItemStatus={state.setItemStatus}
									onAccept={state.accept}
									onAcceptMany={state.acceptMany}
									onSavePricing={state.savePricing}
									onDelete={() => void state.removeServer()}
								/>
							) : (
								<div className="admin-content-panel rounded-xl border border-gray-200 bg-white px-6 py-16 text-center">
									<ServerStackIcon className="mx-auto h-8 w-8 text-gray-300" aria-hidden="true" />
									<p className="mt-4 text-sm text-gray-500">
										{t(
											state.listLoading
												? 'workspace.loading'
												: state.servers.length
												? 'workspace.selectService'
												: 'emptyHint'
										)}
									</p>
								</div>
							)}
						</div>
					</div>
				)}
			</div>
			{/* Keep both panels mounted so switching tabs preserves filters and unsaved OAuth settings. */}
			<div
				id="mcp-panel-clients"
				className={styles.clients}
				role="tabpanel"
				aria-labelledby="mcp-tab-clients"
				hidden={section !== 'clients'}
				tabIndex={0}
			>
				<div id="mcp-client-guide" tabIndex={-1} className="scroll-mt-4 focus:outline-none">
					<section id="mcp-client-documentation" aria-label={t('clientAccess.title')} className="min-w-0">
						{listError ? (
							<div
								role="alert"
								className="admin-content-panel flex flex-wrap items-center gap-3 rounded-xl border border-gray-200 bg-white p-5 text-sm text-red-700"
							>
								{t('loadFailed')}
								<Button onClick={() => void state.loadList()}>{t('retry')}</Button>
								{canReadConfig && guideAuth !== 'oauth' && (
									<a href="#mcp-oauth" className="ui-focus rounded font-medium text-teal-700 hover:underline">
										{t('setup.manageAccess')}
									</a>
								)}
							</div>
						) : listLoading && !servers.length ? (
							<p role="status" className="text-sm text-gray-500">
								{t('workspace.loading')}
							</p>
						) : (
							<McpConnectGuide
								servers={servers}
								scope={guideScope}
								onScopeChange={setGuideScope}
								auth={guideAuth}
								onAuthChange={selectClientAuth}
								oauthUnavailable={oauthUnavailable}
								onManageServices={() => {
									const target = servers.find((server) => server.slug === guideScope);
									if (target) selectServer(target.id);
									selectSection('services');
								}}
								onTest={() => setCatalogScope(guideScope)}
								testDisabled={busy}
							/>
						)}
					</section>
					{guideAuth === 'oauth' && canReadConfig && oauthEnabled && (
						<button
							type="button"
							className="admin-content-panel ui-focus mt-4 flex w-full flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-gray-200 bg-white px-4 py-4 text-left hover:bg-gray-50 sm:px-5"
							aria-expanded={manageOAuth}
							aria-controls="mcp-client-administration"
							onClick={() => {
								setManageOAuth(!manageOAuth);
								replaceLocation(window.location.search, manageOAuth ? '#mcp-panel-clients' : '#mcp-oauth');
							}}
						>
							<span className="ui-section-title">
								<ShieldCheckIcon className="h-4 w-4 text-gray-500" aria-hidden="true" />
								{t('setup.manageAccess')}
							</span>
							<span className="min-w-0 flex-1 basis-64 break-all text-xs leading-5 text-gray-500">
								{t('oauth.serverTitle')} · {oauthServer}
							</span>
							<ChevronDownIcon
								className={`h-4 w-4 text-gray-500 ${manageOAuth ? 'rotate-180' : ''}`}
								aria-hidden="true"
							/>
						</button>
					)}
					<div id="mcp-client-administration" hidden={!showAdministration} className="mt-4">
						<div className={styles.authorization}>
							{oauthOpened && canReadConfig && (
								<McpOAuthSettings
									onSaved={handleOAuthServer}
									onDraftOffChange={setOauthDraftOff}
									onOpenGuide={() => showClientGuide(guideScope, 'oauth')}
								/>
							)}
							<div hidden={!oauthEnabled || !canReadConfig}>
								<OAuthAccessTokensPanel active={section === 'clients' && showAdministration && oauthEnabled} />
							</div>
						</div>
					</div>
				</div>
			</div>
			{catalogScope !== null ? (
				<McpCatalogTestModal
					servers={state.servers}
					initialSlug={catalogScope}
					onClose={() => {
						setCatalogScope(null);
					}}
				/>
			) : null}
			{catalogOpen ? (
				<McpCatalogModal
					open={catalogOpen}
					servers={state.servers}
					onSelect={openCreateFromPreset}
					onManualCreate={openCreate}
					onClose={() => setCatalogOpen(false)}
				/>
			) : null}
			{state.formMode ? (
				<McpServerFormModal
					key={state.formKey}
					currency={currency}
					mode={state.formMode}
					initialSection={formSection}
					form={state.form}
					busy={state.busy}
					detecting={state.action === 'oauth:detect'}
					urlMasked={state.editingServer?.urlMasked}
					savedHeaderNames={state.editingServer?.authHeaderNames ?? []}
					hasUpstreamOAuth={
						!['disconnected', 'required'].includes(state.editingServer?.upstreamOAuth?.status ?? 'disconnected')
					}
					selectedPreset={state.selectedPreset}
					onOpenCatalog={
						state.formMode === 'create'
							? () => {
									state.closeForm();
									setCatalogOpen(true);
							  }
							: undefined
					}
					onChange={state.setForm}
					onClose={state.closeForm}
					onSubmit={() => void state.submitForm()}
				/>
			) : null}
			{state.detail &&
				state.authorizationId === state.detail.server.id &&
				!state.detailError &&
				permissions.includes('mcp.write') &&
				!hasStaticAuthorization(state.detail.server) && (
					<McpAuthorizeDialog
						server={state.detail.server}
						busy={state.busy}
						recommendedScopes={state.recommendedScopesByServerId[state.detail.server.id]}
						onAuthorize={state.authorize}
						onClose={() => state.setAuthorizationId(null)}
					/>
				)}
		</div>
	);
}

export default function McpServersPage() {
	const t = useTranslations('common');
	return (
		<Suspense
			fallback={
				<div role="status" className="p-6 text-sm text-gray-500">
					{t('loading')}
				</div>
			}
		>
			<McpServersWorkspace />
		</Suspense>
	);
}
