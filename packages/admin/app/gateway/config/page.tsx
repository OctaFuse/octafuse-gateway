'use client';

import { useAdminPagePermissions } from '@/lib/admin-page-permissions';

import { AdminPageTitle } from '@/components/admin-page-title';

/**
 * `system_config`：`BUSINESS_TIMEZONE`、`BILLING_CURRENCY`、`USD_TO_CNY_RATE`、
 * `USER_CHARGED_COST_FACTOR_MODE`、`ROUTE_STRATEGY`、`UPSTREAM_TIMEOUT_POLICY`、`CLIENT_ABORT_POLICY`、`CIRCUIT_BREAKER_POLICY`、`ALERT_WEBHOOK_POLICY`
 * 与错误 Webhook 均为专用卡片；敏感字段支持 Show/Hide。
 * 产品工具配置见 `/gateway/tools`。
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import {
	EyeIcon,
	EyeSlashIcon,
	AdjustmentsHorizontalIcon,
	ArrowsRightLeftIcon,
	BellAlertIcon,
	ShieldExclamationIcon,
	PauseCircleIcon,
} from '@heroicons/react/24/outline';
import { ConfigCardShell } from '@/components/ConfigCardShell';
import { InfoHintPopover } from '@/components/InfoHintPopover';
import { readApiJson } from '@/lib/api-json';
import type { SystemConfigRow } from '@/lib/types';
import { BILLING_CURRENCY_KEY, getBillingCurrencyOptions } from '@/lib/billing-currency-options';
import {
	DEFAULT_USD_TO_CNY_RATE,
	USD_TO_CNY_RATE_KEY,
	tryParseUsdToCnyRate,
} from '@octafuse/core/lib/billing-currency';
import {
	BUSINESS_TIMEZONE_KEY,
	BUSINESS_TIMEZONE_VALUES,
	getBusinessTimezoneOptions,
} from '@/lib/business-timezone-options';
import {
	DEFAULT_ROUTE_STRATEGY,
	ROUTE_STRATEGY_NAMES,
	isRouteStrategyName,
} from '@octafuse/core/db/model-route-policy';
import { ROUTE_STRATEGY_KEY } from '@octafuse/core/lib/route-strategy-system-config';
import {
	DEFAULT_USER_CHARGED_COST_FACTOR_MODE,
	USER_CHARGED_COST_FACTOR_MODE_KEY,
	USER_CHARGED_COST_FACTOR_MODES,
	isUserChargedCostFactorMode,
	type UserChargedCostFactorMode,
} from '@octafuse/core/lib/user-charged-cost-factor-mode';
import {
	AUTO_VISION_MODE_KEY,
	DEFAULT_AUTO_VISION_MODE,
	AUTO_VISION_MODES,
	isAutoVisionMode,
	type AutoVisionMode,
} from '@octafuse/core/lib/auto-vision-mode';
import {
	ALERT_WEBHOOK_FEISHU_URL_KEY,
	ALERT_WEBHOOK_WECOM_URL_KEY,
} from '@octafuse/core/lib/alert-webhook-system-config';
import { CIRCUIT_BREAKER_POLICY_KEY } from '@octafuse/core/lib/circuit-breaker-policy';
import { ALERT_WEBHOOK_POLICY_KEY } from '@octafuse/core/lib/alert-webhook-policy';
import { CLIENT_ABORT_POLICY_KEY } from '@octafuse/core/lib/client-abort-policy';
import { UPSTREAM_TIMEOUT_POLICY_KEY } from '@octafuse/core/lib/upstream-timeout-policy';
import { useTranslations } from 'next-intl';
import { useBusinessTimezoneContext } from '@/components/BusinessTimezoneProvider';
import { GlobalRouteStrategySection } from './global-route-strategy-section';
import { MaintenanceSettings } from './maintenance-settings';
import { CircuitBreakerSettings } from './circuit-breaker-settings';
import { AlertPolicySettings } from './alert-policy-settings';
import { UpstreamTimeoutSettings } from './upstream-timeout-settings';

const OTHER_TZ = '__other__';

function syncBillingCurrencyUi(rows: SystemConfigRow[], setSelect: (v: string) => void) {
	const row = rows.find((r) => r.key === BILLING_CURRENCY_KEY);
	const v = row?.value?.trim().toUpperCase() || 'USD';
	/** 历史非法或非白名单值在 UI 上归一为 USD，保存时需用户显式选 CNY 再写入。 */
	setSelect(v === 'CNY' ? 'CNY' : 'USD');
}

function readUsdToCnyRateInput(rows: SystemConfigRow[]): string {
	const row = rows.find((row) => row.key === USD_TO_CNY_RATE_KEY);
	return String(tryParseUsdToCnyRate(row?.value) ?? DEFAULT_USD_TO_CNY_RATE);
}

function syncRouteStrategyUi(rows: SystemConfigRow[], setSelect: (v: string) => void) {
	const row = rows.find((r) => r.key === ROUTE_STRATEGY_KEY);
	const v = (row?.value ?? '').trim().toLowerCase();
	setSelect(isRouteStrategyName(v) ? v : DEFAULT_ROUTE_STRATEGY);
}

function syncUserChargedCostFactorModeUi(
	rows: SystemConfigRow[],
	setSelect: (v: UserChargedCostFactorMode) => void
) {
	const row = rows.find((r) => r.key === USER_CHARGED_COST_FACTOR_MODE_KEY);
	const v = (row?.value ?? '').trim().toLowerCase();
	setSelect(isUserChargedCostFactorMode(v) ? v : DEFAULT_USER_CHARGED_COST_FACTOR_MODE);
}

function syncAutoVisionModeUi(rows: SystemConfigRow[], setSelect: (v: AutoVisionMode) => void) {
	const row = rows.find((r) => r.key === AUTO_VISION_MODE_KEY);
	const v = (row?.value ?? '').trim().toLowerCase();
	setSelect(isAutoVisionMode(v) ? v : DEFAULT_AUTO_VISION_MODE);
}

function syncBusinessTimezoneUi(
	rows: SystemConfigRow[],
	setSelect: (v: string) => void,
	setOther: (v: string) => void
) {
	const row = rows.find((r) => r.key === BUSINESS_TIMEZONE_KEY);
	const v = row?.value?.trim() || 'UTC';
	if ((BUSINESS_TIMEZONE_VALUES as readonly string[]).includes(v)) {
		setSelect(v);
		setOther('');
	} else {
		setSelect(OTHER_TZ);
		setOther(v);
	}
}

function isValidIanaTimeZone(tz: string): boolean {
	try {
		new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(new Date());
		return true;
	} catch {
		return false;
	}
}

/** Webhook URL：默认隐藏，可显式展开为可换行的文本框。 */
function WebhookUrlField({
	showLabel,
	hideLabel,
	id,
	label,
	optionalHint,
	statusBadge,
	value,
	onChange,
	placeholder,
	visible,
	disabled,
	onToggleVisible,
}: {
	showLabel: string;
	hideLabel: string;
	id: string;
	label: string;
	optionalHint: string;
	statusBadge?: { configured: boolean; text: string };
	value: string;
	onChange: (next: string) => void;
	placeholder: string;
	visible: boolean;
	disabled: boolean;
	onToggleVisible: () => void;
}) {
	return (
		<div>
			<div className="mb-1 flex items-center justify-between gap-2">
				<div className="flex flex-wrap items-center gap-2">
					<label htmlFor={id} className="block text-xs font-medium text-gray-600">
						{label} <span className="ml-1 text-xs font-normal text-gray-400">{optionalHint}</span>
					</label>
					{statusBadge && (
						<span
							className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
								statusBadge.configured
									? 'bg-emerald-50 text-emerald-700'
									: 'bg-gray-100 text-gray-500'
							}`}
						>
							{statusBadge.text}
						</span>
					)}
				</div>
				<button
					type="button"
					onClick={onToggleVisible}
					className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-gray-200 bg-white px-2 py-1 text-xs font-medium text-gray-700  hover:bg-gray-50"
					aria-pressed={visible}
				>
					{visible ? (
						<>
							<EyeSlashIcon className="h-4 w-4" aria-hidden />
							{hideLabel}
						</>
					) : (
						<>
							<EyeIcon className="h-4 w-4" aria-hidden />
							{showLabel}
						</>
					)}
				</button>
			</div>
			{visible ? (
				<textarea
					id={id}
					disabled={disabled}
					value={value}
					onChange={(e) => onChange(e.target.value)}
					placeholder={placeholder}
					spellCheck={false}
					autoComplete="off"
					rows={2}
					className="w-full resize-y rounded-lg border border-gray-200 px-3 py-2 text-sm font-mono leading-relaxed text-gray-900  break-all"
				/>
			) : (
				<input
					id={id}
					type="password"
					disabled={disabled}
					value={value}
					onChange={(e) => onChange(e.target.value)}
					placeholder={placeholder}
					autoComplete="off"
					className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm font-mono "
				/>
			)}
		</div>
	);
}

function ConfigSaveActions({
	dirty,
	saving,
	valid = true,
	section,
	saveLabel,
	onSave,
	onDiscard,
}: {
	dirty: boolean;
	saving: boolean;
	valid?: boolean;
	section: string;
	saveLabel: string;
	onSave: () => void;
	onDiscard: () => void;
}) {
	const t = useTranslations('config.ux');
	const tCommon = useTranslations('common');
	const canWrite = useAdminPagePermissions().includes('config.write');
	return (
		<div className="flex flex-wrap items-center justify-between gap-3">
			<span className={`text-xs ${dirty ? 'text-amber-700' : 'text-gray-400'}`} role="status">
				{dirty ? t('unsaved') : t('saved')}
			</span>
			<div className="flex items-center gap-2">
				{canWrite && dirty && (
					<button
						type="button"
						disabled={saving}
						onClick={onDiscard}
						aria-label={t('discardSection', { section })}
						className="rounded-lg border border-gray-200 px-3 py-2 text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50"
					>
						{t('discard')}
					</button>
				)}
				<button
					type="button"
					disabled={!canWrite || saving || !dirty || !valid}
					onClick={onSave}
					aria-label={saveLabel}
					className="rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white hover:bg-gray-800 disabled:cursor-not-allowed disabled:opacity-40"
				>
					{saving ? tCommon('saving') : tCommon('save')}
				</button>
			</div>
		</div>
	);
}

export default function GatewayConfigPage() {
	const t = useTranslations('config');
	const remaining = useTranslations('remainingUi');
	const maintenance = useTranslations('maintenance');
	const permissions = useAdminPagePermissions();
	// 维护模式属于「配置」页的一个页签，与系统配置共用 config.read / config.write 权限。
	const canReadConfig = permissions.includes('config.read');
	const canWriteConfig = permissions.includes('config.write');
	const canReadMaintenance = canReadConfig;
	const [category, setCategory] = useState<'general' | 'routing' | 'circuit-breaker' | 'notifications' | 'maintenance'>(
		canReadConfig ? 'general' : 'maintenance'
	);
	useEffect(() => {
		const reveal = () => {
			const hash = window.location.hash;
			setCategory(
				!canReadConfig || (canReadMaintenance && hash.includes('maintenance'))
					? 'maintenance'
					: hash.includes('webhooks') || hash.includes('notifications') || hash.includes('alert-policy')
					? 'notifications'
					: hash.includes('circuit-breaker') || hash.includes('exception-policy') || hash.includes('client-abort')
					? 'circuit-breaker'
					: hash.includes('routing') || hash.includes('timeout')
					? 'routing'
					: 'general'
			);
		};
		reveal();
		window.addEventListener('hashchange', reveal);
		return () => window.removeEventListener('hashchange', reveal);
	}, [canReadConfig, canReadMaintenance]);
	const tCommon = useTranslations('common');
	const tOptions = useTranslations('options');
	const { refresh: refreshBusinessTimezone } = useBusinessTimezoneContext();
	const businessTimezoneOptions = getBusinessTimezoneOptions((k) => tOptions(k));
	const billingCurrencyOptions = getBillingCurrencyOptions((k) => tOptions(k));
	const [config, setConfig] = useState<SystemConfigRow[]>([]);
	const [loadError, setLoadError] = useState('');
	const [isLoading, setIsLoading] = useState(true);
	const [saveError, setSaveError] = useState('');
	const [saveSuccess, setSaveSuccess] = useState('');
	const [bizSelectValue, setBizSelectValue] = useState('UTC');
	const [bizOtherValue, setBizOtherValue] = useState('');
	const [bizSaving, setBizSaving] = useState(false);
	const [billSelectValue, setBillSelectValue] = useState('USD');
	const [billSaving, setBillSaving] = useState(false);
	const [rateDraft, setRateDraft] = useState(String(DEFAULT_USD_TO_CNY_RATE));
	const [rateSaving, setRateSaving] = useState(false);
	const [rateSaveError, setRateSaveError] = useState('');
	const [userChargedModeValue, setUserChargedModeValue] = useState<UserChargedCostFactorMode>(
		DEFAULT_USER_CHARGED_COST_FACTOR_MODE
	);
	const [userChargedModeSaving, setUserChargedModeSaving] = useState(false);
	const [autoVisionModeValue, setAutoVisionModeValue] = useState<AutoVisionMode>(DEFAULT_AUTO_VISION_MODE);
	const [autoVisionModeSaving, setAutoVisionModeSaving] = useState(false);
	const [routeStrategyValue, setRouteStrategyValue] = useState<string>(DEFAULT_ROUTE_STRATEGY);
	const [routeStrategySaving, setRouteStrategySaving] = useState(false);
	const saveSuccessTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const [wecomWebhookDraft, setWecomWebhookDraft] = useState('');
	const [feishuWebhookDraft, setFeishuWebhookDraft] = useState('');
	const [alertWebhooksSaving, setAlertWebhooksSaving] = useState(false);
	const [webhookWecomVisible, setWebhookWecomVisible] = useState(false);
	const [webhookFeishuVisible, setWebhookFeishuVisible] = useState(false);
	const [routeStrategyDirty, setRouteStrategyDirty] = useState(false);
	const [timeoutPolicyDirty, setTimeoutPolicyDirty] = useState(false);
	const [circuitBreakerDirty, setCircuitBreakerDirty] = useState(false);
	const [alertPolicyDirty, setAlertPolicyDirty] = useState(false);

	const savedTimezone = config.find((row) => row.key === BUSINESS_TIMEZONE_KEY)?.value?.trim() || 'UTC';
	const savedCurrencyRaw = config
		.find((row) => row.key === BILLING_CURRENCY_KEY)
		?.value?.trim()
		.toUpperCase();
	const savedCurrency = savedCurrencyRaw === 'CNY' ? 'CNY' : 'USD';
	const savedModeRaw =
		config
			.find((row) => row.key === USER_CHARGED_COST_FACTOR_MODE_KEY)
			?.value?.trim()
			.toLowerCase() ?? '';
	const savedMode = isUserChargedCostFactorMode(savedModeRaw)
		? savedModeRaw
		: DEFAULT_USER_CHARGED_COST_FACTOR_MODE;
	const savedWecom = config.find((row) => row.key === ALERT_WEBHOOK_WECOM_URL_KEY)?.value ?? '';
	const savedFeishu = config.find((row) => row.key === ALERT_WEBHOOK_FEISHU_URL_KEY)?.value ?? '';
	const savedAutoVisionRaw =
		config
			.find((row) => row.key === AUTO_VISION_MODE_KEY)
			?.value?.trim()
			.toLowerCase() ?? '';
	const savedAutoVisionMode = isAutoVisionMode(savedAutoVisionRaw)
		? savedAutoVisionRaw
		: DEFAULT_AUTO_VISION_MODE;
	const timezoneDirty =
		(bizSelectValue === OTHER_TZ ? bizOtherValue.trim() : bizSelectValue) !== savedTimezone;
	const currencyDirty = billSelectValue !== savedCurrency;
	const savedRate = readUsdToCnyRateInput(config);
	const parsedRate = tryParseUsdToCnyRate(rateDraft);
	const rateDirty = parsedRate !== null ? parsedRate !== Number(savedRate) : rateDraft !== savedRate;
	const rateError = rateDirty && parsedRate === null ? t('exchangeRate.invalid') : rateSaveError;
	const modeDirty = userChargedModeValue !== savedMode;
	const autoVisionModeDirty = autoVisionModeValue !== savedAutoVisionMode;
	const webhooksDirty =
		wecomWebhookDraft.trim() !== savedWecom.trim() || feishuWebhookDraft.trim() !== savedFeishu.trim();
	const generalDirty = timezoneDirty || currencyDirty || rateDirty || modeDirty;
	const routingDirty = routeStrategyDirty || timeoutPolicyDirty;
	const notificationsDirty = webhooksDirty || alertPolicyDirty;
	const hasUnsavedChanges =
		!isLoading &&
		!loadError &&
		(generalDirty || routingDirty || circuitBreakerDirty || notificationsDirty || autoVisionModeDirty);

	const upsertConfigRow = useCallback((key: string, value: string, description: string | null) => {
		setConfig((prev) => {
			const idx = prev.findIndex((r) => r.key === key);
			if (idx >= 0) {
				const copy = [...prev];
				copy[idx] = { ...copy[idx], value };
				return copy;
			}
			return [...prev, { key, value, description }];
		});
	}, []);


	useEffect(() => {
		if (!hasUnsavedChanges) return;
		const handleBeforeUnload = (event: BeforeUnloadEvent) => {
			event.preventDefault();
			event.returnValue = '';
		};
		window.addEventListener('beforeunload', handleBeforeUnload);
		return () => window.removeEventListener('beforeunload', handleBeforeUnload);
	}, [hasUnsavedChanges]);

	const fetchConfig = useCallback(async () => {
		if (!canReadConfig) {
			setIsLoading(false);
			return;
		}
		try {
			setIsLoading(true);
			setLoadError('');
			const response = await fetch('/api/admin/config');
			const data = await readApiJson<SystemConfigRow[]>(response);
			if (data.success && Array.isArray(data.data)) {
				setConfig(data.data);
				syncBusinessTimezoneUi(data.data, setBizSelectValue, setBizOtherValue);
				syncBillingCurrencyUi(data.data, setBillSelectValue);
				setRateDraft(readUsdToCnyRateInput(data.data));
				setRateSaveError('');
				syncUserChargedCostFactorModeUi(data.data, setUserChargedModeValue);
				syncAutoVisionModeUi(data.data, setAutoVisionModeValue);
				syncRouteStrategyUi(data.data, setRouteStrategyValue);
				const wecomRow = data.data.find((r) => r.key === ALERT_WEBHOOK_WECOM_URL_KEY);
				const feishuRow = data.data.find((r) => r.key === ALERT_WEBHOOK_FEISHU_URL_KEY);
				setWecomWebhookDraft(wecomRow?.value ?? '');
				setFeishuWebhookDraft(feishuRow?.value ?? '');
			} else {
				setLoadError(data.message || tCommon('requestFailed'));
			}
		} catch (error) {
			console.error('Fetch config error:', error);
			setLoadError(tCommon('requestFailed'));
		} finally {
			setIsLoading(false);
		}
	}, [canReadConfig, tCommon]);

	useEffect(() => {
		fetchConfig();
	}, [fetchConfig]);

	useEffect(() => {
		return () => {
			if (saveSuccessTimerRef.current != null) {
				clearTimeout(saveSuccessTimerRef.current);
			}
		};
	}, []);

	const clearSaveSuccess = useCallback(() => {
		if (saveSuccessTimerRef.current != null) {
			clearTimeout(saveSuccessTimerRef.current);
			saveSuccessTimerRef.current = null;
		}
		setSaveSuccess('');
	}, []);

	const flashSaveSuccess = useCallback(
		(message?: string) => {
			if (saveSuccessTimerRef.current != null) {
				clearTimeout(saveSuccessTimerRef.current);
				saveSuccessTimerRef.current = null;
			}
			setSaveError('');
			setSaveSuccess(message ?? tCommon('configUpdated'));
			saveSuccessTimerRef.current = setTimeout(() => {
				setSaveSuccess('');
				saveSuccessTimerRef.current = null;
			}, 2500);
		},
		[tCommon]
	);

	const handleSaveBillingCurrency = async () => {
		const raw = billSelectValue;
		if (raw !== 'USD' && raw !== 'CNY') {
			clearSaveSuccess();
			setSaveError(tCommon('billingCurrencyMustBeUsdOrCny'));
			return;
		}
		setSaveError('');
		clearSaveSuccess();
		setBillSaving(true);
		try {
			const response = await fetch('/api/admin/config', {
				method: 'PUT',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ key: BILLING_CURRENCY_KEY, value: raw }),
			});
			const data = await readApiJson(response);
			if (data.success) {
				flashSaveSuccess(data.message);
				setConfig((prev) => {
					const idx = prev.findIndex((r) => r.key === BILLING_CURRENCY_KEY);
					const desc =
						prev[idx]?.description ??
						'ISO 4217 code for pricing_profile and api_keys budget amounts (per-million-token unit).';
					const nextRow: SystemConfigRow = { key: BILLING_CURRENCY_KEY, value: raw, description: desc };
					if (idx >= 0) {
						const copy = [...prev];
						copy[idx] = nextRow;
						return copy;
					}
					return [...prev, nextRow];
				});
				setBillSelectValue(raw === 'CNY' ? 'CNY' : 'USD');
			} else {
				clearSaveSuccess();
				setSaveError(data.message || tCommon('saveFailed'));
			}
		} catch {
			clearSaveSuccess();
			setSaveError(tCommon('requestFailed'));
		} finally {
			setBillSaving(false);
		}
	};

	const handleSaveExchangeRate = async () => {
		if (!canWriteConfig || !rateDirty || rateSaving || parsedRate === null) return;
		const value = String(parsedRate);
		clearSaveSuccess();
		setSaveError('');
		setRateSaveError('');
		setRateSaving(true);
		try {
			const response = await fetch('/api/admin/config', {
				method: 'PUT',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ key: USD_TO_CNY_RATE_KEY, value }),
			});
			const data = await readApiJson(response);
			if (!data.success) {
				setRateSaveError(data.message || tCommon('saveFailed'));
				return;
			}
			setConfig((prev) => {
				const row = prev.find((row) => row.key === USD_TO_CNY_RATE_KEY);
				return row
					? prev.map((item) => item === row ? { ...item, value } : item)
					: [...prev, { key: USD_TO_CNY_RATE_KEY, value, description: null }];
			});
			setRateDraft(value);
			flashSaveSuccess(data.message);
		} catch {
			setRateSaveError(tCommon('requestFailed'));
		} finally {
			setRateSaving(false);
		}
	};

	const handleSaveUserChargedCostFactorMode = async () => {
		const raw = userChargedModeValue;
		if (!isUserChargedCostFactorMode(raw)) {
			clearSaveSuccess();
			setSaveError(
				`USER_CHARGED_COST_FACTOR_MODE must be one of: ${USER_CHARGED_COST_FACTOR_MODES.join(', ')}`
			);
			return;
		}
		setUserChargedModeSaving(true);
		setSaveError('');
		try {
			const response = await fetch('/api/admin/config', {
				method: 'PUT',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ key: USER_CHARGED_COST_FACTOR_MODE_KEY, value: raw }),
			});
			const data = await readApiJson(response);
			if (data.success) {
				flashSaveSuccess(data.message);
				setConfig((prev) => {
					const idx = prev.findIndex((r) => r.key === USER_CHARGED_COST_FACTOR_MODE_KEY);
					const desc =
						prev[idx]?.description ??
						'How users.charged_cost_factors combine with the route charged factor: multiply (default) or min.';
					const nextRow: SystemConfigRow = {
						key: USER_CHARGED_COST_FACTOR_MODE_KEY,
						value: raw,
						description: desc,
					};
					if (idx >= 0) {
						const copy = [...prev];
						copy[idx] = nextRow;
						return copy;
					}
					return [...prev, nextRow];
				});
				setUserChargedModeValue(raw);
			} else {
				clearSaveSuccess();
				setSaveError(data.message || tCommon('saveFailed'));
			}
		} catch {
			clearSaveSuccess();
			setSaveError(tCommon('requestFailed'));
		} finally {
			setUserChargedModeSaving(false);
		}
	};

	const handleSaveAutoVisionMode = async () => {
		const raw = autoVisionModeValue;
		if (!isAutoVisionMode(raw)) {
			clearSaveSuccess();
			setSaveError(
				`AUTO_VISION_MODE must be one of: ${AUTO_VISION_MODES.join(', ')}`
			);
			return;
		}
		setAutoVisionModeSaving(true);
		setSaveError('');
		try {
			const response = await fetch('/api/admin/config', {
				method: 'PUT',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ key: AUTO_VISION_MODE_KEY, value: raw }),
			});
			const data = await readApiJson(response);
			if (data.success) {
				flashSaveSuccess(data.message);
				setConfig((prev) => {
					const idx = prev.findIndex((r) => r.key === AUTO_VISION_MODE_KEY);
					const desc =
						prev[idx]?.description ??
						'How image requests are routed for aggregate models: route_filter (default), two_stage (phase 2), or off.';
					const nextRow: SystemConfigRow = {
						key: AUTO_VISION_MODE_KEY,
						value: raw,
						description: desc,
					};
					if (idx >= 0) {
						const copy = [...prev];
						copy[idx] = nextRow;
						return copy;
					}
					return [...prev, nextRow];
				});
				setAutoVisionModeValue(raw);
			} else {
				clearSaveSuccess();
				setSaveError(data.message || tCommon('saveFailed'));
			}
		} catch {
			clearSaveSuccess();
			setSaveError(tCommon('requestFailed'));
		} finally {
			setAutoVisionModeSaving(false);
		}
	};

	const handleSaveRouteStrategy = async (nextValue: string): Promise<boolean> => {
		const raw = nextValue.trim().toLowerCase();
		if (!isRouteStrategyName(raw)) {
			clearSaveSuccess();
			setSaveError(`ROUTE_STRATEGY must be one of: ${ROUTE_STRATEGY_NAMES.join(', ')}`);
			return false;
		}
		setSaveError('');
		clearSaveSuccess();
		setRouteStrategySaving(true);
		try {
			const response = await fetch('/api/admin/config', {
				method: 'PUT',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ key: ROUTE_STRATEGY_KEY, value: raw }),
			});
			const data = await readApiJson(response);
			if (data.success) {
				flashSaveSuccess(data.message);
				setConfig((prev) => {
					const idx = prev.findIndex((r) => r.key === ROUTE_STRATEGY_KEY);
					const desc =
						prev[idx]?.description ??
						'Global model route strategy when models.route_policy does not override.';
					const nextRow: SystemConfigRow = { key: ROUTE_STRATEGY_KEY, value: raw, description: desc };
					if (idx >= 0) {
						const copy = [...prev];
						copy[idx] = nextRow;
						return copy;
					}
					return [...prev, nextRow];
				});
				setRouteStrategyValue(raw);
				return true;
			}
			clearSaveSuccess();
			setSaveError(data.message || tCommon('saveFailed'));
			return false;
		} catch {
			clearSaveSuccess();
			setSaveError(tCommon('requestFailed'));
			return false;
		} finally {
			setRouteStrategySaving(false);
		}
	};

	const handleSaveBusinessTimezone = async () => {
		const raw = bizSelectValue === OTHER_TZ ? bizOtherValue.trim() : bizSelectValue;
		if (!raw) {
			clearSaveSuccess();
			setSaveError(tCommon('businessTimezoneCannotBeEmpty'));
			return;
		}
		if (!isValidIanaTimeZone(raw)) {
			clearSaveSuccess();
			setSaveError(t('errors.invalidIanaTimezone'));
			return;
		}
		setSaveError('');
		clearSaveSuccess();
		setBizSaving(true);
		try {
			const response = await fetch('/api/admin/config', {
				method: 'PUT',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ key: BUSINESS_TIMEZONE_KEY, value: raw }),
			});
			const data = await readApiJson(response);
			if (data.success) {
				flashSaveSuccess(data.message);
				setConfig((prev) => {
					const idx = prev.findIndex((r) => r.key === BUSINESS_TIMEZONE_KEY);
					const desc =
						prev[idx]?.description ?? 'IANA timezone for day-boundary logic (today stats, analytics)';
					const nextRow: SystemConfigRow = { key: BUSINESS_TIMEZONE_KEY, value: raw, description: desc };
					if (idx >= 0) {
						const copy = [...prev];
						copy[idx] = nextRow;
						return copy;
					}
					return [...prev, nextRow];
				});
				if ((BUSINESS_TIMEZONE_VALUES as readonly string[]).includes(raw)) {
					setBizSelectValue(raw);
					setBizOtherValue('');
				} else {
					setBizSelectValue(OTHER_TZ);
					setBizOtherValue(raw);
				}
				void refreshBusinessTimezone();
			} else {
				clearSaveSuccess();
				setSaveError(data.message || tCommon('saveFailed'));
			}
		} catch {
			clearSaveSuccess();
			setSaveError(tCommon('requestFailed'));
		} finally {
			setBizSaving(false);
		}
	};

	const handleSaveAlertWebhooks = async () => {
		setSaveError('');
		clearSaveSuccess();
		setAlertWebhooksSaving(true);
		try {
			const wecom = wecomWebhookDraft.trim();
			const feishu = feishuWebhookDraft.trim();
			const results = await Promise.all([
				fetch('/api/admin/config', {
					method: 'PUT',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ key: ALERT_WEBHOOK_WECOM_URL_KEY, value: wecom }),
				}),
				fetch('/api/admin/config', {
					method: 'PUT',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ key: ALERT_WEBHOOK_FEISHU_URL_KEY, value: feishu }),
				}),
			]);
			let successMessage = tCommon('configUpdated');
			for (const response of results) {
				const data = await readApiJson(response);
				if (!data.success) {
					clearSaveSuccess();
					setSaveError(data.message || tCommon('saveFailed'));
					return;
				}
				if (data.message) {
					successMessage = data.message;
				}
			}
			setConfig((prev) => {
				const next = [...prev];
				const upsert = (key: string, value: string, description: string | null) => {
					const idx = next.findIndex((r) => r.key === key);
					if (idx >= 0) {
						next[idx] = { ...next[idx], value };
					} else {
						next.push({ key, value, description: description ?? null });
					}
				};
				upsert(
					ALERT_WEBHOOK_WECOM_URL_KEY,
					wecom,
					'WeCom group robot webhook URL; Proxy POSTs on api_key_request_logs status=error when non-empty.'
				);
				upsert(
					ALERT_WEBHOOK_FEISHU_URL_KEY,
					feishu,
					'Feishu custom bot webhook URL; Proxy POSTs on api_key_request_logs status=error when non-empty.'
				);
				return next;
			});
			flashSaveSuccess(successMessage);
		} catch {
			clearSaveSuccess();
			setSaveError(tCommon('requestFailed'));
		} finally {
			setAlertWebhooksSaving(false);
		}
	};

	return (
		<div className="admin-content-workspace content-tone-settings min-w-0 p-4 sm:p-6 lg:p-8">
			<div className="mb-6">
				<AdminPageTitle>{t('title')}</AdminPageTitle>
				<p className="mt-1 text-sm text-gray-500">{t('ux.subtitle')}</p>
			</div>
			{category !== 'maintenance' && saveError && (
				<div className="mb-4 rounded-lg bg-red-50 p-3 text-sm text-red-700" role="alert">
					{saveError}
				</div>
			)}
			{category !== 'maintenance' && saveSuccess && (
				<div className="mb-4 rounded-lg bg-green-50 p-3 text-sm text-green-700" role="status">
					{saveSuccess}
				</div>
			)}

			<div
				role="tablist"
				aria-label={remaining('configCategories')}
				className="mb-6 flex gap-4 overflow-x-auto border-b border-gray-200 sm:gap-5"
			>
				{(
					[
						{ id: 'general', icon: AdjustmentsHorizontalIcon, labelKey: 'general', dirty: generalDirty },
						{ id: 'routing', icon: ArrowsRightLeftIcon, labelKey: 'routing', dirty: routingDirty },
						{ id: 'circuit-breaker', icon: ShieldExclamationIcon, labelKey: 'circuitBreaker', dirty: circuitBreakerDirty },
						{ id: 'notifications', icon: BellAlertIcon, labelKey: 'notifications', dirty: notificationsDirty },
						{ id: 'maintenance', icon: PauseCircleIcon, labelKey: 'maintenance', dirty: false },
					] as const
				).filter(({ id }) => (id === 'maintenance' ? canReadMaintenance : canReadConfig)).map(({ id, icon: Icon, labelKey, dirty }, index, items) => (
					<button
						key={id}
						type="button"
						role="tab"
						id={`config-tab-${id}`}
						aria-controls={`config-panel-${id}`}
						aria-selected={category === id}
						tabIndex={category === id ? 0 : -1}
						onClick={() => {
							setCategory(id);
							window.history.replaceState(
								window.history.state,
								'',
								`${window.location.pathname}#config-panel-${id}`
							);
						}}
						onKeyDown={(event) => {
							const target =
								event.key === 'ArrowRight'
									? (index + 1) % items.length
									: event.key === 'ArrowLeft'
									? (index + items.length - 1) % items.length
									: event.key === 'Home'
									? 0
									: event.key === 'End'
									? items.length - 1
									: null;
							if (target == null) return;
							event.preventDefault();
							setCategory(items[target].id);
							window.history.replaceState(
								window.history.state,
								'',
								`${window.location.pathname}#config-panel-${items[target].id}`
							);
							document.getElementById(`config-tab-${items[target].id}`)?.focus();
						}}
						className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 pb-3 text-sm font-medium sm:gap-2 ${
							category === id ? 'border-gray-950 text-gray-950' : 'border-transparent text-gray-500 hover:text-gray-800'
						}`}
					>
						<Icon className="h-4 w-4" aria-hidden="true" />
						{id === 'maintenance' ? maintenance('title') : remaining(labelKey)}
						{dirty && <span className="h-1.5 w-1.5 rounded-full bg-amber-500" aria-hidden="true" />}
					</button>
				))}
			</div>
			{category !== 'maintenance' && (isLoading ? (
				<div className="flex min-h-48 items-center justify-center text-gray-600" role="status">
					{tCommon('loading')}
				</div>
			) : loadError ? (
				<div className="rounded-xl border border-red-200 bg-red-50 p-5" role="alert">
					<p className="font-medium text-red-800">{t('ux.loadFailed')}</p>
					<p className="mt-1 text-sm text-red-700">{loadError}</p>
					<button type="button" onClick={() => void fetchConfig()}
						className="mt-4 rounded-lg border border-red-200 bg-white px-4 py-2 text-sm font-medium text-red-800">
						{tCommon('retry')}
					</button>
				</div>
			) : null)}
			{canReadConfig && !isLoading && !loadError && (
				<>
					<div
						id="config-panel-general"
						role="tabpanel"
						aria-labelledby="config-tab-general"
						hidden={category !== 'general'}
					>
						<div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
							<ConfigCardShell
								id="config-timezone"
								title={t('businessTimezone.title')}
								description={t('ux.timezoneHint')}
								hint={<p>{t('businessTimezone.description')}</p>}
								footer={
									<ConfigSaveActions
										dirty={timezoneDirty}
										saving={bizSaving}
										section={t('businessTimezone.title')}
										saveLabel={t('saveTimezone')}
										onSave={() => void handleSaveBusinessTimezone()}
										onDiscard={() => syncBusinessTimezoneUi(config, setBizSelectValue, setBizOtherValue)}
									/>
								}
							>
								<label htmlFor="config-timezone-select" className="mb-1 block text-sm font-medium text-gray-700">
									{t('businessTimezone.timezone')}
								</label>
								<select
									id="config-timezone-select"
									value={bizSelectValue}
									disabled={bizSaving}
									onChange={(e) => {
										setBizSelectValue(e.target.value);
										if (e.target.value !== OTHER_TZ) setBizOtherValue('');
									}}
									className="w-full min-w-0 rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm text-gray-900"
								>
									{businessTimezoneOptions.map((option) => (
										<option key={option.value} value={option.value}>
											{option.label}
										</option>
									))}
									<option value={OTHER_TZ}>{t('businessTimezone.otherManual')}</option>
								</select>
								{bizSelectValue === OTHER_TZ && (
									<div className="mt-3">
										<label
											htmlFor="config-timezone-custom"
											className="mb-1 block text-sm font-medium text-gray-700"
										>
											{t('businessTimezone.ianaIdentifier')}
										</label>
										<input
											id="config-timezone-custom"
											type="text"
											disabled={bizSaving}
											value={bizOtherValue}
											onChange={(e) => setBizOtherValue(e.target.value)}
											placeholder={t('businessTimezone.ianaPlaceholder')}
											className="w-full rounded-lg border border-gray-200 px-3 py-2 font-mono text-sm"
										/>
									</div>
								)}
							</ConfigCardShell>

							<ConfigCardShell
								id="config-currency"
								title={t('billingCurrency.title')}
								description={t('ux.currencyHint')}
								hint={<p>{t('billingCurrency.description')}</p>}
								footer={
									<ConfigSaveActions
										dirty={currencyDirty}
										saving={billSaving}
										section={t('billingCurrency.title')}
										saveLabel={t('saveCurrency')}
										onSave={() => void handleSaveBillingCurrency()}
										onDiscard={() => syncBillingCurrencyUi(config, setBillSelectValue)}
									/>
								}
							>
								<div
									className="grid grid-cols-1 gap-3 sm:grid-cols-2"
									role="radiogroup"
									aria-label={t('billingCurrency.currency')}
								>
									{billingCurrencyOptions.map((option) => {
										const selected = billSelectValue === option.value;
										return (
											<label
												key={option.value}
												htmlFor={`config-currency-${option.value}`}
												className={`flex cursor-pointer items-center gap-3 rounded-lg border p-3 transition ${
													selected
														? 'border-gray-900 bg-gray-50 ring-1 ring-inset ring-gray-900'
														: 'border-gray-200 bg-white hover:border-gray-300 hover:bg-gray-50/50'
												}`}
											>
												<input
													id={`config-currency-${option.value}`}
													type="radio"
													name="billing-currency"
													value={option.value}
													checked={selected}
													disabled={billSaving || !canWriteConfig}
													onChange={(e) => setBillSelectValue(e.target.value)}
													className="h-4 w-4 border-gray-300 text-gray-900 focus:ring-gray-900"
												/>
												<span className="text-sm font-medium text-gray-900">{option.label}</span>
											</label>
										);
									})}
								</div>
							</ConfigCardShell>

							<ConfigCardShell
								id="config-exchange-rate"
								title={t('exchangeRate.title')}
								description={t('exchangeRate.description')}
								footer={
									<ConfigSaveActions
										dirty={rateDirty}
										saving={rateSaving}
										valid={parsedRate !== null}
										section={t('exchangeRate.title')}
										saveLabel={t('exchangeRate.save')}
										onSave={() => void handleSaveExchangeRate()}
										onDiscard={() => {
											setRateDraft(savedRate);
											setRateSaveError('');
										}}
									/>
								}
							>
								<label htmlFor="config-exchange-rate-input" className="mb-1 block text-sm font-medium text-gray-700">
									{t('exchangeRate.label')}
								</label>
								<input
									id="config-exchange-rate-input"
									type="text"
									inputMode="decimal"
									value={rateDraft}
									readOnly={!canWriteConfig}
									disabled={rateSaving}
									aria-invalid={rateDirty && parsedRate === null}
									aria-describedby={rateError ? 'config-exchange-rate-default config-exchange-rate-error' : 'config-exchange-rate-default'}
									onChange={(event) => {
										setRateDraft(event.target.value);
										setRateSaveError('');
									}}
									className="w-full min-w-0 rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm text-gray-900 read-only:bg-gray-50 read-only:text-gray-500"
								/>
								<p id="config-exchange-rate-default" className="mt-2 text-sm text-gray-500">
									{t('exchangeRate.default', { rate: DEFAULT_USD_TO_CNY_RATE })}
								</p>
								{rateError && (
									<p id="config-exchange-rate-error" className="mt-2 text-sm text-red-700" role="alert">
										{rateError}
									</p>
								)}
							</ConfigCardShell>

							<ConfigCardShell
								id="config-multipliers"
								title={t('userChargedCostFactorMode.title')}
								description={t('ux.billingModeHint')}
								hint={<p>{t('userChargedCostFactorMode.description')}</p>}
								footer={
									<ConfigSaveActions
										dirty={modeDirty}
										saving={userChargedModeSaving}
										section={t('userChargedCostFactorMode.title')}
										saveLabel={t('saveUserChargedCostFactorMode')}
										onSave={() => void handleSaveUserChargedCostFactorMode()}
										onDiscard={() => syncUserChargedCostFactorModeUi(config, setUserChargedModeValue)}
									/>
								}
							>
								<div
									className="grid grid-cols-1 gap-3 sm:grid-cols-2"
									role="radiogroup"
									aria-label={t('userChargedCostFactorMode.title')}
								>
									{USER_CHARGED_COST_FACTOR_MODES.map((mode) => {
										const selected = userChargedModeValue === mode;
										return (
											<div
												key={mode}
												onClick={() => {
													if (!userChargedModeSaving && canWriteConfig) {
														setUserChargedModeValue(mode);
													}
												}}
												className={`cursor-pointer rounded-lg border p-3 transition ${
													selected
														? 'border-gray-900 bg-gray-50 ring-1 ring-inset ring-gray-900'
														: 'border-gray-200 bg-white hover:border-gray-300 hover:bg-gray-50/50'
												}`}
											>
												<div className="flex items-center gap-2">
													<input
														id={`config-multiplier-${mode}`}
														type="radio"
														name="user-charged-cost-factor-mode"
														value={mode}
														checked={selected}
														disabled={userChargedModeSaving || !canWriteConfig}
														onChange={() => setUserChargedModeValue(mode)}
														className="h-4 w-4 border-gray-300 text-gray-900 focus:ring-gray-900"
													/>
													<label
														htmlFor={`config-multiplier-${mode}`}
														className="flex-1 cursor-pointer text-sm font-medium text-gray-900"
													>
														{t(`userChargedCostFactorMode.${mode}Title`)}
													</label>
													<InfoHintPopover
														label={t(`userChargedCostFactorMode.${mode}Title`)}
														portal
														openOnHover
														align="start"
													>
														<p>{t(`userChargedCostFactorMode.${mode}Help`)}</p>
													</InfoHintPopover>
												</div>
												<p className="mt-2 text-xs leading-relaxed text-gray-600">{t(`ux.${mode}Summary`)}</p>
											</div>
										);
									})}
								</div>
							</ConfigCardShell>

							<ConfigCardShell
								id="config-auto-vision"
								title={t('autoVisionMode.title')}
								description={t('ux.autoVisionHint')}
								hint={<p>{t('autoVisionMode.description')}</p>}
								footer={
									<ConfigSaveActions
										dirty={autoVisionModeDirty}
										saving={autoVisionModeSaving}
										section={t('autoVisionMode.title')}
										saveLabel={t('saveAutoVisionMode')}
										onSave={() => void handleSaveAutoVisionMode()}
										onDiscard={() => syncAutoVisionModeUi(config, setAutoVisionModeValue)}
									/>
								}
							>
								<div
									className="grid grid-cols-1 gap-3"
									role="radiogroup"
									aria-label={t('autoVisionMode.title')}
								>
									{AUTO_VISION_MODES.map((mode) => (
										<div
											key={mode}
											className={`rounded-lg border p-3 ${
												autoVisionModeValue === mode
													? 'border-gray-200 bg-gray-50/50'
													: 'border-gray-200 bg-white'
											}`}
										>
											<div className="flex items-center gap-2">
												<input
													id={`config-auto-vision-${mode}`}
													type="radio"
													name="auto-vision-mode"
													value={mode}
													checked={autoVisionModeValue === mode}
													disabled={autoVisionModeSaving}
													onChange={() => setAutoVisionModeValue(mode)}
												/>
												<label
													htmlFor={`config-auto-vision-${mode}`}
													className="flex-1 cursor-pointer text-sm font-medium text-gray-900"
												>
													{t(`autoVisionMode.${mode}Title`)}
												</label>
												<InfoHintPopover
													label={t(`autoVisionMode.${mode}Title`)}
													portal
													openOnHover
													align="start"
												>
													<p>{t(`autoVisionMode.${mode}Help`)}</p>
												</InfoHintPopover>
											</div>
											<p className="mt-2 text-xs leading-relaxed text-gray-600">{t(`ux.${mode}AutoVisionSummary`)}</p>
										</div>
									))}
								</div>
							</ConfigCardShell>
						</div>
					</div>
					<div
						id="config-panel-routing"
						role="tabpanel"
						aria-labelledby="config-tab-routing"
						hidden={category !== 'routing'}
					>
						<div className="grid grid-cols-1 gap-4">
							<ConfigCardShell
								id="config-routing"
								title={t('routeStrategy.title')}
								description={t('ux.routeHint')}
								hint={<p>{t('routeStrategy.description')}</p>}
							>
								<GlobalRouteStrategySection
									value={routeStrategyValue}
									saving={routeStrategySaving}
									onSave={handleSaveRouteStrategy}
									onDirtyChange={setRouteStrategyDirty}
								/>
							</ConfigCardShell>
							<UpstreamTimeoutSettings
								rawValue={config.find((row) => row.key === UPSTREAM_TIMEOUT_POLICY_KEY)?.value}
								onSaved={(nextValue, message) => {
									upsertConfigRow(
										UPSTREAM_TIMEOUT_POLICY_KEY,
										nextValue,
										'Configurable upstream timeout policy JSON (LLM stream & multimodal capabilities).'
									);
									flashSaveSuccess(message);
								}}
								onError={(message) => {
									clearSaveSuccess();
									setSaveError(message);
								}}
								onClearStatus={() => {
									setSaveError('');
									clearSaveSuccess();
								}}
								onDirtyChange={setTimeoutPolicyDirty}
							/>
						</div>
					</div>
					<div
						id="config-panel-circuit-breaker"
						role="tabpanel"
						aria-labelledby="config-tab-circuit-breaker"
						hidden={category !== 'circuit-breaker'}
					>
						<div className="grid grid-cols-1 gap-4">
							<CircuitBreakerSettings
								rawValue={config.find((row) => row.key === CIRCUIT_BREAKER_POLICY_KEY)?.value}
								clientAbortRawValue={config.find((row) => row.key === CLIENT_ABORT_POLICY_KEY)?.value}
								onSaved={(key, nextValue, message, complete) => {
									upsertConfigRow(
										key,
										nextValue,
										key === CLIENT_ABORT_POLICY_KEY
											? 'Client cancellation policy for text streams.'
											: 'Configurable exception policy JSON (failover, provider circuit, and user+model circuit).'
									);
									if (complete) flashSaveSuccess(message);
								}}
								onError={(message) => {
									clearSaveSuccess();
									setSaveError(message);
								}}
								onClearStatus={() => {
									setSaveError('');
									clearSaveSuccess();
								}}
								onDirtyChange={setCircuitBreakerDirty}
							/>
						</div>
					</div>
					<div
						id="config-panel-notifications"
						role="tabpanel"
						aria-labelledby="config-tab-notifications"
						hidden={category !== 'notifications'}
					>
						<div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
							<div className="min-w-0 xl:col-span-2">
								<ConfigCardShell
									id="config-webhooks"
									title={t('errorWebhooks.title')}
									description={t('ux.webhookHint')}
									hint={<p>{t('errorWebhooks.description')}</p>}
									footer={
										<ConfigSaveActions
											dirty={webhooksDirty}
											saving={alertWebhooksSaving}
											section={t('errorWebhooks.title')}
											saveLabel={t('saveErrorWebhooks')}
											onSave={() => void handleSaveAlertWebhooks()}
											onDiscard={() => {
												setWecomWebhookDraft(savedWecom);
												setFeishuWebhookDraft(savedFeishu);
											}}
										/>
									}
								>
									<div className="grid grid-cols-1 items-start gap-4 sm:gap-6 xl:grid-cols-2">
										<WebhookUrlField
											showLabel={tCommon('show')}
											hideLabel={tCommon('hide')}
											id="alert-webhook-wecom"
											label={t('errorWebhooks.wecomLabel')}
											optionalHint={tCommon('optional')}
											statusBadge={{
												configured: Boolean(savedWecom.trim()),
												text: savedWecom.trim()
													? t('errorWebhooks.configuredBadge')
													: t('errorWebhooks.unconfiguredBadge'),
											}}
											value={wecomWebhookDraft}
											onChange={setWecomWebhookDraft}
											placeholder={t('errorWebhooks.wecomPlaceholder')}
											visible={webhookWecomVisible}
											disabled={alertWebhooksSaving}
											onToggleVisible={() => setWebhookWecomVisible((value) => !value)}
										/>
										<WebhookUrlField
											showLabel={tCommon('show')}
											hideLabel={tCommon('hide')}
											id="alert-webhook-feishu"
											label={t('errorWebhooks.feishuLabel')}
											optionalHint={tCommon('optional')}
											statusBadge={{
												configured: Boolean(savedFeishu.trim()),
												text: savedFeishu.trim()
													? t('errorWebhooks.configuredBadge')
													: t('errorWebhooks.unconfiguredBadge'),
											}}
											value={feishuWebhookDraft}
											onChange={setFeishuWebhookDraft}
											placeholder={t('errorWebhooks.feishuPlaceholder')}
											visible={webhookFeishuVisible}
											disabled={alertWebhooksSaving}
											onToggleVisible={() => setWebhookFeishuVisible((value) => !value)}
										/>
									</div>
									<p className="mt-3 text-xs text-gray-500">{t('errorWebhooks.urlsNote')}</p>
								</ConfigCardShell>
							</div>
							<AlertPolicySettings
								rawValue={config.find((row) => row.key === ALERT_WEBHOOK_POLICY_KEY)?.value}
								hasConfiguredWebhook={Boolean(savedWecom.trim() || savedFeishu.trim())}
								onSaved={(nextValue, message) => {
									upsertConfigRow(
										ALERT_WEBHOOK_POLICY_KEY,
										nextValue,
										'Configurable error alert webhook policy JSON (per-code enable/priority and dedup window).'
									);
									flashSaveSuccess(message);
								}}
								onError={(message) => {
									clearSaveSuccess();
									setSaveError(message);
								}}
								onClearStatus={() => {
									setSaveError('');
									clearSaveSuccess();
								}}
								onDirtyChange={setAlertPolicyDirty}
							/>
						</div>
					</div>
				</>
			)}
			<div id="config-panel-maintenance" role="tabpanel" className="scroll-mt-64"
				aria-labelledby="config-tab-maintenance" hidden={category !== 'maintenance'}>
				{canReadMaintenance && <MaintenanceSettings visible={category === 'maintenance'} />}
			</div>
		</div>
	);
}
