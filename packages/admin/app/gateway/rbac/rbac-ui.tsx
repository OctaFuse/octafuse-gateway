'use client';

import { useCallback, useEffect, useId, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { CheckCircleIcon, ChevronLeftIcon, ChevronRightIcon, FunnelIcon, NoSymbolIcon, Square3Stack3DIcon } from '@heroicons/react/24/outline';
import { AdminDialog } from '@/components/admin-dialog';
import { useFeedback } from '@/components/feedback';
import { readApiJson } from '@/lib/api-json';

const focusClass = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2';
export const fieldClass = `w-full min-h-11 rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 ${focusClass}`;
export const buttonClass = `inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-45 ${focusClass}`;
export const primaryClass = `inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-gray-950 px-4 py-2 text-sm font-medium text-white hover:bg-gray-800 disabled:cursor-not-allowed disabled:opacity-45 ${focusClass}`;
export const listClass = 'admin-content-panel divide-y divide-gray-100 rounded-2xl border border-gray-200 bg-white shadow-sm';

type Reply<T> = { success: boolean; data?: T; message?: string; code?: string; total?: number; page?: number };

class RbacRequestError extends Error {
	constructor(readonly status: number, message?: string, readonly code?: string) {
		super(message);
	}
}

export async function rbacRequest<T>(path: string, init?: RequestInit): Promise<Reply<T>> {
	const response = await fetch('/api/admin/rbac/' + path, { ...init, cache: 'no-store' });
	const result = await readApiJson<T>(response) as Reply<T>;
	if (!response.ok || !result.success) throw new RbacRequestError(response.status, result.message, result.code);
	return result;
}

export function rbacWrite(method: string, data?: Record<string, unknown>): RequestInit {
	return data === undefined ? { method } : {
		method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
	};
}

export function useRbacMessage() {
	const t = useTranslations('rbac');
	const common = useTranslations('common');
	return useCallback((error: unknown, update = false) => {
		if (!(error instanceof RbacRequestError)) return common('networkError');
		if (error.status === 403 || error.code === 'ADMIN_PERMISSION_UNAVAILABLE') return t('contactAdmin');
		if (error.code === 'ADMIN_RBAC_DUPLICATE') return t('duplicate');
		if (error.code === 'ADMIN_RBAC_ROLE_IN_USE') return t('roleInUse');
		if (error.code === 'ADMIN_RBAC_PERMISSION_DEPENDENCY') return t('permissionDependency');
		if (error.status === 409) return t(update ? 'conflict' : 'duplicate');
		return error.message || common('requestFailed');
	}, [t, common]);
}

export function useRbacData<T>(path: string | null) {
	const [requestId, setRequestId] = useState(0);
	const [state, setState] = useState<{ path: string; revision: number; result?: Reply<T>; error?: unknown }>();
	const reload = useCallback(() => setRequestId((value) => value + 1), []);
	useEffect(() => {
		if (!path) return;
		const controller = new AbortController();
		void rbacRequest<T>(path, { signal: controller.signal }).then(
			(result) => { if (!controller.signal.aborted) setState({ path, revision: requestId, result }); },
			(error: unknown) => { if (!controller.signal.aborted) setState({ path, revision: requestId, error }); },
		);
		return () => controller.abort();
	}, [path, requestId]);
	const current = state?.path === path && state.revision === requestId ? state : undefined;
	return { data: current?.result?.data, total: current?.result?.total ?? 0, page: current?.result?.page, error: current?.error,
		loading: !!path && !current, reload };
}

export function useRbacList<T>(resource: 'users' | 'roles') {
	const [page, setPage] = useState(1);
	const [pageSize, setSize] = useState(15);
	const [status, setFilter] = useState('');
	const result = useRbacData<T[]>(`${resource}?page=${page}&page_size=${pageSize}${status ? '&status=' + status : ''}`);
	return { ...result, page: result.page ?? page, pageSize, status, setPage,
		setPageSize: (size: number) => { setSize(size); setPage(1); },
		setStatus: (value: string) => { setFilter(value); setPage(1); } };
}

export function RbacListToolbar({ status, setStatus, total, loading, error }: {
	status: string; setStatus: (value: string) => void; total: number; loading: boolean; error?: unknown;
}) {
	const t = useTranslations('rbac');
	return <div className="flex flex-wrap items-center justify-between gap-3 rounded-t-2xl bg-gray-50/70 px-4 py-3 sm:px-5">
		<label className="flex flex-wrap items-center gap-2 text-sm font-medium text-gray-700">
			<FunnelIcon className="size-4" aria-hidden="true" />{t('status')}
			<select aria-label={t('status')} className={`${fieldClass} !w-auto`} value={status} onChange={(event) => setStatus(event.target.value)}>
				<option value="">{t('allStatuses')}</option><option value="active">{t('active')}</option><option value="disabled">{t('disabled')}</option>
			</select>
		</label>
		<p role="status" aria-atomic="true" className="text-sm tabular-nums text-gray-600">
			{!loading && !error ? t('totalRecords', { count: total }) : null}
		</p>
	</div>;
}

export function RbacPagination({ page, pageSize, total, loading, error, setPage, setPageSize, label }: {
	page: number; pageSize: number; total: number; loading: boolean; error?: unknown;
	setPage: (page: number) => void; setPageSize: (size: number) => void; label: string;
}) {
	const t = useTranslations('rbac');
	const common = useTranslations('common');
	const pages = Math.max(1, Math.ceil(total / pageSize));
	return <nav aria-label={label} className="flex flex-wrap items-center justify-between gap-3 rounded-b-2xl bg-gray-50/70 px-4 py-3 sm:px-5">
		<label className="flex items-center gap-2 text-sm text-gray-600">{t('pageSize')}
			<select aria-label={t('pageSize')} className={`${fieldClass} !w-auto tabular-nums`} value={pageSize} onChange={(event) => setPageSize(Number(event.target.value))}>
				{[15, 30].map((size) => <option key={size} value={size}>{t('perPage', { count: size })}</option>)}
			</select>
		</label>
		<div className="flex flex-wrap items-center gap-3">
			{!loading && !error && <p className="text-sm tabular-nums text-gray-600">{t('pageCount', { page, pages })}</p>}
			<div className="flex gap-2">
				<button type="button" className={buttonClass} disabled={loading || !!error || page <= 1} onClick={() => setPage(page - 1)}>
					<ChevronLeftIcon className="size-4" aria-hidden="true" />{common('previous')}
				</button>
				<button type="button" className={buttonClass} disabled={loading || !!error || page >= pages} onClick={() => setPage(page + 1)}>
					{common('next')}<ChevronRightIcon className="size-4" aria-hidden="true" />
				</button>
			</div>
		</div>
	</nav>;
}

export function RbacVersion({ version }: { version: number }) {
	const t = useTranslations('rbac');
	return <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-gray-200 bg-gray-50 px-2 py-1 text-xs tabular-nums text-gray-600">
		<Square3Stack3DIcon className="size-3.5" aria-hidden="true" />{t('version', { version })}
	</span>;
}

export function RbacHeading({ title, description, action, icon }: { title: string; description: string; action?: ReactNode; icon?: ReactNode }) {
	return <header className="mb-6 flex flex-wrap items-center justify-between gap-4">
		<div className="flex min-w-0 items-center gap-3">
			{icon && <span className="flex size-12 shrink-0 items-center justify-center rounded-2xl border border-indigo-100 bg-indigo-50 text-indigo-700">{icon}</span>}
			<div className="min-w-0">
				<h1 className="text-2xl font-semibold tracking-tight text-gray-950">{title}</h1>
				<p className="mt-1 text-sm text-gray-600">{description}</p>
			</div>
		</div>
		{action}
	</header>;
}

export function RbacStatus({ active }: { active: boolean }) {
	const t = useTranslations('rbac');
	const Icon = active ? CheckCircleIcon : NoSymbolIcon;
	return <span className={`inline-flex w-fit shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-medium ring-1 ring-inset ${active
		? 'bg-emerald-50 text-emerald-800 ring-emerald-200' : 'bg-gray-100 text-gray-600 ring-gray-200'}`}>
		<Icon className="size-3.5" aria-hidden="true" />{t(active ? 'active' : 'disabled')}
	</span>;
}

export function RbacLoadState({ loading, error, reload }: { loading: boolean; error?: unknown; reload: () => void }) {
	const common = useTranslations('common');
	const message = useRbacMessage();
	if (loading) return <p className="p-4 text-sm text-gray-600" role="status">{common('loading')}</p>;
	if (!error) return null;
	return <div className="flex flex-wrap items-center gap-3 p-4" role="alert">
		<p className="text-sm text-red-700">{message(error)}</p>
		<button type="button" className={buttonClass} onClick={reload}>{common('reload')}</button>
	</div>;
}

export function RbacFormDialog({ title, hint, submitLabel, danger = false, update = false, onClose, onSave,
	onSaved, onReload, success, children, readOnly = false, submitDisabled = false }: {
	title: string; hint?: string; submitLabel: string; danger?: boolean; update?: boolean; onClose: () => void;
	onSave: () => Promise<unknown>; onSaved: () => void; onReload: () => void; success: string; children?: ReactNode; readOnly?: boolean; submitDisabled?: boolean;
}) {
	const t = useTranslations('common');
	const message = useRbacMessage();
	const { notify } = useFeedback();
	const id = useId();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	const [stale, setStale] = useState(false);
	async function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (busy || stale || readOnly || submitDisabled) return;
		setBusy(true);
		setError('');
		try {
			await onSave();
			notify('success', success);
			onSaved();
		} catch (failure) {
			setError(message(failure, update));
			setStale(update && failure instanceof RbacRequestError && failure.status === 409 && failure.code !== 'ADMIN_RBAC_DUPLICATE');
		} finally {
			setBusy(false);
		}
	}
	return <AdminDialog open title={title} hint={hint} busy={busy} onClose={onClose} footer={
		<div className="flex flex-wrap justify-end gap-2">
			<button type="button" className={buttonClass} onClick={onClose} disabled={busy}>{t(readOnly ? 'close' : 'cancel')}</button>
			{!readOnly && (stale ? <button type="button" className={primaryClass} onClick={onReload}>{t('reload')}</button> :
				<button type="submit" form={id} className={danger ? primaryClass.replace('bg-gray-950', 'bg-red-700').replace('hover:bg-gray-800', 'hover:bg-red-800') : primaryClass}
					disabled={busy || submitDisabled}>{busy ? t('loading') : submitLabel}</button>)}
		</div>
	}>
		<form id={id} onSubmit={submit} className="space-y-4">
			{error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>}
			<fieldset disabled={busy || stale} className="min-w-0 space-y-4">{children}</fieldset>
		</form>
	</AdminDialog>;
}
