'use client';

import { deferQuery } from '@/lib/defer-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useFeedback } from '@/components/feedback';
import { readApiJson } from '@/lib/api-json';
import type { McpPricingRule } from '@octafuse/core';
import type { StaticMcpServerPresetRow } from '@/lib/mcp-catalog';
import { buildServerFormFromPreset, type McpSelectedPreset } from './mcp-preset-form';
import { pricingDraftFromRule, pricingRuleFromDraft, type PricingDraftError } from './mcp-pricing-draft';
import { rememberUpstreamOAuth, type UpstreamOAuthInput } from './mcp-upstream-oauth';
import { EMPTY_FORM, type CatalogItem, type ServerDetail, type ServerForm, type ServerSummary } from './mcp-types';

export function useMcpServersState(showDetail: boolean) {
	const t = useTranslations('mcp');
	const tCommon = useTranslations('common');
	const { notify, confirm } = useFeedback();
	const [servers, setServers] = useState<ServerSummary[]>([]);
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const selected = useRef<string | null>(null);
	const [detail, setDetail] = useState<ServerDetail | null>(null);
	const [tab, setTab] = useState<CatalogItem['kind']>('tool');
	const [formMode, setFormMode] = useState<'create' | 'edit' | null>(null);
	const [formKey, setFormKey] = useState(0);
	const [selectedPreset, setSelectedPreset] = useState<McpSelectedPreset | null>(null);
	const [recommendedScopesByServerId, setRecommendedScopesByServerId] = useState<Record<string, string[]>>({});
	const [editingServer, setEditingServer] = useState<ServerSummary | null>(null);
	const [authorizationId, setAuthorizationId] = useState<string | null>(null);
	const [form, setForm] = useState<ServerForm>(EMPTY_FORM);
	const [action, setAction] = useState<string | null>(null);
	const actionLock = useRef(false);
	const [listLoading, setListLoading] = useState(true);
	const [listError, setListError] = useState(false);
	const [detailLoading, setDetailLoading] = useState(false);
	const [detailError, setDetailError] = useState(false);
	const [revealed, setRevealed] = useState<{ url: string; authHeaders: Record<string, string> } | null>(null);
	const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
	const detailRequest = useRef(0);
	const listRequest = useRef(0);

	const loadList = useCallback(async () => {
		const request = ++listRequest.current;
		setListLoading(true);
		try {
			const response = await readApiJson<ServerSummary[]>(await fetch('/api/admin/mcp-servers'));
			if (request !== listRequest.current) return;
			if (!response.success || !response.data) throw new Error(response.message || t('loadFailed'));
			setServers(response.data);
			setListError(false);
		} catch {
			if (request === listRequest.current) setListError(true);
		} finally {
			if (request === listRequest.current) setListLoading(false);
		}
	}, [t]);

	const loadDetail = useCallback(
		async (id: string) => {
			const request = ++detailRequest.current;
			setDetailLoading(true);
			setDetailError(false);
			try {
				const response = await readApiJson<ServerDetail>(await fetch(`/api/admin/mcp-servers/${id}`));
				if (request !== detailRequest.current || selected.current !== id) return;
				if (!response.success || !response.data) throw new Error(response.message || t('loadFailed'));
				setDetail(response.data);
				return response.data;
			} catch {
				if (request === detailRequest.current && selected.current === id) setDetailError(true);
			} finally {
				if (request === detailRequest.current) setDetailLoading(false);
			}
		},
		[t]
	);

	useEffect(() => deferQuery(loadList), [loadList]);
	useEffect(() => {
		if (showDetail && selectedId && !detail && !detailLoading && !detailError) {
			void loadDetail(selectedId);
		}
	}, [showDetail, selectedId, detail, detailLoading, detailError, loadDetail]);
	useEffect(
		() => () => {
			++detailRequest.current;
			++listRequest.current;
		},
		[]
	);

	const selectServer = useCallback((id: string | null) => {
		if (selected.current === id) return;
		selected.current = id;
		++detailRequest.current;
		setSelectedId(id);
		setAuthorizationId(null);
		setDetail(null);
		setRevealed(null);
		setTestResult(null);
		setDetailError(false);
		setDetailLoading(false);
		setTab('tool');
	}, []);

	function openCreate() {
		setForm({ ...EMPTY_FORM, headers: [{ key: '', value: '' }] });
		setEditingServer(null);
		setSelectedPreset(null);
		setFormKey((k) => k + 1);
		setFormMode('create');
	}

	function openCreateFromPreset(preset: StaticMcpServerPresetRow, locale: string) {
		const { form: nextForm, meta } = buildServerFormFromPreset(
			preset,
			locale,
			servers.map((server) => server.slug),
		);
		setForm(nextForm);
		setEditingServer(null);
		setSelectedPreset(meta);
		setFormKey((k) => k + 1);
		setFormMode('create');
	}

	function openEdit(server: ServerSummary) {
		setEditingServer(server);
		setSelectedPreset(null);
		setRevealed(null);
		setForm({
			slug: server.slug,
			name: server.name,
			description: server.description ?? '',
			url: '',
			headers: server.authHeaderNames.length
				? server.authHeaderNames.map((key) => ({ key, value: '' }))
				: [{ key: '', value: '' }],
			pricing: pricingDraftFromRule(server.pricing),
			timeoutMs: String(server.timeoutMs),
			maxResponseBytes: String(server.maxResponseBytes),
		});
		setFormKey((k) => k + 1);
		setFormMode('edit');
	}

	function closeForm() {
		setFormMode(null);
		setSelectedPreset(null);
	}

	async function perform(key: string, task: () => Promise<boolean | void>, fallback = t('actionFailed')) {
		if (actionLock.current) return false;
		actionLock.current = true;
		setAction(key);
		try {
			return (await task()) !== false;
		} catch (error) {
			notify(
				'error',
				error instanceof TypeError ? tCommon('networkError') : error instanceof Error ? error.message : fallback
			);
			return false;
		} finally {
			actionLock.current = false;
			setAction(null);
		}
	}

	async function mutate(path: string, method: string, body?: unknown) {
		const response = await readApiJson<unknown>(
			await fetch(`/api/admin/mcp-servers${path}`, {
				method,
				...(path.includes('/oauth/') && { redirect: 'error' as const }),
				...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
			})
		);
		if (!response.success) throw new Error(response.message || t('actionFailed'));
		return response.data;
	}

	async function refresh(id: string) {
		setRevealed(null);
		await loadList();
		if (selected.current === id) return loadDetail(id);
	}

	async function detectAuthorization(id: string) {
		setAction('oauth:detect');
		// The server is already saved. A failed probe must not prompt another creation.
		const data = await mutate(`/${id}/oauth/detect`, 'POST').catch(() => null) as { status?: string } | null;
		return data?.status ?? 'unknown';
	}

	async function submitForm() {
		return perform(
			'save',
			async () => {
				const pricing = pricingRuleFromDraft(form.pricing);
				if (!pricing.ok) throw new Error(pricingErrorText(pricing.error));
				const authHeaders = Object.fromEntries(
					form.headers.filter((row) => row.key.trim()).map((row) => [row.key.trim(), row.value])
				);
				const body = {
					name: form.name.trim(),
					description: form.description.trim() || null,
					authHeaders,
					pricing: pricing.rule,
					timeoutMs: Number(form.timeoutMs),
					maxResponseBytes: Number(form.maxResponseBytes),
				};
				const creating = formMode === 'create';
				const url = form.url.trim();
				const presetScopes = creating ? selectedPreset?.recommendedScopes : undefined;
				let id: string;
				if (creating) {
					const created = await mutate('', 'POST', { ...body, slug: form.slug.trim(), url }) as { id: string };
					id = created.id;
					if (presetScopes?.length) {
						setRecommendedScopesByServerId((prev) => ({ ...prev, [id]: presetScopes }));
					}
				} else if (editingServer) {
					id = editingServer.id;
					await mutate(`/${id}`, 'PATCH', { ...body, ...(url ? { url } : {}) });
				} else return false;

				const detect = !Object.keys(authHeaders).length && !/[?#]/.test(url) &&
					(creating || url || editingServer?.authHeaderNames.length || editingServer?.lastSyncError);
				const status = detect ? await detectAuthorization(id) : 'skipped';
				setFormMode(null);
				setSelectedPreset(null);
				setTestResult(null);
				if (creating) {
					await loadList();
					selectServer(id);
				} else await refresh(id);
				if (status === 'required') setAuthorizationId(id);
				else if (status === 'unauthorized' || status === 'unknown') notify('info', t('saved'), t(`detect.${status}`));
				else notify('success', t(creating ? 'createdHint' : 'saved'));
			},
			t('saveFailed')
		);
	}

	async function sync(id = selectedId): Promise<'review' | 'done' | 'failed'> {
		if (!id) return 'failed';
		let hasPendingChanges = false;
		const ok = await perform(`sync:${id}`, async () => {
			setTestResult(null);
			try {
				const result = (await mutate(`/${id}/sync`, 'POST')) as {
					added: unknown[];
					changed: unknown[];
					removed: unknown[];
				};
				hasPendingChanges = result.added.length > 0 || result.changed.length > 0;
				notify(
					'success',
					t('synced'),
					t('syncSummary', {
						added: result.added.length,
						changed: result.changed.length,
						removed: result.removed.length,
					})
				);
			} catch (error) {
				// Prefer the persisted inline error. Keep the toast for failures the workspace cannot show.
				const updated = await refresh(id);
				if (error instanceof Error && updated?.server.lastSyncError === error.message) return false;
				throw error;
			}
			await refresh(id);
		});
		if (!ok) return 'failed';
		return hasPendingChanges && selected.current === id ? 'review' : 'done';
	}

	async function test() {
		if (!selectedId) return;
		const id = selectedId;
		setTestResult(null);
		if (detail?.server.upstreamOAuth?.status === 'required') {
			return perform('oauth:detect', async () => {
				const status = await detectAuthorization(id);
				await refresh(id);
				if (status === 'required') setAuthorizationId(id);
				else if (status === 'unauthorized' || status === 'unknown') notify('info', t(`detect.${status}`));
			});
		}
		return perform(`test:${id}`, async () => {
			try {
				const result = (await mutate(`/${id}/test`, 'POST')) as {
					counts: { tools: number; prompts: number; resources: number };
				};
				if (selected.current === id) setTestResult({ ok: true, message: t('testSummary', result.counts) });
			} catch (error) {
				if (selected.current !== id) throw error;
				setTestResult({
					ok: false,
					message: error instanceof TypeError ? tCommon('networkError') : error instanceof Error ? error.message : t('actionFailed'),
				});
				return false;
			} finally {
				await refresh(id);
			}
		});
	}

	async function authorize(input: UpstreamOAuthInput) {
		if (!detail) return;
		const { server } = detail;
		return perform('oauth:start', async () => {
			const data = await mutate(`/${server.id}/oauth/start`, 'POST', input) as { authorizationUrl: string };
			try {
				window.location.assign(rememberUpstreamOAuth(window.sessionStorage, server, data.authorizationUrl));
			} catch {
				throw new Error(t('upstreamOAuth.redirectFailed'));
			}
		});
	}

	async function disconnect() {
		if (!detail) return;
		const { server } = detail;
		if (!(await confirm({
			title: t('upstreamOAuth.disconnect'),
			message: t('upstreamOAuth.disconnectConfirm', { name: server.name }),
			confirmLabel: t('upstreamOAuth.disconnect'),
			danger: true,
		}))) return;
		return perform('oauth:disconnect', async () => {
			const data = await mutate(`/${server.id}/oauth/disconnect`, 'POST') as { revoked?: boolean } | undefined;
			setTestResult(null);
			await refresh(server.id);
			notify('success', t('upstreamOAuth.status.disconnected'),
				data?.revoked ? undefined : t('upstreamOAuth.verifyRevocation'));
		});
	}

	async function toggleServer() {
		if (!detail) return;
		const server = detail.server;
		return perform('status', async () => {
			await mutate(`/${server.id}`, 'PATCH', { status: server.status === 'active' ? 'disabled' : 'active' });
			await refresh(server.id);
			notify('success', t('saved'));
		});
	}

	async function setItemStatus(ids: string[], status: 'enabled' | 'disabled') {
		if (!selectedId || !ids.length) return false;
		const id = selectedId;
		if (
			ids.length > 1 &&
			!(await confirm({
				title: t(status === 'enabled' ? 'batchEnableTitle' : 'batchDisableTitle'),
				message: t(status === 'enabled' ? 'batchEnableConfirm' : 'batchDisableConfirm', { count: ids.length }),
				confirmLabel: t(status === 'enabled' ? 'enable' : 'disable'),
			}))
		)
			return false;
		return perform('items', async () => {
			await mutate(`/${id}/items/status`, 'POST', { ids, status });
			await refresh(id);
			notify('success', t('saved'));
		});
	}

	async function accept(itemId: string) {
		if (!selectedId) return false;
		const id = selectedId;
		return perform(`accept:${itemId}`, async () => {
			await mutate(`/${id}/items/${itemId}/accept`, 'POST');
			await refresh(id);
			notify('success', t('accepted'));
		});
	}

	/** Accepts several pending definition changes in one request; `confirmFirst` asks once for the whole batch. */
	async function acceptMany(ids: string[], options: { confirmFirst?: boolean } = {}) {
		if (!selectedId || !ids.length) return false;
		const id = selectedId;
		if (
			options.confirmFirst &&
			!(await confirm({
				title: t('acceptAllTitle'),
				message: t('acceptAllConfirm', { count: ids.length }),
				confirmLabel: t('accept'),
			}))
		)
			return false;
		return perform('accept:batch', async () => {
			const result = (await mutate(`/${id}/items/accept`, 'POST', { ids })) as { accepted: number };
			await refresh(id);
			notify('success', t('acceptedMany', { count: result.accepted }));
		});
	}

	function pricingErrorText(error: PricingDraftError) {
		return t(`pricing.${error}`);
	}

	/** `null` restores the server default rule. */
	async function savePricing(item: CatalogItem, pricing: Record<string, unknown> | McpPricingRule | null) {
		if (!selectedId) return false;
		const id = selectedId;
		return perform(`price:${item.id}`, async () => {
			await mutate(`/${id}/items/${item.id}`, 'PATCH', { pricing });
			await loadDetail(id);
			notify('success', t('saved'));
		});
	}

	async function reveal() {
		if (!selectedId) return;
		if (revealed) {
			setRevealed(null);
			return;
		}
		const id = selectedId;
		return perform('reveal', async () => {
			const response = await readApiJson<{ url: string; authHeaders: Record<string, string> }>(
				await fetch(`/api/admin/mcp-servers/${id}/reveal`)
			);
			if (!response.success || !response.data) throw new Error(response.message || t('revealFailed'));
			if (selected.current === id) setRevealed(response.data);
		});
	}

	async function removeServer() {
		if (!selectedId || !detail) return;
		const id = selectedId;
		const auth = detail.server.upstreamOAuth?.status;
		const message = t('confirmDeleteNamed', { name: detail.server.name });
		if (
			!(await confirm({
				title: t('confirmDeleteTitle'),
				message: auth && auth !== 'disconnected' && auth !== 'required' ? message + ' ' + t('deleteOAuthHint') : message,
				danger: true,
				confirmLabel: tCommon('delete'),
			}))
		)
			return;
		return perform('delete', async () => {
			const data = await mutate(`/${id}`, 'DELETE') as { revoked: boolean | null } | undefined;
			setRecommendedScopesByServerId((prev) => {
				if (!(id in prev)) return prev;
				const next = { ...prev };
				delete next[id];
				return next;
			});
			selectServer(null);
			await loadList();
			if (data?.revoked === false) notify('info', t('deleted'), t('upstreamOAuth.verifyRevocation'));
			else notify('success', t('deleted'), data?.revoked ? t('deleteOAuthRevoked') : undefined);
		});
	}

	return {
		servers,
		detail,
		selectedId,
		selectServer,
		tab,
		setTab,
		formMode,
		formKey,
		selectedPreset,
		recommendedScopesByServerId,
		closeForm,
		form,
		setForm,
		editingServer,
		authorizationId,
		setAuthorizationId,
		busy: action != null,
		action,
		listLoading,
		listError,
		detailLoading: detailLoading || (selectedId !== null && !detail && !detailError),
		detailError,
		loadList,
		loadDetail,
		revealed,
		testResult,
		openCreate,
		openCreateFromPreset,
		openEdit,
		submitForm,
		sync,
		test,
		accept,
		acceptMany,
		authorize,
		disconnect,
		toggleServer,
		setItemStatus,
		savePricing,
		reveal,
		removeServer,
	};
}
