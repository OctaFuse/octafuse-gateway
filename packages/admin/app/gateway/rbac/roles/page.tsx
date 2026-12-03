import { RoleWorkspace } from './role-workspace';

export default async function RolesPage({ searchParams }: { searchParams: Promise<{ view?: string }> }) {
	const accounts = (await searchParams).view === 'accounts';
	return <RoleWorkspace key={accounts ? 'accounts' : 'roles'} initialAccounts={accounts} />;
}
