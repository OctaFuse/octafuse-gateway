import type { GatewayRepositories } from '@octafuse/core';
import { authenticateAdminSession, type AdminIdentity } from './auth';
import { hasAdminPermission, parseAdminPermissions, resolveEffectiveApiKeyPermissions } from './admin-principal';
import { resolveEmployeePermissions } from './admin-rbac';

export type RealtimeAuthorization = {
	check: () => Promise<boolean>;
};

/** 员工会话与员工名下的集成密钥需要在连接期间复查权限；其他身份返回 undefined。 */
export function realtimeAuthorization(
	identity: AdminIdentity, repositories: GatewayRepositories, username?: string,
): RealtimeAuthorization | undefined {
	if (identity.type === 'employee') {
		return {
			async check() {
				const session = await authenticateAdminSession(identity.sessionHash, repositories, username);
				if (session?.type !== 'employee' || session.userId !== identity.userId) return false;
				const principal = await resolveEmployeePermissions(repositories, identity.userId);
				return !!principal && hasAdminPermission(principal, 'routes.write');
			},
		};
	}
	if (identity.type === 'api_key' && identity.ownerAdminUserId !== null) {
		const ownerId = identity.ownerAdminUserId;
		return {
			async check() {
				const key = await repositories.adminAccess.getApiKeyById(identity.keyId);
				if (!key || key.status !== 'active' || key.ownerAdminUserId !== ownerId) return false;
				const owner = await resolveEmployeePermissions(repositories, ownerId);
				if (!owner) return false;
				const effective = resolveEffectiveApiKeyPermissions(parseAdminPermissions(key.permissionsJson), owner);
				return hasAdminPermission({ ...identity, permissions: effective }, 'routes.write');
			},
		};
	}
	return undefined;
}

export function monitorRealtimeAuthorization(auth: RealtimeAuthorization, close: () => void): () => void {
	let timer: ReturnType<typeof setTimeout> | undefined;
	let stopped = false;
	function stop() {
		stopped = true;
		if (timer !== undefined) clearTimeout(timer);
	}
	function schedule() {
		timer = setTimeout(async () => {
			const allowed = await auth.check().catch(() => false);
			if (stopped) return;
			if (allowed) schedule();
			else {
				stop();
				close();
			}
		}, 30_000);
	}
	schedule();
	return stop;
}
