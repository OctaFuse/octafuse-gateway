'use client';

import { useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ArrowPathIcon, NoSymbolIcon, PencilSquareIcon, PlusIcon, PowerIcon, ShieldCheckIcon, UserCircleIcon, UsersIcon } from '@heroicons/react/24/outline';
import type { AdminEmployee } from '@octafuse/core';
import { useAdminPageAccess } from '@/lib/admin-page-permissions';
import { hasGlobalAdminRbac } from '@/lib/admin-principal';
import {
	RbacFormDialog, RbacHeading, RbacLoadState, RbacStatus, buttonClass, fieldClass, listClass,
	primaryClass, rbacRequest, rbacWrite, useRbacData, useRbacList, RbacListToolbar, RbacPagination, RbacVersion,
} from '../rbac-ui';

type Employee = AdminEmployee & { role_name: string | null; can_assign_role: boolean };
type RoleOption = { id: string; name: string };
type StaffAction = { kind: 'create' } | { kind: 'edit' | 'assign' | 'status' | 'reset'; employee: Employee };

export default function StaffPage() {
	const t = useTranslations('rbac');
	const access = useAdminPageAccess();
	const globalManager = access && hasGlobalAdminRbac(access);
	const canWrite = !!access?.permissions.includes('rbac.staff.write');
	const canCreate = canWrite && (globalManager || access?.permissions.includes('dashboard.read'));
	const canAssign = !!access?.permissions.includes('rbac.assign');
	const employees = useRbacList<Employee>('users');
	const [action, setAction] = useState<StaffAction | null>(null);
	const roles = useRbacData<RoleOption[]>(action?.kind === 'assign' ? 'assignable-roles' : null);
	const close = () => setAction(null);
	const refresh = () => { close(); employees.reload(); };

	return <div className="admin-content-workspace content-tone-inference min-w-0 p-4 sm:p-6 lg:p-8">
		<RbacHeading title={t('staffTitle')} description={t('staffDescription')} icon={<UsersIcon className="size-6" aria-hidden="true" />} action={canCreate &&
			<button type="button" className={primaryClass} onClick={() => setAction({ kind: 'create' })}><PlusIcon className="size-4" aria-hidden="true" />{t('createStaff')}</button>} />
		<section className={listClass} aria-label={t('staffTitle')}>
			<RbacListToolbar {...employees} />
			<RbacLoadState {...employees} />
			{employees.data?.length === 0 && <p className="px-5 py-12 text-center text-sm text-gray-600">{t('noStaff')}</p>}
			{employees.data?.map((employee) => <article key={employee.id} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-4 px-4 py-5 hover:bg-gray-50/50 sm:px-5">
				<div className="flex min-w-0 flex-1 basis-72 items-start gap-3">
					<span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-gray-100 text-gray-600"><UserCircleIcon className="size-6" aria-hidden="true" /></span>
					<div className="min-w-0">
						<div className="flex flex-wrap items-center gap-2">
							<h2 className="break-all text-sm font-semibold text-gray-950">{employee.display_name || employee.username}</h2>
							<RbacStatus active={employee.status === 'active'} />
						</div>
						{employee.display_name && <p className="mt-1 break-all font-mono text-xs text-gray-500">{employee.username}</p>}
						<div className="mt-2 flex flex-wrap items-center gap-2">
							<span className="inline-flex min-w-0 items-center gap-1.5 rounded-md bg-indigo-50 px-2 py-1 text-xs text-indigo-800">
								<ShieldCheckIcon className="size-3.5 shrink-0" aria-hidden="true" /><span className="break-all">{t('roleValue', { name: employee.role_name || employee.role_id })}</span>
							</span>
							<RbacVersion version={employee.version} />
						</div>
					</div>
				</div>
				<div className="flex flex-wrap gap-2">
					{canWrite && <button className={buttonClass} type="button" onClick={() => setAction({ kind: 'edit', employee })}><PencilSquareIcon className="size-4" aria-hidden="true" />{t('edit')}</button>}
					{canAssign && employee.can_assign_role && <button className={buttonClass} type="button"
						onClick={() => setAction({ kind: 'assign', employee })}><ShieldCheckIcon className="size-4" aria-hidden="true" />{t('assignRole')}</button>}
					{canWrite && <button className={buttonClass} type="button" onClick={() => setAction({ kind: 'reset', employee })}><ArrowPathIcon className="size-4" aria-hidden="true" />{t('resetPassword')}</button>}
					{canWrite && <button className={`${buttonClass} ${employee.status === 'active' ? '!border-red-200 !text-red-700 hover:!bg-red-50' : '!border-emerald-200 !text-emerald-800 hover:!bg-emerald-50'}`} type="button" onClick={() => setAction({ kind: 'status', employee })}>
						{employee.status === 'active' ? <NoSymbolIcon className="size-4" aria-hidden="true" /> : <PowerIcon className="size-4" aria-hidden="true" />}
						{t(employee.status === 'active' ? 'disable' : 'enable')}
					</button>}
				</div>
			</article>)}
			<RbacPagination {...employees} label={t('staffTitle')} />
		</section>
		{action && <StaffDialog key={action.kind === 'create' ? 'new' : action.kind + action.employee.id}
			action={action} roles={roles} close={close} reload={refresh} />}
	</div>;
}

function StaffDialog({ action, roles, close, reload }: {
	action: StaffAction; roles: ReturnType<typeof useRbacData<RoleOption[]>>; close: () => void; reload: () => void;
}) {
	const t = useTranslations('rbac');
	const common = useTranslations('common');
	const formId = useId();
	const employee = action.kind === 'create' ? null : action.employee;
	const [name, setName] = useState(employee?.username ?? '');
	const [display, setDisplay] = useState(employee?.display_name ?? '');
	const [password, setPassword] = useState('');
	const [roleId, setRoleId] = useState(employee?.role_id ?? '');
	const identity = action.kind === 'create' || action.kind === 'edit';
	const disable = action.kind === 'status' && action.employee.status === 'active';
	const target = employee ? `users/${encodeURIComponent(employee.id)}` : 'users';
	const title = t(({ create: 'createStaff', edit: 'editStaff', assign: 'assignRole', reset: 'resetPassword',
		status: disable ? 'disableStaff' : 'enableStaff' } as const)[action.kind]);
	const hint = action.kind === 'create' ? t('defaultRoleHint') : action.kind === 'reset' || disable ? t('revokeSessions') : undefined;

	async function save() {
		if (action.kind === 'create') return rbacRequest('users', rbacWrite('POST', {
			username: name.trim(), displayName: display.trim() || null, password,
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
		onSave={save} onSaved={reload} onReload={reload} success={t(action.kind === 'create' ? 'staffCreated' : 'saved')}
		submitLabel={action.kind === 'status' ? t(disable ? 'disable' : 'enable') : common('save')}
		submitDisabled={action.kind === 'assign' && (!roles.data?.some(({ id }) => id === roleId) || roleId === employee?.role_id)}>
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
		{action.kind === 'assign' && employee && <>
			<RbacLoadState {...roles} />
			<label className="block space-y-1 text-sm font-medium">{t('role')}
				<select aria-label={t('role')} className={fieldClass} value={roleId}
					required onChange={(event) => setRoleId(event.target.value)}>
					<option value={employee.role_id}>{t('currentRole', { name: employee.role_name ?? employee.role_id })}</option>
					{roles.data?.filter(({ id }) => id !== employee.role_id).map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
				</select>
			</label>
		</>}
	</RbacFormDialog>;
}
