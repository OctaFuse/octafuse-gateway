'use client';

import { deferQuery } from '@/lib/defer-query';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { DEFAULT_BILLING_CURRENCY, normalizeBillingCurrencyCode } from '@octafuse/core/lib/billing-currency';
import { DEFAULT_BUSINESS_TIMEZONE } from '@/lib/business-timezone-client';
import { readApiJson } from '@/lib/api-json';

type BusinessTimezoneContextValue = {
	businessTimezone: string;
	billingCurrency: string;
	isLoading: boolean;
	refresh: () => Promise<void>;
};

const BusinessTimezoneContext = createContext<BusinessTimezoneContextValue>({
	businessTimezone: DEFAULT_BUSINESS_TIMEZONE,
	billingCurrency: DEFAULT_BILLING_CURRENCY,
	isLoading: true,
	refresh: async () => {},
});

export function BusinessTimezoneProvider({ children }: { children: ReactNode }) {
	const [businessTimezone, setBusinessTimezone] = useState(DEFAULT_BUSINESS_TIMEZONE);
	const [billingCurrency, setBillingCurrency] = useState<string>(DEFAULT_BILLING_CURRENCY);
	const [isLoading, setIsLoading] = useState(true);
	const request = useRef<AbortController | null>(null);

	const refresh = useCallback(async () => {
		request.current?.abort();
		const controller = new AbortController();
		request.current = controller;
		try {
			const response = await fetch('/api/admin/me/ui-context', { signal: controller.signal });
			const result = await readApiJson<{ business_timezone?: string; billing_currency?: string }>(response);
			if (controller.signal.aborted || !response.ok || !result.success || !result.data) return;
			const tz = result.data.business_timezone?.trim();
			if (tz) setBusinessTimezone(tz);
			setBillingCurrency(normalizeBillingCurrencyCode(result.data.billing_currency));
		} catch (error) {
			if (!controller.signal.aborted) console.error('Failed to load admin UI context:', error);
		} finally {
			if (!controller.signal.aborted) setIsLoading(false);
		}
	}, []);

	useEffect(() => {
		const cancel = deferQuery(refresh);
		return () => {
			cancel();
			request.current?.abort();
		};
	}, [refresh]);

	const value = useMemo(
		() => ({ businessTimezone, billingCurrency, isLoading, refresh }),
		[businessTimezone, billingCurrency, isLoading, refresh]
	);

	return <BusinessTimezoneContext.Provider value={value}>{children}</BusinessTimezoneContext.Provider>;
}

export function useBusinessTimezone(): string {
	return useContext(BusinessTimezoneContext).businessTimezone;
}

export function useBusinessTimezoneContext(): BusinessTimezoneContextValue {
	return useContext(BusinessTimezoneContext);
}
