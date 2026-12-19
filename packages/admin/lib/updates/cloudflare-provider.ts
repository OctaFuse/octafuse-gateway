import type { AdminBindings } from '../admin-env';
import type { AdminPrincipal } from '../admin-principal';
import type { GatewayRepositories } from '@octafuse/core';
import { adminAppVersion } from '../app-version';
import {
	buildMaintenanceConfigFromInput,
	invalidateMaintenanceModeCache,
	parseMaintenanceConfig,
	serializeMaintenanceConfig,
	type MaintenanceConfigInput,
} from '@octafuse/core/lib/maintenance-mode';
import { getMaintenanceStatusService } from '../services/admin/maintenance-service';
import { badRequest } from '../services/admin/errors';
import { sha256 } from '@octafuse/core/lib/update-control';
import { cloudflareConfig, cloudflareConfigFingerprint, MANUAL_UPDATE_URLS } from './cloudflare-config';
import { CloudflareUpdateStore } from './cloudflare-update-store';
import { reserveLiveVersions } from './cloudflare-capacity';
import { BUSINESS_PROTOCOL, UpdateBusinessStore } from '@octafuse/core/lib/update-business';
import { assertLatestOfficialRelease, officialUpgradeMode, resolveOfficialRelease } from './cloudflare-release-source';
import { compareVersions } from './release-source';
import {
	HASH,
	validateGradualInstall,
	validateDeployment,
	COMPONENTS,
	type RecoveryAction,
	type DeploymentEvidence,
} from './cloudflare-gradual-types';
import { UpdateError, UPDATE_UUID, validatePrepareRequest, type UpdateStatus } from './types';

export async function setCloudflareMaintenance(
	env: AdminBindings,
	repos: GatewayRepositories,
	body: unknown
) {
	if (typeof body !== 'object' || body === null || Array.isArray(body))
		throw badRequest('Request body must be a JSON object');
	let value: string;
	try {
		value = serializeMaintenanceConfig(buildMaintenanceConfigFromInput(body as MaintenanceConfigInput));
	} catch (e) {
		throw badRequest(e instanceof Error ? e.message : 'Invalid maintenance config');
	}
	await new CloudflareUpdateStore(env.DB!, env.OCTAFUSE_UPDATE_INSTANCE).writeMaintenance(value);
	invalidateMaintenanceModeCache();
	return getMaintenanceStatusService(repos);
}
export async function cloudflareStatus(env: AdminBindings, result: UpdateStatus, id?: string, check = false) {
	result.deploymentMode = 'cloudflare';
	result.manualUpdateUrl = MANUAL_UPDATE_URLS.cloudflare;
	result.executionProvider = null;
	result.capabilities = { prepare: false, install: false, observeLock: false };
	const store = env.DB ? new CloudflareUpdateStore(env.DB, env.OCTAFUSE_UPDATE_INSTANCE) : null;
	try {
		const cfg = cloudflareConfig(env);
		result.strategy = 'workers-gradual';
		result.executionProvider = 'cloudflare-cli';
		result.preparationLevel = 'uploaded';
		result.enabled = await store!.online(cfg.executorId, cfg.businessProtocol);
		result.capabilities = {
			prepare: result.enabled,
			install: result.enabled,
			observeLock: true,
		};
		if (!result.enabled) result.availabilityError = 'The independent CLI is offline.';
	} catch {}
	if (check || !store) return result;
	const control = (await store.load()).value;
	result.locked = Boolean(control.active);
	result.activeUpdateId = control.active?.id ?? null;
	const query = id ?? control.active?.id ?? control.latest;
	if (query) {
		const task = control.tasks[query];
		if (!task) throw new UpdateError(404, 'UPDATE_NOT_FOUND', 'Update not found.');
		result.update = {
			...task.record,
			phaseRevision: task.phaseRevision,
			executionId: task.execution?.executionId,
			observationGeneration: task.observationGeneration,
		};
		if (control.active?.id === query && task.execution && task.record.installationMode !== 'offline')
			result.update.recoveryActions = ['observe', 'resume', 'rollback', 'finalize'];
	}
	return result;
}
export async function startCloudflarePhase(
	env: AdminBindings,
	principal: AdminPrincipal,
	body: unknown,
	mode: 'prepare' | 'install',
	id?: string
) {
	if (principal.type !== 'console')
		throw new UpdateError(403, 'ADMIN_PERMISSION_DENIED', 'Only the console can start updates.');
	const cfg = cloudflareConfig(env),
		store = new CloudflareUpdateStore(env.DB!, cfg.instance);
	const preparation = mode === 'prepare' ? validatePrepareRequest(body) : null;
	const updateId = preparation?.updateId ?? id!;
	if (!UPDATE_UUID.test(updateId))
		throw new UpdateError(400, 'UPDATE_INVALID_REQUEST', 'Invalid update UUID.');
	const old = (await store.load()).value.tasks[updateId];
	const confirmation = mode === 'install' ? validateGradualInstall(body, old?.record.installationMode) : null;
	if (old) {
		if (preparation && old.record.targetVersion !== preparation.targetVersion)
			throw new UpdateError(400, 'UPDATE_INVALID_REQUEST', 'UUID belongs to another target.');
		if (confirmation && old.record.preparedFingerprint !== confirmation.preparedFingerprint)
			throw new UpdateError(409, 'UPDATE_PREPARATION_REQUIRED', 'Preparation fingerprint changed.');
		if (mode === 'prepare' || old.record.mode === 'install') return old.record;
	}
	if (!(await store.online(cfg.executorId, cfg.businessProtocol)))
		throw new UpdateError(503, 'UPDATE_EXECUTOR_OFFLINE', 'The independent CLI is offline.');
	const configFingerprint = await cloudflareConfigFingerprint(env);
	let sourceCommit = old?.sourceCommit;
	const targetVersion = preparation?.targetVersion ?? old?.record.targetVersion;
	if (!targetVersion) throw new UpdateError(404, 'UPDATE_NOT_FOUND', 'Preparation not found.');
	await assertLatestOfficialRelease(targetVersion);
	if (preparation) {
		if (compareVersions(preparation.targetVersion, adminAppVersion) <= 0)
			throw new UpdateError(400, 'UPDATE_INVALID_REQUEST', 'Only newer stable releases can be prepared.');
		sourceCommit = await resolveOfficialRelease(preparation.targetVersion);
	} else if (
		!old?.prepared ||
		old.record.state !== 'ready' ||
		Date.parse(old.prepared.expiresAt) <= Date.now() ||
		old.configFingerprint !== configFingerprint ||
		old.record.previousVersion !== adminAppVersion
	)
		throw new UpdateError(
			409,
			'UPDATE_PREPARATION_REQUIRED',
			'Prepare again; deployment changed or preparation expired.'
		);
	if (!preparation && await resolveOfficialRelease(targetVersion) !== sourceCommit)
		throw new UpdateError(409, 'UPDATE_SOURCE_CHANGED', 'Release tag changed; prepare again.');
	const installationMode = await officialUpgradeMode(sourceCommit!, adminAppVersion, targetVersion);
	let business;
	if (env.OCTAFUSE_UPDATE_BUSINESS_PROTOCOL === BUSINESS_PROTOCOL) {
		try { business = (await new UpdateBusinessStore(env.DB!, cfg.instance).load()).value; }
		catch { throw new UpdateError(409, 'UPDATE_OFFLINE_BASELINE_REQUIRED', 'Initialize a verified business baseline before updating.'); }
		if (business.phase !== 'open' || business.updateId)
			throw new UpdateError(409, 'UPDATE_IN_PROGRESS', 'Business admission is owned by an unresolved update.');
	}
	if (installationMode === 'offline' && !business)
		throw new UpdateError(409, 'UPDATE_OFFLINE_BASELINE_REQUIRED',
			'Automatic downtime updates require verified old-execution fencing. No database or deployment was changed.');
	if (business && Object.keys(business.versions).length + 2 > 64)
		throw new UpdateError(409, 'UPDATE_STATE_FULL', 'Review retained business versions before preparing another update.');
	if (old && old.record.installationMode !== installationMode)
		throw new UpdateError(409, 'UPDATE_PREPARATION_REQUIRED', 'Prepared release mode changed; prepare again.');
	const maintenanceRaw = await store.maintenanceRaw();
	if (!maintenanceRaw || parseMaintenanceConfig(maintenanceRaw).enabled)
		throw new UpdateError(
			409,
			'UPDATE_MANUAL_MAINTENANCE',
			'End manual maintenance before gradual deployment.'
		);
	return store.mutate(
		(c) => {
			if (c.active)
				throw new UpdateError(
					409,
					'UPDATE_IN_PROGRESS',
					'An active or unresolved update exists.',
					c.active.id
				);
			const now = new Date().toISOString();
			if (preparation) {
				if (!c.live.length)
					for (const component of COMPONENTS)
						c.live.push({
							component,
							versionId: 'unknown-legacy',
							contract: 'unknown-legacy',
							retireNotBefore: null,
						});
				if (c.tasks[updateId])
					throw new UpdateError(409, 'UPDATE_WRITE_CONFLICT', 'Query original task.', updateId);
				c.tasks[updateId] = {
					sourceCommit: sourceCommit!,
					configFingerprint,
					challenge: crypto.randomUUID(),
					phaseRevision: 0,
					observationGeneration: 0,

					receipts: [],
					operations: [],
					canAdvance: false,
					record: {
						updateId,
						previousVersion: adminAppVersion,
						targetVersion: preparation.targetVersion,
						strategy: 'workers-gradual',
						installationMode,
						deploymentMode: 'cloudflare',
						state: 'running',
						mode,
						phase: 'preparation',
						step: 'queued',
						rolloutState: 'queued',
						owner: 'admin',
						maintenanceState: 'disabled',
						startedAt: now,
						error: null,
					},
				};
			} else {
				const t = c.tasks[updateId];
				if (
					!t ||
					t.record.state !== 'ready' ||
					t.record.preparedFingerprint !== confirmation!.preparedFingerprint
				)
					throw new UpdateError(409, 'UPDATE_WRITE_CONFLICT', 'Preparation changed.');
				reserveLiveVersions(c, COMPONENTS.map((component) => ({
					component, versionId: t.prepared!.versions[component],
					contract: t.record.targetVersion, retireNotBefore: null,
				})));
				t.confirmation = confirmation!;
				t.execution = undefined;
				t.receipts = [];

				t.operations = [];
				t.canAdvance = true;
				t.phaseRevision++;
				t.challenge = crypto.randomUUID();
				t.record = {
					...t.record,
					state: 'running',
					mode: 'install',
					step: 'queued',
					rolloutState: 'queued',
					installationConfirmedAt: now,
					owner: 'admin',
					error: null,
					executionUncertain: false,
				};
			}
			c.latest = updateId;
			c.active = { id: updateId, mode };
			return c.tasks[updateId].record;
		},
		undefined,
		maintenanceRaw
	);
}
export async function authorizeCloudflareRecovery(
	env: AdminBindings,
	principal: AdminPrincipal,
	id: string,
	body: unknown
) {
	if (principal.type !== 'console')
		throw new UpdateError(403, 'ADMIN_PERMISSION_DENIED', 'Console recovery authorization required.');
	const cfg = cloudflareConfig(env);
	const b = body as Record<string, unknown>;
	if (
		!UPDATE_UUID.test(id) ||
		!b ||
		!UPDATE_UUID.test(String(b.authorizationId)) ||
		!['observe', 'resume', 'rollback', 'finalize'].includes(String(b.action)) ||
		!['same-execution', 'transfer'].includes(String(b.recoveryMode)) ||
		!UPDATE_UUID.test(String(b.executionId)) ||
		!HASH.test(String(b.evidenceDigest)) ||
		!Number.isSafeInteger(b.phaseRevision)
	)
		throw new UpdateError(
			400,
			'UPDATE_INVALID_REQUEST',
			'Recovery action, identity, current revision and evidence digest required.'
		);
	if (
		b.recoveryMode === 'transfer' &&
		(b.previousExecutionStopped !== true || b.platformOperationsReconciled !== true)
	)
		throw new UpdateError(
			409,
			'UPDATE_RECOVERY_UNCONFIRMED',
			'Stop or revoke the old executor and reconcile platform operations first.'
		);
	return new CloudflareUpdateStore(env.DB!, cfg.instance).mutate((c) => {
		const t = c.tasks[id];
		if (
			!t ||
			c.active?.id !== id ||
			!t.execution ||
			(!['paused', 'needs_review', 'recovering'].includes(t.record.rolloutState || '') &&
				b.recoveryMode !== 'transfer')
		)
			throw new UpdateError(409, 'UPDATE_INVALID_PHASE', 'Task is not awaiting recovery.');
		if (t.record.installationMode === 'offline')
			throw new UpdateError(409, 'UPDATE_OFFLINE_RECOVERY_UNSUPPORTED', 'Downtime tasks require manual handling; online recovery is prohibited.');
		if (t.recovery?.id === b.authorizationId) return t.recovery;
		if (t.phaseRevision !== b.phaseRevision)
			throw new UpdateError(409, 'UPDATE_RECOVERY_UNCONFIRMED', 'Reload current recovery evidence.');
		if (b.recoveryMode === 'transfer') {
			t.canAdvance = false;
			t.record.rolloutState = 'needs_review';
		}
		const pending = t.operations.filter((o) => o.state !== 'confirmed');
		if (pending.length) {
			const resolutions = b.reconciliations as Array<{
				operationId: string;
				resolution: string;
				evidenceDigest: string;
			}>;
			if (
				b.recoveryMode !== 'transfer' ||
				b.platformOperationsReconciled !== true ||
				!Array.isArray(resolutions) ||
				resolutions.length !== pending.length ||
				pending.some(
					(o) =>
						!resolutions.some(
							(r) =>
								r.operationId === o.id &&
								['applied', 'not-applied'].includes(r.resolution) &&
								HASH.test(r.evidenceDigest)
						)
				)
			)
				throw new UpdateError(
					409,
					'UPDATE_RECOVERY_UNCONFIRMED',
					'Explicit per-operation reconciliation after stopping the previous executor is required.'
				);
			for (const op of pending) {
				const r = resolutions.find((r) => r.operationId === op.id)!;
				op.state = 'confirmed';
				op.evidenceDigest = r.evidenceDigest;
			}
			// Settlement must be reviewed after stopping the old executor; API absence is not proof.
			if (t.prepared) {
				const layouts = b.deployments as Record<'proxy' | 'admin', DeploymentEvidence>;
				for (const k of COMPONENTS) {
					validateDeployment(layouts?.[k]);
					if (
						layouts[k].versions.some(
							(v) =>
								![t.prepared!.versions[k], t.prepared!.original[k].versions[0].versionId].includes(
									v.versionId
								)
						)
					)
						throw new UpdateError(
							409,
							'UPDATE_RECOVERY_UNCONFIRMED',
							'Reconciled deployment contains an unreviewed version.'
						);
				}
				t.deployments = layouts;
				const component = t.record.currentComponent;
				if (component) {
					t.record.currentPercentage = layouts[component].versions.find(
						(v) => v.versionId === t.prepared!.versions[component]
					)?.percentage;
				}
				t.observationDigest = undefined;
				for (const k of COMPONENTS)
					if (t.observations?.[k]?.deploymentId !== layouts[k].id && t.observations) delete t.observations[k];
			}
		}
		if (
			b.sampleWaiver === true &&
			(!['observe', 'resume'].includes(String(b.action)) || t.record.pauseReason !== 'INSUFFICIENT_TRAFFIC')
		)
			throw new UpdateError(
				409,
				'UPDATE_RECOVERY_UNCONFIRMED',
				'Sample waiver only applies to complete healthy low-traffic collection.'
			);
		if (
			b.recoveryMode === 'same-execution' &&
			(!['observe', 'resume'].includes(String(b.action)) || t.execution.executionId !== b.executionId)
		)
			throw new UpdateError(
				409,
				'UPDATE_RUNNER_DENIED',
				'Same-execution recovery belongs to the paused process.'
			);
		t.recovery = {
			id: String(b.authorizationId),
			action: b.action as RecoveryAction,
			recoveryMode: b.recoveryMode as 'same-execution' | 'transfer',
			executionId: String(b.executionId),
			epoch: t.execution.epoch,
			evidenceDigest: String(b.evidenceDigest),
			revision: t.phaseRevision,
			sampleWaiver: b.sampleWaiver === true,
			expiresAt: new Date(Date.now() + 600000).toISOString(),
		};
		return t.recovery;
	});
}
export const preparedFingerprint = (value: unknown) => sha256(JSON.stringify(value));

export async function cancelCloudflareQueued(env: AdminBindings, principal: AdminPrincipal, id: string) {
	if (principal.type !== 'console' || !UPDATE_UUID.test(id))
		throw new UpdateError(403, 'ADMIN_PERMISSION_DENIED', 'Console cancellation required.');
	const cfg = cloudflareConfig(env);
	return new CloudflareUpdateStore(env.DB!, cfg.instance).mutate((c) => {
		const t = c.tasks[id];
		if (c.active?.id !== id || !t || t.execution || t.record.rolloutState !== 'queued')
			throw new UpdateError(409, 'UPDATE_ALREADY_CLAIMED', 'Only an unclaimed queued task can be cancelled.');
		t.record.state = 'failed';
		t.record.terminalOutcome = 'aborted';
		t.record.rolloutState = 'complete';
		t.record.step = 'done';
		t.record.finishedAt = new Date().toISOString();
		t.phaseRevision++;
		c.active = null;
		return t.record;
	});
}
