import { legacyInvocationsHref } from '@/lib/request-log-kind';

export function GET(request: Request) {
	const filters = Object.fromEntries(new URL(request.url).searchParams);
	return new Response(null, { status: 307, headers: { Location: legacyInvocationsHref(filters) } });
}
