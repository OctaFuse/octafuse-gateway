'use client';

import { useId, useState } from 'react';
import { LockClosedIcon, MagnifyingGlassIcon, PencilSquareIcon, PlusIcon, TrashIcon, UsersIcon } from '@heroicons/react/24/outline';
import { useTranslations } from 'next-intl';
import type { AdminRole } from '@octafuse/core';
import { MemberAccounts } from '../member-accounts';
import { RolePermissions, type Permission } from './role-permissions';
import { useFeedback } from '@/components/feedback';
import { AdminContentMark } from '@/components/admin-content-mark';
import { useAdminPageAccess } from '@/lib/admin-page-permissions';
import { missingRolePermissionRequirements } from '@/lib/admin-principal';
import {
	RbacFormDialog, RbacHeading, RbacLoadState, buttonClass, fieldClass,
	rbacRequest, rbacWrite, useRbacData, useRbacList, RbacPagination, primaryClass, useRbacMessage, isRbacConflict,
} from '../rbac-ui';

type Role = AdminRole & { protected: boolean; management_editable: boolean; management_configurable: boolean };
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
					{catalog.data && <RolePermissions key={selected.id}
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
			{catalog.data && <RolePermissions catalog={editableCatalog(catalog.data, null, grants)} grants={grants} setGrants={setGrants} />}
		</>}
	</RbacFormDialog>;
}
