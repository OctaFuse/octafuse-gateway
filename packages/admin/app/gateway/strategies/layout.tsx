import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { formatAdminDocumentTitle } from '@/lib/admin-nav';
import { AdminPassthroughLayout } from '@/lib/admin-page-metadata';

export async function generateMetadata(): Promise<Metadata> {
	const tMeta = await getTranslations('metadata');
	const t = await getTranslations('sidebar');
	return {
		title: {
			absolute: formatAdminDocumentTitle(t('nav.strategies'), tMeta('title')),
		},
	};
}

export default AdminPassthroughLayout;
