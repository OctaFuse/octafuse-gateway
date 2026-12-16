import type { GatewayRepositories } from '@octafuse/core';
import type { AdminBindings } from '@/lib/admin-env';
import type { AdminPrincipal } from '@/lib/admin-principal';
import { parseAdminPermissions } from '@/lib/admin-principal';
import { adminAppVersion } from '@/lib/app-version';
import { getMaintenanceStatusService } from './maintenance-service';
import { compareVersions, releaseStatus } from '@/lib/updates/release-source';
import { UPDATE_UUID, UPDATE_MAINTENANCE_INPUT, UpdateError, validatePrepareRequest, validateInstallRequest, type UpdateRecord, type UpdateStatus } from '@/lib/updates/types';
import { cloudflareStatus, startCloudflarePhase } from '@/lib/updates/cloudflare-provider';
import { CloudflareUpdateStore } from '@/lib/updates/cloudflare-update-store';
import { MANUAL_UPDATE_URLS } from '@/lib/updates/cloudflare-config';
import { cloudflareReleaseStatus } from '@/lib/updates/cloudflare-release-cache';

export function isNodeUpdateRuntime(bindings: AdminBindings) {
	return !bindings.DB && !bindings.ASSETS && typeof process !== 'undefined' && process.release?.name === 'node';
}
async function files(bindings: AdminBindings) {
	if (!isNodeUpdateRuntime(bindings)) throw new UpdateError(409, 'UPDATE_NOT_AVAILABLE', 'Docker updates require the Node runtime.');
	return import('../../updates/update-files-node');
}
export async function isUpdateKey(repos: GatewayRepositories, bindings: AdminBindings, principal: AdminPrincipal): Promise<boolean> {
	if (principal.type !== 'api_key' || !isNodeUpdateRuntime(bindings)) return false;
	try {
		const f = await files(bindings);
		const row = await repos.adminAccess.getActiveApiKeyBySecret(await f.updateKey(f.updateConfig()));
		const permissions = row ? parseAdminPermissions(row.permissionsJson) : [];
		return row?.id === principal.keyId && permissions.length === 2 && permissions.includes('config.read') && permissions.includes('config.write');
	} catch { return false; }
}
export async function maintenanceUpdateGuard(repos: GatewayRepositories, bindings: AdminBindings, principal: AdminPrincipal, id: string | undefined, body: unknown) {
	if (bindings.DB) {
		const control = (await new CloudflareUpdateStore(bindings.DB, bindings.OCTAFUSE_UPDATE_INSTANCE).load()).value;
		if (control.active) throw new UpdateError(409, 'UPDATE_OWNS_MAINTENANCE', 'Maintenance is controlled by an active Cloudflare update.', control.active.id);
		return;
	}
	if (!isNodeUpdateRuntime(bindings)) return;
	const f = await files(bindings);
	// Do not treat a disabled feature as authorization to ignore an existing lock.
	if (!process.env.OCTAFUSE_UPDATE_HOME) return;
	let config;
	try { config = f.updateConfig(); } catch {
		// A partially removed integration must be repaired on the host before maintenance can be changed.
		const { lstat } = await import('node:fs/promises');
		try { await lstat(`${process.env.OCTAFUSE_UPDATE_HOME}/updates/active.lock`); }
		catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
		throw new UpdateError(409, 'UPDATE_OWNS_MAINTENANCE', 'An unresolved update controls maintenance. Inspect the host.');
	}
	const lock = await f.activeLock(config);
	if (!lock) return;
	if (lock.updateId && lock.updateId === id && await isUpdateKey(repos, bindings, principal)) {
		const status = await f.readStatus(config, id);
		if (status.state === 'running' && status.owner === 'helper' && status.mode === 'install') {
			if (status.step === 'disabling_maintenance' && body && typeof body === 'object' && Object.keys(body).length === 1 && (body as { enabled?: unknown }).enabled === false) return;
			if (status.step === 'enabling_maintenance' && body && typeof body === 'object' && !Array.isArray(body)) {
				const b = body as Record<string, unknown>;
				const messages = b.messages as Record<string, unknown> | undefined;
				if (Object.keys(b).sort().join() === Object.keys(UPDATE_MAINTENANCE_INPUT).sort().join() && b.enabled === true && b.block_admin_writes === true && b.message === UPDATE_MAINTENANCE_INPUT.message && messages && Object.keys(messages).sort().join() === 'en,ja,ko,zh' && Object.entries(UPDATE_MAINTENANCE_INPUT.messages).every(([lang, text]) => messages[lang] === text)) return;
			}
		}
	}
	throw new UpdateError(409, 'UPDATE_OWNS_MAINTENANCE', 'Maintenance is controlled by the active update. Inspect and resolve its lock first.', lock.updateId ?? undefined);
}
export async function maintenanceUpdateOwned(bindings: AdminBindings): Promise<boolean> {
	if (bindings.DB) return Boolean((await new CloudflareUpdateStore(bindings.DB, bindings.OCTAFUSE_UPDATE_INSTANCE).load()).value.active);
	if (!isNodeUpdateRuntime(bindings) || !process.env.OCTAFUSE_UPDATE_HOME) return false;
	const { lstat } = await import('node:fs/promises');
	try { await lstat(`${process.env.OCTAFUSE_UPDATE_HOME}/updates/active.lock`); return true; }
	catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
}
export async function getUpdateStatus(repos: GatewayRepositories, bindings: AdminBindings, principal: AdminPrincipal, id?: string, check = false): Promise<UpdateStatus> {
	if (principal.type !== 'console' && (check || !await isUpdateKey(repos, bindings, principal))) throw new UpdateError(403, 'ADMIN_PERMISSION_DENIED', 'Console access or the dedicated update key is required.');
	const release = check && bindings.DB ? await cloudflareReleaseStatus(bindings.DB) : await releaseStatus(check);
	const result: UpdateStatus = { enabled: false, adminVersion: adminAppVersion, ...release, update: null, locked: false, activeUpdateId: null,
		deploymentMode: isNodeUpdateRuntime(bindings) ? 'docker' : bindings.DB || bindings.ASSETS ? 'cloudflare' : 'unknown',
		executionProvider: null, manualUpdateUrl: isNodeUpdateRuntime(bindings) ? MANUAL_UPDATE_URLS.docker : MANUAL_UPDATE_URLS.cloudflare,
		capabilities: { prepare: false, install: false, observeLock: false } };
	if (id && !UPDATE_UUID.test(id)) throw new UpdateError(400, 'UPDATE_INVALID_REQUEST', 'Invalid update UUID.');
	if (!isNodeUpdateRuntime(bindings)) return cloudflareStatus(bindings, result, id, check);
	const f = await files(bindings);
	let config;
	try { config = f.updateConfig(); } catch { return result; }
	result.enabled = true;
	result.executionProvider = 'docker-helper'; result.capabilities = { prepare: true, install: true, observeLock: true };
	// Version discovery must not inspect containers, credentials, locks or disk space.
	if (check) return result;
	const lock = await f.activeLock(config);
	result.locked = Boolean(lock);
	result.activeUpdateId = lock?.updateId ?? null;
	const latest = await f.readJson<{ updateId: string }>(`${config.home}/updates/latest.json`);
	const queryId = id ?? lock?.updateId ?? (latest && UPDATE_UUID.test(latest.updateId) ? latest.updateId : undefined);
	if (queryId) result.update = await f.readStatus(config, queryId);
	if (result.update?.state === 'running' && (result.update.owner === 'helper' || result.update.executionUncertain)) {
		try {
			const { UpdateDockerClient } = await import('../../updates/docker-client-node');
			const docker = new UpdateDockerClient(config);
			await docker.connect();
			const container = await docker.helper(result.update.updateId, result.update.mode ?? 'prepare');
			if (container.State.Running) result.update = { ...result.update, executionUncertain: false };
			if (!container.State.Running && container.State.Status === 'created' && result.update.owner === 'admin') result.update = { ...result.update, executionUncertain: false };
			else if (!container.State.Running) result.update = { ...result.update, executionUncertain: true, manualReviewRequired: true,
				error: { code: 'UPDATE_EXECUTION_INTERRUPTED', message: 'Helper has exited; result requires host verification.' } };
		} catch { result.update = { ...result.update, executionUncertain: true, error: { code: 'UPDATE_RESULT_UNKNOWN', message: 'Helper state cannot be confirmed. Inspect the host.' } }; }
	}
	return result;
}

/** Protocol 1's one-click installer is deliberately unavailable to old browser code. */
export async function startUpdate(_repos: GatewayRepositories, _bindings: AdminBindings, principal: AdminPrincipal, _body: unknown): Promise<never> {
	if (principal.type !== 'console') throw new UpdateError(403, 'ADMIN_PERMISSION_DENIED', 'Only the console can start updates.');
	throw new UpdateError(409, 'UPDATE_CLIENT_UPGRADE_REQUIRED', 'Refresh the page to download first and explicitly confirm installation.');
}
async function startPhase(repos: GatewayRepositories, bindings: AdminBindings, principal: AdminPrincipal, body: unknown, mode: 'prepare' | 'install', installId?: string) {
	if (principal.type !== 'console') throw new UpdateError(403, 'ADMIN_PERMISSION_DENIED', 'Only the console can prepare or install updates.');
	if (!isNodeUpdateRuntime(bindings)) return startCloudflarePhase(bindings, principal, body, mode, installId);
	const preparation = mode === 'prepare' ? validatePrepareRequest(body) : null;
	const confirmation = mode === 'install' ? validateInstallRequest(body) : null;
	const id = preparation?.updateId ?? installId!;
	if (!UPDATE_UUID.test(id)) throw new UpdateError(400, 'UPDATE_INVALID_REQUEST', 'Invalid update UUID.');
	const f = await files(bindings);
	const config = f.updateConfig();
	const { mkdir } = await import('node:fs/promises');
	const path = await import('node:path');
	const dir = f.taskDir(config, id);
	const existing = async () => {
		const saved = await f.readJson<{ targetVersion: string }>(path.join(dir, 'request.json'));
		if (!saved) return null;
		if (preparation && saved.targetVersion !== preparation.targetVersion) throw new UpdateError(400, 'UPDATE_INVALID_REQUEST', 'This UUID belongs to another target.');
		return f.readStatus(config, id);
	};
	const prior = await existing();
	if (mode === 'prepare' && prior) return prior;
	if (mode === 'install' && prior?.preparedFingerprint && prior.preparedFingerprint !== confirmation!.preparedFingerprint) throw new UpdateError(400, 'UPDATE_INVALID_REQUEST', 'Installation fingerprint does not match this preparation.');
	if (mode === 'install' && prior?.mode === 'install') return prior;
	if (mode === 'install' && prior?.state !== 'ready') throw new UpdateError(409, 'UPDATE_PREPARATION_REQUIRED', 'Download and prepare the update first.');
	await f.acquireLock(config, id);
	let record: UpdateRecord | null = null;
	let created = false;
	let createAttempted = false;
	let startAttempted = false;
	let docker: InstanceType<(typeof import('../../updates/docker-client-node'))['UpdateDockerClient']> | null = null;
	try {
		const current = await existing();
		if (mode === 'prepare' && current) { await f.releaseLock(config, id); return current; }
		if (mode === 'install' && current?.mode === 'install') { await f.releaseLock(config, id); return current; }
		await f.checkFiles(config);
		const key = await repos.adminAccess.getActiveApiKeyBySecret(await f.updateKey(config));
		if (!key || !await isUpdateKey(repos, bindings, { type: 'api_key', id: `admin_key:${key.id}`, keyId: key.id, permissions: [] })) throw new Error('Invalid dedicated integration key');
		const { UpdateDockerClient } = await import('../../updates/docker-client-node');
		docker = new UpdateDockerClient(config); await docker.connect();
		const deployment = await docker.preflight();
		if (deployment.version !== adminAppVersion) throw new Error('Current versions do not match the running admin');
		const maintenance = await getMaintenanceStatusService(repos);
		if (preparation) {
			if (compareVersions(preparation.targetVersion, adminAppVersion) <= 0) throw new UpdateError(400, 'UPDATE_INVALID_REQUEST', 'Only newer stable versions can be prepared.');
			const release = await releaseStatus(true);
			if (release.checkError || release.availableRelease?.version !== preparation.targetVersion) throw new UpdateError(400, 'UPDATE_INVALID_REQUEST', 'Check the official stable release first.');
			await mkdir(dir, { mode: 0o700 });
			await f.atomicJson(path.join(dir, 'request.json'), { ...preparation, previousVersion: adminAppVersion, helperImageId: deployment.helperImageId });
			record = { ...preparation, previousVersion: adminAppVersion, state: 'running', step: 'preparing', mode, phase: 'preparation', owner: 'admin',
				maintenanceState: maintenance.config.enabled ? 'enabled' : 'disabled', startedAt: new Date().toISOString(), error: null };
			await f.snapshotFiles(config, id);
		} else {
			const prepared = await f.preparedUpdate(config, id);
			if (prepared.fingerprint !== confirmation!.preparedFingerprint || !Number.isFinite(Date.parse(prepared.expiresAt)) || Date.parse(prepared.expiresAt) <= Date.now() || prepared.previousVersion !== adminAppVersion || prepared.configFingerprint !== await f.deploymentFingerprint(config)) throw new UpdateError(409, 'UPDATE_PREPARATION_REQUIRED', 'Prepared update expired or the deployment changed. Prepare again.');
			await docker.verifyImages(prepared.images);
			const prepareContainer = await docker.helper(id, 'prepare');
			if (prepareContainer.State.Running || prepareContainer.State.Status !== 'exited') throw new UpdateError(409, 'UPDATE_IN_PROGRESS', 'Preparation container has not exited yet. Retry shortly.', id);
			if (maintenance.config.enabled && !confirmation!.maintenanceTakeoverConfirmed) throw new UpdateError(409, 'UPDATE_MAINTENANCE_TAKEOVER_REQUIRED', 'Confirm takeover of current maintenance; success will restore service.');
			const confirmationRecord = { ...confirmation, updateId: id, maintenance: maintenance.config, confirmedAt: new Date().toISOString() };
			await f.atomicJson(path.join(dir, 'installation.json'), confirmationRecord);
			await f.atomicJson(path.join(dir, 'maintenance.previous.json'), maintenance.config);
			record = { ...current!, state: 'running', step: 'install_prechecking', mode, phase: 'preparation', owner: 'admin',
				installationConfirmedAt: confirmationRecord.confirmedAt, maintenanceState: maintenance.config.enabled ? 'enabled' : 'disabled', error: null, finishedAt: undefined, executionUncertain: false };
		}
		await f.atomicJson(path.join(dir, 'status.json'), record);
		await f.atomicJson(path.join(config.home, 'updates/latest.json'), { updateId: id });
		createAttempted = true;
		const container = await docker.create(id, deployment.helperImageId, mode); created = true;
		record.helperContainerId = container.Id; record.executionUncertain = true;
		await f.atomicJson(path.join(dir, 'status.json'), record);
		startAttempted = true; await docker.start(id, mode);
		return record; // helper is now the sole writer
	} catch (error) {
		if ((createAttempted || startAttempted) && docker) {
			try {
				const container = await docker.helper(id, mode);
				if (container.State.Status !== 'created') return await f.readStatus(config, id);
				created = true;
			} catch {
				throw new UpdateError(503, 'UPDATE_START_FAILED', 'Tool creation or startup cannot be confirmed. Lock retained for host verification.', id);
			}
		}
		if (created && docker) await docker.removeUnstarted(id, mode);
		if (record) await f.atomicJson(path.join(dir, 'status.json'), { ...record, state: 'failed', executionUncertain: false, finishedAt: new Date().toISOString(), error: {
			code: error instanceof UpdateError ? error.code : 'UPDATE_START_FAILED', message: error instanceof UpdateError ? error.message : 'Update preparation or launch failed. Inspect Docker integration and deployment files.' } });
		await f.releaseLock(config, id);
		if (error instanceof UpdateError) throw error;
		throw new UpdateError(503, 'UPDATE_START_FAILED', 'Update preparation or launch failed. Inspect Docker integration and deployment files.', record ? id : undefined);
	}
}
export const prepareUpdate = (repos: GatewayRepositories, bindings: AdminBindings, principal: AdminPrincipal, body: unknown) => startPhase(repos, bindings, principal, body, 'prepare');
export const installUpdate = (repos: GatewayRepositories, bindings: AdminBindings, principal: AdminPrincipal, id: string, body: unknown) => startPhase(repos, bindings, principal, body, 'install', id);
