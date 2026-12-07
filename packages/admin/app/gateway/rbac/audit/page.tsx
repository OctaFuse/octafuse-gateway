'use client';

import { Fragment, Suspense, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { ArrowPathIcon, ClipboardDocumentIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { useTranslations } from 'next-intl';
import type { AdminRbacAudit } from '@octafuse/core';
import { AdaptiveFilterGroup } from '@/components/adaptive-filter-group';
import { createRangeValue, GATEWAY_CALENDAR_PRESETS, GATEWAY_TIME_RANGE_PRESETS, type GatewayTimeRangeValue } from '@/lib/analytics-range';
import { utcApiStringToInstant } from '@/lib/business-timezone-client';
import { LogRangeControl } from '../../request-logs/log-range-control';
import { AuditChangedPair } from '@/components/AuditChangedPair';
import { useFeedback } from '@/components/feedback';
import { useGatewayDateTime } from '@/lib/use-gateway-datetime';
import { RbacHeading, RbacLoadState, buttonClass, tableClass, useRbacData } from '../rbac-ui';

type Entry = AdminRbacAudit & { created_at: string };
const pageSize = 25;

const filterKeys = ['actor_id', 'target_id', 'action', 'result', 'start_date', 'end_date', 'range_preset'] as const;
const identities = [{ key: 'actor_id', label: 'actor' }, { key: 'target_id', label: 'target' }] as const;
const filterLabelClass = 'flex min-w-0 flex-col gap-1 text-xs text-gray-500';
const inputClass = 'h-10 w-full min-w-0 rounded-lg border border-gray-200 bg-white px-3 text-sm text-gray-700';
const actions = ['create_role', 'update_role', 'delete_role', 'set_management_capability', 'create_user', 'update_user', 'assign_role', 'reset_password', 'set_user_status'] as const;

export default function PermissionAuditPage() {
	return <Suspense><AuditWorkspace /></Suspense>;
}

function AuditWorkspace() {
	const t = useTranslations('rbac');
	const common = useTranslations('common');
	const search = useSearchParams();
	const log = useTranslations('auditLogs.ui');
	const { businessTimezone, formatDateTime } = useGatewayDateTime();
	const [expanded, setExpanded] = useState('');
	const filters = new URLSearchParams();
	for (const key of filterKeys) {
		const value = search.get(key);
		if (value) filters.set(key, value);
	}
	const page = Math.max(1, Number(search.get('page')) || 1);
	const params = new URLSearchParams(filters);
	params.delete('range_preset');
	for (const { key } of identities) {
		const id = params.get(key)?.trim();
		if (id) params.set(key, id);
		else params.delete(key);
	}
	// Existing date-only bookmarks cover full UTC days.
	for (const key of ['start_date', 'end_date']) {
		const value = params.get(key);
		if (value && /^\d{4}-\d{2}-\d{2}$/.test(value)) params.set(key, value + (key === 'start_date' ? 'T00:00:00.000Z' : 'T23:59:59.999Z'));
	}
	const preset = [...GATEWAY_CALENDAR_PRESETS, ...GATEWAY_TIME_RANGE_PRESETS].find(item => item === filters.get('range_preset'));
	const range: GatewayTimeRangeValue = {
		preset: preset ?? 'custom', start_date: params.get('start_date') ?? '', end_date: params.get('end_date') ?? '',
	};
	params.set('page_size', String(pageSize));
	params.set('page', String(page));
	const entries = useRbacData<Entry[]>('audit?' + params.toString());
	const pages = Math.max(1, Math.ceil(entries.total / pageSize));

	function navigate(next: URLSearchParams, nextPage = 1, replace = false) {
		const location = new URL(window.location.href);
		if (nextPage > 1) next.set('page', String(nextPage));
		location.search = next.toString();
		setExpanded('');
		if (location.href === window.location.href) entries.reload();
		else if (replace) window.history.replaceState(null, '', location);
		else window.history.pushState(null, '', location);
	}

	function updateFilter(key: string, value: string, replace = false) {
		const next = new URLSearchParams(window.location.search);
		next.delete('page');
		if (value) next.set(key, value);
		else next.delete(key);
		navigate(next, 1, replace);
	}

	function updateRange(value: GatewayTimeRangeValue) {
		const next = new URLSearchParams(filters);
		for (const key of ['start_date', 'end_date'] as const) {
			if (value[key]) next.set(key, utcApiStringToInstant(value[key]).toISOString());
			else next.delete(key);
		}
		if (value.preset === 'custom') next.delete('range_preset');
		else next.set('range_preset', value.preset);
		navigate(next);
	}

	const activeIds = identities.filter(({ key }) => filters.get(key)?.trim());
	return <div className="admin-content-workspace min-w-0 p-4 sm:p-6 lg:p-8">
		<RbacHeading title={t('auditTitle')} description={t('auditDescription')} action={
			<div className="flex max-w-full items-center gap-2">
				<LogRangeControl value={range} timeZone={businessTimezone} onChange={updateRange} />
				<button type="button" aria-label={log('refresh')} title={log('refresh')} disabled={entries.loading}
					className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-gray-200 bg-white text-gray-500 hover:bg-gray-50 disabled:opacity-40"
					onClick={() => preset ? updateRange(createRangeValue(preset, businessTimezone)) : entries.reload()}>
					<ArrowPathIcon className="size-4" aria-hidden />
				</button>
			</div>
		} />
		<section aria-label={log('filters')} className="admin-filter-surface mb-5 space-y-3">
			<div className="flex flex-wrap items-end gap-3">
				<label className={filterLabelClass + ' w-44 max-w-full'}>
					<span>{t('auditAction')}</span>
					<select className={inputClass} value={filters.get('action') ?? ''}
						onChange={event => updateFilter('action', event.target.value)}>
						<option value="">{t('allActions')}</option>
						{actions.map(action => <option key={action} value={action}>{t(`actions.${action}`)}</option>)}
					</select>
				</label>
				<label className={filterLabelClass + ' w-32 max-w-full'}>
					<span>{t('result')}</span>
					<select className={inputClass} value={filters.get('result') ?? ''}
						onChange={event => updateFilter('result', event.target.value)}>
						<option value="">{t('allResults')}</option><option value="ok">{t('success')}</option><option value="forbidden">{t('denied')}</option>
					</select>
				</label>
				<AdaptiveFilterGroup label={log('moreFilters')} activeCount={activeIds.length}>
					{identities.map(({ key, label }) => <label key={key} className={filterLabelClass}>
						<span>{t(label)}</span>
						<input type="search" className={inputClass + ' font-mono text-xs'} value={filters.get(key) ?? ''}
							onChange={event => updateFilter(key, event.target.value, true)} />
					</label>)}
				</AdaptiveFilterGroup>
				{filters.size > 0 && <button type="button" onClick={() => navigate(new URLSearchParams())}
					className="h-10 text-xs text-gray-500 hover:text-gray-900">{common('clearFilters')}</button>}
				<span role="status" aria-live="polite" className="ml-auto inline-flex h-10 items-center text-xs tabular-nums text-gray-500">
					{entries.data && t('totalRecords', { count: entries.total })}
				</span>
			</div>
			{activeIds.length > 0 && <div className="flex flex-wrap gap-2">
				{activeIds.map(({ key, label }) => <button key={key} type="button" onClick={() => updateFilter(key, '')}
					aria-label={log('removeFilter', { name: t(label) })} title={filters.get(key) ?? ''}
					className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-2 py-1 text-xs text-gray-500">
					<span className="max-w-64 truncate">{t(label)}: {filters.get(key)}</span><XMarkIcon className="size-3 shrink-0" aria-hidden />
				</button>)}
			</div>}
		</section>
		<section className={tableClass} aria-label={t('auditTitle')}>
			<RbacLoadState {...entries} />
			{entries.data?.length === 0 && <p className="py-12 text-center text-sm text-gray-500">{t('noAudit')}</p>}
			{!!entries.data?.length && <div className="overflow-x-auto">
				<table className="w-full text-left text-sm" aria-label={t('auditTitle')}>
					<thead><tr>{[t('auditTime'), t('auditAction'), t('actor'), t('target'), t('result'), t('details')].map(label =>
						<th key={label} scope="col" className="whitespace-nowrap px-3 py-3">{label}</th>)}</tr></thead>
					<tbody className="divide-y divide-gray-100">{entries.data.map(entry => {
						const open = expanded === entry.id;
						const target = t(entry.target_type === 'user' ? 'staffTarget' : 'roleTarget');
						return <Fragment key={entry.id}><tr>
							<td className="px-3 py-3 text-xs tabular-nums text-gray-500"><time dateTime={entry.created_at}>{formatDateTime(entry.created_at)}</time></td>
							<td className="px-3 py-3 font-medium">{t.has(`actions.${entry.action}`) ? t(`actions.${entry.action}`) : entry.action}</td>
							<td className="px-3 py-3"><AuditId label={t('actor')} value={entry.actor_id} /></td>
							<td className="px-3 py-3"><span className="text-xs text-gray-500">{target}</span><AuditId label={target} value={entry.target_id} /></td>
							<td className="px-3 py-3"><span className={`whitespace-nowrap rounded-full px-2 py-1 text-xs font-medium ${entry.result === 'ok' ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-800'}`}>{t(entry.result === 'ok' ? 'success' : 'denied')}</span></td>
							<td className="px-3 py-3"><button type="button" aria-expanded={open} className="text-sm font-medium hover:underline"
								onClick={() => setExpanded(open ? '' : entry.id)}>{t('details')}</button></td>
						</tr>{open && <tr><td colSpan={6} className="bg-gray-50 px-4 py-4"><AuditDetail entry={entry} /></td></tr>}</Fragment>;
					})}</tbody>
				</table>
			</div>}
			<nav className="flex flex-wrap items-center justify-between gap-3 px-4 py-3" aria-label={t('auditTitle')}>
				<p aria-live="polite" className="text-sm text-gray-600">{entries.data && t('pageCount', { page, pages: Math.max(pages, page) })}</p>
				<div className="flex gap-2">
					<button type="button" className={buttonClass} disabled={page <= 1 || entries.loading} onClick={() => navigate(filters, page - 1)}>{common('previous')}</button>
					<button type="button" className={buttonClass} disabled={page >= pages || entries.loading} onClick={() => navigate(filters, page + 1)}>{common('next')}</button>
				</div>
			</nav>
		</section>
	</div>;
}

function AuditId({ label, value }: { label: string; value: string }) {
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

	return <div className="flex items-center gap-1">
		<span className="min-w-0 break-all font-mono text-xs">{value}</span>
		{value && <button type="button" aria-label={copyLabel} title={copyLabel} onClick={() => void copyId()}
			className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-gray-500 hover:bg-gray-100">
			<ClipboardDocumentIcon className="size-4" aria-hidden="true" />
		</button>}
	</div>;
}

const detailFields = { username: 'username', display_name: 'displayName', role_name: 'role', status: 'status',
	name: 'roleName', can_manage_rbac: 'managementCapability' } as const;

type Snapshot = Record<string, unknown>;

function auditGrants(value: unknown): string[] {
	return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function AuditDetail({ entry }: { entry: Entry }) {
	const t = useTranslations('rbac');
	const accessLabel = useTranslations('remainingUi');
	let raw = entry.detail;
	let parsed: { before?: Snapshot; after?: Snapshot; reason?: string } | null = null;
	try { parsed = JSON.parse(raw); raw = JSON.stringify(parsed, null, 2); } catch { /* Keep plain-text records readable. */ }
	const before = parsed?.before;
	const after = parsed?.after;
	const compare = !!before && !!after;
	const snapshot = after ?? before;
	const fields = Object.entries(detailFields).filter(([key]) => {
		if (!compare) return snapshot && Object.hasOwn(snapshot, key);
		const identity = key === 'role_name' ? 'role_id' : key;
		return before[identity] !== after[identity];
	});
	const previous = auditGrants(before?.permissions);
	const current = auditGrants(after?.permissions);
	const grantGroups: { label: string; codes: string[] }[] = [];
	if (compare) {
		const added = current.filter(code => !previous.includes(code));
		const removed = previous.filter(code => !current.includes(code));
		if (added.length) grantGroups.push({ label: 'grantsAdded', codes: added });
		if (removed.length) grantGroups.push({ label: 'grantsRemoved', codes: removed });
	} else if (Array.isArray(snapshot?.permissions)) {
		grantGroups.push({ label: 'permissions', codes: after ? current : previous });
	}

	function display(key: string, value: unknown) {
		if (key === 'status' && (value === 'active' || value === 'disabled')) return t(value);
		if (key === 'can_manage_rbac' && typeof value === 'boolean') return t(value ? 'managementOn' : 'managementOff');
		return value == null || value === '' ? '—' : String(value);
	}

	function permissionLabel(code: string) {
		const grant = 'grants.' + code.replaceAll('.', '_');
		if (t.has(grant)) return t(grant);
		const parts = code.split('.');
		const mode = parts.pop();
		const feature = 'features.' + parts.join('_');
		if ((mode === 'read' || mode === 'write') && t.has(feature)) return t(feature) + ' · ' + accessLabel(mode);
		return code;
	}

	const rowClass = 'grid grid-cols-[minmax(5rem,28%)_minmax(0,1fr)] items-baseline gap-x-3 py-2';
	return <div className="grid items-start gap-5 lg:grid-cols-2 lg:gap-6">
		<section className="min-w-0 space-y-2">
			<h3 className="text-sm font-semibold">{t(compare ? 'auditChanges' : after ? 'auditCreatedValues' : before ? 'auditDeletedValues' : 'details')}</h3>
			{parsed?.reason && <p className="text-sm text-red-700">{parsed.reason === 'outside_management_scope' ? t('outsideScope')
				: parsed.reason === 'permission_required' ? t('auditPermissionRequired') : parsed.reason}</p>}
			{entry.action === 'reset_password' && entry.result === 'ok' && <p className="text-sm">{t('passwordWasReset')}</p>}
			{compare && !fields.length && !grantGroups.length && entry.action !== 'reset_password' && <p>{t('auditNoChanges')}</p>}
			<dl className="divide-y divide-gray-100">
				{fields.map(([key, label]) => <div key={key} className={rowClass}>
					<dt className="text-xs text-gray-500">{t(label)}</dt>
					<dd className="min-w-0 break-words text-sm">{compare
						? <AuditChangedPair changed before={display(key, before[key])} after={display(key, after[key])} />
						: display(key, snapshot?.[key])}</dd>
				</div>)}
				{grantGroups.map(({ label, codes }) => <div key={label} className={rowClass}>
					<dt className="text-xs text-gray-500">{t(label)}</dt>
					<dd className="flex min-w-0 flex-wrap gap-1.5">{codes.length ? codes.map(code =>
						<span key={code} title={code} className="max-w-full break-words rounded border border-gray-200 bg-white px-2 py-1 text-xs">{permissionLabel(code)}</span>
					) : t('noAccess')}</dd>
				</div>)}
				<div className={rowClass}>
					<dt className="text-xs text-gray-500">{t('auditRecordId')}</dt>
					<dd><AuditId label={t('auditRecordId')} value={entry.id} /></dd>
				</div>
			</dl>
		</section>
		<section className="min-w-0 space-y-2">
			<h3 className="text-sm font-semibold">{t('rawRecord')}</h3>
			<pre className="max-h-72 overflow-auto whitespace-pre-wrap break-all rounded-lg border border-gray-200 bg-white p-3 text-xs leading-relaxed">{raw}</pre>
		</section>
	</div>;
}
