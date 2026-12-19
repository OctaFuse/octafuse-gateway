import { setTimeout as sleep } from 'node:timers/promises';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { UUID } from './protocol.mjs';
import { writeJson } from './migrations.mjs';
import { TailWindow, runProbe } from './observation.mjs';
const fault = (code, message) => Object.assign(Error(message), { code });

/** Broken collection cannot be waived. Absolute gates always run, including low-traffic recovery. */
export async function observeStage({
	platform,
	component,
	percentage,
	oldId,
	newId,
	control,
	home,
	rollback = false,
}) {
	const started = Date.now();
	let probes = 0;
	for (let i = 0; i < 10; i++) {
		await platform.probe(component, newId);
		if (percentage !== 100) await platform.probe(component, oldId);
		probes++;
		await sleep(2000);
	}
	const base = {
		identityHealthy: true,
		probesHealthy: true,
		collectionHealthy: true,
		accountingHealthy: true,
		absoluteSloHealthy: true,
		probeSamples: probes,
		samples: 0,
		comparisonHealthy: false,
	};
	if (percentage === 0) return { ...base, durationMs: Date.now() - started };
	// Identity pings and polling iterations are not completed inference/API probes.
	base.probeSamples = 0;
	let baseline = null;
	if (percentage === 100 && !rollback) {
		try {
			const saved = JSON.parse(await readFile(path.join(home, `baseline-${component}.json`), 'utf8'));
			if (saved.oldId === oldId && saved.newId === newId && Date.now() - saved.at < 1800000)
				baseline = saved.old;
		} catch {
			/* Requalify against the predeclared absolute SLO. */
		}
	}
	const requalify = percentage === 100 && !baseline && !rollback;
	const window = new TailWindow(platform.config, platform.secrets, platform.target);
	window.start();
	const pending = new Map();
	let count = 0,
		lastQuery = 0;
	const maxProbes = 450;
	try {
		while (Date.now() < started + 900000 && count < maxProbes) {
			if (window.invalid) throw fault('OBSERVABILITY_UNRELIABLE', 'Tail collection unreliable');
			// Both tails need positive continuity evidence, even while only one Worker is being promoted.
			for (const k of ['proxy', 'admin'])
				await platform.probe(
					k,
					k === component
						? newId
						: control.task.deployments?.[k]?.versions.find((v) => v.percentage > 0)?.versionId
				);
			if (component === 'proxy' && !pending.size) {
				const p = await runProbe(platform, newId);
				if (!UUID.test(p.requestId || '') || p.durationMs > platform.config.slo.maxProbeMs)
					throw fault('REQUEST_STALLED', 'Smoke request identity or deadline unknown');
				pending.set(p.requestId, Date.now());
			} else if (component === 'admin') {
				await platform.adminProbe(newId);
				base.probeSamples++;
			}
			count++;
			if (pending.size && Date.now() - lastQuery >= 5000) {
				lastQuery = Date.now();
				const batch = [...pending.keys()];
				const rows = await platform.query(
					`SELECT id,status,charged_cost,metered_cost FROM api_key_request_logs WHERE id IN (${batch
						.map((id) => `'${id}'`)
						.join(',')})`
				);
				for (const row of rows) {
					if (
						!pending.has(row.id) ||
						row.status !== 'success' ||
						row.charged_cost == null ||
						row.metered_cost == null ||
						!Number.isFinite(Number(row.charged_cost)) ||
						Number(row.charged_cost) !== 0 ||
						!Number.isFinite(Number(row.metered_cost))
					)
						throw fault('HEALTH_FAILED', 'Probe accounting mismatch');
					pending.delete(row.id);
					base.probeSamples++;
				}
			}
			if ([...pending.values()].some((at) => Date.now() - at > 20000))
				throw fault('OBSERVABILITY_UNRELIABLE', 'Probe settlement is missing or delayed');
			const summary = window.summary(component, oldId, newId, baseline);
			if (!summary.absoluteSloHealthy) throw fault('HEALTH_FAILED', 'Absolute natural request SLO failed');
			if (summary.old.count >= 100 && summary.fresh.count >= 100 && !summary.comparisonHealthy)
				throw fault('HEALTH_FAILED', 'Relative natural request SLO failed');
			const waived = control.task.sampleWaiverGeneration === control.task.observationGeneration;
			const result = {
				...base,
				...summary,
				baselineRequalified: requalify,
				durationMs: Date.now() - started,
			};
			const enough = result.samples >= 100 || waived || rollback;
			const compared =
				result.comparisonHealthy || waived || rollback || (requalify && result.probeSamples >= 100);
			if (
				result.collectionHealthy &&
				result.durationMs >= 120000 &&
				result.probeSamples >= (requalify ? 100 : 20) &&
				!pending.size &&
				enough &&
				compared
			) {
				if (percentage === 50 && summary.old.count >= 100)
					await writeJson(path.join(home, `baseline-${component}.json`), {
						at: Date.now(),
						oldId,
						newId,
						old: summary.old,
					});
				return result;
			}
			await control.heartbeat();
			await sleep(2000);
		}
		const summary = window.summary(component, oldId, newId, baseline);
		if (!summary.collectionHealthy || pending.size)
			throw fault('OBSERVABILITY_UNRELIABLE', 'Collection continuity cannot be proved');
		if (!summary.comparisonHealthy && summary.old.count >= 100 && summary.fresh.count >= 100)
			throw fault('HEALTH_FAILED', 'Relative request SLO failed');
		throw fault('INSUFFICIENT_TRAFFIC', 'Complete healthy collection but insufficient natural samples');
	} finally {
		window.stop();
	}
}
