import type { ReactNode } from 'react';
import { cookies } from 'next/headers';
import { getTranslations } from 'next-intl/server';
import { adminNavMetadata } from '@/lib/admin-page-metadata';
import { authenticateAdminSession, hashSessionToken } from '@/lib/auth';
import { hasAdminPermission } from '@/lib/admin-principal';
import { resolveEmployeePermissions } from '@/lib/admin-rbac';
import { resolveAdminRequestRuntime } from '@/lib/admin-request-runtime';

export const generateMetadata = () => adminNavMetadata('simulator');

export default async function SimulatorLayout({ children }: { children: ReactNode }) {
	const token = (await cookies()).get('admin_session')?.value;
	if (!token) return null;
	try {
		const { storage, bindings } = await resolveAdminRequestRuntime();
		const identity = await authenticateAdminSession(await hashSessionToken(token), storage.repositories, bindings.ADMIN_USERNAME);
		if (!identity) return null;
		const principal = identity.type === 'employee'
			? await resolveEmployeePermissions(storage.repositories, identity.userId, bindings.ADMIN_RBAC_PRESETS_JSON) : identity;
		if (principal && hasAdminPermission(principal, 'simulator.execute')) return children;
	} catch (error) {
		console.error('Simulator authorization unavailable', error);
	}
	const t = await getTranslations('auth');
	return <p role="alert" className="p-6">{t('permissionUnavailable')}</p>;
}
