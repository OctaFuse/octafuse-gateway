import { getPath } from 'hono/utils/url';
import type { AdminRbacAudit, GatewayRepositories } from '@octafuse/core';
import type { AdminIdentity } from './auth';
import { getAdminAuthorizationDecision } from './admin-permissions';
import { hasFullConsoleAccess, hasAdminPermission, type AdminPrincipal } from './admin-principal';
import { AdminAuthorizationUnavailable, authorizationUnavailable, resolveEmployeePermissions } from './admin-rbac';

export function adminPermissionDenied(): Response {
	return Response.json({ success: false, code: 'ADMIN_PERMISSION_DENIED', message: 'Contact an administrator' }, { status: 403 });
}

async function recordRbacDenial(request: Request, identity: AdminIdentity, repositories: GatewayRepositories) {
	if (identity.type !== 'employee' || ['GET', 'HEAD', 'OPTIONS'].includes(request.method)) return;
	const matched = /^\/admin\/rbac\/(users|roles)(?:\/([a-z0-9_-]{1,128})(?:\/(role|reset-password|management-capability))?)?\/?$/.exec(getPath(request));
	if (!matched) return;
	const [, resource, id, operation] = matched;
	const type = resource === 'users' ? 'user' : 'role';
	const action = operation === 'role' ? 'assign_role' : operation === 'reset-password' ? 'reset_password' :
		operation === 'management-capability' ? 'set_management_capability' :
		!id ? 'create_' + type : request.method === 'DELETE' ? 'delete_' + type : 'update_' + type;
	const event: AdminRbacAudit = {
		id: crypto.randomUUID(), actor_id: identity.id, target_type: type, target_id: id ?? '',
		action, result: 'forbidden', detail: JSON.stringify({ reason: 'permission_required' }),
	};
	try { await repositories.adminRbac.recordDenial(event); }
	catch { console.warn('RBAC operation denied', event); }
}

export async function authorizeAdminRequest(
	request: Request,
	identity: AdminIdentity,
	repositories: GatewayRepositories,
	presets?: string,
): Promise<AdminPrincipal | Response> {
	const decision = getAdminAuthorizationDecision(request.method, getPath(request));
	if (decision.kind === 'deny') return adminPermissionDenied();
	if ('browser' in decision && decision.browser && identity.type === 'api_key') return adminPermissionDenied();
	try {
		const principal = identity.type === 'employee'
			? await resolveEmployeePermissions(repositories, identity.userId, presets) : identity;
		if (!principal) return Response.json({ success: false, message: 'Unauthorized' }, { status: 401 });
		if (decision.kind === 'super_admin' && !hasFullConsoleAccess(principal)) {
			await recordRbacDenial(request, identity, repositories);
			return adminPermissionDenied();
		}
		if (decision.kind === 'permission') {
			const hasPrimary = decision.anyOf
				? decision.anyOf.some((permission) => hasAdminPermission(principal, permission))
				: hasAdminPermission(principal, decision.permission);
			const hasAdditional = (decision.additional ?? []).every((permission) => hasAdminPermission(principal, permission));
			if ((decision.manage && principal.type === 'employee' && !principal.canManageRbac) || !hasPrimary || !hasAdditional) {
				await recordRbacDenial(request, identity, repositories);
				return adminPermissionDenied();
			}
		}
		return principal;
	} catch (error) {
		if (!(error instanceof AdminAuthorizationUnavailable)) throw error;
		console.error('Admin permission lookup unavailable', error);
		return authorizationUnavailable();
	}
}
