import type { AdminBindings } from '../admin-env';
import type { AdminPrincipal } from '../admin-principal';
import type { GatewayRepositories } from '@octafuse/core';
import { adminAppVersion } from '../app-version';
import { buildMaintenanceConfigFromInput, invalidateMaintenanceModeCache, parseMaintenanceConfig, serializeMaintenanceConfig, type MaintenanceConfigInput } from '@octafuse/core/lib/maintenance-mode';
import { getMaintenanceStatusService } from '../services/admin/maintenance-service';
import { badRequest } from '../services/admin/errors';
import { sha256 } from '@octafuse/core/lib/update-control';
import { cloudflareConfig, cloudflareConfigFingerprint, MANUAL_UPDATE_URLS } from './cloudflare-config';
import { CloudflareUpdateStore, type CloudflareTask } from './cloudflare-update-store';
import { dispatchUpdate, resolveOfficialRelease } from './github-actions-client';
import { compareVersions } from './release-source';
import { UpdateError, UPDATE_UUID, validateInstallRequest, validatePrepareRequest, type UpdateStatus } from './types';

/** Update-specific D1 occupancy protection; leaves the existing maintenance service unchanged. */
export async function setCloudflareMaintenance(env: AdminBindings, repos: GatewayRepositories, body: unknown) {
	if (typeof body !== 'object' || body === null || Array.isArray(body)) throw badRequest('Request body must be a JSON object');
	let value: string;
	try { value = serializeMaintenanceConfig(buildMaintenanceConfigFromInput(body as MaintenanceConfigInput)); }
	catch (error) { throw badRequest(error instanceof Error ? error.message : 'Invalid maintenance config'); }
	const store = new CloudflareUpdateStore(env.DB!, env.OCTAFUSE_UPDATE_INSTANCE);
	await store.writeMaintenance(value);
	invalidateMaintenanceModeCache();
	return getMaintenanceStatusService(repos);
}

export async function cloudflareStatus(env: AdminBindings, result: UpdateStatus, id?: string, check = false) {
	result.deploymentMode = 'cloudflare'; result.manualUpdateUrl = MANUAL_UPDATE_URLS.cloudflare;
	result.executionProvider = null; result.capabilities = { prepare: false, install: false, observeLock: false };
	try { cloudflareConfig(env); result.enabled = true; result.executionProvider = 'github-actions'; result.preparationLevel = 'uploaded';
		result.capabilities = { prepare: true, install: true, observeLock: true }; } catch { /* discovery remains available */ }
	if (check || !env.DB) return result;
	// Read occupancy even after disabling integration. Disabling must never release a running operation.
	const control = (await new CloudflareUpdateStore(env.DB, env.OCTAFUSE_UPDATE_INSTANCE).load()).value;
	result.locked = Boolean(control.active); result.activeUpdateId = control.active?.id ?? null;
	const queryId = id ?? control.active?.id ?? control.latest;
	if (queryId) {
		const task = control.tasks[queryId];
		if (!task) throw new UpdateError(404, 'UPDATE_NOT_FOUND', 'Update not found.');
		result.update = task.record;
		if (task.record.state === 'running' && Date.now() - Date.parse(task.record.installationConfirmedAt || task.record.startedAt) > 45 * 60_000) result.update = { ...task.record,
			executionUncertain: true, manualReviewRequired: true, error: { code: 'UPDATE_RESULT_UNKNOWN', message: 'Execution requires operator verification. Occupancy is retained.' } };
	}
	return result;
}
export async function startCloudflarePhase(env: AdminBindings, principal: AdminPrincipal, body: unknown, mode: 'prepare' | 'install', id?: string) {
	if (principal.type !== 'console') throw new UpdateError(403, 'ADMIN_PERMISSION_DENIED', 'Only the console can start updates.');
	const config = cloudflareConfig(env); const store = new CloudflareUpdateStore(env.DB!, config.instance);
	const preparation = mode === 'prepare' ? validatePrepareRequest(body) : null;
	const confirmation = mode === 'install' ? validateInstallRequest(body) : null;
	const updateId = preparation?.updateId ?? id!;
	if (!UPDATE_UUID.test(updateId)) throw new UpdateError(400, 'UPDATE_INVALID_REQUEST', 'Invalid UUID.');
	const prior = (await store.load()).value.tasks[updateId];
	if (prior) {
		if (preparation && preparation.targetVersion !== prior.record.targetVersion) throw new UpdateError(400, 'UPDATE_INVALID_REQUEST', 'UUID belongs to another target.');
		if (confirmation && confirmation.preparedFingerprint !== prior.record.preparedFingerprint) throw new UpdateError(409, 'UPDATE_PREPARATION_REQUIRED', 'Prepared fingerprint changed.');
		if (mode === 'prepare' || prior.record.mode === 'install') return prior.record;
	}
	const fingerprint = await cloudflareConfigFingerprint(env);
	let commit = prior?.sourceCommit;
	if (preparation) {
		if (compareVersions(preparation.targetVersion, adminAppVersion) <= 0) throw new UpdateError(400, 'UPDATE_INVALID_REQUEST', 'Only newer stable releases can be prepared.');
		commit = await resolveOfficialRelease(env, preparation.targetVersion);
	} else if (!prior?.prepared || prior.record.state !== 'ready' || Date.parse(prior.prepared.expiresAt) <= Date.now() || prior.configFingerprint !== fingerprint || prior.record.previousVersion !== adminAppVersion) {
		throw new UpdateError(409, 'UPDATE_PREPARATION_REQUIRED', 'Preparation expired or deployment configuration changed.');
	}
	const maintenance = await store.maintenanceRaw();
	if (!preparation && parseMaintenanceConfig(maintenance).enabled && !confirmation!.maintenanceTakeoverConfirmed) throw new UpdateError(409, 'UPDATE_MAINTENANCE_TAKEOVER_REQUIRED', 'Confirm takeover of current maintenance.');
	const record = await store.mutate(control => {
		if (control.active) throw new UpdateError(409, 'UPDATE_IN_PROGRESS', 'An update or unresolved occupancy exists.', control.active.id);
		if (mode === 'prepare' && control.tasks[updateId]) throw new UpdateError(409, 'UPDATE_WRITE_CONFLICT', 'Query the original operation.', updateId);
		const now = new Date().toISOString();
		if (preparation) {
			for (const [key, task] of Object.entries(control.tasks)) if ((key !== control.latest && ['failed', 'succeeded'].includes(task.record.state) && !task.record.manualReviewRequired) ||
				(task.record.state === 'ready' && Date.parse(task.record.expiresAt || '') <= Date.now())) delete control.tasks[key];
			if (Object.keys(control.tasks).length >= 8) throw new UpdateError(409, 'UPDATE_STATE_FULL', 'Resolve retained preparations before continuing.');
			control.tasks[updateId] = { sourceCommit: commit!, configFingerprint: fingerprint, controllerSha: config.controllerSha, revision: 0, challenge: crypto.randomUUID(),
				record: { updateId, targetVersion: preparation.targetVersion, previousVersion: adminAppVersion, deploymentMode: 'cloudflare', state: 'running', mode, phase: 'preparation', step: 'queued', owner: 'admin', startedAt: now,
					maintenanceState: parseMaintenanceConfig(maintenance).enabled ? 'enabled' : 'disabled', error: null } };
		} else {
			const task = control.tasks[updateId];
			if (!task || task.record.state !== 'ready' || task.record.preparedFingerprint !== confirmation!.preparedFingerprint) throw new UpdateError(409, 'UPDATE_PREPARATION_REQUIRED', 'Preparation changed.');
			task.confirmation = confirmation!; task.maintenanceSnapshot = maintenance ?? undefined; task.run = undefined; task.lastMessage = undefined; task.revision++;
			task.challenge = crypto.randomUUID();
			task.record = { ...task.record, state: 'running', mode, step: 'queued', owner: 'admin', phase: 'preparation', installationConfirmedAt: now, error: null, executionUncertain: false };
		}
		control.latest = updateId; control.active = { id: updateId, mode };
		return control.tasks[updateId].record;
	});
	try { await dispatchUpdate(env, updateId, mode); }
	catch { throw new UpdateError(503, 'UPDATE_START_UNKNOWN', 'Workflow startup cannot be confirmed. Query the original update; occupancy is retained.', updateId); }
	return record;
}

export function requireCloudflareTask(task: CloudflareTask | undefined, id: string) {
	if (!task) throw new UpdateError(404, 'UPDATE_NOT_FOUND', 'Update not found.', id);
	return task;
}
export async function preparedFingerprint(prepared: unknown) { return sha256(JSON.stringify(prepared)); }
