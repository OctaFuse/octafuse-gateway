'use client';

import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ArrowPathIcon } from '@heroicons/react/24/outline';
import { ConfigCardShell } from '@/components/ConfigCardShell';
import { ConfigToggleSwitch } from './config-toggle-switch';
import { useAdminPagePermissions } from '@/lib/admin-page-permissions';
import { readApiJson } from '@/lib/api-json';
import {
	CIRCUIT_BREAKER_POLICY_KEY,
	MAX_CIRCUIT_BACKOFF_SECONDS,
	MAX_CIRCUIT_THRESHOLD,
	MAX_CIRCUIT_WINDOW_SECONDS,
	cloneCircuitBreakerPolicy,
	createCircuitBreakerPreset,
	parseCircuitBreakerPolicy,
	type CircuitBreakerPolicy,
	type CircuitBreakerPresetName,
	type ProviderCircuitScope,
} from '@octafuse/core/lib/circuit-breaker-policy';
import {
	PROVIDER_CIRCUIT_ERROR_CODES,
	USER_MODEL_CIRCUIT_ERROR_CODES,
	type ProviderCircuitErrorCode,
	type UserModelCircuitErrorCode,
} from '@octafuse/core/lib/gateway-error-codes';

type Props = {
	rawValue: string | undefined;
	onSaved: (nextValue: string, message?: string) => void;
	onError: (message: string) => void;
	onClearStatus: () => void;
	onDirtyChange?: (dirty: boolean) => void;
};

function parseBackoffInput(text: string): number[] | null {
	const parts = text
		.split(/[\s,，]+/)
		.map((s) => s.trim())
		.filter(Boolean);
	if (parts.length === 0 || parts.length > 10) return null;
	const out: number[] = [];
	for (const part of parts) {
		if (!/^\d+$/.test(part)) return null;
		const n = Number.parseInt(part, 10);
		if (n < 1 || n > MAX_CIRCUIT_BACKOFF_SECONDS) return null;
		out.push(n);
	}
	return out;
}

function parseIdListInput(text: string): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const part of text.split(/[\s,，\n]+/)) {
		const trimmed = part.trim();
		if (trimmed && !seen.has(trimmed)) {
			seen.add(trimmed);
			out.push(trimmed);
		}
	}
	return out;
}

function codeTranslationKey(code: string): string {
	return code.replace(/\./g, '_');
}

function formatSecondsCompact(sec: number): string {
	if (sec >= 3600 && sec % 3600 === 0) return `${sec / 3600}h`;
	if (sec >= 60 && sec % 60 === 0) return `${sec / 60}m`;
	return `${sec}s`;
}

function formatBackoffPreview(text: string): string {
	const parsed = parseBackoffInput(text);
	if (!parsed) return '';
	return parsed.map(formatSecondsCompact).join(' → ');
}

function matchesPreset(
	policy: CircuitBreakerPolicy | null,
	presetName: CircuitBreakerPresetName
): boolean {
	if (!policy) return false;
	const target = createCircuitBreakerPreset(presetName);
	return (
		policy.user_model.enabled === target.user_model.enabled &&
		JSON.stringify(policy.user_model.rules) === JSON.stringify(target.user_model.rules) &&
		policy.provider.enabled === target.provider.enabled &&
		JSON.stringify(policy.provider.rules) === JSON.stringify(target.provider.rules)
	);
}

export function CircuitBreakerSettings({
	rawValue,
	onSaved,
	onError,
	onClearStatus,
	onDirtyChange,
}: Props) {
	const t = useTranslations('config.circuitBreaker');
	const tUx = useTranslations('config.ux');
	const tCommon = useTranslations('common');
	const canWrite = useAdminPagePermissions().includes('config.write');

	const savedPolicy = useMemo(() => parseCircuitBreakerPolicy(rawValue), [rawValue]);
	const [draft, setDraft] = useState<CircuitBreakerPolicy>(() => cloneCircuitBreakerPolicy(savedPolicy));
	const [exemptUsersText, setExemptUsersText] = useState(() => savedPolicy.user_model.exempt_user_ids.join(', '));
	const [exemptKeysText, setExemptKeysText] = useState(() => savedPolicy.user_model.exempt_api_key_ids.join(', '));
	const [userBackoffText, setUserBackoffText] = useState<Record<string, string>>(() => {
		const out: Record<string, string> = {};
		for (const code of USER_MODEL_CIRCUIT_ERROR_CODES) {
			out[code] = savedPolicy.user_model.rules[code].backoff_seconds.join(', ');
		}
		return out;
	});
	const [providerBackoffText, setProviderBackoffText] = useState<Record<string, string>>(() => {
		const out: Record<string, string> = {};
		for (const code of PROVIDER_CIRCUIT_ERROR_CODES) {
			out[code] = savedPolicy.provider.rules[code].backoff_seconds.join(', ');
		}
		return out;
	});
	const [saving, setSaving] = useState(false);

	const syncFromPolicy = (policy: CircuitBreakerPolicy) => {
		setDraft(cloneCircuitBreakerPolicy(policy));
		setExemptUsersText(policy.user_model.exempt_user_ids.join(', '));
		setExemptKeysText(policy.user_model.exempt_api_key_ids.join(', '));
		const nextUserBackoff: Record<string, string> = {};
		for (const code of USER_MODEL_CIRCUIT_ERROR_CODES) {
			nextUserBackoff[code] = policy.user_model.rules[code].backoff_seconds.join(', ');
		}
		setUserBackoffText(nextUserBackoff);
		const nextProvBackoff: Record<string, string> = {};
		for (const code of PROVIDER_CIRCUIT_ERROR_CODES) {
			nextProvBackoff[code] = policy.provider.rules[code].backoff_seconds.join(', ');
		}
		setProviderBackoffText(nextProvBackoff);
	};

	useEffect(() => {
		syncFromPolicy(savedPolicy);
	}, [savedPolicy]);

	const { assembledPolicy, validationError } = useMemo(() => {
		const candidate = cloneCircuitBreakerPolicy(draft);
		candidate.user_model.exempt_user_ids = parseIdListInput(exemptUsersText);
		candidate.user_model.exempt_api_key_ids = parseIdListInput(exemptKeysText);
		for (const code of USER_MODEL_CIRCUIT_ERROR_CODES) {
			const rule = candidate.user_model.rules[code];
			if (!Number.isInteger(rule.trigger_threshold) || rule.trigger_threshold < 1 || rule.trigger_threshold > MAX_CIRCUIT_THRESHOLD) {
				return { assembledPolicy: null, validationError: t('invalidThreshold', { max: MAX_CIRCUIT_THRESHOLD }) };
			}
			if (!Number.isInteger(rule.window_seconds) || rule.window_seconds < 1 || rule.window_seconds > MAX_CIRCUIT_WINDOW_SECONDS) {
				return { assembledPolicy: null, validationError: t('invalidWindow', { max: MAX_CIRCUIT_WINDOW_SECONDS }) };
			}
			const parsedBackoff = parseBackoffInput(userBackoffText[code] ?? '');
			if (!parsedBackoff) {
				return { assembledPolicy: null, validationError: t('invalidBackoff', { code }) };
			}
			rule.backoff_seconds = parsedBackoff;
		}
		for (const code of PROVIDER_CIRCUIT_ERROR_CODES) {
			const rule = candidate.provider.rules[code];
			if (!Number.isInteger(rule.trigger_threshold) || rule.trigger_threshold < 1 || rule.trigger_threshold > MAX_CIRCUIT_THRESHOLD) {
				return { assembledPolicy: null, validationError: t('invalidThreshold', { max: MAX_CIRCUIT_THRESHOLD }) };
			}
			const parsedBackoff = parseBackoffInput(providerBackoffText[code] ?? '');
			if (!parsedBackoff) {
				return { assembledPolicy: null, validationError: t('invalidBackoff', { code }) };
			}
			rule.backoff_seconds = parsedBackoff;
			if (
				rule.retry_after_cap_seconds !== undefined &&
				(!Number.isInteger(rule.retry_after_cap_seconds) ||
					rule.retry_after_cap_seconds < 1 ||
					rule.retry_after_cap_seconds > MAX_CIRCUIT_BACKOFF_SECONDS)
			) {
				return { assembledPolicy: null, validationError: t('invalidBackoff', { code }) };
			}
		}
		return { assembledPolicy: candidate, validationError: '' };
	}, [draft, exemptUsersText, exemptKeysText, userBackoffText, providerBackoffText, t]);

	const dirty = useMemo(() => {
		if (!assembledPolicy) return true;
		return JSON.stringify(assembledPolicy) !== JSON.stringify(savedPolicy);
	}, [assembledPolicy, savedPolicy]);

	useEffect(() => {
		onDirtyChange?.(dirty);
	}, [dirty, onDirtyChange]);

	const persistPolicy = async (policyToSave: CircuitBreakerPolicy) => {
		onClearStatus();
		setSaving(true);
		try {
			const serialized = JSON.stringify(policyToSave);
			const response = await fetch('/api/admin/config', {
				method: 'PUT',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ key: CIRCUIT_BREAKER_POLICY_KEY, value: serialized }),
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

	const handleApplyPreset = (preset: CircuitBreakerPresetName) => {
		const next = createCircuitBreakerPreset(preset);
		if (draft.reset_epoch !== undefined) {
			next.reset_epoch = draft.reset_epoch;
		}
		syncFromPolicy(next);
	};

	const handleResetRuntime = async () => {
		const base = assembledPolicy ? cloneCircuitBreakerPolicy(assembledPolicy) : cloneCircuitBreakerPolicy(savedPolicy);
		base.reset_epoch = Date.now();
		await persistPolicy(base);
	};

	const updateUserRule = (
		code: UserModelCircuitErrorCode,
		patch: Partial<CircuitBreakerPolicy['user_model']['rules'][UserModelCircuitErrorCode]>
	) => {
		setDraft((prev) => ({
			...prev,
			user_model: {
				...prev.user_model,
				rules: {
					...prev.user_model.rules,
					[code]: {
						...prev.user_model.rules[code],
						...patch,
					},
				},
			},
		}));
	};

	const updateProviderRule = (
		code: ProviderCircuitErrorCode,
		patch: Partial<CircuitBreakerPolicy['provider']['rules'][ProviderCircuitErrorCode]>
	) => {
		setDraft((prev) => ({
			...prev,
			provider: {
				...prev.provider,
				rules: {
					...prev.provider.rules,
					[code]: {
						...prev.provider.rules[code],
						...patch,
					},
				},
			},
		}));
	};

	const userEnabledCount = useMemo(
		() => USER_MODEL_CIRCUIT_ERROR_CODES.filter((c) => draft.user_model.rules[c]?.enabled).length,
		[draft.user_model.rules]
	);
	const providerEnabledCount = useMemo(
		() => PROVIDER_CIRCUIT_ERROR_CODES.filter((c) => draft.provider.rules[c]?.enabled).length,
		[draft.provider.rules]
	);
	const exemptCount = useMemo(
		() => parseIdListInput(exemptUsersText).length + parseIdListInput(exemptKeysText).length,
		[exemptUsersText, exemptKeysText]
	);
	const activePreset = useMemo(() => {
		for (const name of ['production', 'strict', 'development'] as const) {
			if (matchesPreset(assembledPolicy, name)) return name;
		}
		return null;
	}, [assembledPolicy]);

	return (
		<div className="min-w-0 xl:col-span-2">
			<ConfigCardShell
				id="config-circuit-breaker"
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
									title={t('resetRuntimeHint')}
									onClick={() => void handleResetRuntime()}
									className="inline-flex items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-2 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
								>
									<ArrowPathIcon className="h-3.5 w-3.5" aria-hidden />
									{t('resetRuntime')}
								</button>
							)}
							{canWrite && dirty && (
								<button
									type="button"
									disabled={saving}
									onClick={() => syncFromPolicy(savedPolicy)}
									className="rounded-lg border border-gray-200 px-3 py-2 text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50"
								>
									{tUx('discard')}
								</button>
							)}
							<button
								type="button"
								disabled={!canWrite || saving || !dirty || !assembledPolicy}
								onClick={() => assembledPolicy && void persistPolicy(assembledPolicy)}
								className="rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white hover:bg-gray-800 disabled:cursor-not-allowed disabled:opacity-40"
							>
								{saving ? tCommon('saving') : tCommon('save')}
							</button>
						</div>
					</div>
				}
			>
				<div className="space-y-6">
					{/* Presets Selector */}
					<div className="space-y-2.5">
						<div className="flex flex-wrap items-center justify-between gap-2">
							<span className="text-xs font-semibold uppercase tracking-wide text-gray-500">
								{t('presetsLabel')}
							</span>
							{activePreset === null && (
								<span className="rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800">
									{t('customPreset')}
								</span>
							)}
						</div>
						<div className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
							{(['production', 'strict', 'development'] as const).map((preset) => {
								const selected = activePreset === preset;
								return (
									<button
										key={preset}
										type="button"
										disabled={!canWrite || saving}
										onClick={() => handleApplyPreset(preset)}
										className={`flex flex-col items-start rounded-xl border p-3 text-left transition disabled:cursor-not-allowed disabled:opacity-50 ${
											selected
												? 'border-gray-900 bg-gray-50 ring-1 ring-inset ring-gray-900'
												: 'border-gray-200 bg-white hover:border-gray-300 hover:bg-gray-50/60'
										}`}
									>
										<span className="text-sm font-medium text-gray-900">
											{t(`presets.${preset}`)}
										</span>
										<span className="mt-1 text-xs leading-relaxed text-gray-500">
											{t(`presetsDesc.${preset}`)}
										</span>
									</button>
								);
							})}
						</div>
					</div>

					{/* User + Model Circuit Section */}
					<section className="space-y-4 rounded-xl border border-gray-200 p-4">
						<div className="flex flex-wrap items-center justify-between gap-3">
							<div className="min-w-0">
								<div className="flex flex-wrap items-center gap-2">
									<h4 className="text-sm font-semibold text-gray-900">{t('userModelTitle')}</h4>
									<span
										className={`rounded-full px-2 py-0.5 text-xs font-medium ${
											draft.user_model.enabled
												? 'bg-emerald-50 text-emerald-700'
												: 'bg-gray-100 text-gray-600'
										}`}
									>
										{draft.user_model.enabled
											? t('statusOn', {
													enabled: userEnabledCount,
													total: USER_MODEL_CIRCUIT_ERROR_CODES.length,
											  })
											: t('statusOff')}
									</span>
								</div>
								<p className="mt-0.5 text-xs text-gray-500">{t('userModelDesc')}</p>
							</div>
							<div className="flex items-center gap-2">
								<ConfigToggleSwitch
									checked={draft.user_model.enabled}
									disabled={!canWrite || saving}
									onChange={(checked) =>
										setDraft((prev) => ({
											...prev,
											user_model: { ...prev.user_model, enabled: checked },
										}))
									}
									ariaLabel={t('userModelTitle')}
								/>
								<span className="text-xs font-medium text-gray-700">{t('enabledLabel')}</span>
							</div>
						</div>

						<details
							open={exemptCount > 0}
							className="rounded-lg border border-gray-200 bg-gray-50/40 px-3.5 py-2.5"
						>
							<summary className="flex cursor-pointer items-center justify-between gap-2 text-xs font-medium text-gray-700">
								<span>{t('exemptSectionTitle')}</span>
								<span className="rounded-full bg-gray-200/70 px-2 py-0.5 text-[11px] font-medium text-gray-700">
									{t('exemptCount', { count: exemptCount })}
								</span>
							</summary>
							<p className="mt-1.5 text-xs text-gray-500">{t('exemptSectionDesc')}</p>
							<div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
								<div>
									<label htmlFor="cb-exempt-users" className="mb-1 block text-xs font-medium text-gray-600">
										{t('exemptUsersLabel')}
									</label>
									<input
										id="cb-exempt-users"
										type="text"
										value={exemptUsersText}
										disabled={!canWrite || saving}
										onChange={(e) => setExemptUsersText(e.target.value)}
										placeholder={t('exemptPlaceholder')}
										className="w-full rounded-lg border border-gray-200 bg-white px-3 py-1.5 font-mono text-xs text-gray-900 disabled:bg-gray-50"
									/>
								</div>
								<div>
									<label htmlFor="cb-exempt-keys" className="mb-1 block text-xs font-medium text-gray-600">
										{t('exemptKeysLabel')}
									</label>
									<input
										id="cb-exempt-keys"
										type="text"
										value={exemptKeysText}
										disabled={!canWrite || saving}
										onChange={(e) => setExemptKeysText(e.target.value)}
										placeholder={t('exemptPlaceholder')}
										className="w-full rounded-lg border border-gray-200 bg-white px-3 py-1.5 font-mono text-xs text-gray-900 disabled:bg-gray-50"
									/>
								</div>
							</div>
						</details>

						<div className="space-y-2.5 pt-1">
							{USER_MODEL_CIRCUIT_ERROR_CODES.map((code) => {
								const rule = draft.user_model.rules[code];
								const disabled = !canWrite || saving || !draft.user_model.enabled;
								const isRuleActive = draft.user_model.enabled && rule.enabled;
								const codeKey = codeTranslationKey(code);
								const preview = formatBackoffPreview(userBackoffText[code] ?? '');
								return (
									<div
										key={code}
										className={`grid grid-cols-1 items-start gap-3 rounded-lg border p-3 transition lg:grid-cols-12 ${
											isRuleActive
												? 'border-gray-200 bg-white'
												: 'border-gray-100 bg-gray-50/50 opacity-60'
										}`}
									>
										<div className="lg:col-span-5">
											<div className="flex flex-wrap items-center gap-2">
												<ConfigToggleSwitch
													checked={rule.enabled}
													disabled={disabled}
													onChange={(checked) => updateUserRule(code, { enabled: checked })}
													ariaLabel={t(`codeTitles.${codeKey}`)}
												/>
												<span className="text-sm font-medium text-gray-900">
													{t(`codeTitles.${codeKey}`)}
												</span>
												<code className="rounded bg-gray-100 px-1.5 py-0.5 font-mono text-[11px] text-gray-500">
													{code}
												</code>
											</div>
											<p className="mt-1 pl-11 text-xs text-gray-500">
												{t(`codes.${codeKey}`)}
											</p>
										</div>
										<div className="lg:col-span-2">
											<label className="mb-1 block text-[11px] font-medium text-gray-500">
												{t('thresholdLabel')}
											</label>
											<input
												type="number"
												min={1}
												max={MAX_CIRCUIT_THRESHOLD}
												value={rule.trigger_threshold}
												disabled={disabled || !rule.enabled}
												onChange={(e) =>
													updateUserRule(code, {
														trigger_threshold: Number.parseInt(e.target.value || '1', 10),
													})
												}
												className="w-full rounded-md border border-gray-200 bg-white px-2.5 py-1 text-xs text-gray-900 disabled:bg-gray-100"
											/>
										</div>
										<div className="lg:col-span-2">
											<label className="mb-1 block text-[11px] font-medium text-gray-500">
												{t('windowSecondsLabel')}
											</label>
											<input
												type="number"
												min={1}
												max={MAX_CIRCUIT_WINDOW_SECONDS}
												value={rule.window_seconds}
												disabled={disabled || !rule.enabled}
												onChange={(e) =>
													updateUserRule(code, {
														window_seconds: Number.parseInt(e.target.value || '60', 10),
													})
												}
												className="w-full rounded-md border border-gray-200 bg-white px-2.5 py-1 text-xs text-gray-900 disabled:bg-gray-100"
											/>
										</div>
										<div className="lg:col-span-3">
											<label className="mb-1 block text-[11px] font-medium text-gray-500">
												{t('backoffSecondsLabel')}
											</label>
											<input
												type="text"
												value={userBackoffText[code] ?? ''}
												disabled={disabled || !rule.enabled}
												onChange={(e) =>
													setUserBackoffText((prev) => ({ ...prev, [code]: e.target.value }))
												}
												className="w-full rounded-md border border-gray-200 bg-white px-2.5 py-1 font-mono text-xs text-gray-900 disabled:bg-gray-100"
											/>
											{preview && (
												<p className="mt-1 text-[11px] text-gray-400">
													{t('backoffPreviewPrefix')}
													{preview}
												</p>
											)}
										</div>
									</div>
								);
							})}
						</div>
					</section>

					{/* Provider Circuit Section */}
					<section className="space-y-4 rounded-xl border border-gray-200 p-4">
						<div className="flex flex-wrap items-center justify-between gap-3">
							<div className="min-w-0">
								<div className="flex flex-wrap items-center gap-2">
									<h4 className="text-sm font-semibold text-gray-900">{t('providerTitle')}</h4>
									<span
										className={`rounded-full px-2 py-0.5 text-xs font-medium ${
											draft.provider.enabled
												? 'bg-emerald-50 text-emerald-700'
												: 'bg-gray-100 text-gray-600'
										}`}
									>
										{draft.provider.enabled
											? t('statusOn', {
													enabled: providerEnabledCount,
													total: PROVIDER_CIRCUIT_ERROR_CODES.length,
											  })
											: t('statusOff')}
									</span>
								</div>
								<p className="mt-0.5 text-xs text-gray-500">{t('providerDesc')}</p>
							</div>
							<div className="flex items-center gap-2">
								<ConfigToggleSwitch
									checked={draft.provider.enabled}
									disabled={!canWrite || saving}
									onChange={(checked) =>
										setDraft((prev) => ({
											...prev,
											provider: { ...prev.provider, enabled: checked },
										}))
									}
									ariaLabel={t('providerTitle')}
								/>
								<span className="text-xs font-medium text-gray-700">{t('enabledLabel')}</span>
							</div>
						</div>

						<div className="space-y-2.5 pt-1">
							{PROVIDER_CIRCUIT_ERROR_CODES.map((code) => {
								const rule = draft.provider.rules[code];
								const disabled = !canWrite || saving || !draft.provider.enabled;
								const isRuleActive = draft.provider.enabled && rule.enabled;
								const codeKey = codeTranslationKey(code);
								const preview = formatBackoffPreview(providerBackoffText[code] ?? '');
								const capSeconds = rule.retry_after_cap_seconds ?? 900;
								const capPreview =
									Number.isInteger(capSeconds) && capSeconds >= 1 && capSeconds <= MAX_CIRCUIT_BACKOFF_SECONDS
										? formatSecondsCompact(capSeconds)
										: '';
								return (
									<div
										key={code}
										className={`rounded-lg border p-3 transition ${
											isRuleActive
												? 'border-gray-200 bg-white'
												: 'border-gray-100 bg-gray-50/50 opacity-60'
										}`}
									>
										<div className="grid grid-cols-1 items-start gap-3 lg:grid-cols-12">
											<div className="lg:col-span-4">
												<div className="flex flex-wrap items-center gap-2">
													<ConfigToggleSwitch
														checked={rule.enabled}
														disabled={disabled}
														onChange={(checked) => updateProviderRule(code, { enabled: checked })}
														ariaLabel={t(`codeTitles.${codeKey}`)}
													/>
													<span className="text-sm font-medium text-gray-900">
														{t(`codeTitles.${codeKey}`)}
													</span>
													<code className="rounded bg-gray-100 px-1.5 py-0.5 font-mono text-[11px] text-gray-500">
														{code}
													</code>
												</div>
												<p className="mt-1 pl-11 text-xs text-gray-500">
													{t(`codes.${codeKey}`)}
												</p>
											</div>
											<div className="lg:col-span-2">
												<label className="mb-1 block text-[11px] font-medium text-gray-500">
													{t('scopeLabel')}
												</label>
												<select
													value={rule.scope}
													disabled={disabled || !rule.enabled}
													onChange={(e) =>
														updateProviderRule(code, {
															scope: e.target.value as ProviderCircuitScope,
														})
													}
													className="w-full rounded-md border border-gray-200 bg-white px-2.5 py-1 text-xs text-gray-900 disabled:bg-gray-100"
												>
													<option value="provider">{t('scopeProvider')}</option>
													<option value="provider_model">{t('scopeProviderModel')}</option>
												</select>
											</div>
											<div className="lg:col-span-2">
												<label className="mb-1 block text-[11px] font-medium text-gray-500">
													{t('thresholdLabel')}
												</label>
												<input
													type="number"
													min={1}
													max={MAX_CIRCUIT_THRESHOLD}
													value={rule.trigger_threshold}
													disabled={disabled || !rule.enabled}
													onChange={(e) =>
														updateProviderRule(code, {
															trigger_threshold: Number.parseInt(e.target.value || '1', 10),
														})
													}
													className="w-full rounded-md border border-gray-200 bg-white px-2.5 py-1 text-xs text-gray-900 disabled:bg-gray-100"
												/>
											</div>
											<div className="lg:col-span-4">
												<label className="mb-1 block text-[11px] font-medium text-gray-500">
													{t('backoffSecondsLabel')}
													{code === 'upstream.rate_limited' && rule.respect_retry_after !== false && (
														<span className="ml-1 font-normal text-gray-400">
															({t('backoffFallbackNote')})
														</span>
													)}
												</label>
												<input
													type="text"
													value={providerBackoffText[code] ?? ''}
													disabled={disabled || !rule.enabled}
													onChange={(e) =>
														setProviderBackoffText((prev) => ({ ...prev, [code]: e.target.value }))
													}
													className="w-full rounded-md border border-gray-200 bg-white px-2.5 py-1 font-mono text-xs text-gray-900 disabled:bg-gray-100"
												/>
												{preview && (
													<p className="mt-1 text-[11px] text-gray-400">
														{t('backoffPreviewPrefix')}
														{preview}
													</p>
												)}
												{code === 'upstream.rate_limited' && (
													<div className="mt-2 space-y-2 rounded-md border border-gray-200/80 bg-gray-50/80 p-2.5">
														<label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-gray-700">
															<input
																type="checkbox"
																checked={rule.respect_retry_after !== false}
																disabled={disabled || !rule.enabled}
																onChange={(e) =>
																	updateProviderRule(code, {
																		respect_retry_after: e.target.checked,
																	})
																}
																className="h-3.5 w-3.5 rounded border-gray-300 text-gray-900"
															/>
															{t('respectRetryAfterLabel')}
														</label>
														<div className="flex flex-wrap items-center gap-2 pl-5">
															<span className="text-xs text-gray-500">{t('retryAfterCapLabel')}</span>
															<input
																type="number"
																min={1}
																max={MAX_CIRCUIT_BACKOFF_SECONDS}
																value={capSeconds}
																disabled={disabled || !rule.enabled || rule.respect_retry_after === false}
																onChange={(e) =>
																	updateProviderRule(code, {
																		retry_after_cap_seconds: Number.parseInt(e.target.value || '900', 10),
																	})
																}
																className="w-20 rounded-md border border-gray-200 bg-white px-2 py-0.5 text-xs text-gray-900 disabled:bg-gray-100"
															/>
															{capPreview && (
																<span className="text-[11px] text-gray-400">{capPreview}</span>
															)}
														</div>
													</div>
												)}
											</div>
										</div>
									</div>
								);
							})}
						</div>
					</section>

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
