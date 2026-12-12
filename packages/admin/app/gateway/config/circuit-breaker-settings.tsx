'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ArrowPathIcon } from '@heroicons/react/24/outline';
import { ConfigCardShell } from '@/components/ConfigCardShell';
import { ClientAbortSettings } from './client-abort-settings';
import {
	CLIENT_ABORT_POLICY_KEY,
	MAX_DRAIN_SECONDS,
	parseClientAbortPolicy,
} from '@octafuse/core/lib/client-abort-policy';
import { ConfigToggleSwitch } from './config-toggle-switch';
import { useAdminPagePermissions } from '@/lib/admin-page-permissions';
import { readApiJson } from '@/lib/api-json';
import {
	CIRCUIT_BREAKER_POLICY_KEY,
	MAX_CIRCUIT_BACKOFF_SECONDS,
	MAX_CIRCUIT_THRESHOLD,
	MAX_CIRCUIT_WINDOW_SECONDS,
	MAX_FAILOVER_SWITCHES,
	cloneCircuitBreakerPolicy,
	createCircuitBreakerPreset,
	parseCircuitBreakerPolicy,
	type CircuitBreakerPolicy,
	type CircuitBreakerPresetName,
	type FailoverRule,
	type ProviderCircuitScope,
} from '@octafuse/core/lib/circuit-breaker-policy';
import {
	FAILOVER_CONFIGURABLE_ERROR_CODES,
	GatewayErrorCode,
	PROVIDER_CIRCUIT_ERROR_CODES,
	USER_MODEL_CIRCUIT_ERROR_CODES,
	isProviderCircuitErrorCode,
	isUserModelCircuitErrorCode,
	type FailoverConfigurableErrorCode,
	type ProviderCircuitErrorCode,
	type UserModelCircuitErrorCode,
} from '@octafuse/core/lib/gateway-error-codes';

type PolicyKey = typeof CIRCUIT_BREAKER_POLICY_KEY | typeof CLIENT_ABORT_POLICY_KEY;
type PolicyUpdate = { key: PolicyKey; value: string };

type Props = {
	rawValue: string | undefined;
	clientAbortRawValue: string | undefined;
	onSaved: (key: PolicyKey, value: string, message: string | undefined, complete: boolean) => void;
	onError: (message: string) => void;
	onClearStatus: () => void;
	onDirtyChange?: (dirty: boolean) => void;
};

type RuleGroupKey = 'upstream' | 'network' | 'client';
type RuleCategoryFilter = 'all' | RuleGroupKey;

const PRESET_NAMES = ['production', 'strict', 'development', 'passthrough'] as const;
const MAX_SWITCH_PRESETS = [0, 1, 2, 3] as const;

// 分组只决定展示顺序。熔断范围仍由错误码决定。
type DisplayRuleCode = FailoverConfigurableErrorCode | typeof GatewayErrorCode.clientCancelled;

const RULE_GROUPS: readonly {
	key: RuleGroupKey;
	accentClass: string;
	labelKey: 'filterClient' | 'filterNetwork' | 'filterUpstream';
	titleKey: 'groupUpstreamTitle' | 'groupNetworkTitle' | 'groupClientTitle';
	descKey: 'groupUpstreamDesc' | 'groupNetworkDesc' | 'groupClientDesc';
	codes: readonly DisplayRuleCode[];
}[] = [
	{
		key: 'client',
		accentClass: 'bg-indigo-500',
		labelKey: 'filterClient',
		titleKey: 'groupClientTitle',
		descKey: 'groupClientDesc',
		codes: [GatewayErrorCode.clientCancelled],
	},
	{
		key: 'network',
		accentClass: 'bg-sky-500',
		labelKey: 'filterNetwork',
		titleKey: 'groupNetworkTitle',
		descKey: 'groupNetworkDesc',
		codes: [GatewayErrorCode.upstreamNotFound, GatewayErrorCode.upstreamRequestFailed],
	},
	{
		key: 'upstream',
		accentClass: 'bg-amber-500',
		labelKey: 'filterUpstream',
		titleKey: 'groupUpstreamTitle',
		descKey: 'groupUpstreamDesc',
		codes: [
			...USER_MODEL_CIRCUIT_ERROR_CODES,
			GatewayErrorCode.upstreamAuthFailed,
			GatewayErrorCode.upstreamQuotaExhausted,
			GatewayErrorCode.upstreamRateLimited,
			GatewayErrorCode.upstreamOverloaded,
			GatewayErrorCode.upstreamServerError,
			GatewayErrorCode.upstreamTimeout,
		],
	},
];

const RULE_FILTERS = [
	{ key: 'all', labelKey: 'filterAll', count: RULE_GROUPS.reduce((sum, group) => sum + group.codes.length, 0) },
	...RULE_GROUPS.map(({ key, labelKey, codes }) => ({ key, labelKey, count: codes.length })),
] as const;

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

function codeTranslationKey(code: string): string {
	return code.replace(/\./g, '_');
}

function effectiveFailoverRule(policy: CircuitBreakerPolicy, code: FailoverConfigurableErrorCode): boolean {
	return policy.failover.enabled && policy.failover.rules[code].enabled;
}

function effectiveProviderRuleEnabled(policy: CircuitBreakerPolicy, code: ProviderCircuitErrorCode): boolean {
	return policy.provider.enabled && policy.provider.rules[code].enabled;
}

function effectiveUserRuleEnabled(policy: CircuitBreakerPolicy, code: UserModelCircuitErrorCode): boolean {
	return policy.user_model.enabled && policy.user_model.rules[code].enabled;
}

function matchesPreset(
	policy: CircuitBreakerPolicy | null,
	presetName: CircuitBreakerPresetName
): boolean {
	if (!policy) return false;
	const target = createCircuitBreakerPreset(presetName);
	for (const code of FAILOVER_CONFIGURABLE_ERROR_CODES) {
		if (effectiveFailoverRule(policy, code) !== effectiveFailoverRule(target, code)) return false;
		if (policy.failover.rules[code].max_switches !== target.failover.rules[code].max_switches) return false;
	}
	for (const code of PROVIDER_CIRCUIT_ERROR_CODES) {
		if (effectiveProviderRuleEnabled(policy, code) !== effectiveProviderRuleEnabled(target, code)) return false;
		const pRule = policy.provider.rules[code];
		const tRule = target.provider.rules[code];
		if (
			pRule.scope !== tRule.scope ||
			pRule.trigger_threshold !== tRule.trigger_threshold ||
			JSON.stringify(pRule.backoff_seconds) !== JSON.stringify(tRule.backoff_seconds) ||
			pRule.respect_retry_after !== tRule.respect_retry_after ||
			pRule.retry_after_cap_seconds !== tRule.retry_after_cap_seconds
		) {
			return false;
		}
	}
	for (const code of USER_MODEL_CIRCUIT_ERROR_CODES) {
		if (effectiveUserRuleEnabled(policy, code) !== effectiveUserRuleEnabled(target, code)) return false;
		const uRule = policy.user_model.rules[code];
		const tRule = target.user_model.rules[code];
		if (
			uRule.trigger_threshold !== tRule.trigger_threshold ||
			uRule.window_seconds !== tRule.window_seconds ||
			JSON.stringify(uRule.backoff_seconds) !== JSON.stringify(tRule.backoff_seconds) ||
			uRule.http_status !== tRule.http_status ||
			JSON.stringify(uRule.exclude_surfaces ?? []) !== JSON.stringify(tRule.exclude_surfaces ?? [])
		) {
			return false;
		}
	}
	return true;
}

export function CircuitBreakerSettings({
	rawValue,
	clientAbortRawValue,
	onSaved,
	onError,
	onClearStatus,
	onDirtyChange,
}: Props) {
	const t = useTranslations('config.circuitBreaker');
	const tUx = useTranslations('config.ux');
	const tCommon = useTranslations('common');
	const canWrite = useAdminPagePermissions().includes('config.write');

	const tAbort = useTranslations('config.clientAbort');
	const savedAbort = useMemo(() => parseClientAbortPolicy(clientAbortRawValue), [clientAbortRawValue]);
	const [beforeEvent, setBeforeEvent] = useState(savedAbort.before_first_event);
	const [seconds, setSeconds] = useState(String(savedAbort.drain_timeout_ms / 1000));
	const resetAbort = () => {
		setBeforeEvent(savedAbort.before_first_event);
		setSeconds(String(savedAbort.drain_timeout_ms / 1000));
	};
	useEffect(() => {
		setBeforeEvent(savedAbort.before_first_event);
		setSeconds(String(savedAbort.drain_timeout_ms / 1000));
	}, [savedAbort]);
	const drainMs = Number(seconds) * 1000;
	const abortValid = Number.isInteger(Number(seconds)) && Number(seconds) >= 1 && Number(seconds) <= MAX_DRAIN_SECONDS;
	const abortDirty = beforeEvent !== savedAbort.before_first_event || drainMs !== savedAbort.drain_timeout_ms;

	const savedPolicy = useMemo(() => parseCircuitBreakerPolicy(rawValue), [rawValue]);
	const [draft, setDraft] = useState<CircuitBreakerPolicy>(() => cloneCircuitBreakerPolicy(savedPolicy));
	const [categoryFilter, setCategoryFilter] = useState<RuleCategoryFilter>('all');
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
	const skipNextSyncEpochRef = useRef<number | null>(null);

	const syncFromPolicy = (policy: CircuitBreakerPolicy) => {
		setDraft(cloneCircuitBreakerPolicy(policy));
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
		if (skipNextSyncEpochRef.current !== null && savedPolicy.reset_epoch === skipNextSyncEpochRef.current) {
			skipNextSyncEpochRef.current = null;
			setDraft((prev) => ({ ...prev, reset_epoch: savedPolicy.reset_epoch }));
			return;
		}
		syncFromPolicy(savedPolicy);
	}, [savedPolicy]);

	const { assembledPolicy, validationError } = useMemo(() => {
		const candidate = cloneCircuitBreakerPolicy(draft);
		for (const code of FAILOVER_CONFIGURABLE_ERROR_CODES) {
			const maxSwitches = candidate.failover.rules[code].max_switches;
			if (!Number.isInteger(maxSwitches) || maxSwitches < 0 || maxSwitches > MAX_FAILOVER_SWITCHES) {
				return {
					assembledPolicy: null,
					validationError: t('invalidMaxSwitches', { max: MAX_FAILOVER_SWITCHES }),
				};
			}
		}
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
	}, [draft, userBackoffText, providerBackoffText, t]);

	const circuitDirty = useMemo(() => {
		if (!assembledPolicy) return true;
		return JSON.stringify(assembledPolicy) !== JSON.stringify(savedPolicy);
	}, [assembledPolicy, savedPolicy]);
	const dirty = circuitDirty || abortDirty;

	useEffect(() => {
		onDirtyChange?.(dirty);
	}, [dirty, onDirtyChange]);

	const persistPolicies = async (updates: PolicyUpdate[], successMessage?: string): Promise<boolean> => {
		if (!canWrite || saving || !updates.length) return false;
		onClearStatus();
		setSaving(true);
		try {
			// 配置接口每次写入一个键。及时同步成功项，失败时保留尚未保存的草稿。
			for (const [index, update] of updates.entries()) {
				const response = await fetch('/api/admin/config', {
					method: 'PUT',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify(update),
				});
				const data = await readApiJson(response);
				if (!data.success) {
					onError(data.message || tCommon('saveFailed'));
					return false;
				}
				onSaved(update.key, update.value, successMessage ?? data.message, index === updates.length - 1);
			}
			return true;
		} catch {
			onError(tCommon('requestFailed'));
			return false;
		} finally {
			setSaving(false);
		}
	};

	const handleSave = () => {
		if (!assembledPolicy || !abortValid) return;
		const updates: PolicyUpdate[] = [];
		if (circuitDirty) {
			updates.push({ key: CIRCUIT_BREAKER_POLICY_KEY, value: JSON.stringify(assembledPolicy) });
		}
		if (abortDirty) {
			updates.push({
				key: CLIENT_ABORT_POLICY_KEY,
				value: JSON.stringify({ before_first_event: beforeEvent, drain_timeout_ms: drainMs }),
			});
		}
		void persistPolicies(updates);
	};

	const handleApplyPreset = (preset: CircuitBreakerPresetName) => {
		const next = createCircuitBreakerPreset(preset);
		if (draft.reset_epoch !== undefined) {
			next.reset_epoch = draft.reset_epoch;
		}
		syncFromPolicy(next);
	};

	const handleResetRuntime = async () => {
		const nextEpoch = Date.now();
		const base = cloneCircuitBreakerPolicy(savedPolicy);
		base.reset_epoch = nextEpoch;
		skipNextSyncEpochRef.current = nextEpoch;
		const ok = await persistPolicies(
			[{ key: CIRCUIT_BREAKER_POLICY_KEY, value: JSON.stringify(base) }],
			t('resetRuntimeSuccess')
		);
		if (!ok) {
			skipNextSyncEpochRef.current = null;
		}
	};

	const updateFailoverRule = (code: FailoverConfigurableErrorCode, patch: Partial<FailoverRule>) => {
		setDraft((prev) => {
			const nextRules = { ...prev.failover.rules };
			if (!prev.failover.enabled && patch.enabled === true) {
				for (const c of FAILOVER_CONFIGURABLE_ERROR_CODES) {
					nextRules[c] = { ...nextRules[c], enabled: false };
				}
			}
			nextRules[code] = {
				...nextRules[code],
				...patch,
			};
			return {
				...prev,
				failover: {
					...prev.failover,
					enabled: prev.failover.enabled || patch.enabled === true,
					rules: nextRules,
				},
			};
		});
	};

	const updateUserRule = (
		code: UserModelCircuitErrorCode,
		patch: Partial<CircuitBreakerPolicy['user_model']['rules'][UserModelCircuitErrorCode]>
	) => {
		setDraft((prev) => {
			const nextRules = { ...prev.user_model.rules };
			if (!prev.user_model.enabled && patch.enabled === true) {
				for (const c of USER_MODEL_CIRCUIT_ERROR_CODES) {
					nextRules[c] = { ...nextRules[c], enabled: false };
				}
			}
			nextRules[code] = {
				...nextRules[code],
				...patch,
			};
			return {
				...prev,
				user_model: {
					...prev.user_model,
					enabled: prev.user_model.enabled || patch.enabled === true,
					rules: nextRules,
				},
			};
		});
	};

	const updateProviderRule = (
		code: ProviderCircuitErrorCode,
		patch: Partial<CircuitBreakerPolicy['provider']['rules'][ProviderCircuitErrorCode]>
	) => {
		setDraft((prev) => {
			const nextRules = { ...prev.provider.rules };
			if (!prev.provider.enabled && patch.enabled === true) {
				for (const c of PROVIDER_CIRCUIT_ERROR_CODES) {
					nextRules[c] = { ...nextRules[c], enabled: false };
				}
			}
			nextRules[code] = {
				...nextRules[code],
				...patch,
			};
			return {
				...prev,
				provider: {
					...prev.provider,
					enabled: prev.provider.enabled || patch.enabled === true,
					rules: nextRules,
				},
			};
		});
	};

	const activePreset = useMemo(() => {
		for (const name of PRESET_NAMES) {
			if (matchesPreset(assembledPolicy, name)) return name;
		}
		return null;
	}, [assembledPolicy]);

	const visibleGroups = useMemo(() => {
		if (categoryFilter === 'all') return RULE_GROUPS;
		return RULE_GROUPS.filter((g) => g.key === categoryFilter);
	}, [categoryFilter]);

	const renderRuleCard = (code: DisplayRuleCode) => {
		if (code === GatewayErrorCode.clientCancelled) {
			return (
				<ClientAbortSettings
					key={code}
					beforeEvent={beforeEvent}
					seconds={seconds}
					valid={abortValid}
					disabled={!canWrite || saving}
					onBeforeEventChange={setBeforeEvent}
					onSecondsChange={setSeconds}
				/>
			);
		}
		const codeKey = codeTranslationKey(code);
		const failoverRule = draft.failover.rules[code];
		const failoverChecked = effectiveFailoverRule(draft, code);
		const isProvider = isProviderCircuitErrorCode(code);
		const isUserModel = isUserModelCircuitErrorCode(code);
		const providerRule = isProvider ? draft.provider.rules[code] : null;
		const userRule = isUserModel ? draft.user_model.rules[code] : null;
		const providerCircuitChecked = isProvider ? effectiveProviderRuleEnabled(draft, code) : false;
		const userCircuitChecked = isUserModel ? effectiveUserRuleEnabled(draft, code) : false;
		const hasCircuitSwitch = Boolean(providerRule || userRule);
		const rowActive = failoverChecked || providerCircuitChecked || userCircuitChecked;
		const circuitChecked = providerCircuitChecked || userCircuitChecked;

		const renderBackoffInput = (
			value: string,
			onChange: (next: string) => void,
			widthClass: string
		) => (
			<div className="inline-flex h-8 items-center gap-1.5">
				<span className="text-gray-500">{t('backoffFlowLabel')}</span>
				<div
					className={`inline-flex h-8 items-stretch overflow-hidden rounded-md border border-gray-200 bg-white focus-within:border-gray-400 ${widthClass} ${
						!canWrite || saving ? 'bg-gray-100' : ''
					}`}
				>
					<input
						type="text"
						value={value}
						disabled={!canWrite || saving}
						onChange={(e) => onChange(e.target.value)}
						aria-label={`${t(`codeTitles.${codeKey}`)} - ${t('backoffFlowLabel')}`}
						className="min-h-0 h-full min-w-0 flex-1 bg-transparent px-2.5 py-0 font-mono text-xs leading-none text-gray-900 focus:outline-none disabled:cursor-not-allowed disabled:text-gray-500"
					/>
					<span className="inline-flex shrink-0 items-center border-l border-gray-200 bg-gray-50 px-2 text-xs text-gray-500">
						{t('secondsUnit')}
					</span>
				</div>
			</div>
		);

		return (
			<div
				key={code}
				className="grid grid-cols-1 gap-3 px-4 py-3.5 transition-colors hover:bg-gray-50/50 lg:min-h-[92px] lg:grid-cols-[288px_1fr] lg:items-center lg:gap-6"
			>
				{/* Left Column: Error Title, Code & Description */}
				<div className={rowActive ? 'min-w-0' : 'min-w-0 opacity-70'}>
					<div className="text-sm font-medium leading-snug text-gray-900">
						{t(`codeTitles.${codeKey}`)}
					</div>
					<code className="mt-1 inline-block rounded bg-gray-100 px-1.5 py-0.5 font-mono text-[11px] text-gray-500">
						{code}
					</code>
					<p className="mt-1 text-xs leading-relaxed text-gray-500">
						{t(`codes.${codeKey}`)}
					</p>
				</div>

				{/* Right Column: Two Aligned Strategy Rows */}
				<div className="min-w-0 space-y-2">
					{/* Row 1: Failover */}
					<div className="flex items-start gap-3">
						<div className="flex h-8 w-28 shrink-0 items-center gap-2 sm:w-32">
							<ConfigToggleSwitch
								checked={failoverChecked}
								disabled={!canWrite || saving}
								tone="emerald"
								onChange={(checked) => updateFailoverRule(code, { enabled: checked })}
								ariaLabel={`${t(`codeTitles.${codeKey}`)} - ${t('toggleFailoverLabel')}`}
							/>
							<span
								className={`whitespace-nowrap text-xs font-medium ${
									failoverChecked ? 'text-gray-900' : 'text-gray-400'
								}`}
							>
								{t('toggleFailoverLabel')}
							</span>
						</div>
						<div className="min-w-0 flex-1 text-xs">
							{failoverChecked ? (
								<>
									<div className="flex min-h-8 flex-wrap items-center gap-x-2.5 gap-y-1.5 text-xs text-gray-700">
										<span className="w-14 shrink-0 text-gray-500">{t('maxSwitchesLabel')}</span>
										<div className="inline-flex h-8 items-stretch rounded-md border border-gray-200 bg-white p-0.5">
											{(MAX_SWITCH_PRESETS.includes(
												failoverRule.max_switches as (typeof MAX_SWITCH_PRESETS)[number]
											)
												? MAX_SWITCH_PRESETS
												: [...MAX_SWITCH_PRESETS, failoverRule.max_switches]
											).map((n) => {
												const active = failoverRule.max_switches === n;
												return (
													<button
														key={n}
														type="button"
														disabled={!canWrite || saving}
														onClick={() => updateFailoverRule(code, { max_switches: n })}
														className={`inline-flex items-center rounded px-2 text-xs font-medium leading-none transition disabled:cursor-not-allowed disabled:opacity-50 ${
															active
																? n === 0
																	? 'bg-emerald-600 text-white'
																	: 'bg-slate-800 text-white'
																: 'text-gray-600 hover:bg-gray-100 hover:text-gray-900'
														}`}
													>
														{n === 0 ? t('maxSwitchesUnlimited') : t('maxSwitchesCount', { count: n })}
													</button>
												);
											})}
										</div>
									</div>
									{isUserModel && (
										<p className="mt-1.5 rounded-md bg-amber-50/80 px-2.5 py-1 text-xs text-amber-800">
											{t('clientFailoverWarning')}
										</p>
									)}
								</>
							) : (
								<div className="flex h-8 items-center text-gray-400">
									{t('failoverRowOffDesc')}
								</div>
							)}
						</div>
					</div>

					{/* Row 2: Circuit Breaker */}
					<div className="flex items-start gap-3">
						<div className="flex h-8 w-28 shrink-0 items-center gap-2 sm:w-32">
							{isProvider && providerRule ? (
								<>
									<ConfigToggleSwitch
										checked={providerCircuitChecked}
										disabled={!canWrite || saving}
										tone="amber"
										onChange={(checked) => updateProviderRule(code, { enabled: checked })}
										ariaLabel={`${t(`codeTitles.${codeKey}`)} - ${t('circuitRowLabel')}`}
									/>
									<span
										className={`whitespace-nowrap text-xs font-medium ${
											circuitChecked ? 'text-gray-900' : 'text-gray-400'
										}`}
									>
										{t('circuitRowLabel')}
									</span>
								</>
							) : isUserModel && userRule ? (
								<>
									<ConfigToggleSwitch
										checked={userCircuitChecked}
										disabled={!canWrite || saving}
										tone="indigo"
										onChange={(checked) => updateUserRule(code, { enabled: checked })}
										ariaLabel={`${t(`codeTitles.${codeKey}`)} - ${t('circuitRowLabel')}`}
									/>
									<span
										className={`whitespace-nowrap text-xs font-medium ${
											circuitChecked ? 'text-gray-900' : 'text-gray-400'
										}`}
									>
										{t('circuitRowLabel')}
									</span>
								</>
							) : (
								<>
									<span
										className="inline-flex h-5 w-9 items-center justify-center text-xs text-gray-300"
										aria-hidden="true"
									>
										—
									</span>
									<span className="whitespace-nowrap text-xs font-medium text-gray-400">
										{t('circuitRowLabel')}
									</span>
								</>
							)}
						</div>

						<div className="min-w-0 flex-1">
							{isProvider && providerRule && providerCircuitChecked ? (
								<div className="flex min-h-8 flex-wrap items-center gap-x-4 gap-y-2 text-xs text-gray-700">
									<label className="inline-flex h-8 items-center gap-2.5">
										<span className="w-14 shrink-0 text-gray-500">{t('scopeLabel')}</span>
										<select
											value={providerRule.scope}
											disabled={!canWrite || saving}
											onChange={(e) =>
												updateProviderRule(code, {
													scope: e.target.value as ProviderCircuitScope,
												})
											}
											className={`min-h-0 h-8 w-[124px] rounded-md border pl-2.5 text-xs font-medium leading-none focus:outline-none disabled:opacity-60 ${
												providerRule.scope === 'provider'
													? 'border-amber-200 bg-amber-50/90 text-amber-800'
													: 'border-sky-200 bg-sky-50/90 text-sky-800'
											}`}
										>
											<option value="provider_model">{t('scopeProviderModel')}</option>
											<option value="provider">{t('scopeProvider')}</option>
										</select>
									</label>

									<div className="inline-flex h-8 items-center gap-1.5">
										<span className="text-gray-500">{t('thresholdFlowPrefix')}</span>
										<input
											type="number"
											min={1}
											max={MAX_CIRCUIT_THRESHOLD}
											value={providerRule.trigger_threshold}
											disabled={!canWrite || saving}
											onChange={(e) =>
												updateProviderRule(code, {
													trigger_threshold: Number.parseInt(e.target.value || '1', 10),
												})
											}
											aria-label={`${t(`codeTitles.${codeKey}`)} - ${t('thresholdFlowPrefix')}`}
											className="min-h-0 h-8 w-14 rounded-md border border-gray-200 bg-white px-2 py-0 text-center font-mono text-xs font-medium leading-none text-gray-900 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none disabled:bg-gray-100"
										/>
										<span className="text-gray-500">{t('thresholdFlowSuffix')}</span>
									</div>

									{renderBackoffInput(
										providerBackoffText[code] ?? '',
										(next) =>
											setProviderBackoffText((prev) => ({
												...prev,
												[code]: next,
											})),
										'w-44'
									)}

									{code === 'upstream.rate_limited' && (
										<label className="inline-flex h-8 cursor-pointer items-center gap-1.5 font-medium text-gray-700">
											<input
												type="checkbox"
												checked={providerRule.respect_retry_after !== false}
												disabled={!canWrite || saving}
												onChange={(e) =>
													updateProviderRule(code, {
														respect_retry_after: e.target.checked,
													})
												}
												className="h-3.5 w-3.5 rounded border-gray-300 accent-amber-600"
											/>
											{t('respectRetryAfterLabel')}
										</label>
									)}
								</div>
							) : isUserModel && userRule && userCircuitChecked ? (
								<div className="flex min-h-8 flex-wrap items-center gap-x-4 gap-y-2 text-xs text-gray-700">
									<div className="inline-flex h-8 items-center gap-2.5">
										<span className="w-14 shrink-0 text-gray-500">{t('scopeLabel')}</span>
										<span className="inline-flex h-8 w-[124px] items-center justify-center rounded-md border border-indigo-200 bg-indigo-50/90 px-2 text-xs font-medium leading-none text-indigo-800">
											{t('scopeUserModel')}
										</span>
									</div>

									<div className="inline-flex h-8 flex-wrap items-center gap-1.5">
										<span className="text-gray-500">{t('userTriggerWindowPrefix')}</span>
										<input
											type="number"
											min={1}
											max={MAX_CIRCUIT_WINDOW_SECONDS}
											value={userRule.window_seconds}
											disabled={!canWrite || saving}
											onChange={(e) =>
												updateUserRule(code, {
													window_seconds: Number.parseInt(e.target.value || '60', 10),
												})
											}
											aria-label={`${t(`codeTitles.${codeKey}`)} - window`}
											className="min-h-0 h-8 w-16 rounded-md border border-gray-200 bg-white px-2 py-0 text-center font-mono text-xs font-medium leading-none text-gray-900 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none disabled:bg-gray-100"
										/>
										<span className="text-gray-500">{t('userTriggerWindowMiddle')}</span>
										<input
											type="number"
											min={1}
											max={MAX_CIRCUIT_THRESHOLD}
											value={userRule.trigger_threshold}
											disabled={!canWrite || saving}
											onChange={(e) =>
												updateUserRule(code, {
													trigger_threshold: Number.parseInt(e.target.value || '1', 10),
												})
											}
											aria-label={`${t(`codeTitles.${codeKey}`)} - threshold`}
											className="min-h-0 h-8 w-14 rounded-md border border-gray-200 bg-white px-2 py-0 text-center font-mono text-xs font-medium leading-none text-gray-900 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none disabled:bg-gray-100"
										/>
										<span className="text-gray-500">{t('userTriggerWindowSuffix')}</span>
									</div>

									{renderBackoffInput(
										userBackoffText[code] ?? '',
										(next) =>
											setUserBackoffText((prev) => ({
												...prev,
												[code]: next,
											})),
										'w-56'
									)}
								</div>
							) : hasCircuitSwitch ? (
								<div className="flex h-8 items-center text-xs text-gray-400">
									{t('circuitRowOffDesc')}
								</div>
							) : (
								<div className="flex h-8 items-center text-xs text-gray-400">
									{t('circuitRowUnsupportedDesc')}
								</div>
							)}
						</div>
					</div>
				</div>
			</div>
		);
	};

	return (
		<div className="min-w-0 xl:col-span-2">
			<ConfigCardShell
				id="config-circuit-breaker"
				title={t('title')}
				description={t('description')}
				hint={<p>{t('hint')}</p>}
				headerActions={
					<>
						<span className={`text-xs ${dirty ? 'text-amber-700' : 'text-gray-400'}`} role="status">
							{dirty ? tUx('unsaved') : tUx('saved')}
						</span>
						{canWrite && dirty && (
							<button
								type="button"
								disabled={saving}
								onClick={() => {
									syncFromPolicy(savedPolicy);
									resetAbort();
								}}
								className="h-8 rounded-lg border border-gray-200 bg-white px-3 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
							>
								{tUx('discard')}
							</button>
						)}
						{canWrite && (
							<button
								type="button"
								disabled={saving}
								title={t('resetRuntimeHint')}
								onClick={() => void handleResetRuntime()}
								className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
							>
								<ArrowPathIcon className="h-3.5 w-3.5" aria-hidden />
								{t('resetRuntime')}
							</button>
						)}
						<button
							type="button"
							disabled={!canWrite || saving || !dirty || !assembledPolicy || !abortValid}
							onClick={handleSave}
							className="h-8 rounded-lg bg-gray-900 px-3.5 text-xs font-medium text-white hover:bg-gray-800 disabled:cursor-not-allowed disabled:opacity-40"
						>
							{saving ? tCommon('saving') : tCommon('save')}
						</button>
					</>
				}
			>
				<div className="space-y-6">
					{(validationError || !abortValid) && (
						<p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700" role="alert">
							{validationError || tAbort('range', { max: MAX_DRAIN_SECONDS })}
						</p>
					)}

					{/* Zone 1: Compact Quick-Preset Bar */}
					<div className="flex flex-col gap-2 rounded-lg bg-gray-50/90 px-3.5 py-2.5 ring-1 ring-inset ring-gray-200/70 lg:flex-row lg:items-center lg:justify-between">
						<div className="flex flex-wrap items-center gap-2">
							<span className="text-xs font-medium text-gray-500">
								{t('presetsLabel')}
							</span>
							<div className="flex flex-wrap items-center gap-1.5">
								{PRESET_NAMES.map((preset) => {
									const selected = activePreset === preset;
									return (
										<button
											key={preset}
											type="button"
											title={t(`presetsDesc.${preset}`)}
											disabled={!canWrite || saving}
											onClick={() => handleApplyPreset(preset)}
											className={`rounded-md px-2.5 py-1 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-50 ${
												selected
													? 'bg-gray-900 text-white'
													: 'border border-gray-200 bg-white text-gray-700 hover:bg-gray-100'
											}`}
										>
											{t(`presets.${preset}`)}
										</button>
									);
								})}
								{activePreset === null && (
									<span className="rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800 ring-1 ring-inset ring-amber-200/70">
										{t('customPreset')}
									</span>
								)}
							</div>
						</div>
						<p className="text-xs text-gray-500">
							{activePreset !== null ? t(`presetsDesc.${activePreset}`) : t('customPresetDesc')}
						</p>
					</div>

					{/* Zone 2: Hero Section — Rules First */}
					<section className="space-y-3.5">
						<div className="flex flex-wrap items-end justify-between gap-3">
							<div>
								<h3 className="text-sm font-semibold text-gray-900">{t('rulesSectionTitle')}</h3>
								<p className="mt-0.5 text-xs text-gray-500">{t('rulesSectionDesc')}</p>
							</div>

							<div className="inline-flex flex-wrap gap-1 rounded-lg border border-gray-200 bg-gray-50 p-1">
								{RULE_FILTERS.map(({ key, labelKey, count }) => {
									const active = categoryFilter === key;
									return (
										<button
											key={key}
											type="button"
											onClick={() => setCategoryFilter(key)}
											className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${
												active
													? 'bg-gray-900 text-white'
													: 'text-gray-600 hover:bg-white hover:text-gray-900'
											}`}
										>
											{t(labelKey, { count })}
										</button>
									);
								})}
							</div>
						</div>

						{/* Grouped Exception Rules Table */}
						<div className="space-y-5">
							{visibleGroups.map((group) => (
								<section
									key={group.key}
									className="overflow-hidden rounded-xl border border-gray-200 bg-white"
								>
									<div className="flex flex-wrap items-baseline gap-2 border-b border-gray-200 bg-gray-50/85 px-4 py-2.5">
										<span
											className={`h-3.5 w-1 self-center rounded-full ${group.accentClass}`}
											aria-hidden="true"
										/>
										<h4 className="text-sm font-semibold text-gray-900">
											{t(group.titleKey)}
										</h4>
										<span className="text-xs text-gray-500">
											{t(group.descKey)}
										</span>
									</div>
									<div className="divide-y divide-gray-200/75">
										{group.codes.map(renderRuleCard)}
									</div>
								</section>
							))}
						</div>
					</section>

				</div>
			</ConfigCardShell>
		</div>
	);
}
