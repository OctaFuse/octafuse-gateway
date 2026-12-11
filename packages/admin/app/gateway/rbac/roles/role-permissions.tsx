'use client';

import { useId, useState } from 'react';
import { CheckIcon, KeyIcon, MagnifyingGlassIcon } from '@heroicons/react/24/outline';
import { useTranslations } from 'next-intl';
import { ADMIN_NAV_ICONS } from '@/components/layout/admin-nav-icons';
import { ADMIN_NAV_GROUPS, type AdminNavNameKey } from '@/lib/admin-nav';
import { ADMIN_PAGE_PERMISSIONS } from '@/lib/admin-page-permissions';
import { expandAdminPermissions, isAdminPermission, type AdminPermission } from '@/lib/admin-principal';
import { fieldClass } from '../rbac-ui';
import styles from './role-permissions.module.css';

export type Permission = { permission: AdminPermission; available: boolean; implies: AdminPermission[]; requires: AdminPermission | null };

type PermissionRow = {
	nameKey: AdminNavNameKey;
	menu: string;
	read: Permission;
	write: Permission | undefined;
	secret: Permission | undefined;
	secretLabel: string;
};

const moduleSecretPermissions: Partial<Record<AdminNavNameKey, AdminPermission>> = {
	providers: 'providers.secrets.read',
	toolsConfig: 'rest.secrets.read',
	mcpServers: 'mcp.secrets.read',
	config: 'config.secrets.read',
};

export function RolePermissions({ catalog, grants, setGrants, disabled = false }: {
	catalog: Permission[]; grants: Set<string>; setGrants?: (grants: Set<string>) => void; disabled?: boolean;
}) {
	const t = useTranslations('rbac');
	const sidebar = useTranslations('sidebar');
	const fieldId = useId();
	const [search, setSearch] = useState('');
	const [grantedOnly, setGrantedOnly] = useState(false);
	const query = search.trim().toLowerCase();
	const byCode = new Map(catalog.map((item) => [item.permission, item]));
	const writeByRead = new Map(catalog.flatMap((item) => item.implies.map((read) => [read, item] as const)));
	const effectiveGrants = new Set(expandAdminPermissions([...grants].filter(isAdminPermission)));
	const matches = (...values: string[]) => values.some((value) => value.toLowerCase().includes(query));
	const rowHasGrant = (row: Pick<PermissionRow, 'read' | 'write' | 'secret'>) =>
		grants.has(row.read.permission) ||
		Boolean(row.write && grants.has(row.write.permission)) ||
		Boolean(row.secret && grants.has(row.secret.permission));

	// Several pages share one grant (playground and simulator use routes.write); show it on the first page only.
	const shown = new Set<AdminPermission>();
	const groups = ADMIN_NAV_GROUPS.map(({ groupKey, items }) => {
		const label = sidebar(`groups.${groupKey}`);
		const rows = items.flatMap(({ nameKey }): PermissionRow[] => {
			const menu = sidebar(`nav.${nameKey}`);
			const base = ADMIN_PAGE_PERMISSIONS[nameKey];
			if (shown.has(base)) return [];
			const write = writeByRead.get(base);
			const read = byCode.get(base) ?? (write && { permission: base, available: false, implies: [], requires: null });
			if (!read) return [];
			shown.add(base);
			if (write) shown.add(write.permission);

			const secretCode = moduleSecretPermissions[nameKey];
			const secret = secretCode ? byCode.get(secretCode) : undefined;
			const secretLabel = secret ? t(`grants.${secret.permission.replaceAll('.', '_')}`) : '';

			if (!matches(label, menu, read.permission, write?.permission ?? '', secret?.permission ?? '', secretLabel)) {
				return [];
			}
			if (grantedOnly && !rowHasGrant({ read, write, secret })) {
				return [];
			}
			return [{ nameKey, menu, read, write, secret, secretLabel }];
		});
		return { groupKey, label, rows };
	}).filter(({ rows }) => rows.length);

	function setBasePermission(read: Permission, write: Permission | undefined, secret: Permission | undefined, value: string) {
		const next = new Set(grants);
		next.delete(read.permission);
		if (write) next.delete(write.permission);
		if (value === read.permission) next.add(read.permission);
		if (write && value === write.permission) next.add(write.permission);
		if (!value && secret) next.delete(secret.permission);
		setGrants?.(next);
	}

	function toggleSecretPermission(secret: Permission, checked: boolean) {
		const next = new Set(grants);
		if (checked) next.add(secret.permission);
		else next.delete(secret.permission);
		setGrants?.(next);
	}

	function applyGroupMode(rows: PermissionRow[], mode: 'readOnly' | 'readWrite' | 'clear') {
		if (!setGrants) return;
		const next = new Set(grants);
		for (const row of rows) {
			if (mode === 'clear') {
				next.delete(row.read.permission);
				if (row.write) next.delete(row.write.permission);
				if (row.secret) next.delete(row.secret.permission);
				continue;
			}
			if (mode === 'readOnly') {
				if (!row.read.available) continue;
				if (row.write) next.delete(row.write.permission);
				next.add(row.read.permission);
				continue;
			}
			if (row.write) {
				if (!row.write.available) continue;
				next.delete(row.read.permission);
				next.add(row.write.permission);
			} else if (row.read.available) {
				next.add(row.read.permission);
			}
		}
		setGrants(next);
	}

	function renderPrimaryControl(
		menuId: string,
		read: Permission,
		write: Permission | undefined,
		secret: Permission | undefined,
		value: string,
		readLabel: 'readOnly' | 'allowed',
		status: 'noAccess' | 'readWrite' | 'readOnly' | 'allowed',
	) {
		if (!setGrants) {
			return <div className={styles.viewPills}>
				<span className={`${styles.accessState} inline-block max-w-full rounded-md border px-2 py-1 text-xs font-medium`}
					data-access={status}>{t(status)}</span>
			</div>;
		}

		return <div className={`${styles.controlRow} min-w-0`}>
			<div role="radiogroup" aria-labelledby={menuId} className={styles.segmented}>
				<button type="button" role="radio" aria-checked={value === ''}
					disabled={!read.available && !write?.available && !value}
					className={styles.segment} data-access="noAccess" data-selected={value === '' ? 'true' : 'false'}
					onClick={() => setBasePermission(read, write, secret, '')}>
					{t('noAccess')}
				</button>
				<button type="button" role="radio" aria-checked={value === read.permission}
					disabled={!read.available && value !== read.permission}
					className={styles.segment} data-access={readLabel} data-selected={value === read.permission ? 'true' : 'false'}
					onClick={() => setBasePermission(read, write, secret, read.permission)}>
					{t(readLabel)}
				</button>
				{write && <button type="button" role="radio" aria-checked={value === write.permission}
					disabled={!write.available && value !== write.permission}
					className={styles.segment} data-access="readWrite" data-selected={value === write.permission ? 'true' : 'false'}
					onClick={() => setBasePermission(read, write, secret, write.permission)}>
					{t('readWrite')}
				</button>}
			</div>
		</div>;
	}

	function renderSecretSubRow(
		nameKey: AdminNavNameKey,
		secret: Permission,
		secretLabel: string,
		secretGranted: boolean,
	) {
		const secretLabelId = `${fieldId}-${nameKey}-secret-label`;
		const secretDescId = `${fieldId}-${nameKey}-secret-desc`;
		const secretDisabled = !secret.available && !secretGranted;
		return <div className={styles.secretSubRow} data-active={secretGranted ? 'true' : 'false'}>
			<div className="flex min-w-0 items-center gap-2">
				<KeyIcon aria-hidden="true" className={styles.secretIcon} />
				<div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
					<span id={secretLabelId} className={styles.secretTitle}>{secretLabel}</span>
					<span id={secretDescId} className={styles.secretHint}>
						{secretGranted ? t('secretEnabledHint') : t('secretMaskedHint')}
					</span>
				</div>
			</div>
			{setGrants ? <button type="button" role="switch" aria-checked={secretGranted}
				aria-labelledby={secretLabelId} aria-describedby={secretDescId}
				disabled={secretDisabled} className={styles.switchTrack}
				data-checked={secretGranted ? 'true' : 'false'}
				onClick={() => toggleSecretPermission(secret, !secretGranted)}>
				<span aria-hidden="true" className={styles.switchThumb} />
			</button> : <span className={`${styles.accessState} inline-flex shrink-0 items-center gap-1 rounded-md border px-2 py-0.5 text-xs font-medium`}
				data-access="secrets">
				{t('secretsVisible')}
			</span>}
		</div>;
	}

	return <fieldset className={`${styles.permissions} min-w-0`} disabled={disabled}>
		<legend className="mb-2 text-sm font-semibold">
			{t('permissions')} <span className="ml-2 text-xs font-normal text-slate-600">{t('grantedCount', { count: effectiveGrants.size })}</span>
		</legend>
		<div className="mb-4 flex flex-wrap items-center gap-2">
			<label className="relative min-w-0 flex-1 basis-48">
				<MagnifyingGlassIcon aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-500" />
				<input type="search" className={`${fieldClass} pl-9`} value={search} aria-label={t('searchPermissions')}
					placeholder={t('searchPermissions')} onChange={(event) => setSearch(event.target.value)} />
			</label>
			<button type="button" aria-pressed={grantedOnly}
				onClick={() => setGrantedOnly((current) => !current)}
				className={`inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 ${
					grantedOnly
						? 'border-slate-900 bg-slate-900 text-white'
						: 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
				}`}>
				{grantedOnly && <CheckIcon aria-hidden="true" className="size-3.5 shrink-0" />}
				{t('grantedOnly')}
			</button>
		</div>
		{!groups.length && <p role="status" className="py-3 text-sm text-slate-600">{t('noMatches')}</p>}
		<div className="space-y-4">
			{groups.map(({ groupKey, label, rows }) => {
				const grantedInGroup = rows.filter((row) => rowHasGrant(row)).length;
				const hasReadAvailable = rows.some((row) => row.read.available);
				const hasWriteColumn = rows.some((row) => Boolean(row.write));
				const hasWriteAvailable = rows.some((row) => Boolean(row.write?.available));
				return <section key={groupKey} aria-labelledby={`${fieldId}-${groupKey}`}
					className="overflow-hidden rounded-lg border border-slate-200 bg-white">
					<div className={`${styles.groupHeader} flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-3 py-2`}>
						<div className="flex min-w-0 items-center gap-2">
							<h3 id={`${fieldId}-${groupKey}`} className="text-[13px] font-semibold text-slate-900">{label}</h3>
							{grantedInGroup > 0 && <span className="font-mono text-[11px] font-medium text-slate-500">{grantedInGroup}/{rows.length}</span>}
						</div>
						{setGrants && <div className="flex flex-wrap items-center gap-1">
							<button type="button" disabled={!hasReadAvailable} className={styles.groupAction}
								onClick={() => applyGroupMode(rows, 'readOnly')}>
								{t('groupReadOnly')}
							</button>
							{hasWriteColumn && <button type="button" disabled={!hasWriteAvailable} className={styles.groupAction}
								onClick={() => applyGroupMode(rows, 'readWrite')}>
								{t('groupReadWrite')}
							</button>}
							<button type="button" disabled={grantedInGroup === 0} className={styles.groupAction}
								onClick={() => applyGroupMode(rows, 'clear')}>
								{t('groupClear')}
							</button>
						</div>}
					</div>
					<ul className="divide-y divide-slate-200">
						{rows.map(({ nameKey, menu, read, write, secret, secretLabel }) => {
							const Icon = ADMIN_NAV_ICONS[nameKey];
							const menuId = `${fieldId}-${nameKey}-menu`;
							const value = write && grants.has(write.permission) ? write.permission : grants.has(read.permission) ? read.permission : '';
							const readLabel = read.permission.endsWith('.read') ? 'readOnly' : 'allowed';
							const status = !value ? 'noAccess' : write && value === write.permission ? 'readWrite' : readLabel;
							const hasBaseAccess = Boolean(value);
							const secretGranted = !!secret && grants.has(secret.permission);
							const showSecretSubRow = Boolean(secret && (setGrants ? hasBaseAccess : secretGranted));

							return <li key={nameKey} className={styles.menuItem}>
								<div className={styles.menuMain}>
									<h4 id={menuId} className={`${styles.menuTitle} mb-2 flex min-w-0 items-center gap-2 text-sm font-medium text-slate-900`}>
										<Icon aria-hidden="true" className="size-4 shrink-0 text-slate-500" />
										<span className="min-w-0 break-words">{menu}</span>
									</h4>
									<div className="min-w-0">
										{renderPrimaryControl(menuId, read, write, secret, value, readLabel, status)}
									</div>
								</div>
								{secret && showSecretSubRow && renderSecretSubRow(nameKey, secret, secretLabel, secretGranted)}
							</li>;
						})}
					</ul>
				</section>;
			})}
		</div>
	</fieldset>;
}
