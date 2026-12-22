'use client';
import { useEffect, useId, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { ArrowPathIcon, ChevronUpIcon, ArrowDownTrayIcon, DocumentTextIcon, ArrowTopRightOnSquareIcon, CodeBracketIcon } from '@heroicons/react/24/outline';
import { useAdminPageAccess } from '@/lib/admin-page-permissions';
import { adminAppVersion } from '@/lib/app-version';
import { compareVersions } from '@/lib/updates/release-source';
import { useVersionUpdate } from './UpdateBlockingDialog';
import { formatUpdateCheckTime } from '@/lib/updates/check-time';
import { UpdateReleaseNotes } from './UpdateReleaseNotes';

export function VersionMenu({ onAction, mobile = false }: { onAction?: () => void; mobile?: boolean }) {
	const t = useTranslations('updates');
	const locale = useLocale();
	const access = useAdminPageAccess();
	const { status, lastCheckedAt, checking, checkError, check, download, query } = useVersionUpdate();
	const [open, setOpen] = useState(false);
	const root = useRef<HTMLDivElement>(null);
	const trigger = useRef<HTMLButtonElement>(null);
	const menuId = useId();
	const version = status?.adminVersion ?? adminAppVersion;
	const release = status?.availableRelease;
	const newer = Boolean(release && compareVersions(release.version, version) > 0);
	const cloudflare = status?.deploymentMode === 'cloudflare';
	useEffect(() => {
		if (!open) return;
		const close = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
		document.addEventListener('pointerdown', close);
		root.current?.querySelector<HTMLElement>('[data-version-menu] a, [data-version-menu] button')?.focus();
		return () => document.removeEventListener('pointerdown', close);
	}, [open]);
	if (access?.type !== 'console') return <span className="font-mono text-xs tabular-nums text-gray-500">v{adminAppVersion}</span>;
	const act = (action: () => void) => { setOpen(false); onAction?.(); action(); };
	const item = 'flex min-h-11 w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm hover:bg-gray-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-gray-500 disabled:opacity-50';
	return <div ref={root} className="relative w-full" onKeyDown={(event) => {
		if (open && event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setOpen(false); trigger.current?.focus(); }
		if (open && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
			event.preventDefault();
			const items = Array.from(root.current!.querySelectorAll<HTMLElement>('[data-version-menu] a, [data-version-menu] button:not(:disabled)'));
			const index = items.indexOf(document.activeElement as HTMLElement);
			const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : items.length - 1) + items.length) % items.length;
			items[next]?.focus();
		}
	}} onBlur={(event) => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node)) setOpen(false); }}>
		<button ref={trigger} type="button" aria-expanded={open} aria-controls={menuId} aria-label={t('versionMenu', { version })} onClick={() => setOpen((v) => !v)} className="flex min-h-11 w-full items-center gap-2 rounded-lg px-2 text-left text-xs text-gray-600 hover:bg-gray-200/60 focus-visible:outline focus-visible:outline-2">
			<span className="font-mono tabular-nums">v{version}</span>
			{newer && <span className="rounded-full bg-blue-50 px-2 py-0.5 text-blue-700">{t('updateBadge')}</span>}
			<ChevronUpIcon className={`ml-auto h-4 w-4 ${open ? 'rotate-180' : ''}`} aria-hidden />
		</button>
		{open && <section id={menuId} data-version-menu aria-label={t('title')} className={`absolute bottom-full left-0 z-50 mb-2 max-h-[min(32rem,calc(100dvh-6rem))] ${mobile ? 'w-full' : 'w-[min(21rem,calc(100vw-3rem))]'} overflow-auto rounded-xl border border-gray-200 bg-white p-2 shadow-xl`}>
			<div className="space-y-1 border-b border-gray-100 px-3 py-3">
				<h2 className="text-sm font-semibold text-gray-900">{t('title')}</h2>
				<p className="text-xs text-gray-600">{t('currentVersion', { version })}</p>
				{lastCheckedAt && <p className="text-xs text-gray-500">{t('lastChecked', { time: formatUpdateCheckTime(lastCheckedAt, locale) })}</p>}
			</div>
			{newer && release && <div className="space-y-2 border-b border-gray-100 px-3 py-3">
				<p className="flex items-center gap-2 text-sm font-semibold text-gray-900"><ArrowDownTrayIcon className="h-5 w-5 shrink-0" aria-hidden />{t('newVersion', { version: release.version })}</p>
				<UpdateReleaseNotes release={release} label={t('releaseNotes')} />
				{release.installationMode && <p className="text-xs text-gray-600">{t(release.installationMode === 'offline' ? 'modeOffline' : 'modeOnline')}</p>}
				{status?.enabled ? <button type="button" disabled={checking || Boolean(checkError || status.checkError)} className="flex min-h-11 items-center gap-2 rounded-lg bg-gray-900 px-3 py-2 text-sm text-white disabled:opacity-50" onClick={() => act(() => void download())}><ArrowDownTrayIcon className="h-4 w-4" aria-hidden />{t(cloudflare ? 'cloudflarePrepare' : 'download')}</button> : <p className="text-xs text-gray-500">{t(cloudflare ? 'cloudflareUnavailable' : 'unavailable')}</p>}
			</div>}
			{status?.checkedAt && !newer && !status.checkError && <p className="px-3 py-2 text-xs text-emerald-700">{release && compareVersions(release.version, version) < 0 ? t('ahead') : t('latest')}</p>}
			{(checkError || status?.checkError) && <p role="alert" className="px-3 py-2 text-xs text-red-700">{checkError || t('checkFailed')}</p>}
			{status?.update && <button type="button" className={item} onClick={() => act(() => query(status.update!.updateId))}>{status.update.state === 'ready' ? t('confirmInstall') : t('query')}</button>}
			<button type="button" disabled={checking} className={`${item} flex items-center gap-2`} onClick={() => { if (onAction) act(() => void check(true)); else void check(true); }}><ArrowPathIcon className={`h-4 w-4 ${checking ? 'animate-spin' : ''}`} aria-hidden />{checking ? t('checking') : t('check')}</button>
			<p className="border-b border-gray-100 px-3 pb-3 text-xs leading-5 text-gray-500">{t(cloudflare ? 'cloudflareCheckHint' : 'checkHint')}</p>
			<a className={item} href="https://github.com/OctaFuse/octafuse-gateway/releases" target="_blank" rel="noreferrer"><ArrowTopRightOnSquareIcon className="h-4 w-4" aria-hidden />{t('releases')}</a>
			<a className={item} href="https://github.com/OctaFuse/octafuse-gateway/blob/main/CHANGELOG.md" target="_blank" rel="noreferrer"><DocumentTextIcon className="h-4 w-4" aria-hidden />{t('changelog')}</a>
			<a className={item} href="https://github.com/OctaFuse/octafuse-gateway" target="_blank" rel="noreferrer"><CodeBracketIcon className="h-4 w-4" aria-hidden />{t('repository')}</a>
		</section>}
	</div>;
}
