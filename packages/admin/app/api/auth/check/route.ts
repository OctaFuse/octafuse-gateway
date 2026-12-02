import { authenticateAdminSession, getSessionToken, hashSessionToken } from '@/lib/auth';
import { resolveAdminRequestRuntime } from '@/lib/admin-request-runtime';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
	const headers = { 'Cache-Control': 'no-store' };
	try {
		const token = getSessionToken(request);
		if (token) {
			const { storage, bindings } = await resolveAdminRequestRuntime(request);
			const identity = await authenticateAdminSession(await hashSessionToken(token), storage.repositories, bindings.ADMIN_USERNAME);
			if (identity) return Response.json({ authenticated: true, username: identity.username, type: identity.type }, { headers });
		}
		return Response.json({ authenticated: false }, { headers });
	} catch (error) {
		console.error('Admin session check unavailable', error);
		return Response.json({ code: 'ADMIN_PERMISSION_UNAVAILABLE' }, { status: 503, headers });
	}
}
