import type { AdminBindings } from '../admin-env';
import { UpdateError } from './types';
import { sha256 } from '@octafuse/core/lib/update-control';

export const UPDATE_WORKFLOW = 'octafuse-cloudflare-update.yml';
export const MANUAL_UPDATE_URLS = {
	docker: 'https://github.com/OctaFuse/octafuse-gateway/blob/main/docs/operators/deployment/docker-update.md',
	cloudflare: 'https://github.com/OctaFuse/octafuse-gateway/blob/main/docs/operators/deployment/cloudflare-update.md',
	unknown: 'https://github.com/OctaFuse/octafuse-gateway/blob/main/docs/operators/deployment/README.md',
};
export function cloudflareConfig(env: AdminBindings) {
	const { OCTAFUSE_UPDATE_INSTANCE: instance, OCTAFUSE_UPDATE_REPOSITORY: repository, OCTAFUSE_UPDATE_WORKFLOW_REF: ref,
		OCTAFUSE_UPDATE_WORKFLOW_SHA: controllerSha, OCTAFUSE_UPDATE_CONFIG_REVISION: revision } = env;
	if (!env.DB || env.OCTAFUSE_UPDATE_PROVIDER !== 'cloudflare' || env.OCTAFUSE_UPDATE_ENABLED !== 'true' ||
		!instance || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(instance) || !repository || !/^[a-zA-Z0-9][\w-]*\/[a-zA-Z0-9][\w.-]*$/.test(repository) ||
		!ref || !/^[a-zA-Z0-9][\w./-]{0,99}$/.test(ref) || ref.includes('..') || ref.endsWith('/') || !controllerSha || !/^[a-f0-9]{40}$/.test(controllerSha) ||
		!revision || !/^[\w.-]{1,80}$/.test(revision) || !env.OCTAFUSE_UPDATE_GITHUB_TOKEN || (env.OCTAFUSE_UPDATE_CONTROL_SECRET?.length ?? 0) < 32) {
		throw new UpdateError(409, 'UPDATE_NOT_AVAILABLE', 'Cloudflare update integration is not configured.');
	}
	return { instance, repository, ref, controllerSha, revision };
}
export async function cloudflareConfigFingerprint(env: AdminBindings) {
	return sha256(JSON.stringify(cloudflareConfig(env)));
}
