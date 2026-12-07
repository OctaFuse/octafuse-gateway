/**
 * Admin Worker 的原生 WebSocket 入口。
 * OpenNext 的 Next Server Function 只转发 HTTP 状态和 body，会丢失 Response.webSocket，
 * 因此实时调试请求必须在最外层 Worker 中直接交给 Hono。
 */
import { employeeRealtimeAuthorization } from './admin-realtime-auth';
import { AdminAuthorizationUnavailable, authorizationUnavailable } from './admin-rbac';
import { adminPermissionDenied } from './admin-authorize';
import { authenticateAdminRequest } from './auth';
import { handleGatewayApiError } from './api-error';
import type { AdminBindings } from './admin-env';
import { getAdminApp } from './admin-app';
import { isSameOriginBrowserWrite, rewriteToInternalAdminPath } from './admin-request-rewrite';
import { resolveAdminStorageContext } from './storage-context';

/** 处理调试台原生 DashScope WebSocket，保留 Cloudflare 的 `webSocket` 响应对象。 */
export async function handleAdminRealtimeUpgrade(
	request: Request,
	env: CloudflareEnv,
	ctx: ExecutionContext,
): Promise<Response> {
	try {
		if (request.method !== 'GET') return new Response(null, { status: 426 });
		const runtimeBindings: AdminBindings = {
			DB: env.DB,
			ADMIN_USERNAME: env.ADMIN_USERNAME,
			ADMIN_RBAC_PRESETS_JSON: (env as { ADMIN_RBAC_PRESETS_JSON?: string }).ADMIN_RBAC_PRESETS_JSON,
			ASSETS: env.ASSETS,
		};
		const storage = await resolveAdminStorageContext(runtimeBindings, 'cloudflare');
		const identity = await authenticateAdminRequest(request, storage.repositories, runtimeBindings.ADMIN_USERNAME);
		if (!identity) return Response.json({ success: false, message: 'Unauthorized' }, { status: 401 });
		if (identity.type !== 'api_key' && !isSameOriginBrowserWrite(request)) return adminPermissionDenied();

		const appBindings: AdminBindings = {
			...runtimeBindings,
			STORAGE_CONTEXT: storage,
			ADMIN_IDENTITY: identity,
			PLAYGROUND_REALTIME_AUTHORIZATION: employeeRealtimeAuthorization(identity, storage.repositories,
				runtimeBindings.ADMIN_USERNAME, runtimeBindings.ADMIN_RBAC_PRESETS_JSON),
			ADMIN_CSRF_SAME_ORIGIN: isSameOriginBrowserWrite(request),
		};
		return getAdminApp().fetch(rewriteToInternalAdminPath(request), appBindings, ctx);
	} catch (error) {
		if (error instanceof AdminAuthorizationUnavailable) return authorizationUnavailable();
		return handleGatewayApiError({ route: 'admin.realtime.worker', error });
	}
}
