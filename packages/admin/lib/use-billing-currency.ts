'use client';

import { useState, useEffect } from 'react';
import { normalizeBillingCurrencyCode } from '@octafuse/core/lib/billing-currency';
import { readApiJson } from '@/lib/api-json';

/**
 * 从 `/api/admin/me/ui-context` 读取计费货币；失败或未配置时与 Proxy `/v1/me` 一致回退 USD。
 */
export function useBillingCurrency(): { currency: string; loading: boolean } {
	const [currency, setCurrency] = useState('USD');
	const [loading, setLoading] = useState(true);

	useEffect(() => {
		let cancelled = false;
		(async () => {
			try {
				const res = await fetch('/api/admin/me/ui-context');
				const data = await readApiJson<{ billing_currency?: string }>(res);
				if (cancelled) return;
				if (data.success && data.data) {
					setCurrency(normalizeBillingCurrencyCode(data.data.billing_currency));
				} else {
					setCurrency('USD');
				}
			} catch {
				if (!cancelled) setCurrency('USD');
			} finally {
				if (!cancelled) setLoading(false);
			}
		})();
		return () => {
			cancelled = true;
		};
	}, []);

	return { currency, loading };
}
