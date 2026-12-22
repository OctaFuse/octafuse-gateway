'use client';

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { useAdminPageAccess } from '@/lib/admin-page-permissions';
import { readApiJson } from '@/lib/api-json';
import { useAdminDialog } from '@/components/use-admin-dialog';
import { compareVersions } from '@/lib/updates/release-source';
import { newUpdateId, UPDATE_UUID, type UpdateStatus } from '@/lib/updates/types';
import { canConfirmInstallation, isPreparedUpdate, mergeReleaseDiscovery, mergeExecutionStatus } from '@/lib/updates/client-update-state';
import { UpdateAvailableNotice } from './UpdateAvailableNotice';
import { UpdateReleaseNotes } from './UpdateReleaseNotes';
import { CloudflareUpdateRecovery } from './CloudflareUpdateRecovery';

const STORAGE_KEY = 'octafuse.admin.update';
let discovery: Promise<UpdateStatus> | null = null;
class UpdateStatusError extends Error {
	constructor(public status: number, message: string) { super(message); }
}
async function fetchStatus(query = '') {
	const response = await fetch(`/api/admin/updates/status${query}`, { cache: 'no-store', signal: AbortSignal.timeout(10_000) });
	const result = await readApiJson<UpdateStatus>(response);
	if (!response.ok || !result.success || !result.data) throw new UpdateStatusError(response.status, result.message || 'Update status unavailable');
	return result.data;
}
function discover() {
	discovery ??= fetchStatus('?check=true').finally(() => { discovery = null; });
	return discovery;
}
interface UpdateContextValue {
	status: UpdateStatus | null;
	lastCheckedAt: string | null;
	checking: boolean;
	checkError: string;
	check: (manual?: boolean) => Promise<void>;
	download: () => Promise<void>;
	query: (id: string) => void;
}
const UpdateContext = createContext<UpdateContextValue>({ status: null, lastCheckedAt: null, checking: false, checkError: '', check: async () => {}, download: async () => {}, query: () => {} });
export function useVersionUpdate() { return useContext(UpdateContext); }

export function UpdateProvider({ children }: { children: ReactNode }) {
	const access = useAdminPageAccess();
	const t = useTranslations('updates');
	const [status, setStatus] = useState<UpdateStatus | null>(null);
	const [lastCheckedAt, setLastCheckedAt] = useState<string | null>(null);
	const [checking, setChecking] = useState(false);
	const [checkError, setCheckError] = useState('');
	const [id, setId] = useState<string | null>(null);
	const [open, setOpen] = useState(false);
	const [waiting, setWaiting] = useState(false);
	const [error, setError] = useState('');
	const [paused, setPaused] = useState(false);
	const [posting, setPosting] = useState(false);
	const [postingAction, setPostingAction] = useState<'prepare' | 'install'>('prepare');
	const [now, setNow] = useState(Date.now);
	const [round, setRound] = useState(0);
	const [backup, setBackup] = useState(false);
	const [gradualConsent, setGradualConsent] = useState(false);
	const [downtimeConsent, setDowntimeConsent] = useState(false);
	const [manualHandling, setManualHandling] = useState(false);
	const requestBusy = useRef(false);
	const checkingRef = useRef(false);
	const reloadRequested = useRef(false);
	const publicCompletion = useRef<string | null>(null);
	const statusRef = useRef(status); statusRef.current = status;
	const identityRef = useRef(access?.id); identityRef.current = access?.id;
	const update = status?.update?.updateId === id ? status.update : null;
	const ready = update?.state === 'ready';
	const cloudflare = status?.deploymentMode === 'cloudflare';
	const gradual = status?.strategy === 'workers-gradual';
	const offline = update?.installationMode === 'offline';
	const release = status?.availableRelease;
	const preparedNotes = release && release.version === update?.targetVersion &&
		release.catalogFingerprint === update?.catalogFingerprint && !status?.checkError ? release : null;
	const canReviewRelease = !update?.catalogFingerprint || Boolean(preparedNotes);
	useEffect(() => {
		if (!open || !ready || !update?.catalogFingerprint || preparedNotes) return;
		let cancelled = false;
		void discover().then(result => {
			if (!cancelled) setStatus(current => mergeReleaseDiscovery(current, result));
		}).catch(() => undefined);
		return () => { cancelled = true; };
	}, [open, ready, update?.catalogFingerprint, preparedNotes]);
	useEffect(() => {
		if (!open || !ready) return;
		setNow(Date.now());
		const timer = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, [open, ready, update?.updateId]);
	const canClose = !posting && (gradual || ready || paused || Boolean(error) || update?.state === 'failed' || Boolean(update?.executionUncertain));
	const close = useCallback(() => setOpen(false), []);
	const dialog = useAdminDialog(open, !canClose, close);
	const query = useCallback((updateId: string) => {
		publicCompletion.current = null;
		setId(updateId); setOpen(true); setPaused(false); setError(''); setBackup(false); setGradualConsent(false);
		setDowntimeConsent(false); setManualHandling(false); setRound((r) => r + 1);
	}, []);
	const post = useCallback(async (updateId: string, action: 'prepare' | 'install', body: unknown) => {
		if (requestBusy.current) return;
		try { localStorage.setItem(STORAGE_KEY, updateId); }
		catch { setError(t('storageFailed')); setOpen(true); return; }
		requestBusy.current = true; setPosting(true); setPostingAction(action); setId(updateId); setOpen(true); setPaused(true); setError('');
		if (action === 'prepare') setStatus((s) => s ? { ...s, update: null } : s);
		let pollId: string | null = updateId;
		try {
			const response = await fetch(action === 'prepare' ? '/api/admin/updates/prepare' : `/api/admin/updates/${updateId}/install`, {
				method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(60_000),
			});
			const result = await readApiJson(response) as { success: boolean; message?: string; code?: string; updateId?: string; data?: { updateId?: string } };
			if (result.success && result.data?.updateId && UPDATE_UUID.test(result.data.updateId)) {
				pollId = result.data.updateId; localStorage.setItem(STORAGE_KEY, pollId);
			}
			if (!response.ok || !result.success) {
				if (result.updateId && UPDATE_UUID.test(result.updateId)) { pollId = result.updateId; localStorage.setItem(STORAGE_KEY, pollId); }
				else if (response.status < 500 || result.code) {
					pollId = null; setError(result.message || t('unknown'));
					if (result.code === 'UPDATE_PREPARATION_REQUIRED') setStatus((s) => s?.update ? { ...s, update: { ...s.update, expiresAt: new Date(0).toISOString() } } : s);
				}
			}
		} catch { setWaiting(true); }
		finally {
			requestBusy.current = false; setPosting(false);
			if (pollId) {
				if (action === 'install') setStatus((s) => s?.update?.updateId === pollId ? { ...s, update: { ...s.update, state: 'running', mode: 'install', phase: 'cutover', step: 'install_prechecking' } } : s);
				query(pollId);
			}
		}
	}, [query, t]);
	const prepare = useCallback(async (data: UpdateStatus) => {
		if (!data.enabled || !data.availableRelease || data.checkError) return;
		if (data.locked || data.update?.state === 'running' || (isPreparedUpdate(data.update) &&
			data.update?.targetVersion === data.availableRelease.version &&
			data.update?.catalogFingerprint === data.availableRelease.catalogFingerprint)) {
			const existing = data.activeUpdateId || data.update?.updateId;
			if (existing) query(existing);
			return;
		}
		const updateId = newUpdateId();
		await post(updateId, 'prepare', { updateId, targetVersion: data.availableRelease.version });
	}, [post, query]);
	const check = useCallback(async (manual = false) => {
		if (checkingRef.current || access?.type !== 'console') return;
		const task = statusRef.current?.update;
		if (manual && (statusRef.current?.locked || task?.state === 'running')) {
			const existing = statusRef.current?.activeUpdateId ?? task?.updateId;
			if (existing) query(existing);
			return;
		}
		checkingRef.current = true; setChecking(true); setCheckError('');
		// Display this check's start time even when discovery reuses the server's release cache.
		setLastCheckedAt(new Date().toISOString());
		const identity = access.id;
		try {
			const result = await discover();
			if (identityRef.current !== identity) return;
			setStatus((current) => mergeReleaseDiscovery(current, result));
			if (result.checkError) setCheckError(t('checkFailed'));
		} catch { if (identityRef.current === identity) setCheckError(t('checkFailed')); }
		finally { checkingRef.current = false; setChecking(false); }
	}, [access?.type, access?.id, query, t]);
	const checkRef = useRef(check); checkRef.current = check;
	useEffect(() => {
		if (access?.type !== 'console') return;
		let cancelled = false;
		const init = async () => {
			let saved: string | null = null;
			try { saved = localStorage.getItem(STORAGE_KEY); } catch { /* no saved work */ }
			try {
				let result: UpdateStatus;
				try { result = await fetchStatus(saved && UPDATE_UUID.test(saved) ? `?updateId=${saved}` : ''); }
				catch (failure) {
					if (!(failure instanceof UpdateStatusError) || failure.status !== 404 || !saved) throw failure;
					try { localStorage.removeItem(STORAGE_KEY); } catch { /* optional */ }
					result = await fetchStatus();
				}
				if (cancelled) return;
				setStatus(result);
				if (result.update?.state === 'running' || (result.locked && result.update)) { query(result.update.updateId); return; }
				if (saved && result.update?.state === 'succeeded') { try { localStorage.removeItem(STORAGE_KEY); } catch { /* optional */ } }
			} catch { /* Discovery below can still work without an enabled update provider. */ }
			if (!cancelled) await checkRef.current(false);
		};
		void init();
		const onVisible = () => {
			if (document.visibilityState === 'visible' && statusRef.current?.update?.state !== 'running' && Date.now() - (Date.parse(statusRef.current?.checkedAt || '') || 0) > 6 * 3_600_000) void checkRef.current(false);
		};
		document.addEventListener('visibilitychange', onVisible);
		return () => { cancelled = true; document.removeEventListener('visibilitychange', onVisible); };
	}, [access?.id, access?.type, query]);
	useEffect(() => {
		if (!id || (!open && !gradual) || paused || posting || access?.type !== 'console') return;
		let cancelled = false;
		let timer: ReturnType<typeof setTimeout>;
		let controller: AbortController;
		const deadline = Date.now() + 45 * 60_000;
		const poll = async () => {
			controller = new AbortController();
			const timeout = setTimeout(() => controller.abort(), 10_000);
			let stop = false;
			try {
				const response = await fetch(`/api/admin/updates/status?updateId=${id}`, { cache: 'no-store', signal: controller.signal });
				if ([502, 503].includes(response.status)) { publicCompletion.current = null; if (!cancelled) setWaiting(true); return; }
				const data = await readApiJson<UpdateStatus>(response);
				if (cancelled) return;
				if (!response.ok || !data.success || !data.data) { setError(data.message || t('unknown')); stop = true; return; }
				setStatus(current => mergeExecutionStatus(current, data.data!)); setWaiting(false); setError('');
				const task = data.data.update;
				if (task?.state === 'ready') stop = true;
				else if (task?.state === 'succeeded' && task.maintenanceState === 'disabled') {
					if (data.data.locked) { publicCompletion.current = null; setWaiting(true); return; }
					if (compareVersions(task.targetVersion, data.data.adminVersion) !== 0) {
						setError(t('versionMismatch')); stop = true; return;
					}
					if (publicCompletion.current !== task.updateId) { publicCompletion.current = task.updateId; return; }
					try { localStorage.removeItem(STORAGE_KEY); } catch { /* optional */ }
					// Reload fetches fresh maintenance state; dispatching first starts a request
					// that navigation immediately aborts inside Next's response handling.
					stop = true;
					if (!reloadRequested.current) { reloadRequested.current = true; window.location.reload(); }
				} else { publicCompletion.current = null; if (task?.state === 'failed' || (task?.executionUncertain && task.owner !== 'admin')) stop = true; }
			} catch { publicCompletion.current = null; if (!cancelled) setWaiting(true); }
			finally {
				clearTimeout(timeout);
				if (!cancelled && !stop) { if (Date.now() >= deadline) setPaused(true); else timer = setTimeout(poll, 3000); }
			}
		};
		void poll();
		return () => { cancelled = true; clearTimeout(timer); controller?.abort(); };
	}, [id, open, gradual, paused, posting, round, access?.type, access?.id, t]);
	const install = async () => {
		if (!canReviewRelease || !canConfirmInstallation(update, { backup, gradual: gradualConsent, downtime: downtimeConsent, manualHandling }) || !update?.preparedFingerprint || requestBusy.current) return;
		await post(update.updateId, 'install', { installationConfirmed: true, backupConfirmed: true, preparedFingerprint: update.preparedFingerprint,
			strategy: status?.strategy, ...(offline ? { downtimeConfirmed: downtimeConsent, manualHandlingConfirmed: manualHandling }
				: { gradualConfirmed: gradualConsent }) });
	};
	const cancelQueued = async () => {
		if (!update || requestBusy.current) return;
		requestBusy.current = true; setPosting(true);
		try {
			const response = await fetch(`/api/admin/updates/${update.updateId}/cancel`, { method: 'POST', signal: AbortSignal.timeout(10000) });
			const payload = await readApiJson(response);
			if (!response.ok || !payload.success) throw Error(payload.message || t('unknown'));
			query(update.updateId);
		} catch (error) { setError(error instanceof Error ? error.message : t('unknown')); }
		finally { requestBusy.current = false; setPosting(false); }
	};
	const expired = ready && !isPreparedUpdate(update, now);
	const succeeded = update?.state === 'succeeded' && update.maintenanceState === 'disabled' && !error
		&& compareVersions(update.targetVersion, status!.adminVersion) === 0;
	const installationAllowed = canReviewRelease && canConfirmInstallation(update, { backup, gradual: gradualConsent, downtime: downtimeConsent, manualHandling }, now);
	return <UpdateContext.Provider value={{ status, lastCheckedAt: lastCheckedAt ?? status?.checkedAt ?? null, checking, checkError, check, download: async () => { if (statusRef.current) await prepare(statusRef.current); }, query }}>
		{children}
		{gradual && !open && update && update.state !== 'running' && access?.type === 'console' && <aside role="status" className="fixed bottom-4 right-4 z-[90] max-w-sm space-y-2 rounded-xl border bg-white p-4 text-sm shadow-lg">
			<p>{error || t(succeeded ? 'completed' : ready ? 'confirmInstall' : 'cloudflareFailed')}</p>
			<button type="button" className="underline" onClick={() => succeeded ? window.location.reload() : query(update.updateId)}>{t(succeeded ? 'refresh' : 'query')}</button>
		</aside>}
		{access?.type === 'console' && !open && !status?.locked && !status?.checkError && status?.update?.state !== 'running' && status?.availableRelease && compareVersions(status.availableRelease.version, status.adminVersion) > 0 && <UpdateAvailableNotice principalId={access.id} release={status.availableRelease} enabled={status.enabled} manualUpdateUrl={status.manualUpdateUrl} cloudflare={cloudflare} onDownload={() => void prepare(status)} />}
		{open && access?.type === 'console' && <div className="fixed inset-0 z-[100] flex items-center justify-center overflow-y-auto bg-gray-950/70 p-4">
			<div ref={dialog} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="update-dialog-title" className="my-auto w-full max-w-lg space-y-4 rounded-xl bg-white p-5 shadow-xl outline-none sm:p-6">
				<h2 id="update-dialog-title" className="text-lg font-semibold">{posting && postingAction === 'install' ? t('installing') : ready ? t('confirmInstall') : t('title')}</h2>
				<p className="text-sm" aria-live="polite">{posting ? t(postingAction === 'install' ? 'steps.install_prechecking' : 'steps.preparing') : error || (expired ? t(cloudflare ? 'cloudflareExpired' : 'expired') : ready ? t(cloudflare ? 'cloudflareReady' : 'readyDescription') : succeeded && gradual ? t('completed') : paused ? t(cloudflare ? 'cloudflareTimeout' : 'timeout') : update?.state === 'failed' ? t(cloudflare ? 'cloudflareFailed' : 'failed') : update?.executionUncertain ? t('unknown') : waiting ? t(cloudflare ? 'cloudflareReconnecting' : 'reconnecting') : t(`steps.${update?.step ?? 'preparing'}`))}</p>
				{succeeded && gradual && <button type="button" className="rounded-lg bg-gray-900 px-4 py-2 text-sm text-white" onClick={() => window.location.reload()}>{t('refresh')}</button>}
				{update && <p className="font-mono text-sm">v{update.previousVersion} → {update.targetVersion}</p>}
				{ready && !posting && <>
					<p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm font-medium text-amber-900">{t(offline ? 'downtimeWarning' : 'gradualWarning')}</p>
					<p className="text-sm text-gray-600">{t('autoRefreshNotice')}</p>
					{preparedNotes && <UpdateReleaseNotes release={preparedNotes} label={t('releaseNotes')} />}
					{!canReviewRelease && <p className="text-sm text-gray-600">{t('checkFailed')}</p>}
					<label className="flex items-start gap-2 text-sm"><input className="mt-1" type="checkbox" checked={backup} onChange={(e) => setBackup(e.target.checked)} />{t('backupConfirm')}</label>
					{offline ? <>
						<label className="flex items-start gap-2 text-sm"><input className="mt-1" type="checkbox" checked={downtimeConsent} onChange={(e) => setDowntimeConsent(e.target.checked)} />{t('downtimeConfirm')}</label>
						<label className="flex items-start gap-2 text-sm"><input className="mt-1" type="checkbox" checked={manualHandling} onChange={(e) => setManualHandling(e.target.checked)} />{t('manualHandlingConfirm')}</label>
					</> : <label className="flex items-start gap-2 text-sm"><input className="mt-1" type="checkbox" checked={gradualConsent} onChange={(e) => setGradualConsent(e.target.checked)} />{t('gradualConfirm')}</label>}
					<div className="flex flex-wrap gap-3">
						{expired && <button type="button" className="rounded-lg border px-4 py-2 text-sm" onClick={() => { const nextId = newUpdateId(); void post(nextId, 'prepare', { updateId: nextId, targetVersion: update!.targetVersion }); }}>{t(cloudflare ? 'cloudflarePrepare' : 'download')}</button>}
						<button type="button" disabled={!installationAllowed} className="rounded-lg bg-gray-900 px-4 py-2 text-sm text-white disabled:opacity-40" onClick={() => void install()}>{t('confirmInstall')}</button>
						<button type="button" className="rounded-lg border px-4 py-2 text-sm" onClick={close}>{t('notNow')}</button>
					</div>
				</>}
				{!gradual && !ready && update && <p className="text-sm">{t('maintenanceState', { state: t(`maintenance.${update.maintenanceState}`) })}</p>}
				{!ready && update?.mode === 'prepare' && <p className="text-sm text-gray-500">{t(cloudflare ? 'cloudflareCheckHint' : 'downloadHint')}</p>}
				{gradual && update?.rolloutState === 'queued' && !update.executionId && <button type="button" disabled={posting} className="rounded border px-3 py-2 text-sm" onClick={() => void cancelQueued()}>{t('cancelQueued')}</button>}
				{gradual && !offline && update?.currentComponent && <p className="text-sm">{t('gradualProgress', { component: update.currentComponent, percentage: update.currentPercentage ?? 0 })}</p>}
				{gradual && update?.recoveryActions?.length ? <CloudflareUpdateRecovery key={`${update.updateId}:${update.phaseRevision}`} update={update} /> : null}
				{update?.error && <p className="break-words text-sm text-red-700" role="alert">{update.error.message}</p>}
				{canClose && !ready && <>
					<p className="text-sm text-gray-600">{t('cloudflareHelp')}</p>
					<div className="flex flex-wrap gap-3"><button type="button" className="rounded-lg border px-4 py-2 text-sm" onClick={() => id && query(id)}>{t('query')}</button><button type="button" className="rounded-lg border px-4 py-2 text-sm" onClick={close}>{t('close')}</button></div>
				</>}
			</div>
		</div>}
	</UpdateContext.Provider>;
}
