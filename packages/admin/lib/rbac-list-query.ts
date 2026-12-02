/** Apply list filters after management-scope authorization, so totals cannot expose other records. */
export function rbacListQuery(query: Record<string, string>) {
	const status = query.status;
	if (status !== undefined && status !== 'active' && status !== 'disabled') throw new Error('Invalid status');
	const paginated = query.page !== undefined || query.page_size !== undefined;
	const page = Number(query.page ?? 1);
	const pageSize = Number(query.page_size ?? 15);
	if (paginated && (!Number.isInteger(page) || page < 1 || page > 1_000_000 || ![15, 30].includes(pageSize))) {
		throw new Error('Invalid pagination');
	}
	return <T extends { status: string }>(authorized: T[]) => {
		const filtered = status ? authorized.filter((item) => item.status === status) : authorized;
		const total = filtered.length;
		if (!paginated) return { data: filtered, total };
		const currentPage = Math.min(page, Math.max(1, Math.ceil(total / pageSize)));
		return { data: filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize), total,
			page: currentPage, page_size: pageSize };
	};
}
