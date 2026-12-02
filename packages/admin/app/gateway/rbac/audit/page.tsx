'use client';

import { useState, type FormEvent } from 'react';
import { CheckCircleIcon, ClipboardDocumentCheckIcon, ClipboardDocumentIcon, ClockIcon, FunnelIcon, NoSymbolIcon } from '@heroicons/react/24/outline';
import { useTranslations } from 'next-intl';
import type { AdminRbacAudit } from '@octafuse/core';
import { useFeedback } from '@/components/feedback';
import { useGatewayDateTime } from '@/lib/use-gateway-datetime';
import { RbacHeading, RbacLoadState, buttonClass, fieldClass, listClass, primaryClass, useRbacData } from '../rbac-ui';

type Entry = AdminRbacAudit & { created_at: string };
const pageSize = 25;

export default function PermissionAuditPage() {
	const t = useTranslations('rbac');
	const common = useTranslations('common');
	const { formatDateTime } = useGatewayDateTime();
	const [filters, setFilters] = useState('');
	const [page, setPage] = useState(1);
	const entries = useRbacData<Entry[]>(`audit?page_size=${pageSize}&page=${page}${filters}`);
	const pages = Math.max(1, Math.ceil(entries.total / pageSize));

	function apply(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const form = new FormData(event.currentTarget);
		const params = new URLSearchParams();
		for (const key of ['actor_id', 'target_id', 'result']) {
			const value = String(form.get(key) ?? '').trim();
			if (value) params.set(key, value);
		}
		const start = String(form.get('start_date') ?? '');
		const end = String(form.get('end_date') ?? '');
		if (start) params.set('start_date', start + 'T00:00:00.000Z');
		if (end) params.set('end_date', end + 'T23:59:59.999Z');
		const next = params.size ? '&' + params.toString() : '';
		if (page === 1 && next === filters) entries.reload();
		setPage(1);
		setFilters(next);
	}

	return <div className="admin-content-workspace content-tone-inference min-w-0 p-4 sm:p-6 lg:p-8">
		<RbacHeading title={t('auditTitle')} description={t('auditDescription')} icon={<ClipboardDocumentCheckIcon className="size-6" aria-hidden="true" />} />
		<form onSubmit={apply} className="admin-content-panel mb-5 grid gap-4 rounded-2xl border border-gray-200 bg-white p-4 shadow-sm sm:grid-cols-2 sm:p-5 xl:grid-cols-5">
			<label className="space-y-1 text-sm font-medium">{t('actor')}
				<input name="actor_id" className={fieldClass} />
			</label>
			<label className="space-y-1 text-sm font-medium">{t('target')}
				<input name="target_id" className={fieldClass} />
			</label>
			<label className="space-y-1 text-sm font-medium">{t('startDate')}
				<input name="start_date" type="date" className={fieldClass} />
			</label>
			<label className="space-y-1 text-sm font-medium">{t('endDate')}
				<input name="end_date" type="date" className={fieldClass} />
			</label>
			<label className="space-y-1 text-sm font-medium">{t('result')}
				<select name="result" className={fieldClass}>
					<option value="">{t('allResults')}</option><option value="ok">{t('success')}</option><option value="forbidden">{t('denied')}</option>
				</select>
			</label>
			<div className="flex flex-wrap gap-2 sm:col-span-2 xl:col-span-5">
				<button type="submit" className={primaryClass}><FunnelIcon className="size-4" aria-hidden="true" />{t('filter')}</button>
				<button type="reset" className={buttonClass} onClick={() => { setPage(1); setFilters(''); }}>{t('clear')}</button>
			</div>
		</form>
		<section className={listClass} aria-label={t('auditTitle')}>
			<RbacLoadState {...entries} />
			{entries.data?.length === 0 && <p className="px-5 py-12 text-center text-sm text-gray-600">{t('noAudit')}</p>}
			{entries.data?.map((entry) => <article key={entry.id} className="px-4 py-5 sm:px-5">
				<div className="flex flex-wrap items-center gap-x-3 gap-y-2">
					<h2 className="text-sm font-semibold text-gray-950">{t.has(`actions.${entry.action}`) ? t(`actions.${entry.action}`) : entry.action}</h2>
					<span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-medium ring-1 ring-inset ${entry.result === 'ok' ? 'bg-emerald-50 text-emerald-800 ring-emerald-200' : 'bg-red-50 text-red-800 ring-red-200'}`}>
						{entry.result === 'ok' ? <CheckCircleIcon className="size-3.5" aria-hidden="true" /> : <NoSymbolIcon className="size-3.5" aria-hidden="true" />}{t(entry.result === 'ok' ? 'success' : 'denied')}
					</span>
					<time dateTime={entry.created_at} className="inline-flex items-center gap-1.5 text-xs tabular-nums text-gray-500 sm:ml-auto"><ClockIcon className="size-4" aria-hidden="true" />{formatDateTime(entry.created_at)}</time>
				</div>
				<dl className="mt-4 grid gap-3 rounded-xl border border-gray-100 bg-gray-50/70 p-3 text-sm sm:grid-cols-2">
					<AuditId label={t('actor')} value={entry.actor_id} copy />
					<AuditId label={t(entry.target_type === 'user' ? 'staffTarget' : 'roleTarget')} value={entry.target_id}
						copy={entry.target_type === 'role'} />
				</dl>
				<details className="mt-3 rounded-lg border border-gray-200 px-3">
					<summary className="min-h-11 cursor-pointer content-center text-sm font-medium text-gray-700 focus-visible:outline-indigo-500">{t('details')}</summary>
					<pre className="max-h-72 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-gray-50 p-3 text-xs">{formatDetail(entry.detail)}</pre>
				</details>
			</article>)}
		</section>
		<nav className="mt-4 flex flex-wrap items-center justify-between gap-3" aria-label={t('auditTitle')}>
			<p aria-live="polite" className="text-sm text-gray-600">{t('pageCount', { page, pages: Math.max(pages, page) })}</p>
			<div className="flex gap-2">
				<button type="button" className={buttonClass} disabled={page <= 1 || entries.loading} onClick={() => setPage(page - 1)}>{common('previous')}</button>
				<button type="button" className={buttonClass} disabled={page >= pages || entries.loading} onClick={() => setPage(page + 1)}>{common('next')}</button>
			</div>
		</nav>
	</div>;
}

function AuditId({ label, value, copy }: { label: string; value: string; copy: boolean }) {
	const t = useTranslations('rbac');
	const common = useTranslations('common');
	const audit = useTranslations('auditLogs.ui');
	const { notify } = useFeedback();
	const copyLabel = t('copyAuditField', { label });

	async function copyId() {
		try {
			await navigator.clipboard.writeText(value);
			notify('success', common('copied'));
		} catch {
			notify('error', audit('copyFailed'));
		}
	}

	return <div className="min-w-0">
		<dt className="text-gray-600">{label}</dt>
		<dd className="flex items-center gap-2">
			<span className="min-w-0 break-all font-mono">{value}</span>
			{copy && value && <button type="button" aria-label={copyLabel} title={copyLabel} onClick={() => void copyId()}
				className="inline-flex size-11 shrink-0 items-center justify-center rounded-lg text-gray-600 hover:bg-gray-100 hover:text-gray-900 focus-visible:ring-2 focus-visible:ring-gray-500">
				<ClipboardDocumentIcon className="size-4" aria-hidden="true" />
			</button>}
		</dd>
	</div>;
}

function formatDetail(value: string) {
	try { return JSON.stringify(JSON.parse(value), null, 2); }
	catch { return value; }
}
