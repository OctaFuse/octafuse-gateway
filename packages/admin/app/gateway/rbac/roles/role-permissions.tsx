'use client';

import { useId, useState, type ReactNode } from 'react';
import { InformationCircleIcon, MagnifyingGlassIcon } from '@heroicons/react/24/outline';
import { useTranslations } from 'next-intl';
import { InfoHintPopover } from '@/components/InfoHintPopover';
import { ADMIN_NAV_ICONS } from '@/components/layout/admin-nav-icons';
import { ADMIN_NAV_GROUPS, type AdminNavNameKey } from '@/lib/admin-nav';
import { ADMIN_PAGE_PERMISSIONS } from '@/lib/admin-page-permissions';
import { expandAdminPermissions, isAdminPermission, type AdminPermission } from '@/lib/admin-principal';
import { fieldClass } from '../rbac-ui';
import styles from './role-permissions.module.css';

export type Permission = { permission: AdminPermission; available: boolean; implies: AdminPermission[]; requires: AdminPermission | null };

const advancedPermissions: Partial<Record<AdminNavNameKey, readonly AdminPermission[]>> = {
	providers: ['providers.secrets.read', 'catalog.read'],
	models: ['catalog.read'],
	mcpServers: ['mcp.secrets.read', 'oauth.read', 'oauth.consent'],
	apiKeys: ['user_keys.secrets.read'],
	roles: ['rbac.staff.read', 'rbac.assign'],
	config: ['config.secrets.read', 'config.secrets.write', 'maintenance.read'],
	adminApiKeys: ['admin_keys.secrets.read'],
};

function ConfigSecretHelp({ write }: { write: boolean }) {
	const t = useTranslations('rbac.configSecretHelp');
	return <InfoHintPopover label={t('title')} openOnHover openOnFocus align="start" portal>
		<p>{t(write ? 'write' : 'read')}</p>
		<p>{t('keys', { names: 'KEY, SECRET, TOKEN, PASSWORD, WEBHOOK' })}</p>
		<p>{t('catalog', { suffix: '_CATALOG', fields: 'apiKey, secretKey, secretId, token, password, authorization' })}</p>
	</InfoHintPopover>;
}

export function RolePermissions({ catalog, grants, setGrants, disabled = false, actions }: {
	catalog: Permission[]; grants: Set<string>; setGrants?: (grants: Set<string>) => void; disabled?: boolean; actions?: ReactNode;
}) {
	const t = useTranslations('rbac');
	const sidebar = useTranslations('sidebar');
	const fieldId = useId();
	const [search, setSearch] = useState('');
	const query = search.trim().toLowerCase();
	const byCode = new Map(catalog.map((item) => [item.permission, item]));
	const writeByRead = new Map(catalog.flatMap((item) => item.implies.map((read) => [read, item] as const)));
	const effectiveGrants = new Set(expandAdminPermissions([...grants].filter(isAdminPermission)));
	const matches = (...values: string[]) => values.some((value) => value.toLowerCase().includes(query));

	const groups = ADMIN_NAV_GROUPS.map(({ groupKey, items }) => {
		const label = sidebar(`groups.${groupKey}`);
		const rows = items.flatMap(({ nameKey }) => {
			const menu = sidebar(`nav.${nameKey}`);
			const base = ADMIN_PAGE_PERMISSIONS[nameKey];
			const controls = [base, ...(advancedPermissions[nameKey] ?? [])].flatMap((code) => {
				const write = writeByRead.get(code);
				// A saved write grant can outlive its read entry in the filtered editor catalog.
				const read = byCode.get(code) ?? (write && { permission: code, available: false, implies: [], requires: null });
				if (!read) return [];
				const advanced = code !== base;
				const featureKey = `features.${code.replace(/\.read$/, '').replaceAll('.', '_')}`;
				const grantKey = `grants.${code.replaceAll('.', '_')}`;
				const grantLabel = t.has(grantKey) ? t(grantKey) : t.has(featureKey) ? t(featureKey) : '';
				return [{ read, write, advanced, grantLabel }];
			});
			if (!controls.length || (!matches(label, menu) && !controls.some(({ read, write, grantLabel }) =>
				matches(grantLabel, read.permission, write?.permission ?? '')))) return [];
			return [{ nameKey, menu, controls }];
		});
		return { groupKey, label, rows };
	}).filter(({ rows }) => rows.length);

	function setPermission(read: Permission, write: Permission | undefined, value: string) {
		const next = new Set(grants);
		next.delete(read.permission);
		if (write) next.delete(write.permission);
		if (value === read.permission) next.add(read.permission);
		if (write && value === write.permission) next.add(write.permission);
		const required = byCode.get(value as AdminPermission)?.requires;
		if (required && !expandAdminPermissions([...next].filter(isAdminPermission)).includes(required)) next.add(required);
		const effective = expandAdminPermissions([...next].filter(isAdminPermission));
		for (const item of catalog) {
			if (item.requires && (item.requires === read.permission || item.requires === write?.permission) &&
				!effective.includes(item.requires)) next.delete(item.permission);
		}
		setGrants?.(next);
	}

	function permissionControl(nameKey: AdminNavNameKey, menuId: string, read: Permission, write: Permission | undefined, advanced: boolean, description: string) {
		const value = write && grants.has(write.permission) ? write.permission : grants.has(read.permission) ? read.permission : '';
		const id = `${fieldId}-${nameKey}-${read.permission}`;
		const labelId = `${id}-label`;
		const showConfigHelp = read.permission === 'config.secrets.read' || read.permission === 'config.secrets.write';
		const required = value ? byCode.get(value as AdminPermission)?.requires : null;
		const missing = !!required && !effectiveGrants.has(required);
		const requiredAccess = t(required?.endsWith('.write') ? 'readWrite' : 'readOnly');
		const readLabel = read.permission.endsWith('.read') ? 'readOnly' : 'allowed';
		const status = !value ? 'noAccess' : write && value === write.permission ? 'readWrite' : readLabel;
		return <div key={id} className={`min-w-0 ${advanced ? 'border-l-2 border-amber-100 pl-3' : ''}`}>
			<div className={`${styles.control} min-w-0 items-center gap-x-3 gap-y-2`}>
				<div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
					<label id={labelId} htmlFor={setGrants ? id : undefined} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
						<span className={advanced
							? 'rounded bg-amber-50 px-1.5 py-0.5 text-xs font-medium text-amber-800'
							: 'text-xs font-medium text-slate-600'}>{t(advanced ? 'advancedAccess' : 'basicAccess')}</span>
						{description && <span className="min-w-0 break-words text-sm text-slate-700">{description}</span>}
					</label>
					{showConfigHelp && setGrants && <ConfigSecretHelp write={read.permission === 'config.secrets.write'} />}
					{read.permission === 'catalog.read' && <span className="text-xs text-slate-600">{t('sharedCatalog')}</span>}
				</div>
				<div className="min-w-0 text-right">
					{setGrants ? <select id={id} className={`${styles.select} ${styles.accessState}`} data-access={status} aria-labelledby={`${menuId} ${labelId}`}
						aria-invalid={missing || undefined} aria-describedby={required ? `${id}-requirement` : undefined}
						disabled={!read.available && !write?.available && !value} value={value}
						onChange={(event) => setPermission(read, write, event.target.value)}>
						<option value="" className={styles.accessState} data-access="noAccess">{t('noAccess')}</option>
						<option value={read.permission} className={styles.accessState} data-access={readLabel} disabled={!read.available}>{t(readLabel)}</option>
						{write && <option value={write.permission} className={styles.accessState} data-access="readWrite" disabled={!write.available}>{t('readWrite')}</option>}
					</select> : <span className={`${styles.accessState} inline-block max-w-full rounded-md px-2 py-1 text-xs font-medium`}
						data-access={status}>{t(status)}</span>}
				</div>
			</div>
			{setGrants && (read.requires || write?.requires) && <div role="status">
				{required && <p id={`${id}-requirement`} className={`mt-1.5 flex items-start gap-1.5 rounded-md px-2 py-1.5 text-xs leading-relaxed ${missing
					? 'bg-red-50 text-red-800' : 'bg-amber-50 text-amber-900'}`}>
					<InformationCircleIcon aria-hidden="true" className="mt-px size-4 shrink-0" />
					<span>{required === 'rbac.staff.read'
						? t('namedPermissionRequirement', { permission: t('features.rbac_staff'), access: requiredAccess })
						: t('permissionRequirement', { access: requiredAccess })}</span>
				</p>}
			</div>}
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
			{actions}
		</div>
		{!groups.length && <p role="status" className="py-3 text-sm text-slate-600">{t('noMatches')}</p>}
		<div className="space-y-4">
			{groups.map(({ groupKey, label, rows }) => <section key={groupKey} aria-labelledby={`${fieldId}-${groupKey}`}
				className="overflow-hidden rounded-lg border border-slate-200 bg-white">
				<div className={`${styles.groupHeader} border-b border-slate-200 bg-slate-50 px-3 py-2.5`}>
					<h3 id={`${fieldId}-${groupKey}`} className="text-[13px] font-semibold text-slate-900">{label}</h3>
					{groupKey === 'analytics' && <p className="mt-0.5 text-xs text-slate-600">{t('sharedAnalytics')}</p>}
				</div>
				<ul className="divide-y divide-slate-200">
					{rows.map(({ nameKey, menu, controls }) => {
						const Icon = ADMIN_NAV_ICONS[nameKey];
						const menuId = `${fieldId}-${nameKey}-menu`;
						return <li key={nameKey} className={`${styles.menuRow} gap-x-4 px-3 py-3`}>
							<h4 id={menuId} className={`${styles.menuTitle} mb-2 flex min-w-0 items-start gap-2 text-sm font-semibold text-slate-900`}>
								<Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-slate-500" />
								<span className="min-w-0 break-words">{menu}</span>
							</h4>
							<div className="min-w-0 space-y-2">
								{controls.map(({ read, write, advanced, grantLabel }) => permissionControl(nameKey, menuId, read, write, advanced, advanced ? grantLabel : ''))}
							</div>
						</li>;
					})}
				</ul>
			</section>)}
		</div>
	</fieldset>;
}
