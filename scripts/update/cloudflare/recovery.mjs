import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { hash, UUID } from './protocol.mjs';
import { writeJson } from './migrations.mjs';
import { executeUpdate, loadBundle, loadMigrationBaseline } from './execute.mjs';

/** Read-only evidence collection. An absent response never proves an operation did not apply. */
export async function inspectUpdate({ control, platform, home, updateId, sameExecution = false }) {
	await control.request('operation-result', { updateId }, { inspect: true });
	const snapshot = await platform.snapshot(),
		task = control.task;
	const report = {
		updateId,
		executionId: control.executionId,
		recoveryMode: sameExecution ? 'same-execution' : 'transfer',
		phaseRevision: task.phaseRevision,
		epoch: task.execution?.epoch,
		snapshot,
		deployments: Object.fromEntries(['proxy', 'admin'].map((k) => [k, snapshot[k].deployment])),
		history: await platform.history(),
		operations: task.operations,
		reconciliations: task.operations
			.filter((o) => o.state !== 'confirmed')
			.map((o) => ({
				operationId: o.id,
				resolution: null,
				evidenceDigest: null,
			})),
		collectedAt: new Date().toISOString(),
	};
	await writeJson(path.join(home, 'recovery-report.json'), report);
	return report;
}

/** Consume exactly one console authorization; never steal or recreate the original task. */
export async function recoverUpdate({ action, authorizationId, report, control, platform, home, observe }) {
	if (
		!['observe', 'resume', 'rollback', 'finalize'].includes(action) ||
		!UUID.test(authorizationId) ||
		report.executionId !== control.executionId
	)
		throw Error('Recovery identity and authorization required');
	await control.request('operation-result', { updateId: report.updateId }, { inspect: true });
	if (control.task.record.installationMode === 'offline')
		throw Error('Online recovery cannot operate on downtime tasks; manual handling required');
	if (
		control.task.phaseRevision !== report.phaseRevision ||
		JSON.stringify(await platform.snapshot()) !== JSON.stringify(report.snapshot) ||
		JSON.stringify(await platform.history()) !== JSON.stringify(report.history)
	)
		throw Error('Recovery evidence changed; inspect and authorize again');
	await control.request('recover', {
		authorizationId,
		evidenceDigest: hash(JSON.stringify(report)),
	});
	try {
		if (action !== control.task.recoveryAction) throw Error('Recovery action does not match authorization');
		if (action === 'resume')
			return await executeUpdate({
				mode: control.task.record.mode,
				control,
				platform,
				home,
				observe,
				recovery: true,
			});
		if (action === 'finalize' && !control.task.prepared) {
			if (control.task.operations.some((o) => o.kind !== 'upload'))
				throw Error('Preparation has unreviewed data changes');
			await control.request('complete', { outcome: 'aborted' });
			return control.task;
		}
		const bundle = await loadBundle(home, control.task, { recovery: true });
		const migratedConfiguration = await loadMigrationBaseline(home, control.task, bundle);
		await platform.release(control.task, await platform.plan(), control.live, bundle.catalog);
		await platform.checkVersions(bundle.versions, bundle.original);
		const fixed = async () => {
			await control.request('operation-result');
			const snapshot = await platform.snapshot();
			for (const k of ['proxy', 'admin']) {
				if (
					snapshot[k].settings !== bundle.originalSnapshot[k].settings ||
					snapshot[k].configuration !== (migratedConfiguration?.[k] ?? bundle.originalSnapshot[k].configuration) ||
					JSON.stringify(snapshot[k].deployment) !==
						JSON.stringify(control.task.deployments?.[k] || bundle.original[k])
				)
					throw Error('Recovery configuration or deployment drift');
				for (const version of snapshot[k].deployment.versions) await platform.probe(k, version.versionId);
			}
			return snapshot;
		};
		await fixed();
		await platform.support(bundle.release, migratedConfiguration ? { capabilityFingerprint: bundle.originalSnapshot.proxy.configuration } : undefined);
		if (action === 'observe') {
			const t = control.task,
				component = t.record.currentComponent,
				percentage = t.record.currentPercentage;
			if (!component || percentage === undefined) throw Error('There is no deployed stage to observe');
			const result = await observe({
				platform,
				component,
				percentage,
				oldId: bundle.original[component].versions[0].versionId,
				newId: bundle.versions[component],
				control,
				bundle,
				home,
			});
			await control.request('observe', {
				component,
				percentage,
				observationGeneration: control.task.observationGeneration,
				observation: result,
				evidenceDigest: hash(JSON.stringify(result)),
			});
			// Observation never grants permission to change traffic.
			await control.request('pause', { reason: 'OBSERVATION_COMPLETE' });
			return control.task;
		}
		if (action === 'rollback') {
			for (const component of ['admin', 'proxy']) {
				await fixed();
				const oldId = bundle.original[component].versions[0].versionId,
					operationId = crypto.randomUUID();
				await control.request('intent', {
					operationId,
					kind: 'deployment',
					component,
					percentage: 100,
					intentDigest: hash(JSON.stringify({ component, oldId })),
				});
				const deployment = await platform.deploy(component, oldId, oldId, 100);
				await control.request('confirm', {
					operationId,
					deployment,
					evidenceDigest: hash(JSON.stringify(deployment)),
				});
				const result = await observe({
					platform,
					component,
					percentage: 100,
					oldId,
					newId: oldId,
					control,
					bundle,
					home,
					rollback: true,
				});
				await control.request('observe', {
					component,
					percentage: 100,
					observationGeneration: control.task.observationGeneration,
					observation: result,
					evidenceDigest: hash(JSON.stringify(result)),
				});
			}
			await fixed();
			await control.request('complete', {
				outcome: 'rolled_back',
				finalVerified: true,
			});
		} else {
			// External repair is not reported as a successful automatic installation.
			const snapshot = await fixed();
			if (
				control.task.operations.every((o) => o.kind === 'upload') &&
				['proxy', 'admin'].every(
					(k) => JSON.stringify(snapshot[k].deployment) === JSON.stringify(bundle.original[k])
				)
			) {
				await control.request('complete', { outcome: 'aborted', finalVerified: true });
				return control.task;
			}
			if (
				['proxy', 'admin'].some(
					(k) =>
						snapshot[k].deployment.versions.length !== 1 ||
						snapshot[k].deployment.versions[0].percentage !== 100
				)
			)
				throw Error('Mixed traffic cannot be finalized');
			await control.request('complete', {
				outcome: 'externally_resolved',
				finalVerified: true,
			});
		}
		return control.task;
	} catch (error) {
		try {
			await control.request('operation-result');
			await control.request('pause', {
				reason: error.code || 'RECOVERY_STOPPED',
				uncertain: control.task.operations.some((o) => o.state !== 'confirmed'),
			});
		} catch {
			/* Preserve the original occupancy. */
		}
		throw error;
	}
}

export const readRecoveryReport = async (file) => JSON.parse(await readFile(file, 'utf8'));
