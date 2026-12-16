import type { AdminBindings } from '../admin-env';
import { buildMaintenanceConfigFromInput, serializeMaintenanceConfig, parseMaintenanceConfig, invalidateMaintenanceModeCache } from '@octafuse/core/lib/maintenance-mode';
import { sha256, verifyUpdateRequest } from '@octafuse/core/lib/update-control';
import { adminAppVersion } from '../app-version';
import { CloudflareUpdateStore, type CloudflarePrepared, type CloudflareTask } from './cloudflare-update-store';
import { cloudflareConfig } from './cloudflare-config';
import { preparedFingerprint, requireCloudflareTask } from './cloudflare-provider';
import { verifyRunner } from './github-actions-client';
import { UPDATE_UUID, UpdateError, UPDATE_MAINTENANCE_INPUT } from './types';
import { updateErrorResponse } from './error-response';

const steps = {
	prepare: ['queued', 'checking_source', 'building', 'planning', 'uploading', 'awaiting_confirmation'],
	install: ['queued', 'install_prechecking', 'enabling_maintenance', 'migrating', 'activating', 'verifying', 'disabling_maintenance', 'confirming_recovery', 'done'],
} as const;
interface Message { updateId: string; mode: 'prepare' | 'install'; runId: string; runAttempt: string; epoch?: string; revision?: number; messageId: string; step?: string; prepared?: CloudflarePrepared; outcome?: 'ready' | 'succeeded' | 'failed'; enabled?: boolean }
export function validateCloudflarePrepared(value: CloudflarePrepared | undefined, task: CloudflareTask): asserts value is CloudflarePrepared {
	const uuid = UPDATE_UUID;
	if (!value || value.controlProtocol !== 1 || value.sourceCommit !== task.sourceCommit || value.configFingerprint !== task.configFingerprint ||
		![value.proxyVersionId, value.adminVersionId, value.proxyDeploymentId, value.adminDeploymentId].every(s => typeof s === 'string' && uuid.test(s)) ||
		!/^[a-f0-9]{64}$/.test(value.planFingerprint) || !/^[a-f0-9]{64}$/.test(value.artifactDigest) || !/^[1-9]\d{0,19}$/.test(value.artifactId) ||
		!Number.isFinite(Date.parse(value.preparedAt)) || Date.parse(value.preparedAt) > Date.now() + 120_000 || Date.parse(value.expiresAt) <= Date.now() || Date.parse(value.expiresAt) - Date.parse(value.preparedAt) !== 86_400_000) {
		throw new UpdateError(400, 'UPDATE_INVALID_EVIDENCE', 'Prepared version evidence cannot be verified.');
	}
}
export async function handleCloudflareControl(request: Request, env: AdminBindings, action: string): Promise<Response> {
	try {
		if (!['claim', 'checkpoint', 'maintenance', 'complete'].includes(action) || request.method !== 'POST') return new Response(null, { status: 404 });
		const config = cloudflareConfig(env);
		if (Number(request.headers.get('Content-Length') || 0) > 24_000) throw new UpdateError(413, 'UPDATE_INVALID_REQUEST', 'Request too large.');
		const raw = await request.text();
		if (raw.length > 24_000) throw new UpdateError(413, 'UPDATE_INVALID_REQUEST', 'Request too large.');
		if (!await verifyUpdateRequest(env.OCTAFUSE_UPDATE_CONTROL_SECRET, request, config.instance, raw)) throw new UpdateError(403, 'UPDATE_RUNNER_DENIED', 'Invalid execution signature.');
		const message = JSON.parse(raw) as Message;
		if (!message || !UPDATE_UUID.test(message.updateId) || !UPDATE_UUID.test(message.messageId) || !['prepare', 'install'].includes(message.mode)) throw new UpdateError(400, 'UPDATE_INVALID_REQUEST', 'Invalid execution message.');
		const store = new CloudflareUpdateStore(env.DB!, config.instance);
		const initial = (await store.load()).value;
		const task = requireCloudflareTask(initial.tasks[message.updateId], message.updateId);
		const digest = await sha256(raw);
		if (task.lastMessage?.id === message.messageId) {
			if (task.lastMessage.digest !== digest) throw new UpdateError(409, 'UPDATE_WRITE_CONFLICT', 'Message content changed.');
			return Response.json({ success: true, data: task }, { headers: { 'Cache-Control': 'no-store' } });
		}
		if (initial.active?.id !== message.updateId || initial.active.mode !== message.mode || task.record.state !== 'running') throw new UpdateError(409, 'UPDATE_RUNNER_DENIED', 'Execution no longer owns this operation.');
		if (action === 'claim') {
			if (task.run) {
				if (task.run.id !== message.runId || task.run.attempt !== message.runAttempt) throw new UpdateError(409, 'UPDATE_RUNNER_DENIED', 'Another runner already claimed execution.');
				return Response.json({ success: true, data: task }, { headers: { 'Cache-Control': 'no-store' } });
			}
			await verifyRunner(env, message.runId, message.runAttempt, task.controllerSha);
		} else if (!task.run || task.run.id !== message.runId || task.run.attempt !== message.runAttempt || task.run.epoch !== message.epoch || task.revision !== message.revision) {
			throw new UpdateError(409, 'UPDATE_RUNNER_DENIED', 'Execution identity or revision changed.');
		}
		let preparedHash: string | undefined;
		if (action === 'complete' && message.outcome === 'ready') { validateCloudflarePrepared(message.prepared, task); preparedHash = await preparedFingerprint(message.prepared); }
		let maintenanceWrite: { expected?: string | null; value: string } | undefined;
		if (action === 'maintenance') {
			if (message.mode !== 'install' || typeof message.enabled !== 'boolean' || task.record.step !== (message.enabled ? 'enabling_maintenance' : 'disabling_maintenance')) throw new UpdateError(409, 'UPDATE_RUNNER_DENIED', 'Maintenance action is not allowed in this phase.');
			const previous = await store.maintenanceRaw();
			if (message.enabled && previous !== (task.maintenanceSnapshot ?? null)) throw new UpdateError(409, 'UPDATE_PREPARATION_REQUIRED', 'Maintenance changed after confirmation.');
			const value = serializeMaintenanceConfig(buildMaintenanceConfigFromInput(message.enabled ? UPDATE_MAINTENANCE_INPUT : { enabled: false }));
			maintenanceWrite = { expected: previous, value };
		}
		if (action === 'complete' && message.outcome === 'succeeded' && (message.mode !== 'install' || task.record.step !== 'confirming_recovery' || parseMaintenanceConfig(await store.maintenanceRaw()).enabled || task.record.targetVersion.replace(/^v/, '') !== adminAppVersion)) {
			throw new UpdateError(409, 'UPDATE_RECOVERY_UNCONFIRMED', 'Recovery or actual admin version has not been confirmed.');
		}
		const result = await store.mutate(control => {
			const current = requireCloudflareTask(control.tasks[message.updateId], message.updateId);
			if (control.active?.id !== message.updateId || control.active.mode !== message.mode || current.revision !== task.revision) throw new UpdateError(409, 'UPDATE_WRITE_CONFLICT', 'Execution state changed.');
			const record = current.record; const now = new Date().toISOString();
			if (action === 'claim') { if (current.run) throw new UpdateError(409, 'UPDATE_WRITE_CONFLICT', 'Runner already registered.'); current.run = { id: message.runId, attempt: message.runAttempt, epoch: crypto.randomUUID() }; record.owner = 'runner'; }
			else if (action === 'checkpoint') {
				const order: readonly string[] = steps[message.mode];
				if (order.indexOf(message.step || '') !== order.indexOf(record.step) + 1) throw new UpdateError(409, 'UPDATE_INVALID_PHASE', 'Execution cannot skip or rewind phases.');
				if (record.step === 'enabling_maintenance' && record.maintenanceState !== 'enabled') throw new UpdateError(409, 'UPDATE_INVALID_PHASE', 'Maintenance must be confirmed first.');
				record.step = message.step as typeof record.step;
				if (record.step === 'enabling_maintenance') { record.phase = 'cutover'; record.maintenanceEnableRequestedAt = now; record.maintenanceState = 'unknown'; }
				if (record.step === 'disabling_maintenance') record.phase = 'recovery';
			} else if (action === 'maintenance') { record.maintenanceState = message.enabled ? 'enabled' : 'disabled'; if (message.enabled) record.maintenanceEnabledAt = now; else record.maintenanceDisabledAt = now; }
			else if (action === 'complete') {
				if (message.outcome === 'ready' && message.mode === 'prepare' && record.step === 'uploading') {
					current.prepared = message.prepared; record.preparedFingerprint = preparedHash; record.preparedAt = message.prepared!.preparedAt; record.expiresAt = message.prepared!.expiresAt;
					record.state = 'ready'; record.step = 'awaiting_confirmation'; record.phase = 'confirmation'; control.active = null;
				} else if (message.outcome === 'succeeded' && message.mode === 'install' && record.step === 'confirming_recovery') {
					if (record.maintenanceState !== 'disabled') throw new UpdateError(409, 'UPDATE_RECOVERY_UNCONFIRMED', 'Maintenance is not confirmed disabled.');
					record.state = 'succeeded'; record.step = 'done'; record.finishedAt = now; record.recoveryConfirmedAt = now; control.active = null;
				} else if (message.outcome === 'failed') {
					record.state = 'failed'; record.finishedAt = now; record.manualReviewRequired = Boolean(record.maintenanceEnableRequestedAt); record.executionUncertain = record.manualReviewRequired;
					record.error = { code: 'UPDATE_EXECUTION_FAILED', message: 'Update stopped. Inspect the workflow, deployment and migration evidence.' };
					if (!record.manualReviewRequired) control.active = null;
				} else throw new UpdateError(409, 'UPDATE_INVALID_PHASE', 'Invalid completion phase.');
			}
			current.revision++; current.lastMessage = { id: message.messageId, digest }; return current;
		}, maintenanceWrite);
		if (maintenanceWrite) invalidateMaintenanceModeCache();
		return Response.json({ success: true, data: result }, { headers: { 'Cache-Control': 'no-store' } });
	} catch (error) { return updateErrorResponse(error); }
}
