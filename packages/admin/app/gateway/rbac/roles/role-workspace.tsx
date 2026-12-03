'use client';

import { useId, useState, type ReactNode } from 'react';
import { LockClosedIcon, MagnifyingGlassIcon, PencilSquareIcon, PlusIcon, TrashIcon, UsersIcon } from '@heroicons/react/24/outline';
import { useTranslations } from 'next-intl';
import type { AdminRole } from '@octafuse/core';
import { MemberAccounts } from '../member-accounts';
import { useFeedback } from '@/components/feedback';
import { InfoHintPopover } from '@/components/InfoHintPopover';
import { AdminContentMark } from '@/components/admin-content-mark';
import { useAdminPageAccess } from '@/lib/admin-page-permissions';
import { expandAdminPermissions, isAdminPermission, missingRolePermissionRequirements, type AdminPermission } from '@/lib/admin-principal';
import {
	RbacFormDialog, RbacHeading, RbacLoadState, buttonClass, fieldClass,
	rbacRequest, rbacWrite, useRbacData, useRbacList, RbacPagination, primaryClass, useRbacMessage, isRbacConflict,
} from '../rbac-ui';

type Role = AdminRole & { protected: boolean; management_editable: boolean; management_configurable: boolean };
type Permission = { permission: AdminPermission; available: boolean; implies: AdminPermission[]; requires: AdminPermission | null };
type RoleAction = { kind: 'create' } | { kind: 'delete' | 'manage'; role: Role };

const directoryItemClass = 'flex w-full min-w-0 items-center gap-2 rounded-lg border border-transparent px-3 py-2.5 text-left text-sm transition-colors hover:bg-gray-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--content-accent)] aria-pressed:border-gray-300 aria-pressed:bg-[var(--content-tint)] aria-pressed:shadow-[inset_3px_0_var(--content-accent)]';

const detailTabs = ['memberAccounts', 'permissions'] as const;
type DetailTab = (typeof detailTabs)[number];

type RoleDraft = { role: Role; name: string; grants: Set<string> };

function editableCatalog(catalog: Permission[], role: Role | null, grants: Set<string>) {
	return catalog.filter(({ permission }) => role?.management_configurable || !permission.startsWith('rbac.')
		|| permission === 'rbac.audit.read' || grants.has(permission));
}

export function RoleWorkspace({ initialAccounts }: { initialAccounts: boolean }) {
	const access = useAdminPageAccess();
	const t = useTranslations('rbac');
	const canReadRoles = !!access?.permissions.includes('rbac.roles.read');
	const canReadStaff = !!access?.permissions.includes('rbac.staff.read');
	return <div className="admin-content-workspace min-w-0 p-4 sm:p-6 lg:p-8">
		<RbacHeading title={t('rolesTitle')} description={t(canReadRoles ? 'rolesDescription' : 'staffDescription')} />
		{canReadRoles ? <RoleDirectory initialAccounts={initialAccounts && canReadStaff} canReadStaff={canReadStaff} /> :
			canReadStaff && <MemberAccounts />}
	</div>;
}

function RoleDirectory({ initialAccounts, canReadStaff }: { initialAccounts: boolean; canReadStaff: boolean }) {
	const t = useTranslations('rbac');
	const access = useAdminPageAccess();
	const canWrite = !!access?.permissions.includes('rbac.roles.write');
	const canAssign = !!access?.permissions.includes('rbac.assign');
	const roles = useRbacList<Role>('roles');
	const catalog = useRbacData<Permission[]>('permission-catalog');
	const [action, setAction] = useState<RoleAction | null>(null);
	const close = () => setAction(null);
	const refresh = () => { close(); roles.reload(); catalog.reload(); };
	const [selectedId, setSelectedId] = useState<string | null>(initialAccounts ? null : '');
	const tabId = useId();
	const [memberActionHost, setMemberActionHost] = useState<HTMLDivElement | null>(null);
	const [detailTab, setDetailTab] = useState<DetailTab>('memberAccounts');
	const activeTab = canReadStaff ? detailTab : 'permissions';
	const selected = roles.data?.find((role) => role.id === selectedId) ?? roles.data?.[0];

	const common = useTranslations('common');
	const { confirm, notify } = useFeedback();
	const message = useRbacMessage();
	const [draft, setDraft] = useState<RoleDraft | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	const [stale, setStale] = useState(false);
	const grantsChanged = !!draft && (draft.role.permissions.length !== draft.grants.size ||
		draft.role.permissions.some((code) => !draft.grants.has(code)));
	const nameChanged = !!draft && draft.name.trim() !== draft.role.name;
	const dirty = nameChanged || grantsChanged;
	const mayChangeGrants = !!draft && (draft.role.member_count === 0 || canAssign);
	const canSave = !!draft && canWrite && dirty && draft.name.trim().length > 0 && !busy && !stale &&
		(!grantsChanged || (mayChangeGrants && !missingRolePermissionRequirements([...draft.grants]).length));

	function endEdit() {
		setDraft(null);
		setError('');
		setStale(false);
	}

	async function leaveDetail(next: () => void) {
		if (busy) return;
		if (dirty && !await confirm({ title: t('discardEdit'), confirmLabel: t('discardChanges'), cancelLabel: t('keepEditing') })) return;
		endEdit();
		next();
	}

	async function selectTab(next: DetailTab) {
		if (next === activeTab || busy) return;
		await leaveDetail(() => {
			setDetailTab(next);
			document.getElementById(`${tabId}-tab-${next}`)?.focus();
		});
	}

	async function saveEdit() {
		if (!draft || !canSave) return;
		setBusy(true);
		setError('');
		try {
			await rbacRequest('roles/' + encodeURIComponent(draft.role.id), rbacWrite('PATCH', {
				expectedVersion: draft.role.version,
				...(nameChanged ? { name: draft.name.trim() } : {}),
				...(grantsChanged ? { permissions: [...draft.grants] } : {}),
			}));
			setSelectedId(draft.role.id);
			endEdit();
			notify('success', t('saved'));
			refresh();
		} catch (failure) {
			setError(message(failure, true));
			setStale(isRbacConflict(failure));
		} finally {
			setBusy(false);
		}
	}

	return <>
		<div className="admin-content-panel grid min-w-0 border lg:grid-cols-[14rem_minmax(0,1fr)] 2xl:grid-cols-[15rem_minmax(0,1fr)]">
			<aside className="min-w-0 space-y-2 rounded-t-[inherit] border-b border-gray-200 bg-gray-50 p-3 lg:rounded-l-[inherit] lg:rounded-tr-none lg:border-b-0 lg:border-r" aria-label={t('role')}>
				<header className="flex min-h-11 items-center gap-2 px-2">
					<h2 className="text-sm font-semibold text-gray-900">{t('role')}</h2>
					<span className="font-mono text-xs text-gray-500">{roles.total}</span>
					{canWrite && <button type="button" aria-haspopup="dialog"
						className="ml-auto inline-flex size-11 shrink-0 items-center justify-center rounded-lg text-gray-600 hover:bg-gray-100 hover:text-gray-900"
						aria-label={t('createRole')} title={t('createRole')} disabled={busy} onClick={() => void leaveDetail(() => setAction({ kind: 'create' }))}>
						<PlusIcon className="size-5" aria-hidden="true" />
					</button>}
				</header>
				{canReadStaff && <div className="border-b border-gray-200 pb-2"><button type="button" aria-pressed={selectedId === null} disabled={busy}
					className={directoryItemClass + ' font-medium'}
					onClick={() => { if (selectedId !== null) void leaveDetail(() => setSelectedId(null)); }}>
					<AdminContentMark icon={UsersIcon} />{t('allAccounts')}
				</button></div>}
				<RbacLoadState {...roles} />
				{roles.data?.length === 0 && <p className="p-6 text-sm text-gray-500">{t('noRoles')}</p>}
				<div className="grid gap-1">
					{roles.data?.map((role) => <button type="button" key={role.id} aria-pressed={selectedId !== null && role.id === selected?.id}
						disabled={busy} onClick={() => { if (selectedId === null || role.id !== selected?.id) void leaveDetail(() => setSelectedId(role.id)); }}
						className={directoryItemClass}>
						<AdminContentMark />
						<span className="min-w-0">
							<span className="block break-words text-sm font-medium text-gray-900 [overflow-wrap:anywhere]">{role.name}</span>
							<span className="mt-1 flex flex-wrap items-center gap-1 text-xs text-gray-500">
								{role.is_builtin && <><LockClosedIcon className="size-3.5" aria-hidden="true" />{t('builtin')} · </>}
								{t('members', { count: role.member_count })}
							</span>
						</span>
					</button>)}
				</div>
				{(roles.total > 15 || roles.page > 1) && <RbacPagination {...roles} label={t('rolesTitle')}
					setPage={(page) => void leaveDetail(() => roles.setPage(page))}
					setPageSize={(size) => void leaveDetail(() => roles.setPageSize(size))} />}
			</aside>
			{selectedId === null && canReadStaff ? <div className="min-w-0 p-4 sm:p-5"><MemberAccounts onMembershipChange={roles.reload} /></div> :
			selected && <section className="min-w-0 p-4 sm:p-5">
				<header className={`mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 pb-4 ${draft ? 'sticky top-0 z-10 bg-white pt-2' : ''}`}>
					<div className="min-w-0">{draft ? <label className="block space-y-1 text-sm font-medium">{t('roleName')}
						<input autoFocus className={fieldClass} maxLength={255} required value={draft.name} disabled={busy || stale}
							onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
					</label> : <h2 className="break-all text-lg font-semibold">{selected.name}</h2>}</div>
					{draft ? <div className="flex flex-wrap gap-2">
						<button type="button" className={buttonClass} disabled={busy} onClick={() => { endEdit(); if (stale) refresh(); }}>{common('cancel')}</button>
						{stale ? <button type="button" className={primaryClass} onClick={() => { endEdit(); refresh(); }}>{common('reload')}</button> :
							<button type="button" className={primaryClass} disabled={!canSave} onClick={() => void saveEdit()}>
								{common(busy ? 'loading' : 'save')}
							</button>}
					</div> : canWrite && !selected.is_builtin && !selected.protected &&
						<button type="button" className={buttonClass} onClick={() => setAction({ kind: 'delete', role: selected })}>
							<TrashIcon className="size-4 text-red-700" aria-hidden="true" />{t('deleteRole')}
						</button>}
				</header>
				{selected.is_builtin && <p className="mb-4 text-sm text-gray-600">{t('fullAccess')}</p>}
				<div className="mb-4 flex flex-wrap items-center gap-2 empty:hidden">
					{canReadStaff && <div role="tablist" aria-label={selected.name} className="admin-detail-tabs flex flex-wrap">
						{detailTabs.map(tab => <button key={tab} id={`${tabId}-tab-${tab}`} type="button" role="tab"
							aria-selected={activeTab === tab} aria-controls={`${tabId}-panel-${tab}`} tabIndex={activeTab === tab ? 0 : -1}
							disabled={busy} className="font-medium text-gray-600 hover:text-gray-900"
							onClick={() => void selectTab(tab)}
							onKeyDown={event => {
								let next: DetailTab;
								switch (event.key) {
									case 'Home': next = 'memberAccounts'; break;
									case 'End': next = 'permissions'; break;
									case 'ArrowLeft':
									case 'ArrowRight': next = tab === 'memberAccounts' ? 'permissions' : 'memberAccounts'; break;
									default: return;
								}
								event.preventDefault();
								void selectTab(next);
							}}>{t(tab)}</button>)}
					</div>}
					{canReadStaff && activeTab === 'memberAccounts' && <div ref={setMemberActionHost} className="ml-auto empty:hidden" />}
					{activeTab === 'permissions' && catalog.data && !draft && canWrite && !selected.is_builtin && selected.id !== 'super_admin' &&
						<button type="button" className={primaryClass + ' shrink-0 whitespace-nowrap ml-auto'} onClick={() =>
							setDraft({ role: selected, name: selected.name, grants: new Set(selected.permissions) })}>
							<PencilSquareIcon className="size-4" aria-hidden="true" />{t('editRole')}
						</button>}
				</div>
				{canReadStaff && <div id={`${tabId}-panel-memberAccounts`} role="tabpanel"
					aria-labelledby={`${tabId}-tab-memberAccounts`} hidden={activeTab !== 'memberAccounts'} tabIndex={0}>
					<MemberAccounts key={selected.id} roleId={selected.id} actionHost={activeTab === 'memberAccounts' ? memberActionHost : null} onMembershipChange={roles.reload} />
				</div>}
				<div id={`${tabId}-panel-permissions`} role={canReadStaff ? 'tabpanel' : undefined} hidden={activeTab !== 'permissions'}
					aria-labelledby={canReadStaff ? `${tabId}-tab-permissions` : undefined} tabIndex={canReadStaff ? 0 : undefined}>
					<RbacLoadState {...catalog} />
					{draft && <p className="mb-3 text-sm text-gray-600">{t('affectedStaff', { count: draft.role.member_count })}</p>}
					{draft && !mayChangeGrants && <p className="mb-3 text-sm text-gray-600">{t('assignRequired')}</p>}
					{error && <p className="mb-3 rounded-lg bg-red-50 p-3 text-sm text-red-800" role="alert">{error}</p>}
					{catalog.data && <PermissionEditor key={selected.id}
						actions={!draft && canWrite && !selected.is_builtin && selected.management_editable &&
							<button type="button" className={buttonClass}
								onClick={() => setAction({ kind: 'manage', role: selected })}>{t('managementCapability')}</button>}
						catalog={draft ? editableCatalog(catalog.data, draft.role, draft.grants) : catalog.data}
						grants={draft?.grants ?? new Set(selected.permissions)}
						disabled={busy || stale} setGrants={draft && mayChangeGrants ? (grants) => setDraft({ ...draft, grants }) : undefined} />}
				</div>
			</section>}
		</div>
		{action && <RoleDialog key={action.kind === 'create' ? 'new' : action.kind + action.role.id}
			action={action} catalog={catalog} close={close} reload={refresh} />}
	</>;
}

function RoleDialog({ action, catalog, close, reload }: {
	action: RoleAction; catalog: ReturnType<typeof useRbacData<Permission[]>>;
	close: () => void; reload: () => void;
}) {
	const t = useTranslations('rbac');
	const common = useTranslations('common');
	const role = action.kind === 'create' ? null : action.role;
	const [name, setName] = useState('');
	const [grants, setGrants] = useState(new Set<string>());
	const deleteBlocked = action.kind === 'delete' && action.role.member_count > 0;
	const title = t(({ create: 'createRole', delete: 'deleteRole', manage: 'managementCapability' } as const)[action.kind]);
	const hint = role ? t('affectedStaff', { count: role.member_count }) : undefined;
	const target = role ? `roles/${encodeURIComponent(role.id)}` : 'roles';

	async function save() {
		switch (action.kind) {
			case 'create':
				return rbacRequest('roles', rbacWrite('POST', { name: name.trim(), permissions: [...grants] }));
			case 'manage':
				return rbacRequest(target + '/management-capability', rbacWrite('PUT', { expectedVersion: action.role.version, enabled: !action.role.can_manage_rbac }));
			case 'delete':
				return rbacRequest(target + `?expectedVersion=${action.role.version}`, rbacWrite('DELETE'));
		}
	}

	return <RbacFormDialog wide={action.kind === 'create'} title={title} hint={hint} danger={action.kind === 'delete'}
		update={!!role} onClose={close} onSave={save} onSaved={reload} onReload={reload} success={t('saved')}
		submitLabel={action.kind === 'delete' ? t('delete') : action.kind === 'create' ? t('createRole') : common('save')}
		readOnly={deleteBlocked} submitDisabled={action.kind === 'create' && (!catalog.data || !name.trim() || !!missingRolePermissionRequirements([...grants]).length)}>
		{role && <p className="break-all text-sm font-medium text-gray-900">{role.name}</p>}
		{action.kind === 'manage' && <p className="text-sm text-gray-700">{t(action.role.can_manage_rbac ? 'disableManagement' : 'enableManagement')}</p>}
		{action.kind === 'delete' && <p className={deleteBlocked ? 'text-sm text-red-700' : 'text-sm text-gray-700'}>
			{t(deleteBlocked ? 'roleInUse' : 'deleteRoleHint')}
		</p>}
		{action.kind === 'create' && <>
			<label className="block space-y-1 text-sm font-medium">{t('roleName')}
				<input className={fieldClass} value={name} required maxLength={255} onChange={(event) => setName(event.target.value)} />
			</label>
			<RbacLoadState {...catalog} />
			{catalog.data && <PermissionEditor catalog={editableCatalog(catalog.data, null, grants)} grants={grants} setGrants={setGrants} />}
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
	return <InfoHintPopover label={t('title')} openOnHover openOnFocus align="start" portal>
		<p>{t(write ? 'write' : 'read')}</p>
		<p>{t('keys', { names: 'KEY, SECRET, TOKEN, PASSWORD, WEBHOOK' })}</p>
		<p>{t('catalog', { suffix: '_CATALOG', fields: 'apiKey, secretKey, secretId, token, password, authorization' })}</p>
	</InfoHintPopover>;
}

const permissionGroups = ['gateway', 'activity', 'system'] as const;

function permissionGroup(code: string) {
	const prefix = code.split('.')[0];
	if (['rbac', 'admin_keys', 'config', 'maintenance', 'oauth'].includes(prefix)) return 'system';
	if (['users', 'user_keys', 'analytics', 'logs', 'audit', 'dashboard'].includes(prefix)) return 'activity';
	return 'gateway';
}

function PermissionEditor({ catalog, grants, setGrants, disabled = false, actions }: {
	catalog: Permission[]; grants: Set<string>; setGrants?: (grants: Set<string>) => void; disabled?: boolean; actions?: ReactNode;
}) {
	const t = useTranslations('rbac');
	const fieldId = useId();
	const [search, setSearch] = useState('');
	const query = search.trim().toLowerCase();
	function matches(label: string, code: string) {
		return (label + ' ' + code).toLowerCase().includes(query);
	}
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
		const required = byCode.get(value as AdminPermission)?.requires;
		if (required && !expandAdminPermissions([...next].filter(isAdminPermission)).includes(required)) next.add(required);
		// Removing basic access also removes dependent grants that have lost their prerequisite.
		const effective = expandAdminPermissions([...next].filter(isAdminPermission));
		for (const item of catalog) {
			if (item.requires && (item.requires === read.permission || item.requires === write?.permission) &&
				!effective.includes(item.requires)) next.delete(item.permission);
		}
		setGrants?.(next);
	}

	function permissionSelect(label: string, read: Permission, write?: Permission) {
		const value = write && grants.has(write.permission) ? write.permission : grants.has(read.permission) ? read.permission : '';
		const id = `${fieldId}-${read.permission}`;
		const showConfigHelp = read.permission === 'config.secrets.read' || read.permission === 'config.secrets.write';
		const missing = read.requires && grants.has(read.permission) && !effectiveGrants.has(read.requires);
		if (!setGrants) return <div key={id} className="flex items-center justify-between gap-2 text-sm">
			<span className="text-gray-600">{label}</span><span className="text-right font-medium">{t(!value ? 'noAccess' :
				write && value === write.permission ? 'readWrite' : read.permission.endsWith('.read') ? 'readOnly' : 'allowed')}</span>
		</div>;
		return <div key={read.permission} className="min-w-0 space-y-1 text-sm">
			<div className="relative flex items-center gap-1">
				<label htmlFor={id} className="font-medium">{label}</label>
				{showConfigHelp && <ConfigSecretHelp write={read.permission === 'config.secrets.write'} />}
			</div>
			<select id={id} className={fieldClass} aria-invalid={missing || undefined} aria-describedby={missing ? `${id}-requirement` : undefined}
				disabled={!read.available && !write?.available && !value} value={value}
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

	const visiblePairs = pairs.filter(({ read, write }) => {
		const label = t(`features.${read.permission.split('.').slice(0, -1).join('_')}`);
		return matches(label, read.permission) || matches(label, write.permission) || extras.get(read.permission)?.some((item) => matches(grantLabel(item), item.permission));
	});
	const visibleSingles = singleActionModules.filter((item) => matches(grantLabel(item), item.permission));

	return <fieldset className="min-w-0" disabled={disabled}>
		<legend className="mb-2 text-sm font-semibold">{t('permissions')} <span className="ml-2 text-xs font-normal text-gray-500">{t('grantedCount', { count: effectiveGrants.size })}</span></legend>
		<div className="mb-3 flex flex-wrap items-center gap-2">
			<label className="relative min-w-0 flex-1 basis-48"><MagnifyingGlassIcon aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-gray-400" />
				<input type="search" className="h-10 w-full rounded-lg border border-gray-200 bg-white pl-9 pr-3 text-xs focus:border-gray-500 focus:outline-none focus:ring-2 focus:ring-gray-100"
					value={search} aria-label={t('searchPermissions')} placeholder={t('searchPermissions')} onChange={(event) => setSearch(event.target.value)} /></label>
			{actions}
		</div>
		{!visiblePairs.length && !visibleSingles.length && <p role="status" className="py-3 text-sm text-gray-500">{t('noMatches')}</p>}
		{permissionGroups.map((group) => {
			const groupPairs = visiblePairs.filter(({ read }) => permissionGroup(read.permission) === group);
			const groupSingles = visibleSingles.filter((item) => permissionGroup(item.permission) === group);
			if (!groupPairs.length && !groupSingles.length) return null;
			return <section key={group} aria-labelledby={`${fieldId}-${group}`} className="mt-5">
				<h3 id={`${fieldId}-${group}`} className="mb-2 text-sm font-semibold text-gray-900">{t(`permissionGroups.${group}`)}</h3>
				<div className="grid items-start gap-3 sm:grid-cols-2">
					{groupPairs.map(({ read, write }) => {
						const label = t(`features.${read.permission.split('.').slice(0, -1).join('_')}`);
						const additional = extras.get(read.permission);
						return <div key={read.permission} className="admin-content-panel border p-3">
							{additional ? <div role="group" aria-label={label} className="space-y-2">
								<p className="text-sm font-semibold">{label}</p>
								{permissionSelect(t('basicAccess'), read, write)}
								{additional.map((item) => permissionSelect(grantLabel(item), item))}
							</div> : permissionSelect(label, read, write)}
						</div>;
					})}
					{groupSingles.map((item) => <div key={item.permission} className="admin-content-panel border p-3">
						{permissionSelect(grantLabel(item), item)}
					</div>)}
				</div>
			</section>;
		})}
	</fieldset>;
}
