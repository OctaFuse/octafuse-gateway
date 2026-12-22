import type { GatewayRepositories } from '@octafuse/core';
import type { AdminBindings } from '@/lib/admin-env';
import type { AdminPrincipal } from '@/lib/admin-principal';
import { adminAppVersion } from '@/lib/app-version';
import { releaseStatus } from '@/lib/updates/release-source';
import { UPDATE_UUID, UpdateError, type UpdateStatus } from '@/lib/updates/types';
import { cloudflareStatus, startCloudflarePhase } from '@/lib/updates/cloudflare-provider';
import { CloudflareUpdateStore } from '@/lib/updates/cloudflare-update-store';
import { MANUAL_UPDATE_URLS } from '@/lib/updates/cloudflare-config';
import { cloudflareReleaseStatus } from '@/lib/updates/cloudflare-release-cache';

function deploymentMode(bindings: AdminBindings): 'docker' | 'cloudflare' | 'unknown' {
	if (bindings.DB || bindings.ASSETS) return 'cloudflare';
	return typeof process !== 'undefined' && process.release?.name === 'node' ? 'docker' : 'unknown';
}

export async function maintenanceUpdateOwned(bindings: AdminBindings): Promise<boolean> {
	if (!bindings.DB) return false;
	return Boolean((await new CloudflareUpdateStore(bindings.DB, bindings.OCTAFUSE_UPDATE_INSTANCE).load()).value.active);
}

/** Node deployments retain discovery; installation is available through the Cloudflare provider. */
export async function getUpdateStatus(_repos: GatewayRepositories, bindings: AdminBindings, principal: AdminPrincipal, id?: string, check = false): Promise<UpdateStatus> {
	if (principal.type !== 'console') throw new UpdateError(403, 'ADMIN_PERMISSION_DENIED', 'Only the console can inspect updates.');
	if (id && !UPDATE_UUID.test(id)) throw new UpdateError(400, 'UPDATE_INVALID_REQUEST', 'Invalid update UUID.');
	const mode = deploymentMode(bindings);
	const release = mode === 'cloudflare' ? await cloudflareReleaseStatus(check) : await releaseStatus(check);
	const result: UpdateStatus = {
		enabled: false, adminVersion: adminAppVersion, ...release, update: null, locked: false, activeUpdateId: null,
		deploymentMode: mode, executionProvider: null, manualUpdateUrl: MANUAL_UPDATE_URLS[mode],
		capabilities: { prepare: false, install: false, observeLock: false },
	};
	return mode === 'cloudflare' ? cloudflareStatus(bindings, result, id, check) : result;
}

/** Reject stale one-click clients; preparing never constitutes installation consent. */
export async function startUpdate(_repos: GatewayRepositories, _bindings: AdminBindings, principal: AdminPrincipal, _body: unknown): Promise<never> {
	if (principal.type !== 'console') throw new UpdateError(403, 'ADMIN_PERMISSION_DENIED', 'Only the console can start updates.');
	throw new UpdateError(409, 'UPDATE_CLIENT_UPGRADE_REQUIRED', 'Refresh the page to prepare first and explicitly confirm installation.');
}

async function startPhase(bindings: AdminBindings, principal: AdminPrincipal, body: unknown, mode: 'prepare' | 'install', installId?: string) {
	if (principal.type !== 'console') throw new UpdateError(403, 'ADMIN_PERMISSION_DENIED', 'Only the console can prepare or install updates.');
	if (!bindings.DB) throw new UpdateError(409, 'UPDATE_NOT_AVAILABLE', 'In-app updates require a configured Cloudflare deployment.');
	return startCloudflarePhase(bindings, principal, body, mode, installId);
}

export const prepareUpdate = (_repos: GatewayRepositories, bindings: AdminBindings, principal: AdminPrincipal, body: unknown) => startPhase(bindings, principal, body, 'prepare');
export const installUpdate = (_repos: GatewayRepositories, bindings: AdminBindings, principal: AdminPrincipal, id: string, body: unknown) => startPhase(bindings, principal, body, 'install', id);
