'use client';
import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import type { StableRelease } from '@/lib/updates/types';
import { UpdateReleaseNotes } from './UpdateReleaseNotes';

export function UpdateAvailableNotice({ principalId, release, enabled, onDownload, manualUpdateUrl, cloudflare = false }: { principalId: string; release: StableRelease; enabled: boolean; onDownload: () => void; manualUpdateUrl?: string; cloudflare?: boolean }) {
	const t = useTranslations('updates');
	const [visible, setVisible] = useState(false);
	const key = `octafuse.update.notice:${principalId}:${release.version}`;
	// React Strict Mode replays effects. Do not treat our own first claim as a dismissal.
	const claimed = useRef<{ key: string } | null>(null);
	useEffect(() => {
		// Cancel the whole initialization before claiming or writing storage on cleanup.
		const timer = window.setTimeout(() => {
			if (claimed.current?.key === key) return;
			claimed.current = { key };
			let allowed = true;
			try {
				allowed = !sessionStorage.getItem(key) && Number(localStorage.getItem(key) || 0) <= Date.now() && Date.now() - Number(localStorage.getItem(`${key}:shown`) || 0) > 6 * 3_600_000;
				for (const stored of Object.keys(localStorage)) {
					if (stored.startsWith('octafuse.update.notice:') && Date.now() - Number(localStorage.getItem(stored) || 0) > 30 * 86_400_000) localStorage.removeItem(stored);
				}
			} catch { /* memory fallback */ }
			setVisible(allowed);
			if (allowed) { try { sessionStorage.setItem(key, 'shown'); localStorage.setItem(`${key}:shown`, String(Date.now())); } catch { /* optional */ } }
		}, 0);
		const synchronize = (event: StorageEvent) => {
			if (event.key === key || event.key === `${key}:shown`) {
				window.clearTimeout(timer);
				setVisible(false);
			}
		};
		window.addEventListener('storage', synchronize);
		return () => {
			window.clearTimeout(timer);
			window.removeEventListener('storage', synchronize);
		};
	}, [key]);
	const dismiss = (snooze: boolean) => {
		setVisible(false);
		try { localStorage.setItem(key, String(Date.now() + (snooze ? 86_400_000 : 60_000))); } catch { /* optional */ }
	};
	if (!visible) return null;
	return <aside role="status" className="fixed bottom-4 right-4 z-[80] w-[min(24rem,calc(100vw-2rem))] space-y-3 rounded-xl border border-gray-200 bg-white p-4 shadow-xl">
		<p className="text-sm font-semibold">{t('newVersion', { version: release.version })}</p>
		<p className="text-sm text-gray-600">{t(cloudflare ? 'cloudflareNotice' : 'noticeDescription')}</p>
		<UpdateReleaseNotes release={release} label={t('releaseNotes')} />
		<div className="flex flex-wrap gap-3 text-sm">
			{enabled ? <button type="button" className="underline" onClick={() => { dismiss(false); onDownload(); }}>{t(cloudflare ? 'cloudflarePrepare' : 'download')}</button> : manualUpdateUrl && <a className="underline" href={manualUpdateUrl} target="_blank" rel="noreferrer">{t('manualGuide')}</a>}
			<button type="button" onClick={() => dismiss(true)}>{t('remindLater')}</button><button type="button" onClick={() => dismiss(false)}>{t('close')}</button>
		</div>
	</aside>;
}
