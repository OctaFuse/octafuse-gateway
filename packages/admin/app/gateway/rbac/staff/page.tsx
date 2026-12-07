import { redirect } from 'next/navigation';

export default function StaffPage() {
	redirect('/gateway/rbac/roles?view=accounts');
}
