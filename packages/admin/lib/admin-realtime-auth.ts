import type { GatewayRepositories } from '@octafuse/core';
import { authenticateAdminSession, type AdminIdentity } from './auth';
import { hasAdminPermission } from './admin-principal';
import { resolveEmployeePermissions } from './admin-rbac';
import { trackUpdateWork } from '@octafuse/core/lib/update-business';

export type RealtimeAuthorization = {
	check: () => Promise<boolean>;
};

export function employeeRealtimeAuthorization(
	identity: AdminIdentity, repositories: GatewayRepositories, username?: string,
): RealtimeAuthorization | undefined {
	if (identity.type !== 'employee') return undefined;
	return {
		async check() {
			const session = await authenticateAdminSession(identity.sessionHash, repositories, username);
			if (session?.type !== 'employee' || session.userId !== identity.userId) return false;
			const principal = await resolveEmployeePermissions(repositories, identity.userId);
			return !!principal && hasAdminPermission(principal, 'routes.write');
		},
	};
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
			if (stopped) return;
			const allowed = await trackUpdateWork(auth.check()).catch(() => false);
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
