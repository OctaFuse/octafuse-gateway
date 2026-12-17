'use client';

import { useBusinessTimezoneContext } from '@/components/BusinessTimezoneProvider';

export function useBillingCurrency(): { currency: string; loading: boolean } {
	const { billingCurrency, isLoading } = useBusinessTimezoneContext();
	return { currency: billingCurrency, loading: isLoading };
}
