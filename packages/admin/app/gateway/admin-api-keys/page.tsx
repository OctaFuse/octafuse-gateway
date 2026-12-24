'use client';

import { Button, Checkbox, Input, NativeSelect, SearchInput, Switch } from '@/components/ui/controls';
import { deferQuery } from '@/lib/defer-query';
import { AdminPageTitle } from '@/components/admin-page-title';

/**
 * 集成密钥：
 * - 员工（含内置 administrator）仅见并管理归属自己的密钥；环境变量超管可见全部，对他人密钥仅支持查看归属/明文与启停
 * - 点击自己名下的行 / 创建：模态框编辑；密钥轮换在表单内预生成，保存后才生效
 * - STATUS 列切换 active/revoked
 * - Key 列右侧：显示密钥 / 复制
 */
import { useCallback, useEffect, useMemo, useState, type MouseEvent } from 'react';
import { useTranslations } from 'next-intl';
import {
	ArrowPathIcon,
	ClipboardDocumentIcon,
	EyeIcon,
	EyeSlashIcon,
	PlusIcon,
} from '@heroicons/react/24/outline';
import { AdminDialog } from '@/components/admin-dialog';
import { useFeedback } from '@/components/feedback';
import { DELEGABLE_PERMISSIONS, hasFullConsoleAccess, type AdminPermission } from '@/lib/admin-principal';
import { useAdminPageAccess } from '@/lib/admin-page-permissions';
import { generateAdminApiKey } from '@/lib/auth';
import { readApiJson } from '@/lib/api-json';
import { useGatewayDateTime } from '@/lib/use-gateway-datetime';

type AccessKey = {
	id: string;
	name: string;
	description: string | null;
	key: string;
	key_prefix: string;
	permissions: AdminPermission[];
	status: 'active' | 'revoked';
	owner_type: 'console' | 'employee';
	owner_admin_user_id: string | null;
	owner_username: string | null;
	owner_display_name: string | null;
	owner_status: 'active' | 'disabled' | null;
	last_used_at: string | null;
	created_at: string;
	updated_at: string;
	revoked_at: string | null;
};

type EditorMode = { kind: 'create' } | { kind: 'edit'; key: AccessKey };

const DEFAULT_PERMISSIONS: AdminPermission[] = ['routes.read', 'routes.write', 'analytics.models.read'];

function permissionsKey(list: readonly AdminPermission[]): string {
	return JSON.stringify([...new Set(list)].sort());
}

export default function AdminApiKeysPage() {
	const t = useTranslations('adminApiKeys');
	const tCommon = useTranslations('common');
	const ui = useTranslations('remainingUi');
	const access = useAdminPageAccess();
	const isConsole = access?.type === 'console';
	const canWrite = access?.permissions.includes('admin_keys.write') ?? false;
	const canReadSecret = access?.permissions.includes('admin_keys.read') ?? false;
	const fullAccess = !!access && hasFullConsoleAccess(access);
	const allowed = (permission: AdminPermission) =>
		permission === '*' ? fullAccess : (fullAccess || access?.permissions.includes(permission) === true);
	const isOwnKey = (key: AccessKey) =>
		isConsole
			? key.owner_type === 'console'
			: key.owner_type === 'employee' && access?.id === `employee:${key.owner_admin_user_id}`;
	const { confirm } = useFeedback();
	const [query, setQuery] = useState('');
	const [filter, setFilter] = useState('all');
	const [ownerFilter, setOwnerFilter] = useState('all');
	const [initialDraft, setInitialDraft] = useState('');
	const { formatDateTime } = useGatewayDateTime();
	const [keys, setKeys] = useState<AccessKey[]>([]);
	const [loading, setLoading] = useState(true);
	const [busy, setBusy] = useState(false);
	const [statusBusyId, setStatusBusyId] = useState<string | null>(null);
	const [error, setError] = useState('');
	const [editorError, setEditorError] = useState('');
	const [editor, setEditor] = useState<EditorMode | null>(null);
	const [name, setName] = useState('');
	const [description, setDescription] = useState('');
	const [permissions, setPermissions] = useState<AdminPermission[]>(DEFAULT_PERMISSIONS);
	const [originalPermissions, setOriginalPermissions] = useState<AdminPermission[]>([]);
	const [draftSecret, setDraftSecret] = useState('');
	const [originalSecret, setOriginalSecret] = useState('');
	const [secretVisible, setSecretVisible] = useState(false);
	const [copiedId, setCopiedId] = useState<string | null>(null);
	const [revealedSecrets, setRevealedSecrets] = useState<Record<string, string>>({});
	const [visibleKeyIds, setVisibleKeyIds] = useState<Set<string>>(new Set());

	const load = useCallback(async () => {
		setLoading(true);
		try {
			const response = await fetch('/api/admin/access-keys');
			const data = await readApiJson<AccessKey[]>(response);
			if (!response.ok || !data.success || !Array.isArray(data.data)) {
				throw new Error(data.message || tCommon('requestFailed'));
			}
			setKeys(data.data);
			setError('');
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : tCommon('requestFailed'));
		} finally {
			setLoading(false);
		}
	}, [tCommon]);

	useEffect(() => deferQuery(load), [load]);

	const ownerOptions = useMemo(() => {
		if (!isConsole) return [];
		const map = new Map<string, string>();
		for (const key of keys) {
			if (key.owner_type === 'employee' && key.owner_admin_user_id && !map.has(key.owner_admin_user_id)) {
				const primary = key.owner_display_name || key.owner_username || key.owner_admin_user_id;
				const label = key.owner_display_name && key.owner_username
					? `${key.owner_display_name} (${key.owner_username})`
					: primary;
				map.set(key.owner_admin_user_id, label);
			}
		}
		return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1]));
	}, [isConsole, keys]);

	const openCreate = () => {
		if (!canWrite || !canReadSecret) return;
		setError('');
		setEditorError('');
		setEditor({ kind: 'create' });
		setName('');
		setDescription('');
		const grants = DEFAULT_PERMISSIONS.filter(allowed);
		setPermissions(grants);
		setOriginalPermissions([]);
		const secret = generateAdminApiKey();
		setDraftSecret(secret);
		setOriginalSecret(secret);
		setInitialDraft(JSON.stringify({ name: '', description: '', permissions: grants, secret }));
		setSecretVisible(false);
	};

	const openEdit = async (key: AccessKey) => {
		if (!canWrite || !isOwnKey(key)) return;
		const grants = key.permissions.length ? [...key.permissions] : DEFAULT_PERMISSIONS.filter(allowed);
		setError('');
		setEditorError('');
		setEditor({ kind: 'edit', key });
		setName(key.name);
		setDescription(key.description ?? '');
		setPermissions(grants);
		setOriginalPermissions(grants);
		setSecretVisible(false);
		setDraftSecret('');
		setOriginalSecret('');
		const initial = { name: key.name, description: key.description ?? '', permissions: grants, secret: '' };
		setInitialDraft(JSON.stringify(initial));
		if (!canReadSecret) return;
		setBusy(true);
		try {
			const cached = revealedSecrets[key.id];
			if (cached) {
				setDraftSecret(cached);
				setOriginalSecret(cached);
				setInitialDraft(JSON.stringify({ ...initial, secret: cached }));
				return;
			}
			const response = await fetch(`/api/admin/access-keys/${encodeURIComponent(key.id)}/secret`);
			const data = await readApiJson<{ key: string }>(response);
			if (!response.ok || !data.success || !data.data) {
				throw new Error(data.message || tCommon('requestFailed'));
			}
			setDraftSecret(data.data.key);
			setOriginalSecret(data.data.key);
			setInitialDraft(JSON.stringify({ ...initial, secret: data.data.key }));
			setRevealedSecrets((prev) => ({ ...prev, [key.id]: data.data!.key }));
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : tCommon('requestFailed'));
			setEditor(null);
		} finally {
			setBusy(false);
		}
	};

	const closeEditor = async () => {
		if (busy) return;
		const draft = JSON.stringify({ name, description, permissions, secret: draftSecret });
		if (
			draft !== initialDraft &&
			!(await confirm({
				title: ui('discardTitle'),
				message: ui('discardHint'),
				confirmLabel: ui('discard'),
				cancelLabel: tCommon('cancel'),
			}))
		)
			return;
		setEditor(null);
		setEditorError('');
	};

	const togglePermission = (permission: AdminPermission) => {
		setPermissions((current) => {
			if (permission === '*') return current.includes('*') ? [] : ['*'];
			const withoutAll = current.filter((item) => item !== '*');
			return withoutAll.includes(permission)
				? withoutAll.filter((item) => item !== permission)
				: [...withoutAll, permission];
		});
	};

	const regenerateDraftSecret = () => {
		setDraftSecret(generateAdminApiKey());
		setSecretVisible(false);
	};

	const secretChanged = draftSecret !== originalSecret;
	const permissionsChanged = editor?.kind === 'create'
		? true
		: permissionsKey(permissions) !== permissionsKey(originalPermissions);
	const hasDisallowedSelection = permissions.some((permission) => !allowed(permission));
	const saveDisabled =
		busy ||
		!name.trim() ||
		permissions.length === 0 ||
		(permissionsChanged && hasDisallowedSelection);

	const saveEditor = async () => {
		if (!canWrite || !editor || saveDisabled ||
			(editor.kind === 'create' && (!canReadSecret || !draftSecret))) return;
		setBusy(true);
		setEditorError('');
		try {
			if (editor?.kind === 'create') {
				const response = await fetch('/api/admin/access-keys', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({
						name: name.trim(),
						description: description.trim() || null,
						permissions,
						secret_key: draftSecret,
					}),
				});
				const data = await readApiJson<AccessKey>(response);
				if (!response.ok || !data.success || !data.data) {
					throw new Error(data.message || tCommon('createFailed'));
				}
				setRevealedSecrets((prev) => ({ ...prev, [data.data!.id]: draftSecret }));
			} else {
				const body: Record<string, unknown> = {
					name: name.trim(),
					description: description.trim() || null,
				};
				if (permissionsChanged) body.permissions = permissions;
				if (canReadSecret && secretChanged) body.secret_key = draftSecret;
				const response = await fetch(`/api/admin/access-keys/${encodeURIComponent(editor.key.id)}`, {
					method: 'PATCH',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify(body),
				});
				const data = await readApiJson(response);
				if (!response.ok || !data.success) {
					throw new Error(data.message || tCommon('updateFailed'));
				}
				if (canReadSecret && secretChanged) {
					setRevealedSecrets((prev) => ({ ...prev, [editor.key.id]: draftSecret }));
				}
			}
			setEditor(null);
			setEditorError('');
			await load();
		} catch (cause) {
			setEditorError(cause instanceof Error ? cause.message : tCommon('saveFailed'));
		} finally {
			setBusy(false);
		}
	};

	const toggleStatus = async (key: AccessKey, event: MouseEvent) => {
		event.stopPropagation();
		const nextStatus = key.status === 'active' ? 'revoked' : 'active';
		setStatusBusyId(key.id);
		setError('');
		try {
			const response = await fetch(`/api/admin/access-keys/${encodeURIComponent(key.id)}`, {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ status: nextStatus }),
			});
			const data = await readApiJson(response);
			if (!response.ok || !data.success) {
				throw new Error(data.message || tCommon('updateFailed'));
			}
			await load();
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : tCommon('updateFailed'));
		} finally {
			setStatusBusyId(null);
		}
	};

	const ensureSecret = async (key: AccessKey): Promise<string | null> => {
		const cached = revealedSecrets[key.id];
		if (cached) return cached;
		const response = await fetch(`/api/admin/access-keys/${encodeURIComponent(key.id)}/secret`);
		const data = await readApiJson<{ key: string }>(response);
		if (!response.ok || !data.success || !data.data) {
			throw new Error(data.message || tCommon('requestFailed'));
		}
		setRevealedSecrets((prev) => ({ ...prev, [key.id]: data.data!.key }));
		return data.data.key;
	};

	const revealInRow = async (key: AccessKey, event: MouseEvent) => {
		event.stopPropagation();
		setError('');
		if (visibleKeyIds.has(key.id)) {
			setVisibleKeyIds((prev) => {
				const next = new Set(prev);
				next.delete(key.id);
				return next;
			});
			return;
		}
		try {
			await ensureSecret(key);
			setVisibleKeyIds((prev) => new Set(prev).add(key.id));
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : tCommon('requestFailed'));
		}
	};

	const copyKeySecret = async (key: AccessKey, event: MouseEvent) => {
		event.stopPropagation();
		setError('');
		try {
			const secret = await ensureSecret(key);
			if (!secret) return;
			await navigator.clipboard.writeText(secret);
			setCopiedId(key.id);
			window.setTimeout(() => setCopiedId((current) => (current === key.id ? null : current)), 1500);
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : tCommon('requestFailed'));
		}
	};

	const copyDraftSecret = async () => {
		if (!draftSecret) return;
		try {
			await navigator.clipboard.writeText(draftSecret);
		} catch {
			setEditorError(tCommon('requestFailed'));
			return;
		}
		setCopiedId('draft');
		window.setTimeout(() => setCopiedId((current) => (current === 'draft' ? null : current)), 1500);
	};

	const trimmedQuery = query.trim().toLowerCase();
	const visibleKeys = keys.filter((key) => {
		if (filter !== 'all' && key.status !== filter) return false;
		if (isConsole && ownerFilter !== 'all') {
			if (ownerFilter === 'console' && key.owner_type !== 'console') return false;
			if (ownerFilter !== 'console' && key.owner_admin_user_id !== ownerFilter) return false;
		}
		if (!trimmedQuery) return true;
		const fields = isConsole
			? [key.name, key.description, key.owner_username, key.owner_display_name]
			: [key.name, key.description];
		return fields.some((text) => text?.toLowerCase().includes(trimmedQuery));
	});

	return (
		<div className="admin-content-workspace content-tone-inference min-w-0 p-4 sm:p-6 lg:p-8">
			<div className="mb-6 flex flex-wrap items-start justify-between gap-4">
				<div>
					<AdminPageTitle>{t('title')}</AdminPageTitle>
					<p className="mt-1 max-w-3xl text-sm text-gray-500">{t('subtitle')}</p>
					<p className="mt-2 max-w-3xl text-xs text-gray-500">{ui('integrationHint')}</p>
				</div>
				{canWrite && canReadSecret && <Button
					onClick={openCreate}
					tone="primary"
				>
					<PlusIcon className="h-4 w-4" />
					{t('create')}
				</Button>}
			</div>

			{error && (
				<div className="mb-4 rounded-lg bg-red-50 p-3 text-sm text-red-700" role="alert">
					{error}
				</div>
			)}

			<div className="mb-4 flex flex-wrap items-center gap-2">
				<div className="relative w-full sm:max-w-sm">
					<SearchInput
						aria-label={ui('searchKeys')}
						placeholder={ui('searchKeys')}
						value={query}
						onChange={(e) => setQuery(e.target.value)}
					/>
				</div>
				<NativeSelect
					className="w-auto"
					aria-label={tCommon('status')}
					value={filter}
					onChange={(e) => setFilter(e.target.value)}
				>
					<option value="all">{ui('allStatuses')}</option>
					<option value="active">{t('status.active')}</option>
					<option value="revoked">{t('status.revoked')}</option>
				</NativeSelect>
				{isConsole && (
					<NativeSelect
						className="w-auto"
						aria-label={t('owner')}
						value={ownerFilter}
						onChange={(e) => setOwnerFilter(e.target.value)}
					>
						<option value="all">{t('allOwners')}</option>
						<option value="console">{t('ownerConsole')}</option>
						{ownerOptions.map(([id, label]) => (
							<option key={id} value={id}>{label}</option>
						))}
					</NativeSelect>
				)}
			</div>
			<div className="admin-content-panel overflow-x-auto rounded-xl border border-gray-200 bg-white">
				<table className="admin-data-table min-w-full divide-y">
					<thead className="bg-gray-50 text-left text-xs normal-case text-gray-500">
						<tr>
							<th className="px-4 py-3">{t('name')}</th>
							{isConsole && <th className="px-4 py-3">{t('owner')}</th>}
							<th className="px-4 py-3">{t('key')}</th>
							<th className="px-4 py-3">{t('permissions')}</th>
							<th className="px-4 py-3">{tCommon('status')}</th>
							<th className="px-4 py-3">{t('lastUsed')}</th>
						</tr>
					</thead>
					<tbody className="divide-y text-sm">
						{visibleKeys.map((key) => {
							const own = isOwnKey(key);
							const canEditKey = canWrite && own;
							const canToggleStatus = canWrite;
							const canRevealKey = canReadSecret;
							const revealed = canRevealKey && visibleKeyIds.has(key.id) ? revealedSecrets[key.id] : undefined;
							return (
								<tr
									key={key.id}
									onClick={canEditKey ? () => void openEdit(key) : undefined}
									title={!own && isConsole ? t('otherOwnerReadOnlyHint') : undefined}
									className={`${canEditKey ? 'cursor-pointer hover:bg-gray-50' : ''} ${
										key.status === 'revoked' ? 'bg-gray-50 text-gray-500' : ''
									}`}
								>
									<td className="px-4 py-3">
										{canEditKey ? <button
											type="button"
											aria-haspopup="dialog"
											onClick={(event) => {
												event.stopPropagation();
												void openEdit(key);
											}}
											className="rounded text-left font-medium text-gray-900 ui-focus"
										>
											{key.name}
										</button> : <span className="font-medium text-gray-900">{key.name}</span>}
										{key.description ? <p className="mt-1 text-xs text-gray-500">{key.description}</p> : null}
									</td>
									{isConsole && (
										<td className="whitespace-nowrap px-4 py-3 text-xs">
											{key.owner_type === 'console' ? (
												<div className="flex items-center gap-1.5">
													<span className="inline-flex rounded bg-indigo-50 px-1.5 py-0.5 font-medium text-indigo-700">
														{t('ownerConsole')}
													</span>
													{key.owner_username ? (
														<span className="text-gray-500">{key.owner_username}</span>
													) : null}
												</div>
											) : (
												<div className="flex flex-wrap items-center gap-1.5">
													<span className="font-medium text-gray-800">
														{key.owner_display_name || key.owner_username || key.owner_admin_user_id}
													</span>
													{key.owner_display_name && key.owner_username ? (
														<span className="text-gray-500">({key.owner_username})</span>
													) : null}
													{key.owner_status === 'disabled' && (
														<span
															title={t('ownerDisabledHint')}
															className="inline-flex rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-800"
														>
															{t('ownerDisabled')}
														</span>
													)}
												</div>
											)}
										</td>
									)}
									<td className="px-4 py-3">
										<div className="flex items-center gap-2">
											<code className="font-mono text-xs">{revealed ?? key.key}</code>
											{canRevealKey && <button
												type="button"
												onClick={(event) => void revealInRow(key, event)}
												className="rounded p-1 text-gray-500 hover:bg-gray-100 hover:text-gray-800"
												title={revealed ? t('hideSecret') : t('reveal')}
											>
												{revealed ? <EyeSlashIcon className="h-4 w-4" /> : <EyeIcon className="h-4 w-4" />}
											</button>}
											{canRevealKey && <button
												type="button"
												onClick={(event) => void copyKeySecret(key, event)}
												className="rounded p-1 text-gray-500 hover:bg-gray-100 hover:text-gray-800"
												title={tCommon('copy')}
											>
												<ClipboardDocumentIcon className="h-4 w-4" />
											</button>}
											{copiedId === key.id && (
												<span className="text-xs text-emerald-600">{tCommon('copied')}</span>
											)}
										</div>
									</td>
									<td className="max-w-sm px-4 py-3">
										<div className="flex flex-wrap gap-1">
											{key.permissions.slice(0, 3).map((permission) => {
												const inactive = !isConsole && !allowed(permission);
												return (
													<code
														key={permission}
														title={inactive ? t('permissionInactiveHint') : permission}
														className={inactive
															? 'rounded bg-amber-50 px-1.5 py-0.5 text-xs text-amber-800 line-through'
															: 'rounded bg-gray-100 px-1.5 py-0.5 text-xs'}
													>
														{permission}
													</code>
												);
											})}
											{key.permissions.length > 3 ? (
												<span title={key.permissions.join(', ')} className="text-xs text-gray-500">
													+{key.permissions.length - 3}
												</span>
											) : null}
										</div>
									</td>
									<td className="px-4 py-3" onClick={(event) => event.stopPropagation()}>
										<Switch
											disabled={!canToggleStatus || statusBusyId === key.id}
											onClick={(event) => void toggleStatus(key, event)}
											checked={key.status === 'active'}
											aria-label={key.status === 'active' ? t('deactivate') : t('activate')}
											title={key.status === 'active' ? t('deactivate') : t('activate')} />
									</td>
									<td className="whitespace-nowrap px-4 py-3 text-xs text-gray-500">
										{formatDateTime(key.last_used_at)}
									</td>
								</tr>
							);
						})}
					</tbody>
				</table>
				{!loading && visibleKeys.length === 0 && (
					<div className="p-8 text-center text-sm text-gray-500">{t('empty')}</div>
				)}
				{loading && <div className="p-8 text-center text-sm text-gray-500">{tCommon('loading')}</div>}
			</div>

			<AdminDialog
				open={canWrite && editor !== null && (editor.kind !== 'create' || canReadSecret)}
				title={editor?.kind === 'create' ? t('createTitle') : t('editTitle')}
				hint={t('rotateHint')}
				busy={busy}
				onClose={() => void closeEditor()}
				footer={
					<div className="flex justify-end gap-2">
						<Button
							onClick={() => void closeEditor()}
							disabled={busy}
						>
							{tCommon('cancel')}
						</Button>
						<Button
							disabled={saveDisabled}
							onClick={() => void saveEditor()}
							tone="primary"
						>
							{busy ? (editor?.kind === 'create' ? tCommon('creating') : tCommon('saving')) : tCommon('save')}
						</Button>
					</div>
				}
			>
				{editor ? (
					<>
						<fieldset disabled={busy} className="min-w-0 space-y-4">
							{editorError && (
								<div
									className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700"
									role="alert"
								>
									{editorError}
								</div>
							)}

							<div className="ui-dialog-card space-y-4">
								<div className="grid gap-4 md:grid-cols-2">
									<label className="block">
										<span className="ui-label">{t('name')}</span>
										<Input
											value={name}
											onChange={(event) => setName(event.target.value)}
										/>
									</label>
									<label className="block">
										<span className="ui-label">{t('description')}</span>
										<Input
											value={description}
											onChange={(event) => setDescription(event.target.value)}
										/>
									</label>
								</div>

								{canReadSecret && <div>
									<div className="ui-label mb-0">{t('key')}</div>
									<p className="ui-field-hint mt-1">{t('secretDraftHint')}</p>
									<div className="mt-2 flex flex-wrap items-center gap-2">
										<code className="min-w-0 flex-1 basis-full break-all rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 font-mono text-sm sm:basis-auto">
											{secretVisible ? draftSecret : `${draftSecret.slice(0, 12)}••••••••`}
										</code>
										<Button
											onClick={() => setSecretVisible((value) => !value)}
											aria-label={secretVisible ? tCommon('hide') : tCommon('show')}
											aria-pressed={secretVisible}
											title={secretVisible ? tCommon('hide') : tCommon('show')}
										>
											{secretVisible ? <EyeSlashIcon className="h-4 w-4" aria-hidden /> : <EyeIcon className="h-4 w-4" aria-hidden />}
										</Button>
										<Button
											onClick={() => void copyDraftSecret()}
											aria-label={copiedId === 'draft' ? tCommon('copied') : tCommon('copy')}
											title={tCommon('copy')}
										>
											<ClipboardDocumentIcon className="h-4 w-4" aria-hidden />
											{copiedId === 'draft' ? tCommon('copied') : null}
										</Button>
										<button
											type="button"
											onClick={regenerateDraftSecret}
											className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-sm font-medium text-amber-900 hover:bg-amber-100/70"
										>
											<ArrowPathIcon className="h-4 w-4" aria-hidden />
											{t('regenerate')}
										</button>
									</div>
									{secretChanged && editor?.kind === 'edit' && (
										<p className="mt-2 text-xs text-amber-700">{t('secretPendingHint')}</p>
									)}
								</div>}
							</div>

							<section className="ui-dialog-card">
								<div className="ui-section-title">{t('permissions')}</div>
								<p className="ui-field-hint mt-1">{ui('writeIncludesRead')}</p>
								{hasDisallowedSelection && (
									<div className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
										{t('exceededPermissionsNotice')}
									</div>
								)}
								<div className="mt-3 grid gap-3 sm:grid-cols-2">
								{[...new Set(DELEGABLE_PERMISSIONS.map((p) => p.split('.')[0]))].map((resource) => (
									<fieldset key={resource} className="min-w-0 rounded-lg border border-gray-200 p-3">
										<legend className="px-1 text-xs font-medium text-gray-700">
											{ui(`resources.${resource}`)}
										</legend>
										<div className="flex flex-wrap gap-3">
											{DELEGABLE_PERMISSIONS.filter((p) => p.split('.')[0] === resource).map((permission) => {
												const checked = permissions.includes(permission);
												const permAllowed = allowed(permission);
												return (
													<label
														key={permission}
														title={!permAllowed && checked ? t('permissionInactiveHint') : permission}
														className={`inline-flex items-center gap-2 text-xs ${
															!permAllowed && checked ? 'text-amber-800 line-through' : 'text-gray-600'
														}`}
													>
														<Checkbox
															aria-label={permission}
															checked={checked}
															disabled={!permAllowed && !checked}
															onChange={() => togglePermission(permission)}
														/>
														{ui(
															permission.endsWith('.secrets.read')
																? 'secrets'
																: permission.endsWith('.write')
																? 'write'
																: 'read'
														)}
													</label>
												);
											})}
										</div>
									</fieldset>
								))}
							</div>
							{(fullAccess || permissions.includes('*')) && (
								<label
									title={!fullAccess ? t('permissionInactiveHint') : '*'}
									className="mt-4 flex items-center gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800"
								>
									<Checkbox
										aria-label="*"
										checked={permissions.includes('*')}
										disabled={!fullAccess && !permissions.includes('*')}
										onChange={() => togglePermission('*')}
									/>
									<span className={!fullAccess ? 'line-through' : undefined}>{ui('allPermissions')}</span>
								</label>
							)}
							</section>
						</fieldset>
					</>
				) : null}
			</AdminDialog>
		</div>
	);
}
