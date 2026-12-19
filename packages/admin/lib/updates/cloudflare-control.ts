import type { AdminBindings } from '../admin-env';
import { sha256, verifyUpdateRequest } from '@octafuse/core/lib/update-control';
import { adminAppVersion } from '../app-version';
import { cloudflareConfig } from './cloudflare-config';
import { CloudflareUpdateStore } from './cloudflare-update-store';
import { compactSuccess, reserveControlAction } from './cloudflare-capacity';
import { initializeBusiness, taskBusinessTransition } from './cloudflare-business-control';
import { UpdateBusinessStore } from '@octafuse/core/lib/update-business';
import {
	validateDeployment,
	validatePrepared,
	HASH,
	COMPONENTS,
	type GradualPrepared,
	type Component,
	type DeploymentEvidence,
} from './cloudflare-gradual-types';
import { UPDATE_UUID, UpdateError } from './types';
import { updateErrorResponse } from './error-response';
import { preparedFingerprint } from './cloudflare-provider';

function deny(message: string): never {
	throw new UpdateError(409, 'UPDATE_RUNNER_DENIED', message);
}
function evidence(value: unknown) {
	if (!HASH.test(String(value)))
		throw new UpdateError(400, 'UPDATE_INVALID_EVIDENCE', 'Evidence digest required.');
	return String(value);
}
function single(d: DeploymentEvidence, id: string) {
	return d.versions.length === 1 && d.versions[0].versionId === id && d.versions[0].percentage === 100;
}
const prepareSteps = ['queued', 'checking_source', 'building', 'planning', 'uploading'];
export async function handleCloudflareControl(
	request: Request,
	env: AdminBindings,
	action: string
): Promise<Response> {
	try {
		if (
			request.method !== 'POST' ||
			![
				'heartbeat',
				'poll',
				'claim',
				'checkpoint',
				'intent',
				'operation-result',
				'confirm',
				'observe',
				'pause',
				'complete',
				'recover',
				'reconcile',
				'archive',
				'initialize-business',
				'business-status',
				'business-phase',
			].includes(action)
		)
			return new Response(null, { status: 404 });
		const cfg = cloudflareConfig(env);
		if (Number(request.headers.get('Content-Length') || 0) > 24000)
			throw new UpdateError(413, 'UPDATE_INVALID_REQUEST', 'Request too large.');
		const raw = await request.text();
		if (new TextEncoder().encode(raw).length > 24000)
			throw new UpdateError(413, 'UPDATE_INVALID_REQUEST', 'Request too large.');
		if (!(await verifyUpdateRequest(env.OCTAFUSE_UPDATE_CONTROL_SECRET, request, cfg.instance, raw)))
			throw new UpdateError(403, 'UPDATE_RUNNER_DENIED', 'Invalid execution signature.');
		let b;
		try {
			b = JSON.parse(raw);
		} catch {
			throw new UpdateError(400, 'UPDATE_INVALID_REQUEST', 'Invalid JSON body.');
		}
		if (!b || typeof b !== 'object' || Array.isArray(b))
			throw new UpdateError(400, 'UPDATE_INVALID_REQUEST', 'JSON object required.');
		if (b.executorId !== cfg.executorId) deny('Wrong executor.');
		const store = new CloudflareUpdateStore(env.DB!, cfg.instance);
		const reply = (data: unknown) =>
			Response.json({ success: true, data }, { headers: { 'Cache-Control': 'no-store' } });
		if (action === 'initialize-business') return reply(await initializeBusiness(env, store, b));
		if (action === 'business-status') return reply((await new UpdateBusinessStore(env.DB!, cfg.instance).load()).value);
		if (action === 'heartbeat') {
			if (cfg.businessProtocol && b.businessProtocol !== cfg.businessProtocol) deny('Executor business protocol differs from this deployment.');
			if (!Number.isSafeInteger(b.sequence) || b.sequence < 0) deny('Heartbeat sequence required.');
			const c = (await store.load()).value;
			if (b.updateId) {
				const t = c.tasks[b.updateId];
				if (
					c.active?.id !== b.updateId ||
					!t?.execution ||
					t.execution.executionId !== b.executionId ||
					t.execution.epoch !== b.epoch
				)
					deny('Stale heartbeat.');
			}
			await store.heartbeat({
				executorId: cfg.executorId,
				...(cfg.businessProtocol ? { businessProtocol: cfg.businessProtocol } : {}),
				executionId: b.executionId,
				epoch: b.epoch,
				sequence: b.sequence,
				at: new Date().toISOString(),
			});
			return reply({ online: true });
		}
		const initial = (await store.load()).value;
		if (action === 'poll') {
			const id = initial.active?.id;
			const t = id ? initial.tasks[id] : undefined;
			return reply(
				t
					? {
							updateId: id,
							mode: initial.active!.mode,
							claimed: Boolean(t.execution),
							record: t.record,
							recovery: t.recovery
								? {
										id: t.recovery.id,
										action: t.recovery.action,
										executionId: t.recovery.executionId,
										recoveryMode: t.recovery.recoveryMode,
								  }
								: null,
					  }
					: null
			);
		}
		if (!UPDATE_UUID.test(b.updateId))
			throw new UpdateError(400, 'UPDATE_INVALID_REQUEST', 'Update UUID required.');
		const task = initial.tasks[b.updateId];
		if (!task) throw new UpdateError(404, 'UPDATE_NOT_FOUND', 'Update not found.');
		if (task.record.installationMode === 'offline' && ['recover', 'reconcile', 'observe', 'archive'].includes(action))
			throw new UpdateError(409, 'UPDATE_OFFLINE_RECOVERY_UNSUPPORTED', 'Downtime tasks require manual handling.');
		if (action === 'archive') {
			if (
				initial.active?.id === b.updateId ||
				!['succeeded', 'failed'].includes(task.record.state) ||
				task.operations.some((o) => o.state !== 'confirmed') ||
				b.evidenceDigest !== (await sha256(JSON.stringify(task)))
			)
				deny('Only fully resolved, durably archived tasks may be removed from control storage.');
			await store.mutate((c) => {
				if (c.active?.id === b.updateId || JSON.stringify(c.tasks[b.updateId]) !== JSON.stringify(task))
					deny('Archive state changed.');
				delete c.tasks[b.updateId];
				if (c.latest === b.updateId) c.latest = null;
			});
			return reply({ archived: true, digest: b.evidenceDigest });
		}
		if (action === 'operation-result') {
			const receipt = task.receipts.find((r) => r.id === b.operationId);
			return reply({
				receipt: receipt ?? null,
				operation: task.operations.find((o) => o.id === b.operationId) ?? null,
				live: initial.live,
				task,
			});
		}
		if (!UPDATE_UUID.test(b.messageId) || !UPDATE_UUID.test(b.executionId))
			deny('Message and execution UUIDs required.');
		const digest = await sha256(raw),
			prior = task.receipts.find((r) => r.id === b.messageId);
		if (prior) {
			if (prior.digest !== digest) deny('Message content changed.');
			return reply({ receipt: prior, task });
		}
		if (initial.active?.id !== b.updateId) deny('Operation no longer owns the deployment.');
		if (action === 'claim') {
			if ((env.OCTAFUSE_UPDATE_BUSINESS_PROTOCOL === 'counter-v1' || task.record.installationMode === 'offline') &&
				b.businessProtocol !== 'counter-v1') deny('Upgrade the independent CLI before claiming this business-protected task.');
			if (b.mode !== task.record.mode) deny('Claim mode differs from console authorization.');
			if (task.execution) {
				if (task.execution.executionId !== b.executionId) deny('Another process claimed this task.');
				return reply({ task });
			}
			if (task.record.rolloutState !== 'queued') deny('Claiming cannot resume an interrupted operation.');
		} else if (
			action !== 'recover' &&
			(!task.execution ||
				task.execution.executionId !== b.executionId ||
				task.execution.epoch !== b.epoch ||
				task.phaseRevision !== b.phaseRevision)
		)
			deny('Execution identity or phase revision changed.');
		reserveControlAction(task, action);
		const prepared = b.prepared as GradualPrepared | undefined;
		if (action === 'complete' && b.outcome === 'ready') validatePrepared(prepared!, task);
		if (action === 'complete' && b.outcome === 'ready' &&
			env.OCTAFUSE_UPDATE_BUSINESS_PROTOCOL === 'counter-v1' && prepared?.businessProtocol !== 'counter-v1')
			deny('The prepared artifact must preserve the enrolled business protocol.');
		const preparedHash = prepared ? await preparedFingerprint(prepared) : undefined;
		const business = await taskBusinessTransition(env, task, action, b);
		const result = await store.mutate((c) => {
			const t = c.tasks[b.updateId];
			if (!t || c.active?.id !== b.updateId || t.phaseRevision !== task.phaseRevision)
				throw new UpdateError(409, 'UPDATE_WRITE_CONFLICT', 'Reload original operation.');
			const unresolved = () => t.operations.some((o) => o.state !== 'confirmed');
			const ownership = () => {
				if (!t.execution || t.execution.executionId !== b.executionId || t.execution.epoch !== b.epoch)
					deny('Execution changed.');
			};
			if (action === 'claim') {
				if (t.execution) deny('Claim changed.');
				t.execution = {
					executorId: cfg.executorId,
					executionId: b.executionId,
					epoch: crypto.randomUUID(),
				};
				t.record.owner = 'runner';
			} else if (action === 'recover') {
				const a = t.recovery;
				if (
					!a ||
					a.id !== b.authorizationId ||
					a.executionId !== b.executionId ||
					Date.parse(a.expiresAt) <= Date.now() ||
					a.revision !== t.phaseRevision ||
					a.evidenceDigest !== b.evidenceDigest ||
					a.epoch !== t.execution?.epoch ||
					unresolved()
				)
					deny('Recovery authorization is stale or operations remain uncertain.');
				if (a.recoveryMode === 'same-execution') {
					ownership();
				} else
					t.execution = {
						executorId: cfg.executorId,
						executionId: b.executionId,
						epoch: crypto.randomUUID(),
					};
				t.recoveryAction = a.action;
				t.canAdvance = a.action === 'resume' || a.action === 'rollback';
				t.observationGeneration++;
				t.sampleWaiverGeneration = a.sampleWaiver ? t.observationGeneration : undefined;
				t.observationDigest = undefined;
				t.record.rolloutState = a.action === 'observe' ? 'observing' : 'recovering';
				t.record.pauseReason = undefined;
				t.record.executionUncertain = false;
				t.recovery = undefined;
			} else if (action === 'business-phase') {
				t.businessPhase = b.phase === 'begin'
					? t.record.installationMode === 'offline' ? 'draining' : 'frozen' : b.phase;
				if (t.businessPhase === 'draining') t.record.step = 'draining';
			} else if (action === 'checkpoint') {
				if (
					['paused', 'needs_review'].includes(t.record.rolloutState || '') ||
					t.recoveryAction === 'observe' ||
					t.recoveryAction === 'finalize'
				)
					deny('Checkpoint requires continuation authorization.');
				if (t.record.mode === 'prepare') {
					const current = prepareSteps.indexOf(t.record.step);
					if (prepareSteps[current + 1] !== b.step) deny('Cannot skip preparation phases.');
					t.record.step = b.step;
					t.record.rolloutState = 'preparing';
				} else {
					if (
						!['install_prechecking', 'migrating', 'verifying'].includes(b.step) ||
						!t.canAdvance ||
						unresolved()
					)
						deny('Checkpoint not permitted.');
					t.record.step = b.step;
					t.record.rolloutState = b.step === 'migrating' ? 'migrating' : 'verifying';
				}
			} else if (action === 'intent') {
				if (
					(!t.canAdvance && t.record.mode !== 'prepare') ||
					['paused', 'needs_review'].includes(t.record.rolloutState || '') ||
					t.recoveryAction === 'observe' ||
					t.recoveryAction === 'finalize'
				)
					deny('Resume authorization required.');
				if (unresolved())
					deny('Unresolved operation or mutation budget exhausted.');
				if (!UPDATE_UUID.test(b.operationId) || !['upload', 'migration', 'deployment'].includes(b.kind))
					deny('Invalid fixed operation.');
				if (
					b.kind === 'migration' &&
					(t.record.mode !== 'install' ||
						!['S1-bounded-d1', 'S2-offline-d1'].includes(t.prepared?.profile ?? '') ||
						(t.prepared?.businessProtocol === 'counter-v1' && t.businessPhase !== 'migrating') ||
						t.record.step !== 'migrating')
				)
					deny('Migration not permitted by preparation.');
				if (b.kind === 'upload' && t.record.mode !== 'prepare') deny('Installation never uploads versions.');
				if (b.kind === 'deployment') {
					if (t.record.mode !== 'install' || !COMPONENTS.includes(b.component) || !t.prepared)
						deny('Deployment not permitted.');
					const k = b.component as Component;
					const possible = t.prepared.versions[k];
					if (!c.live.some((v) => v.component === k && v.versionId === possible))
						c.live.push({
							component: k,
							versionId: possible,
							contract: t.record.targetVersion,
							retireNotBefore: null,
						});
					if (t.record.installationMode === 'offline') {
						if (t.businessPhase !== 'migrating' || b.percentage !== 100 ||
							(k === 'admin' && (!t.deployments?.proxy || !single(t.deployments.proxy, t.prepared.versions.proxy))))
							deny('Downtime deployment requires drained migration protection and proxy before admin.');
					} else if (t.recoveryAction !== 'rollback') {
						if (
							k === 'admin' &&
							(!t.deployments?.proxy ||
								!single(t.deployments.proxy, t.prepared.versions.proxy) ||
								t.observations?.proxy?.percentage !== 100)
						)
							deny('Finish proxy before admin.');
						const current = t.deployments?.[k]?.versions.find(
							(v) => v.versionId === t.prepared!.versions[k]
						)?.percentage;
						const next =
							current === undefined ? 0 : ({ 0: 10, 10: 50, 50: 100 } as Record<number, number>)[current];
						if (next !== b.percentage || (current !== undefined && !t.observationDigest))
							deny('Observe the current stage before advancing.');
					} else {
						if (b.percentage !== 100) deny('Rollback restores the old version at 100%.');
						if (
							k === 'proxy' &&
							t.deployments?.admin &&
							!single(t.deployments.admin, t.prepared.original.admin.versions[0].versionId)
						)
							deny('Restore admin before proxy.');
					}
					t.observationDigest = undefined;
					t.observationGeneration++;
					t.record.currentComponent = k;
					t.record.currentPercentage = b.percentage;
					t.record.rolloutState = 'deploying';
					t.record.step = k === 'proxy' ? 'rolling_proxy' : 'rolling_admin';
				}
				t.operations.push({
					id: b.operationId,
					kind: b.kind,
					digest: evidence(b.intentDigest),
					state: 'intent',
					...(b.component ? { component: b.component, percentage: b.percentage } : {}),
				});
			} else if (action === 'confirm' || action === 'reconcile') {
				const op = t.operations.find((o) => o.id === b.operationId);
				if (!op || op.state === 'confirmed') deny('Unknown or completed operation.');
				if (action === 'reconcile' && b.operatorReconciled !== true)
					deny('Explicit reconciliation evidence required.');
				if (op.kind === 'deployment') {
					validateDeployment(b.deployment);
					const k = op.component!,
						p = t.prepared!,
						desired = t.recoveryAction === 'rollback' ? p.original[k].versions[0].versionId : p.versions[k];
					const d = b.deployment as DeploymentEvidence;
					if (
						d.versions.some((v) => ![desired, p.original[k].versions[0].versionId].includes(v.versionId)) ||
						d.versions.find((v) => v.versionId === desired)?.percentage !== op.percentage
					)
						deny('Deployment does not match the recorded intent.');
					t.deployments ??= structuredClone(p.original);
					t.deployments[k] = d;
					if (!c.live.some((v) => v.component === k && v.versionId === desired))
						c.live.push({
							component: k,
							versionId: desired,
							contract: desired === p.versions[k] ? t.record.targetVersion : t.record.previousVersion,
							retireNotBefore: null,
						});
					t.record.rolloutState = 'observing';
					t.record.step = 'observing';
				}
				op.state = 'confirmed';
				op.evidenceDigest = evidence(b.evidenceDigest);
			} else if (action === 'observe') {
				if (
					unresolved() ||
					t.record.mode !== 'install' ||
					b.observationGeneration !== t.observationGeneration ||
					b.component !== t.record.currentComponent ||
					b.percentage !== t.record.currentPercentage
				)
					deny('Observation does not belong to this stage.');
				const o = b.observation;
				if (
					!o ||
					o.collectionHealthy !== true ||
					o.identityHealthy !== true ||
					o.probesHealthy !== true ||
					o.accountingHealthy !== true ||
					o.absoluteSloHealthy !== true ||
					o.durationMs < (b.percentage === 0 ? 18000 : 120000) ||
					o.probeSamples < (b.percentage === 0 ? 10 : 20)
				)
					deny('Required observation gates are not satisfied.');
				if (
					!Number.isFinite(o.durationMs) ||
					!Number.isSafeInteger(o.probeSamples) ||
					!Number.isSafeInteger(o.samples)
				)
					deny('Finite observation counters required.');
				const waived = t.sampleWaiverGeneration === t.observationGeneration;
				if (
					b.percentage !== 0 &&
					t.recoveryAction !== 'rollback' &&
					((o.samples < 100 && !waived) ||
						(o.comparisonHealthy !== true &&
							!waived &&
							!(b.percentage === 100 && o.baselineRequalified === true && o.probeSamples >= 100)))
				)
					deny('Collect sufficient comparable samples; unknown metrics cannot advance.');
				t.observationDigest = evidence(b.evidenceDigest);
				t.observations ??= {};
				t.observations[b.component as Component] = {
					digest: t.observationDigest,
					at: new Date().toISOString(),
					percentage: b.percentage,
					deploymentId: t.deployments![b.component as Component].id,
				};
				t.record.rolloutState = 'observing';
			} else if (action === 'pause') {
				t.canAdvance = false;
				t.record.rolloutState = b.uncertain || unresolved() ? 'needs_review' : 'paused';
				t.record.executionUncertain = Boolean(b.uncertain || unresolved());
				t.record.manualReviewRequired = true;
				t.record.pauseReason = String(b.reason || 'EXECUTION_STOPPED').slice(0, 80);
				t.record.error = {
					code: 'UPDATE_PAUSED',
					message: t.record.installationMode === 'offline'
						? 'Downtime update stopped. Retain business protection and occupancy; manual handling is required.'
						: 'Release paused. Inspect the original task and platform evidence before recovery.',
				};
			} else if (action === 'complete') {
				if (unresolved()) deny('Unresolved platform operation.');
				if (b.outcome !== 'ready' && !t.canAdvance && t.recoveryAction !== 'finalize')
					deny('Completion requires an authorized continuation or reviewed finalization.');
				if (b.outcome === 'ready') {
					if (t.record.mode !== 'prepare' || t.record.step !== 'uploading')
						deny('Preparation has not completed uploads.');
					t.prepared = prepared;
					t.record = {
						...t.record,
						state: 'ready',
						step: 'awaiting_confirmation',
						rolloutState: 'awaiting_confirmation',
						preparedFingerprint: preparedHash,
						preparedAt: prepared!.preparedAt,
						expiresAt: prepared!.expiresAt,
					};
					c.active = null;
					for (const k of COMPONENTS) {
						const v = prepared!.original[k].versions[0].versionId;
						if (!c.live.some((x) => x.component === k && x.versionId === v))
							c.live.push({
								component: k,
								versionId: v,
								contract: t.record.previousVersion,
								retireNotBefore: null,
							});
					}
				} else {
					if (
						t.recoveryAction === 'finalize' &&
						((b.outcome === 'aborted' && t.operations.every((o) => o.kind === 'upload')) ||
							(b.outcome === 'externally_resolved' &&
								b.finalVerified === true &&
								t.deployments &&
								COMPONENTS.every(
									(k) =>
										t.deployments![k].versions.length === 1 &&
										t.deployments![k].versions[0].percentage === 100
								)))
					) {
						t.record.state = 'failed';
						t.record.terminalOutcome = b.outcome;
						t.record.rolloutState = 'complete';
						t.record.step = 'done';
						t.record.finishedAt = new Date().toISOString();
						t.record.executionUncertain = false;
						t.record.manualReviewRequired = false;
						c.active = null;
					} else {
						const rollback = t.recoveryAction === 'rollback',
							target = t.prepared;
						if (
							!target ||
							!t.deployments ||
							!COMPONENTS.every((k) =>
								single(
									t.deployments![k],
									rollback ? target.original[k].versions[0].versionId : target.versions[k]
								)
							) ||
							(t.record.installationMode !== 'offline' && !t.observationDigest) ||
							b.finalVerified !== true ||
							(!rollback && t.record.installationMode !== 'offline' &&
								!COMPONENTS.every(
									(k) =>
										t.observations?.[k]?.percentage === 100 &&
										t.observations[k]!.deploymentId === t.deployments![k].id
								))
						)
							deny('Both exact deployments and final verification required.');
						if (!rollback && adminAppVersion !== t.record.targetVersion.replace(/^v/, ''))
							deny('Actual admin version differs from the target.');
						t.record.state = rollback ? 'failed' : 'succeeded';
						t.record.terminalOutcome = rollback ? 'rolled_back' : 'installed';
						t.record.rolloutState = 'complete';
						t.record.step = 'done';
						t.record.finishedAt = new Date().toISOString();
						t.record.executionUncertain = false;
						t.record.manualReviewRequired = false;
						t.record.error = null;
						c.active = null;
						if (t.record.installationMode === 'offline') c.live = COMPONENTS.map((component) => ({
							component, versionId: target!.versions[component], contract: t.record.targetVersion, retireNotBefore: null,
						}));
					}
				}
			}
			t.phaseRevision++;
			t.record.phaseRevision = t.phaseRevision;
			const receipt = {
				id: b.messageId,
				digest,
				revision: t.phaseRevision,
				result: action,
			};
			t.receipts.push(receipt);
			compactSuccess(t);
			return { receipt, task: t, live: c.live };
		}, undefined, undefined, business);
		return reply(result);
	} catch (error) {
		return updateErrorResponse(error);
	}
}
