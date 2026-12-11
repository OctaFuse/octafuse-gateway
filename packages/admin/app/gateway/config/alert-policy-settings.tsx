'use client';

import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ExclamationTriangleIcon } from '@heroicons/react/24/outline';
import { ConfigCardShell } from '@/components/ConfigCardShell';
import { ConfigToggleSwitch } from './config-toggle-switch';
import { useAdminPagePermissions } from '@/lib/admin-page-permissions';
import { readApiJson } from '@/lib/api-json';
import {
	ALERT_WEBHOOK_POLICY_KEY,
	DEFAULT_ALERT_WEBHOOK_POLICY,
	MAX_ALERT_DEDUP_WINDOW_SECONDS,
	cloneAlertWebhookPolicy,
	parseAlertWebhookPolicy,
	type AlertPriority,
	type AlertWebhookPolicy,
} from '@octafuse/core/lib/alert-webhook-policy';
import {
	ALERTABLE_ERROR_CODES,
	type AlertableErrorCode,
} from '@octafuse/core/lib/gateway-error-codes';

type Props = {
	rawValue: string | undefined;
	hasConfiguredWebhook?: boolean;
	onSaved: (nextValue: string, message?: string) => void;
	onError: (message: string) => void;
	onClearStatus: () => void;
	onDirtyChange?: (dirty: boolean) => void;
};

function codeTranslationKey(code: string): string {
	return code.replace(/\./g, '_');
}

const ALERT_GROUPS: Array<{
	groupKey: 'gateway' | 'upstream' | 'circuit';
	codes: AlertableErrorCode[];
}> = [
	{
		groupKey: 'gateway',
		codes: ALERTABLE_ERROR_CODES.filter((c) => c.startsWith('gateway.')),
	},
	{
		groupKey: 'upstream',
		codes: ALERTABLE_ERROR_CODES.filter((c) => c.startsWith('upstream.')),
	},
	{
		groupKey: 'circuit',
		codes: ALERTABLE_ERROR_CODES.filter((c) => c.startsWith('circuit.')),
	},
];

const DEDUP_QUICK_OPTIONS = [
	{ seconds: 0, labelKey: 'dedupQuickOff' },
	{ seconds: 60, labelKey: 'dedupQuick60' },
	{ seconds: 300, labelKey: 'dedupQuick300' },
	{ seconds: 900, labelKey: 'dedupQuick900' },
] as const;

const PRIORITY_BUTTON_STYLES: Record<AlertPriority, { active: string; inactive: string }> = {
	P1: {
		active: 'border-red-300 bg-red-50 text-red-700 font-semibold',
		inactive: 'border-transparent text-gray-500 hover:bg-gray-100',
	},
	P2: {
		active: 'border-amber-300 bg-amber-50 text-amber-800 font-semibold',
		inactive: 'border-transparent text-gray-500 hover:bg-gray-100',
	},
	P3: {
		active: 'border-slate-300 bg-slate-100 text-slate-700 font-semibold',
		inactive: 'border-transparent text-gray-500 hover:bg-gray-100',
	},
};

export function AlertPolicySettings({
	rawValue,
	hasConfiguredWebhook = true,
	onSaved,
	onError,
	onClearStatus,
	onDirtyChange,
}: Props) {
	const t = useTranslations('config.alertPolicy');
	const tUx = useTranslations('config.ux');
	const tCommon = useTranslations('common');
	const canWrite = useAdminPagePermissions().includes('config.write');

	const savedPolicy = useMemo(() => parseAlertWebhookPolicy(rawValue), [rawValue]);
	const [draft, setDraft] = useState<AlertWebhookPolicy>(() => cloneAlertWebhookPolicy(savedPolicy));
	const [saving, setSaving] = useState(false);

	useEffect(() => {
		setDraft(cloneAlertWebhookPolicy(savedPolicy));
	}, [savedPolicy]);

	const validationError = useMemo(() => {
		if (
			!Number.isInteger(draft.dedup_window_seconds) ||
			draft.dedup_window_seconds < 0 ||
			draft.dedup_window_seconds > MAX_ALERT_DEDUP_WINDOW_SECONDS
		) {
			return t('invalidDedup', { max: MAX_ALERT_DEDUP_WINDOW_SECONDS });
		}
		return '';
	}, [draft.dedup_window_seconds, t]);

	const dirty = useMemo(() => {
		return JSON.stringify(draft) !== JSON.stringify(savedPolicy);
	}, [draft, savedPolicy]);

	useEffect(() => {
		onDirtyChange?.(dirty);
	}, [dirty, onDirtyChange]);

	const enabledTotal = useMemo(
		() => ALERTABLE_ERROR_CODES.filter((code) => draft.rules[code]?.enabled).length,
		[draft.rules]
	);

	const handleSave = async () => {
		if (validationError) return;
		onClearStatus();
		setSaving(true);
		try {
			const serialized = JSON.stringify(draft);
			const response = await fetch('/api/admin/config', {
				method: 'PUT',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ key: ALERT_WEBHOOK_POLICY_KEY, value: serialized }),
			});
			const data = await readApiJson(response);
			if (data.success) {
				onSaved(serialized, data.message);
			} else {
				onError(data.message || tCommon('saveFailed'));
			}
		} catch {
			onError(tCommon('requestFailed'));
		} finally {
			setSaving(false);
		}
	};

	const updateRule = (
		code: AlertableErrorCode,
		patch: Partial<{ enabled: boolean; priority: AlertPriority }>
	) => {
		setDraft((prev) => ({
			...prev,
			rules: {
				...prev.rules,
				[code]: {
					...prev.rules[code],
					...patch,
				},
			},
		}));
	};

	const setGroupEnabled = (codes: AlertableErrorCode[], enabled: boolean) => {
		setDraft((prev) => {
			const nextRules = { ...prev.rules };
			for (const code of codes) {
				nextRules[code] = { ...nextRules[code], enabled };
			}
			return { ...prev, rules: nextRules };
		});
	};

	return (
		<div className="min-w-0 xl:col-span-2">
			<ConfigCardShell
				id="config-alert-policy"
				title={t('title')}
				description={t('description')}
				hint={<p>{t('hint')}</p>}
				footer={
					<div className="flex flex-wrap items-center justify-between gap-3">
						<span className={`text-xs ${dirty ? 'text-amber-700' : 'text-gray-400'}`} role="status">
							{dirty ? tUx('unsaved') : tUx('saved')}
						</span>
						<div className="flex flex-wrap items-center gap-2">
							{canWrite && (
								<button
									type="button"
									disabled={saving}
									onClick={() => setDraft(cloneAlertWebhookPolicy(DEFAULT_ALERT_WEBHOOK_POLICY))}
									className="rounded-lg border border-gray-200 px-3 py-2 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
								>
									{t('restoreDefaults')}
								</button>
							)}
							{canWrite && dirty && (
								<button
									type="button"
									disabled={saving}
									onClick={() => setDraft(cloneAlertWebhookPolicy(savedPolicy))}
									className="rounded-lg border border-gray-200 px-3 py-2 text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50"
								>
									{tUx('discard')}
								</button>
							)}
							<button
								type="button"
								disabled={!canWrite || saving || !dirty || Boolean(validationError)}
								onClick={() => void handleSave()}
								className="rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white hover:bg-gray-800 disabled:cursor-not-allowed disabled:opacity-40"
							>
								{saving ? tCommon('saving') : tCommon('save')}
							</button>
						</div>
					</div>
				}
			>
				<div className="space-y-5">
					{!hasConfiguredWebhook && (
						<div className="flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs leading-relaxed text-amber-800" role="note">
							<ExclamationTriangleIcon className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" aria-hidden />
							<span>{t('noWebhookWarning')}</span>
						</div>
					)}

					<div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-gray-200 bg-gray-50/70 px-4 py-3">
						<div className="flex flex-wrap items-center gap-3">
							<ConfigToggleSwitch
								checked={draft.enabled}
								disabled={!canWrite || saving}
								onChange={(checked) => setDraft((prev) => ({ ...prev, enabled: checked }))}
								ariaLabel={t('enabledLabel')}
							/>
							<span className="text-sm font-medium text-gray-900">{t('enabledLabel')}</span>
							<span
								className={`rounded-full px-2 py-0.5 text-xs font-medium ${
									draft.enabled
										? 'bg-emerald-50 text-emerald-700'
										: 'bg-gray-200/70 text-gray-600'
								}`}
							>
								{draft.enabled
									? t('statusOn', { enabled: enabledTotal, total: ALERTABLE_ERROR_CODES.length })
									: t('statusOff')}
							</span>
						</div>
						<div className="flex flex-wrap items-center gap-2">
							<label htmlFor="alert-dedup-seconds" className="text-xs font-medium text-gray-600">
								{t('dedupWindowLabel')}
							</label>
							<div className="inline-flex rounded-lg border border-gray-200 bg-white p-0.5">
								{DEDUP_QUICK_OPTIONS.map((opt) => {
									const active = draft.dedup_window_seconds === opt.seconds;
									return (
										<button
											key={opt.seconds}
											type="button"
											disabled={!canWrite || saving || !draft.enabled}
											onClick={() =>
												setDraft((prev) => ({ ...prev, dedup_window_seconds: opt.seconds }))
											}
											className={`rounded-md px-2 py-0.5 text-xs transition ${
												active
													? 'bg-gray-900 font-medium text-white'
													: 'text-gray-600 hover:bg-gray-100'
											} disabled:opacity-50`}
										>
											{t(opt.labelKey)}
										</button>
									);
								})}
							</div>
							<input
								id="alert-dedup-seconds"
								type="number"
								min={0}
								max={MAX_ALERT_DEDUP_WINDOW_SECONDS}
								value={draft.dedup_window_seconds}
								disabled={!canWrite || saving || !draft.enabled}
								onChange={(e) =>
									setDraft((prev) => ({
										...prev,
										dedup_window_seconds: Number.parseInt(e.target.value || '0', 10),
									}))
								}
								className="w-20 rounded-md border border-gray-200 bg-white px-2 py-1 text-xs text-gray-900 disabled:bg-gray-100"
							/>
						</div>
					</div>

					<div className="space-y-4">
						{ALERT_GROUPS.map((group) => {
							const groupEnabled = group.codes.filter((c) => draft.rules[c]?.enabled).length;
							const groupControlsDisabled = !canWrite || saving || !draft.enabled;
							return (
								<div key={group.groupKey} className="space-y-3 rounded-xl border border-gray-200 p-4">
									<div className="flex flex-wrap items-center justify-between gap-2">
										<div className="flex flex-wrap items-center gap-2">
											<h4 className="text-sm font-semibold text-gray-900">
												{t(`groups.${group.groupKey}`)}
											</h4>
											<span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-600">
												{t('groupEnabledCount', {
													enabled: groupEnabled,
													total: group.codes.length,
												})}
											</span>
										</div>
										<div className="flex items-center gap-1.5 text-xs">
											<button
												type="button"
												disabled={groupControlsDisabled}
												onClick={() => setGroupEnabled(group.codes, true)}
												className="rounded-md border border-gray-200 bg-white px-2 py-1 text-gray-700 hover:bg-gray-50 disabled:opacity-40"
											>
												{t('selectAll')}
											</button>
											<button
												type="button"
												disabled={groupControlsDisabled}
												onClick={() => setGroupEnabled(group.codes, false)}
												className="rounded-md border border-gray-200 bg-white px-2 py-1 text-gray-700 hover:bg-gray-50 disabled:opacity-40"
											>
												{t('selectNone')}
											</button>
										</div>
									</div>
									<div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
										{group.codes.map((code) => {
											const rule = draft.rules[code];
											const isRuleActive = draft.enabled && rule.enabled;
											const titleKey = `codeTitles.${codeTranslationKey(code)}`;
											return (
												<div
													key={code}
													className={`flex items-center justify-between gap-3 rounded-lg border px-3 py-2.5 transition ${
														isRuleActive
															? 'border-gray-200 bg-white'
															: 'border-gray-100 bg-gray-50/50 opacity-60'
													}`}
												>
													<div className="min-w-0 flex-1">
														<div className="flex flex-wrap items-center gap-2">
															<ConfigToggleSwitch
																checked={rule.enabled}
																disabled={groupControlsDisabled}
																onChange={(checked) =>
																	updateRule(code, { enabled: checked })
																}
																ariaLabel={t(titleKey)}
															/>
															<span className="text-sm font-medium text-gray-900">
																{t(titleKey)}
															</span>
															<code className="truncate rounded bg-gray-100 px-1.5 py-0.5 text-[11px] font-mono text-gray-500">
																{code}
															</code>
														</div>
														<p className="mt-1 pl-11 text-xs text-gray-500">
															{t(`codes.${codeTranslationKey(code)}`)}
														</p>
													</div>
													<div
														role="radiogroup"
														aria-label={`${code} priority`}
														className="inline-flex shrink-0 items-center rounded-lg border border-gray-200 bg-gray-50 p-0.5"
													>
														{(['P1', 'P2', 'P3'] as const).map((level) => {
															const selected = rule.priority === level;
															const styles = PRIORITY_BUTTON_STYLES[level];
															return (
																<button
																	key={level}
																	type="button"
																	role="radio"
																	aria-checked={selected}
																	disabled={groupControlsDisabled || !rule.enabled}
																	onClick={() => updateRule(code, { priority: level })}
																	className={`rounded-md border px-2 py-0.5 text-xs transition disabled:cursor-not-allowed ${
																		selected ? styles.active : styles.inactive
																	}`}
																>
																	{level}
																</button>
															);
														})}
													</div>
												</div>
											);
										})}
									</div>
								</div>
							);
						})}
					</div>

					{validationError && (
						<p className="text-sm text-red-700" role="alert">
							{validationError}
						</p>
					)}
				</div>
			</ConfigCardShell>
		</div>
	);
}
