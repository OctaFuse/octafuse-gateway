import { getTranslations } from 'next-intl/server';
import { AdminPageTitle } from '@/components/admin-page-title';
import { MaintenanceSettings } from '../config/maintenance-settings';

export default async function GatewayMaintenancePage() {
	const t = await getTranslations('maintenance');
	return (
		<div className="min-w-0 p-4 sm:p-6 lg:p-8">
			<div className="mb-6">
				<AdminPageTitle>{t('title')}</AdminPageTitle>
				<p className="mt-1 text-sm text-gray-500">{t('subtitle')}</p>
			</div>
			<MaintenanceSettings visible />
		</div>
	);
}
