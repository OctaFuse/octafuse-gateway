import { resolveAdminRequestRuntime } from '@/lib/admin-request-runtime';
import { handleUpdateHealth } from '@octafuse/core/lib/update-health';
import { adminAppVersion } from '@/lib/app-version';
export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
	try { const { bindings: env } = await resolveAdminRequestRuntime(request);
		return handleUpdateHealth(request, { db: env.DB, instance: env.OCTAFUSE_UPDATE_INSTANCE, secret: env.OCTAFUSE_UPDATE_CONTROL_SECRET,
			version: adminAppVersion, commit: env.OCTAFUSE_BUILD_COMMIT, versionId: env.VERSION_METADATA?.id });
	} catch { return Response.json({ error: 'Update runtime verification failed' }, { status: 503 }); }
}
