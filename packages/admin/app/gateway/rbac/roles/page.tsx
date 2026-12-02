'use client';

import { useId, useState } from 'react';
import { EyeIcon, LockClosedIcon, PencilSquareIcon, PlusIcon, QuestionMarkCircleIcon, ShieldCheckIcon, ShieldExclamationIcon, TrashIcon, UsersIcon } from '@heroicons/react/24/outline';
import { useTranslations } from 'next-intl';
import type { AdminRole } from '@octafuse/core';
import { useAdminPageAccess } from '@/lib/admin-page-permissions';
import { expandAdminPermissions, isAdminPermission, missingRolePermissionRequirements, type AdminPermission } from '@/lib/admin-principal';
import {
	RbacFormDialog, RbacHeading, RbacLoadState, RbacStatus, buttonClass, fieldClass, listClass,
	primaryClass, rbacRequest, rbacWrite, useRbacData, useRbacList, RbacListToolbar, RbacPagination, RbacVersion,
} from '../rbac-ui';

type Role = AdminRole & { management_editable: boolean; management_configurable: boolean; management_fixed: boolean };
type Permission = { permission: AdminPermission; available: boolean; implies: AdminPermission[]; requires: AdminPermission | null };
type RoleAction = { kind: 'create' } | { kind: 'edit' | 'delete' | 'manage' | 'view'; role: Role };

export default function RolesPage() {
	const t = useTranslations('rbac');
	const access = useAdminPageAccess();
	const canWrite = !!access?.permissions.includes('rbac.roles.write');
	const canAssign = !!access?.permissions.includes('rbac.assign');
	const roles = useRbacList<Role>('roles');
	const catalog = useRbacData<Permission[]>('permission-catalog');
	const [action, setAction] = useState<RoleAction | null>(null);
	const close = () => setAction(null);
	const refresh = () => { close(); roles.reload(); catalog.reload(); };
	return <div className="admin-content-workspace content-tone-inference min-w-0 p-4 sm:p-6 lg:p-8">
		<RbacHeading title={t('rolesTitle')} description={t('rolesDescription')} icon={<ShieldCheckIcon className="size-6" aria-hidden="true" />} action={canWrite &&
			<button type="button" className={primaryClass} onClick={() => setAction({ kind: 'create' })}><PlusIcon className="size-4" aria-hidden="true" />{t('createRole')}</button>} />
		<section className={listClass} aria-label={t('rolesTitle')}>
			<RbacListToolbar {...roles} />
			<RbacLoadState {...roles} />
			{roles.data?.length === 0 && <p className="px-5 py-12 text-center text-sm text-gray-600">{t('noRoles')}</p>}
			{roles.data?.map((role) => {
				const editable = canWrite && role.id !== 'default' && role.id !== 'super_admin';
				return <article key={role.id} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-4 px-4 py-5 hover:bg-gray-50/50 sm:px-5">
					<div className="flex min-w-0 flex-1 basis-72 items-start gap-3">
						<span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-700"><ShieldCheckIcon className="size-6" aria-hidden="true" /></span>
						<div className="min-w-0">
							<div className="flex flex-wrap items-center gap-2">
								<h2 className="break-all text-sm font-semibold text-gray-950">{role.name}</h2>
								<RbacStatus active={role.status === 'active'} />
								{role.is_builtin && <span className="inline-flex items-center gap-1 rounded-full bg-gray-100 px-2 py-1 text-xs text-gray-600"><LockClosedIcon className="size-3.5" aria-hidden="true" />{t('builtin')}</span>}
							</div>
							<p className="mt-1 break-all font-mono text-xs text-gray-500">{role.role_key}</p>
							<div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-gray-600">
								<span className="inline-flex items-center gap-1.5 rounded-md bg-gray-100 px-2 py-1"><UsersIcon className="size-3.5" aria-hidden="true" />{t('members', { count: role.member_count })}</span>
								<RbacVersion version={role.version} />
								<span className={`inline-flex items-center gap-1.5 rounded-md px-2 py-1 ${role.can_manage_rbac ? 'bg-indigo-50 text-indigo-800' : 'bg-gray-50 text-gray-600'}`}>
									<ShieldExclamationIcon className="size-3.5 shrink-0" aria-hidden="true" />{t(role.can_manage_rbac ? 'managementOn' : 'managementOff')}
								</span>
							</div>
						</div>
					</div>
					<div className="flex flex-wrap gap-2">
						<button type="button" className={buttonClass} onClick={() => setAction({ kind: editable ? 'edit' : 'view', role })}>
							{editable ? <PencilSquareIcon className="size-4" aria-hidden="true" /> : <EyeIcon className="size-4" aria-hidden="true" />}
							{t(editable ? 'edit' : 'view')}
						</button>
						{role.management_editable && <button type="button" className={buttonClass}
							onClick={() => setAction({ kind: 'manage', role })}><ShieldExclamationIcon className="size-4" aria-hidden="true" />{t('managementCapability')}</button>}
						{canWrite && !role.is_builtin && <button type="button" className={`${buttonClass} !border-red-200 !text-red-700 hover:!bg-red-50`}
							onClick={() => setAction({ kind: 'delete', role })}><TrashIcon className="size-4" aria-hidden="true" />{t('delete')}</button>}
					</div>
				</article>;
			})}
			<RbacPagination {...roles} label={t('rolesTitle')} />
		</section>
		{action && <RoleDialog key={action.kind === 'create' ? 'new' : action.kind + action.role.id}
			action={action} catalog={catalog} canAssign={canAssign} close={close} reload={refresh} />}
	</div>;
}

function RoleDialog({ action, catalog, canAssign, close, reload }: {
	action: RoleAction; catalog: ReturnType<typeof useRbacData<Permission[]>>; canAssign: boolean;
	close: () => void; reload: () => void;
}) {
	const t = useTranslations('rbac');
	const common = useTranslations('common');
	const roleKeyHintId = useId();
	const role = action.kind === 'create' ? null : action.role;
	const [name, setName] = useState(role?.name ?? '');
	const [roleKey, setRoleKey] = useState(role?.role_key ?? '');
	const [status, setStatus] = useState(role?.status ?? 'active');
	const [grants, setGrants] = useState(() => new Set(role?.permissions ?? []));
	const sameGrants = !!role && role.permissions.length === grants.size && role.permissions.every((item) => grants.has(item));
	const missingRequirements = !sameGrants && missingRolePermissionRequirements([...grants]).length > 0;
	const mayChangeGrants = !role || role.member_count === 0 || canAssign;
	const deleteBlocked = action.kind === 'delete' && action.role.member_count > 0;
	const title = t(({ create: 'createRole', edit: 'editRole', delete: 'deleteRole',
		manage: 'managementCapability', view: 'viewRole' } as const)[action.kind]);
	const hint = role && action.kind !== 'view' ? t('affectedStaff', { count: role.member_count }) : undefined;
	const target = role ? `roles/${encodeURIComponent(role.id)}` : 'roles';

	async function save() {
		switch (action.kind) {
			case 'create':
				return rbacRequest('roles', rbacWrite('POST', { roleKey: roleKey.trim(), name: name.trim(), permissions: [...grants] }));
			case 'edit': {
				const patch = {
					...(name.trim() !== action.role.name ? { name: name.trim() } : {}),
					...(status !== action.role.status ? { status } : {}),
					...(!sameGrants ? { permissions: [...grants] } : {}),
				};
				if (!Object.keys(patch).length) return;
				return rbacRequest(target, rbacWrite('PATCH', { expectedVersion: action.role.version, ...patch }));
			}
			case 'delete':
				return rbacRequest(target + `?expectedVersion=${action.role.version}`, rbacWrite('DELETE'));
			case 'manage':
				return rbacRequest(target + '/management-capability', rbacWrite('PUT', {
					expectedVersion: action.role.version, enabled: !action.role.can_manage_rbac,
				}));
		}
	}

	const details = action.kind === 'create' || action.kind === 'edit' || action.kind === 'view';
	return <RbacFormDialog title={title} hint={hint} danger={action.kind === 'delete'}
		update={!!role} onClose={close} onSave={save} onSaved={reload} onReload={reload} success={t('saved')}
		submitLabel={action.kind === 'delete' ? t('delete') : action.kind === 'view' ? common('close') : common('save')}
		readOnly={action.kind === 'view' || deleteBlocked} submitDisabled={missingRequirements || (action.kind === 'create' ? !catalog.data : action.kind === 'edit' &&
			(name.trim() === role?.name && status === role.status && sameGrants))}>
		{role && action.kind !== 'edit' && <p className="break-all text-sm font-medium text-gray-900">{role.name}</p>}
		{action.kind === 'manage' && <p className="text-sm text-gray-700">{t(role?.can_manage_rbac ? 'disableManagement' : 'enableManagement')}</p>}
		{action.kind === 'delete' && <p className={deleteBlocked ? 'text-sm text-red-700' : 'text-sm text-gray-700'}>
			{t(deleteBlocked ? 'roleInUse' : 'deleteRoleHint')}
		</p>}
		{details && <>
			{action.kind === 'create' && <div className="space-y-1">
				<label htmlFor={`${roleKeyHintId}-input`} className="block text-sm font-medium">{t('roleKey')}</label>
				<input id={`${roleKeyHintId}-input`} aria-describedby={roleKeyHintId} className={fieldClass} value={roleKey}
					required maxLength={128} pattern="[a-z][a-z0-9_\-]*" autoCapitalize="none" spellCheck={false}
					onChange={(event) => setRoleKey(event.target.value)} />
				<p id={roleKeyHintId} className="text-xs text-gray-600">{t('roleKeyHint')}</p>
			</div>}
			{action.kind !== 'view' && <label className="block space-y-1 text-sm font-medium">{t('roleName')}
				<input className={fieldClass} value={name} required maxLength={255} onChange={(event) => setName(event.target.value)} />
			</label>}
			{action.kind === 'edit' && <label className="block space-y-1 text-sm font-medium">{t('status')}
				<select aria-label={t('status')} className={fieldClass} value={status} disabled={!mayChangeGrants}
					onChange={(event) => setStatus(event.target.value === 'active' ? 'active' : 'disabled')}>
					<option value="active">{t('active')}</option><option value="disabled">{t('disabled')}</option>
				</select>
			</label>}
			<p className="text-sm text-gray-600">{t(role?.can_manage_rbac ? 'managementOn' : role?.management_configurable ? 'managementOff' : 'managementFixedOff')}</p>
			{!mayChangeGrants && action.kind === 'edit' && <p className="text-sm text-gray-600">{t('assignRequired')}</p>}
			<RbacLoadState {...catalog} />
			{catalog.data && <PermissionEditor catalog={catalog.data} grants={grants} setGrants={setGrants}
				fixedRbac={role?.management_fixed ?? false} readOnly={action.kind === 'view' || !mayChangeGrants} />}
		</>}
	</RbacFormDialog>;
}

const extraPermissionModules: Partial<Record<AdminPermission, AdminPermission>> = {
	'user_keys.secrets.read': 'user_keys.read',
	'providers.secrets.read': 'providers.read',
	'config.secrets.read': 'config.read',
	'config.secrets.write': 'config.read',
	'mcp.secrets.read': 'mcp.read',
	'oauth.consent': 'oauth.read',
	'rbac.assign': 'rbac.staff.read',
	'admin_keys.secrets.read': 'admin_keys.read',
};

function ConfigSecretHelp({ write }: { write: boolean }) {
	const t = useTranslations('rbac.configSecretHelp');
	const id = useId();
	const [open, setOpen] = useState(false);

	return <span className="inline-flex" onMouseLeave={() => setOpen(false)}>
		<button type="button" aria-label={t('title')} aria-describedby={id}
			className="inline-flex size-6 items-center justify-center rounded-full text-gray-500 hover:bg-gray-100 hover:text-gray-900 focus-visible:outline-2"
			onMouseEnter={() => setOpen(true)} onFocus={() => setOpen(true)}
			onBlur={() => setOpen(false)} onClick={() => setOpen(true)}
			onKeyDown={(event) => {
				if (event.key === 'Escape' && open) {
					event.preventDefault();
					setOpen(false);
				}
			}}>
			<QuestionMarkCircleIcon className="size-4" aria-hidden="true" />
		</button>
		<span id={id} role="tooltip" hidden={!open}
			className="absolute inset-x-0 top-full z-10 space-y-2 break-words rounded-lg border border-gray-200 bg-white p-3 text-xs font-normal leading-5 text-gray-700 shadow-lg">
			<span className="block">{t(write ? 'write' : 'read')}</span>
			<span className="block">{t('keys', { names: 'KEY, SECRET, TOKEN, PASSWORD, WEBHOOK' })}</span>
			<span className="block">{t('catalog', { suffix: '_CATALOG', fields: 'apiKey, secretKey, secretId, token, password, authorization' })}</span>
		</span>
	</span>;
}

function PermissionEditor({ catalog, grants, setGrants, readOnly, fixedRbac }: {
	catalog: Permission[]; grants: Set<string>; setGrants: (grants: Set<string>) => void; readOnly: boolean; fixedRbac: boolean;
}) {
	const t = useTranslations('rbac');
	const fieldId = useId();
	const byCode = new Map(catalog.map((item) => [item.permission, item]));
	const effectiveGrants = new Set(expandAdminPermissions([...grants].filter(isAdminPermission)));
	const pairs = catalog.flatMap((write) => {
		const read = byCode.get(write.implies[0]);
		return read ? [{ read, write }] : [];
	});
	const paired = new Set(pairs.flatMap(({ read, write }) => [read.permission, write.permission]));
	const extras = new Map<AdminPermission, Permission[]>();
	const singleActionModules: Permission[] = [];
	for (const item of catalog) {
		if (paired.has(item.permission)) continue;
		const permissionModule = extraPermissionModules[item.permission];
		if (permissionModule && paired.has(permissionModule)) {
			extras.set(permissionModule, [...(extras.get(permissionModule) ?? []), item]);
		} else {
			singleActionModules.push(item);
		}
	}

	function setPermission(read: Permission, write: Permission | undefined, value: string) {
		const next = new Set(grants);
		next.delete(read.permission);
		if (write) next.delete(write.permission);
		if (value === read.permission) next.add(read.permission);
		if (write && value === write.permission) next.add(write.permission);
		setGrants(next);
	}

	function permissionSelect(label: string, read: Permission, write?: Permission) {
		const value = write && grants.has(write.permission) ? write.permission : grants.has(read.permission) ? read.permission : '';
		const id = `${fieldId}-${read.permission}`;
		const showConfigHelp = read.permission === 'config.secrets.read' || read.permission === 'config.secrets.write';
		const missing = read.requires && grants.has(read.permission) && !effectiveGrants.has(read.requires);
		return <div key={read.permission} className="min-w-0 space-y-1 text-sm">
			<div className="relative flex items-center gap-1">
				<label htmlFor={id} className="font-medium">{label}</label>
				{showConfigHelp && <ConfigSecretHelp write={read.permission === 'config.secrets.write'} />}
			</div>
			<select id={id} className={fieldClass} aria-invalid={missing || undefined} aria-describedby={missing ? `${id}-requirement` : undefined}
				disabled={readOnly || (fixedRbac && read.permission.startsWith('rbac.')) || (!read.available && !write?.available && !value)} value={value}
				onChange={(event) => setPermission(read, write, event.target.value)}>
				<option value="">{t('noAccess')}</option>
				<option value={read.permission} disabled={!read.available}>
					{t(read.permission.endsWith('.read') ? 'readOnly' : 'allowed')}
				</option>
				{write && <option value={write.permission} disabled={!write.available}>{t('readWrite')}</option>}
			</select>
			{missing && <p id={`${id}-requirement`} role="alert" className="text-xs text-red-700">
				{t('permissionRequirement', { access: t(read.requires?.endsWith('.write') ? 'readWrite' : 'readOnly') })}
			</p>}
		</div>;
	}

	const grantLabel = ({ permission }: Permission) => t(`grants.${permission.replaceAll('.', '_')}`);

	return <fieldset className="min-w-0">
		<legend className="mb-2 text-sm font-semibold">{t('permissions')}</legend>
		<div className="grid gap-3 sm:grid-cols-2">
			{pairs.map(({ read, write }) => {
				const label = t(`features.${read.permission.split('.').slice(0, -1).join('_')}`);
				const additional = extras.get(read.permission);
				return <div key={read.permission} className="min-w-0 rounded-lg border border-gray-200 p-3">
					{additional ? <div role="group" aria-label={label} className="space-y-2">
						<p className="text-sm font-semibold">{label}</p>
						{permissionSelect(t('basicAccess'), read, write)}
						{additional.map((item) => permissionSelect(grantLabel(item), item))}
					</div> : permissionSelect(label, read, write)}
				</div>;
			})}
			{singleActionModules.map((item) => <div key={item.permission} className="min-w-0 rounded-lg border border-gray-200 p-3">
				{permissionSelect(grantLabel(item), item)}
			</div>)}
		</div>
	</fieldset>;
}
