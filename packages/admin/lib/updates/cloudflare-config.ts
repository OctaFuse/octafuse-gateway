import type { AdminBindings } from '../admin-env';
import { UpdateError } from './types';
import { sha256 } from '@octafuse/core/lib/update-control';
export const MANUAL_UPDATE_URLS = {
	docker: 'https://github.com/OctaFuse/octafuse-gateway/blob/main/docs/operators/deployment/docker.md',
	cloudflare:
		'https://github.com/OctaFuse/octafuse-gateway/blob/main/docs/operators/deployment/cloudflare-update.md',
	unknown: 'https://github.com/OctaFuse/octafuse-gateway/blob/main/docs/operators/deployment/README.md',
};
export function cloudflareConfig(env: AdminBindings) {
	const instance = env.OCTAFUSE_UPDATE_INSTANCE,
		executorId = env.OCTAFUSE_UPDATE_EXECUTOR_ID,
		revision = env.OCTAFUSE_UPDATE_CONFIG_REVISION;
	if (
		!env.DB ||
		env.OCTAFUSE_UPDATE_PROVIDER !== 'cloudflare' ||
		env.OCTAFUSE_UPDATE_ENABLED !== 'true' ||
		env.OCTAFUSE_UPDATE_STRATEGY !== 'workers-gradual' ||
		env.OCTAFUSE_UPDATE_CONTROL_PROTOCOL !== '2' ||
		!instance ||
		!/^[a-z0-9][a-z0-9-]{0,39}$/.test(instance) ||
		!executorId ||
		!/^[a-zA-Z0-9_-]{1,64}$/.test(executorId) ||
		!revision ||
		!/^[\w.-]{1,80}$/.test(revision) ||
		(env.OCTAFUSE_UPDATE_CONTROL_SECRET?.length ?? 0) < 32 ||
		!env.UPDATE_STATIC_ARCHIVE
		|| (env.OCTAFUSE_UPDATE_BUSINESS_PROTOCOL !== undefined && env.OCTAFUSE_UPDATE_BUSINESS_PROTOCOL !== 'counter-v1')
	)
		throw new UpdateError(
			409,
			'UPDATE_NOT_AVAILABLE',
			'Configure the independent CLI, control protocol 2 and static archive for this deployment.'
		);
	return { instance, executorId, revision, strategy: 'workers-gradual' as const,
		...(env.OCTAFUSE_UPDATE_BUSINESS_PROTOCOL ? { businessProtocol: env.OCTAFUSE_UPDATE_BUSINESS_PROTOCOL } : {}) };
}
export async function cloudflareConfigFingerprint(env: AdminBindings) {
	return sha256(JSON.stringify(cloudflareConfig(env)));
}
