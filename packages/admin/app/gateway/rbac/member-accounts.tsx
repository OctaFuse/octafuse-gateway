'use client';

import Link from 'next/link';
import { createPortal } from 'react-dom';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ChevronDownIcon, MagnifyingGlassIcon, PlusIcon } from '@heroicons/react/24/outline';
import type { AdminEmployee } from '@octafuse/core';
import { useAdminPageAccess } from '@/lib/admin-page-permissions';
import {
	RbacFormDialog, RbacLoadState, RbacStatus, fieldClass,
	primaryClass, rbacRequest, rbacWrite, useRbacData, useRbacList, RbacPagination,
} from './rbac-ui';

type Employee = AdminEmployee & { role_name: string | null; can_assign_role: boolean };
type RoleOption = { id: string; name: string };
type StaffAction = { kind: 'create' } | { kind: 'edit' | 'assign' | 'status' | 'reset'; employee: Employee };

export function MemberAccounts({ roleId, actionHost, onMembershipChange }: { roleId?: string; actionHost?: HTMLDivElement | null; onMembershipChange?: () => void }) {
	const t = useTranslations('rbac');
	const access = useAdminPageAccess();
	const canWrite = !!access?.permissions.includes('rbac.staff.write');
	const canAssign = !!access?.permissions.includes('rbac.assign');
	const common = useTranslations('common');
	const [query, setQuery] = useState('');
	const [status, setStatus] = useState('');
	const employees = useRbacList<Employee>('users', '&' + new URLSearchParams({ ...(roleId && { role_id: roleId }), ...(status && { status }), ...(query.trim() && { q: query.trim() }) }));
	const [action, setAction] = useState<StaffAction | null>(null);
	const roles = useRbacData<RoleOption[]>((roleId && canWrite && canAssign) || action?.kind === 'assign' || action?.kind === 'create' ? 'assignable-roles' : null);
	const canAudit = !!access?.permissions.includes('rbac.audit.read');
	const showActions = canWrite || canAssign || canAudit;
	const close = () => setAction(null);
	const refresh = () => { close(); employees.reload(); };
	const saved = () => {
		refresh();
		if (action?.kind === 'create' || action?.kind === 'assign') onMembershipChange?.();
	};
	const title = t(roleId ? 'memberAccounts' : 'allAccounts');
	const emptyRole = !!roleId && employees.data?.length === 0 && !query && !status;
	const canCreate = canWrite && canAssign && (!roleId || roles.data?.some(role => role.id === roleId));

	const createButton = canCreate && <button type="button" aria-haspopup="dialog"
		className={primaryClass + ' shrink-0 whitespace-nowrap'} onClick={() => setAction({ kind: 'create' })}>
		<PlusIcon className="size-4" aria-hidden="true" />{t('createStaff')}
	</button>;

	return <section aria-label={title} className="min-w-0">
		{roleId && actionHost && createPortal(createButton, actionHost)}
		{!roleId && <header className="mb-3 flex flex-wrap items-center justify-end gap-2">
			<h2 className="mr-auto text-base font-semibold text-gray-900">{title}</h2>
			{createButton}
		</header>}
		{roleId && !!roles.error && <RbacLoadState {...roles} />}
		{!emptyRole && <div className="mb-3 flex flex-wrap items-center gap-3">
			<label className="relative min-w-0 grow basis-full sm:basis-48 sm:max-w-sm">
				<MagnifyingGlassIcon className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-gray-400" aria-hidden="true" />
				<input type="search" aria-label={t('searchStaff')} placeholder={t('searchStaff')} value={query}
					className="h-10 w-full rounded-lg border border-gray-200 pl-9 pr-3 text-sm"
					onChange={(event) => { setQuery(event.target.value); employees.setPage(1); }} />
			</label>
			<select aria-label={t('status')} className="h-10 rounded-lg border border-gray-200 bg-white pl-3 text-sm"
				value={status} onChange={(event) => { setStatus(event.target.value); employees.setPage(1); }}>
				<option value="">{t('allStatuses')}</option><option value="active">{t('active')}</option><option value="disabled">{t('disabled')}</option>
			</select>
			{(query || status) && <button type="button" className="text-sm text-gray-600 underline" onClick={() => { setQuery(''); setStatus(''); employees.setPage(1); }}>{t('clear')}</button>}
			{employees.data && <p role="status" className="ml-auto text-sm tabular-nums text-gray-500">{t('totalRecords', { count: employees.total })}</p>}
		</div>}
		<div className={emptyRole ? undefined : 'overflow-hidden rounded-lg border border-gray-200'}>
			<RbacLoadState {...employees} />
			{emptyRole ? <p className="text-sm text-gray-500">{t('noMembers')}</p> : employees.data?.length === 0 && <p className="py-8 text-center text-sm text-gray-500">{t('noStaff')}</p>}
			{!!employees.data?.length && <div className="overflow-x-auto">
				<table className="w-full text-left text-sm" aria-label={title}>
					<thead className="bg-gray-50 text-gray-500"><tr>
						<th scope="col" className="px-3 py-2 text-left font-medium">{t('username')}</th>
						<th scope="col" className="hidden px-3 py-2 text-left font-medium sm:table-cell">{t('displayName')}</th>
						{!roleId && <th scope="col" className="px-3 py-2 text-left font-medium">{t('role')}</th>}
						<th scope="col" className="px-3 py-2 text-left font-medium">{t('status')}</th>
						{showActions && <th scope="col" className="w-px whitespace-nowrap px-3 py-2 text-right font-medium">{common('actions')}</th>}
					</tr></thead>
					<tbody className="divide-y divide-gray-100">{employees.data.map(employee => {
						const assign = canAssign && employee.can_assign_role;
						return <tr key={employee.id}>
							<td className="px-3 py-3"><span className="break-all font-medium text-gray-900">{employee.username}</span>
								{employee.display_name && <span className="block break-all text-xs text-gray-500 sm:hidden">{employee.display_name}</span>}</td>
							<td className="hidden break-all px-3 py-3 sm:table-cell">{employee.display_name || '—'}</td>
							{!roleId && <td className="break-words px-3 py-3">{employee.role_name ?? '—'}</td>}
							<td className="px-3 py-3"><RbacStatus active={employee.status === 'active'} /></td>
							{showActions && <td className="px-3 py-2"><div className="flex items-center justify-end gap-2 whitespace-nowrap">
								{canWrite && <button type="button" className="rounded px-1 py-1 font-medium hover:bg-gray-100" onClick={() => setAction({ kind: 'edit', employee })}>{t('edit')}</button>}
								{assign && <button type="button" className="rounded px-1 py-1 font-medium hover:bg-gray-100" onClick={() => setAction({ kind: 'assign', employee })}>{t('assignRole')}</button>}
								{canWrite ? <AccountMenu employee={employee} canAudit={canAudit} onAction={setAction} /> :
									canAudit && <Link href={'/gateway/rbac/audit?target_id=' + encodeURIComponent(employee.id)} className="hover:underline">{t('accountHistory')}</Link>}
							</div></td>}
						</tr>;
					})}</tbody>
				</table>
			</div>}
			{(employees.total > 15 || employees.page > 1) && <RbacPagination {...employees} label={title} />}
		</div>
		{action && <StaffDialog key={action.kind === 'create' ? 'new' : action.kind + action.employee.id}
			action={action} roles={roles} initialRoleId={roleId} close={close} saved={saved} reload={refresh} />}
	</section>;
}

function AccountMenu({ employee, canAudit, onAction }: {
	employee: Employee; canAudit: boolean; onAction: (action: StaffAction) => void;
}) {
	const t = useTranslations('rbac');
	const id = useId();
	const trigger = useRef<HTMLButtonElement>(null);
	const menu = useRef<HTMLDivElement>(null);
	const [open, setOpen] = useState(false);
	const label = t('moreFor', { name: employee.display_name || employee.username });
	const itemClass = 'block w-full rounded px-3 py-2 text-left text-sm hover:bg-gray-100 focus:bg-gray-100 focus:outline-none';

	useLayoutEffect(() => {
		const anchor = trigger.current;
		const panel = menu.current;
		if (!open || !anchor || !panel) return;
		const place = () => {
			const rect = anchor.getBoundingClientRect();
			const below = rect.bottom + 4;
			panel.style.top = Math.max(4, below + panel.offsetHeight <= window.innerHeight ? below : rect.top - panel.offsetHeight - 4) + 'px';
			panel.style.left = Math.max(4, Math.min(rect.right - panel.offsetWidth, window.innerWidth - panel.offsetWidth - 4)) + 'px';
		};
		const dismissOutside = (event: Event) => {
			if (event.target instanceof Node && !panel.contains(event.target) && !anchor.contains(event.target)) setOpen(false);
		};
		place();
		panel.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true });
		window.addEventListener('scroll', place, true);
		window.addEventListener('resize', place);
		document.addEventListener('pointerdown', dismissOutside);
		document.addEventListener('focusin', dismissOutside);
		return () => {
			window.removeEventListener('scroll', place, true);
			window.removeEventListener('resize', place);
			document.removeEventListener('pointerdown', dismissOutside);
			document.removeEventListener('focusin', dismissOutside);
		};
	}, [open]);

	function close() {
		trigger.current?.focus({ preventScroll: true });
		setOpen(false);
	}
	function select(kind: 'reset' | 'status') {
		close();
		onAction({ kind, employee });
	}
	return <>
		<button ref={trigger} type="button" aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined} aria-label={label}
			className="inline-flex items-center gap-1 rounded px-1 py-1 text-gray-600 hover:bg-gray-100"
			onClick={() => setOpen(!open)} onKeyDown={event => {
				if (event.key === 'ArrowDown') { event.preventDefault(); setOpen(true); }
			}}>
			{t('more')}<ChevronDownIcon className={open ? 'size-4 rotate-180' : 'size-4'} aria-hidden="true" />
		</button>
		{open && createPortal(<div ref={menu} id={id} role="menu" aria-label={label}
			className="fixed z-50 w-max max-w-[calc(100vw-8px)] rounded-lg border border-gray-200 bg-white p-1 shadow-lg"
			onKeyDown={event => {
				if (event.key === 'Escape' || event.key === 'Tab') {
					if (event.key === 'Escape' || event.shiftKey) event.preventDefault();
					close();
					return;
				}
				const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]'));
				const current = items.indexOf(document.activeElement as HTMLElement);
				let next: number;
				switch (event.key) {
					case 'Home': next = 0; break;
					case 'End': next = items.length - 1; break;
					case 'ArrowDown': next = (current + 1) % items.length; break;
					case 'ArrowUp': next = (current + items.length - 1) % items.length; break;
					default: return;
				}
				event.preventDefault();
				items[next].focus();
			}}>
			{canAudit && <Link role="menuitem" tabIndex={-1} className={itemClass} onClick={close}
				href={'/gateway/rbac/audit?target_id=' + encodeURIComponent(employee.id)}>{t('accountHistory')}</Link>}
			<button role="menuitem" tabIndex={-1} type="button" className={itemClass} onClick={() => select('reset')}>{t('resetPassword')}</button>
			<button role="menuitem" tabIndex={-1} type="button" className={itemClass + (employee.status === 'active' ? ' text-red-700' : '')}
				onClick={() => select('status')}>{t(employee.status === 'active' ? 'disableStaff' : 'enable')}</button>
		</div>, document.body)}
	</>;
}

function StaffDialog({ action, roles, initialRoleId, close, saved, reload }: {
	action: StaffAction; roles: ReturnType<typeof useRbacData<RoleOption[]>>; initialRoleId?: string; close: () => void; saved: () => void; reload: () => void;
}) {
	const t = useTranslations('rbac');
	const common = useTranslations('common');
	const formId = useId();
	const employee = action.kind === 'create' ? null : action.employee;
	const [name, setName] = useState(employee?.username ?? '');
	const [display, setDisplay] = useState(employee?.display_name ?? '');
	const [password, setPassword] = useState('');
	const [roleId, setRoleId] = useState(employee?.role_id ?? initialRoleId ?? '');
	const identity = action.kind === 'create' || action.kind === 'edit';
	const disable = action.kind === 'status' && action.employee.status === 'active';
	const target = employee ? `users/${encodeURIComponent(employee.id)}` : 'users';
	const title = t(({ create: 'createStaff', edit: 'editStaff', assign: 'assignRole', reset: 'resetPassword',
		status: disable ? 'disableStaff' : 'enableStaff' } as const)[action.kind]);
	const hint = action.kind === 'reset' || disable ? t('revokeSessions') : undefined;

	async function save() {
		if (action.kind === 'create') return rbacRequest('users', rbacWrite('POST', {
			username: name.trim(), displayName: display.trim() || null, password, roleId,
		}));
		const expectedVersion = action.employee.version;
		switch (action.kind) {
			case 'edit':
				return rbacRequest(target, rbacWrite('PATCH', { expectedVersion, username: name.trim(), displayName: display.trim() || null }));
			case 'assign':
				return rbacRequest(target + '/role', rbacWrite('PUT', { expectedVersion, roleId }));
			case 'reset':
				return rbacRequest(target + '/reset-password', rbacWrite('POST', { expectedVersion, password }));
			case 'status':
				return rbacRequest(target, rbacWrite('PATCH', { expectedVersion, status: disable ? 'disabled' : 'active' }));
		}
	}

	return <RbacFormDialog title={title} hint={hint} danger={disable} update={!!employee} onClose={close}
		onSave={save} onSaved={saved} onReload={reload} success={t(action.kind === 'create' ? 'staffCreated' : 'saved')}
		submitLabel={action.kind === 'status' ? t(disable ? 'disable' : 'enable') : common('save')}
		submitDisabled={(action.kind === 'edit' && (!name.trim() || (name.trim() === employee?.username && display.trim() === (employee.display_name ?? '')))) ||
			(action.kind === 'assign' || action.kind === 'create') && (!roles.data?.some(({ id }) => id === roleId) || roleId === employee?.role_id)}>
		{!identity && employee && <p className="break-all text-sm font-medium text-gray-900">{employee.display_name || employee.username}</p>}
		{identity && <>
			<div className="space-y-1">
				<label htmlFor={`${formId}-username`} className="block text-sm font-medium">{t('username')}</label>
				<input id={`${formId}-username`} aria-describedby={`${formId}-username-hint`} className={fieldClass}
					value={name} autoComplete="off" required maxLength={128} onChange={(event) => setName(event.target.value)} />
				<p id={`${formId}-username-hint`} className="text-xs text-gray-600">{t('usernameHint')}</p>
			</div>
			<div className="space-y-1">
				<label htmlFor={`${formId}-display-name`} className="block text-sm font-medium">{t('displayName')}</label>
				<input id={`${formId}-display-name`} aria-describedby={`${formId}-display-name-hint`} className={fieldClass}
					value={display} maxLength={255} onChange={(event) => setDisplay(event.target.value)} />
				<p id={`${formId}-display-name-hint`} className="text-xs text-gray-600">{t('displayNameHint')}</p>
			</div>
		</>}
		{(action.kind === 'create' || action.kind === 'reset') && <label className="block space-y-1 text-sm font-medium">
			{t(action.kind === 'create' ? 'initialPassword' : 'newPassword')}
			<input className={fieldClass} type="password" autoComplete="new-password" value={password} required maxLength={1024}
				onChange={(event) => setPassword(event.target.value)} />
		</label>}
		{(action.kind === 'create' || action.kind === 'assign') && <>
			<RbacLoadState {...roles} />
			<label className="block space-y-1 text-sm font-medium">{t('role')}
				<select aria-label={t('role')} className={fieldClass} value={roleId}
					required disabled={action.kind === 'create' && !!initialRoleId} onChange={(event) => setRoleId(event.target.value)}>
					{employee ? <option value={employee.role_id}>{t('currentRole', { name: employee.role_name ?? '—' })}</option> : <option value="">{t('chooseRole')}</option>}
					{roles.data?.filter(({ id }) => id !== employee?.role_id).map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
				</select>
			</label>
		</>}
	</RbacFormDialog>;
}
