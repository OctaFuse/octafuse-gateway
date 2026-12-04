'use client';

import { useId, useState, type ReactNode } from 'react';
import { InformationCircleIcon, MagnifyingGlassIcon, QuestionMarkCircleIcon } from '@heroicons/react/24/outline';
import { useTranslations } from 'next-intl';
import { InfoHintPopover } from '@/components/InfoHintPopover';
import { ADMIN_NAV_ICONS } from '@/components/layout/admin-nav-icons';
import { ADMIN_NAV_GROUPS } from '@/lib/admin-nav';
import { ADMIN_PAGE_PERMISSIONS } from '@/lib/admin-page-permissions';
import type { AdminPermission } from '@/lib/admin-principal';
import { ADVANCED_PERMISSION_READS, BASIC_PERMISSION_GRANTS, advancedRequirement, changeBasicGrants, expandedGrants } from './role-permission-levels';
import { fieldClass } from '../rbac-ui';
import styles from './role-permissions.module.css';

export type Permission = { permission: AdminPermission; available: boolean; implies: AdminPermission[]; requires: AdminPermission | null };

type Control = {
	read: Permission;
	write?: Permission;
	advanced: boolean;
	description: string;
	readGrants: AdminPermission[];
	writeGrants: AdminPermission[];
};

function ConfigSecretHelp() {
	const t = useTranslations('rbac.configSecretHelp');
	return <InfoHintPopover label={t('title')} openOnHover openOnFocus align="start" portal>
		<p>{t('read')}</p>
		<p>{t('write')}</p>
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
	const effectiveGrants = expandedGrants(grants);

	function grantLabel(code: AdminPermission) {
		const key = `grants.${code.replaceAll('.', '_')}`;
		return t.has(key) ? t(key) : code;
	}
	const matches = (...values: string[]) => values.some((value) => value.toLowerCase().includes(query));

	const groups = ADMIN_NAV_GROUPS.map(({ groupKey, items }) => {
		const label = sidebar(`groups.${groupKey}`);
		const rows = items.flatMap(({ nameKey }) => {
			const menu = sidebar(`nav.${nameKey}`);
			const base = ADMIN_PAGE_PERMISSIONS[nameKey];
			const controls = [base, ...(ADVANCED_PERMISSION_READS[base] ?? [])].flatMap((code) => {
				const advanced = code !== base;
				const extras = advanced ? undefined : BASIC_PERMISSION_GRANTS[code];
				const write = writeByRead.get(code);
				const hasLegacyGrants = [...(extras?.read ?? []), ...(extras?.write ?? [])].some((grant) => effectiveGrants.has(grant));
				const read = byCode.get(code) ?? ((write || hasLegacyGrants) && {
					permission: code, available: false, implies: [], requires: null,
				});
				if (!read) return [];
				const readGrants = [code, ...(extras?.read ?? [])];
				const writeGrants = write ? [write.permission, ...(extras?.write ?? [])] : extras?.write ?? [];
				const description = advanced ? t(`advancedFields.${code.replaceAll('.', '_')}`) : '';
				return [{ read, write, advanced, description, readGrants, writeGrants }];
			});
			if (!controls.length || (!matches(label, menu) && !controls.some(({ description, readGrants, writeGrants }) =>
				matches(description, ...[...readGrants, ...writeGrants].flatMap((code) => [code, grantLabel(code)]))))) return [];
			return [{ nameKey, menu, controls }];
		});
		return { groupKey, label, rows };
	}).filter(({ rows }) => rows.length);

	function setPermission(control: Control, controls: Control[], value: string) {
		const { read, write, advanced, readGrants, writeGrants } = control;
		if (!advanced) {
			const selected = value === write?.permission ? [...readGrants, ...writeGrants] : value ? readGrants : [];
			const dependents = controls.filter((item) => item.advanced)
				.map((item) => ({ read: item.read.permission, write: item.write?.permission }));
			setGrants?.(changeBasicGrants(grants, readGrants, writeGrants, selected, dependents));
			return;
		}

		const next = new Set(grants);
		next.delete(read.permission);
		if (write) next.delete(write.permission);
		const chosen = value === write?.permission ? write.permission : value ? read.permission : undefined;
		if (chosen) {
			next.add(chosen);
			const required = advancedRequirement(chosen);
			if (required && !effectiveGrants.has(required)) next.add(required);
		}
		setGrants?.(next);
	}
	function permissionControl(menuId: string, control: Control, permissions: Control[]) {
		const { read, write, advanced, description, readGrants, writeGrants } = control;
		const full = [...readGrants, ...writeGrants];
		const hasFullRead = readGrants.every((code) => effectiveGrants.has(code));
		const value = write && hasFullRead && writeGrants.every((code) => effectiveGrants.has(code)) ? write.permission
			: hasFullRead && !writeGrants.some((code) => effectiveGrants.has(code)) ? read.permission
			: full.some((code) => effectiveGrants.has(code)) ? 'partialAccess' : '';
		const canGrant = (codes: AdminPermission[]) => codes.every((code) => effectiveGrants.has(code) || byCode.get(code)?.available);
		const dependenciesAvailable = (code: AdminPermission) => {
			const required = advancedRequirement(code);
			return !required || canGrant([required]);
		};
		const canRead = canGrant(readGrants) && (!advanced || dependenciesAvailable(read.permission));
		const canWrite = write && canGrant(full) && (!advanced || dependenciesAvailable(write.permission));
		const id = `${menuId}-${read.permission}`;
		const labelId = `${id}-label`;
		const showConfigHelp = read.permission === 'config.read';
		const helpKey = `advancedHelp.${read.permission.replaceAll('.', '_')}`;
		const required = advanced && value && value !== 'partialAccess' ? advancedRequirement(value) : undefined;
		const missing = !!required && !effectiveGrants.has(required);
		const requiredAccess = t(required?.endsWith('.write') ? 'readWrite' : 'readOnly');
		const readLabel = read.permission.endsWith('.read') ? 'readOnly' : 'allowed';
		const status = !value ? 'noAccess' : value === 'partialAccess' ? value : write && value === write.permission ? 'readWrite' : readLabel;
		return <div key={id} className={`min-w-0 ${advanced ? 'border-l-2 border-amber-100 pl-3' : ''}`}>
			<div className={`${styles.control} min-w-0 items-center gap-x-3 gap-y-2`}>
				<div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
					<label id={labelId} htmlFor={setGrants ? id : undefined} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
						<span className={advanced
							? 'rounded bg-amber-50 px-1.5 py-0.5 text-xs font-medium text-amber-800'
							: 'text-xs font-medium text-slate-600'}>{t(advanced ? 'advancedAccess' : 'basicAccess')}</span>
						{description && <span className="min-w-0 break-words text-sm text-slate-700">{description}</span>}
					</label>
					{advanced && <InfoHintPopover
						label={t('permissionHelpLabel', { permission: description })}
						icon={<QuestionMarkCircleIcon className="size-6 p-1" aria-hidden />}
						openOnHover
						openOnFocus
						align="start"
						portal
					>
						<dl className="space-y-2 break-words text-xs leading-relaxed">
							{(write ? ['noAccess', 'readOnly', 'readWrite'] : ['noAccess', 'readOnly']).map((level) => (
								<div key={level}>
									<dt className="font-semibold text-slate-800">{t(level)}</dt>
									<dd>{t(`${helpKey}.${level}`)}</dd>
								</div>
							))}
						</dl>
					</InfoHintPopover>}
					{showConfigHelp && setGrants && <ConfigSecretHelp />}
					{read.permission === 'catalog.read' && <span className="text-xs text-slate-600">{t('sharedCatalog')}</span>}
				</div>
				<div className="min-w-0 text-right">
					{setGrants ? <select id={id} className={`${styles.select} ${styles.accessState}`} data-access={status} aria-labelledby={`${menuId} ${labelId}`}
						aria-invalid={missing || undefined} aria-describedby={required ? `${id}-requirement` : undefined}
						disabled={!canRead && !canWrite && !value} value={value}
						onChange={(event) => setPermission(control, permissions, event.target.value)}>
						<option value="" className={styles.accessState} data-access="noAccess">{t('noAccess')}</option>
						<option value={read.permission} className={styles.accessState} data-access={readLabel} disabled={!canRead}>{t(readLabel)}</option>
						{write && <option value={write.permission} className={styles.accessState} data-access="readWrite" disabled={!canWrite}>{t('readWrite')}</option>}
						{status === 'partialAccess' && <option value="partialAccess" disabled>{t('partialAccess')}</option>}
					</select> : <span className={`${styles.accessState} inline-block max-w-full rounded-md px-2 py-1 text-xs font-medium`}
						data-access={status}>{t(status)}</span>}
				</div>
			</div>
			{status === 'partialAccess' && <p className="mt-1 text-xs text-slate-600">
				{full.filter((code) => effectiveGrants.has(code)).map(grantLabel).join(' · ')}
			</p>}
			{setGrants && advanced && <div role="status">
				{required && <p id={`${id}-requirement`} className={`mt-1.5 flex items-start gap-1.5 rounded-md px-2 py-1.5 text-xs leading-relaxed ${missing
					? 'bg-red-50 text-red-800' : 'bg-amber-50 text-amber-900'}`}>
					<InformationCircleIcon aria-hidden="true" className="mt-px size-4 shrink-0" />
					<span>{t('permissionRequirement', { access: requiredAccess })}</span>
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
				</div>
				{groupKey === 'analytics' ? <div className="px-3 py-3 sm:px-4">
					{rows[0].controls.map((control) => permissionControl(`${fieldId}-${groupKey}`, control, rows[0].controls))}
				</div> : <ul className="divide-y divide-slate-200">
					{rows.map(({ nameKey, menu, controls }) => {
						const Icon = ADMIN_NAV_ICONS[nameKey];
						const menuId = `${fieldId}-${nameKey}-menu`;
						return <li key={nameKey} className={`${styles.menuRow} gap-x-4 px-3 py-3`}>
							<h4 id={menuId} className={`${styles.menuTitle} mb-2 flex min-w-0 items-start gap-2 text-sm font-semibold text-slate-900`}>
								<Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-slate-500" />
								<span className="min-w-0 break-words">{menu}</span>
							</h4>
							<div className="min-w-0 space-y-2">
								{controls.map((control) => permissionControl(menuId, control, controls))}
							</div>
						</li>;
					})}
				</ul>}
			</section>)}
		</div>
	</fieldset>;
}
