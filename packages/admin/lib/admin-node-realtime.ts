import type { IncomingMessage } from 'node:http';
import { authenticateAdminRequest } from './auth';
import { adminPermissionDenied, authorizeAdminRequest } from './admin-authorize';
import { handleGatewayApiError } from './api-error';
import { AdminAuthorizationUnavailable, authorizationUnavailable } from './admin-rbac';
import { employeeRealtimeAuthorization, monitorRealtimeAuthorization } from './admin-realtime-auth';
import type { AdminBindings } from './admin-env';
import { getAdminApp } from './admin-app';
import { isSameOriginBrowserWrite, rewriteToInternalAdminPath } from './admin-request-rewrite';
import { resolveAdminStorageContext } from './storage-context';
import { createPlaygroundNodeRealtimeDispatch, type NodeWebSocket } from './playground-node-realtime';

export function incomingMessageToFetchRequest(request: IncomingMessage): Request {
	const protocol = (request.socket as { encrypted?: boolean }).encrypted ? 'https' : 'http';
	const url = `${protocol}://${request.headers.host ?? '127.0.0.1'}${request.url ?? '/'}`;
	const headers = new Headers();
	for (const [key, value] of Object.entries(request.headers)) {
		if (typeof value === 'string') headers.set(key, value);
		else if (Array.isArray(value)) headers.set(key, value.join(', '));
	}
	return new Request(url, { method: request.method, headers });
}

export async function prepareAdminNodeRealtimeUpgrade(request: Request) {
	try {
		if (request.method !== 'GET' || request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
			return new Response(null, { status: 426 });
		}
		const storage = await resolveAdminStorageContext(undefined, 'node');
		const username = process.env.ADMIN_USERNAME;
		const presets = process.env.ADMIN_RBAC_PRESETS_JSON;
		const identity = await authenticateAdminRequest(request, storage.repositories, username);
		if (!identity) return Response.json({ success: false, message: 'Unauthorized' }, { status: 401 });
		if (identity.type !== 'api_key' && !isSameOriginBrowserWrite(request)) return adminPermissionDenied();
		const internal = rewriteToInternalAdminPath(request);
		const principal = await authorizeAdminRequest(internal, identity, storage.repositories, presets);
		if (principal instanceof Response) return principal;

		return async (client: NodeWebSocket): Promise<Response> => {
			const bindings: AdminBindings = {
				STORAGE_CONTEXT: storage,
				ADMIN_IDENTITY: identity,
				ADMIN_USERNAME: username,
				ADMIN_RBAC_PRESETS_JSON: presets,
				ADMIN_CSRF_SAME_ORIGIN: isSameOriginBrowserWrite(request),
				NODE_PLAYGROUND_REALTIME_DISPATCH: createPlaygroundNodeRealtimeDispatch(client),
			};
			const response = await getAdminApp().fetch(internal, bindings);
			const authorization = employeeRealtimeAuthorization(identity, storage.repositories, username, presets);
			if (authorization && response.headers.get('x-octafuse-realtime-upgrade') === '1' && client.readyState === 1) {
				const stop = monitorRealtimeAuthorization(authorization, () => client.close(1008, 'Permission revoked'));
				client.on('close', stop);
				client.on('error', stop);
			}
			return response;
		};
	} catch (error) {
		if (error instanceof AdminAuthorizationUnavailable) return authorizationUnavailable();
		return handleGatewayApiError({ route: 'admin.realtime.node', error });
	}
}
