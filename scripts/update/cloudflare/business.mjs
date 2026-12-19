import { setTimeout as sleep } from 'node:timers/promises';
import { UUID } from './protocol.mjs';

/** New, not-yet-delivered deployment only. Never enroll historical traffic by resetting counters. */
export async function initializeFirstBusiness({ control, platform }) {
	if (platform.config.businessProtocol !== 'counter-v1') throw Error('Configure the fixed business protocol');
	const identities = {}, versions = {};
	for (const k of ['proxy', 'admin']) {
		const deployment = await platform.deployment(k);
		if (deployment.versions.length !== 1 || deployment.versions[0].percentage !== 100) throw Error('First deployment is split');
		versions[k] = deployment.versions[0].versionId;
		identities[k] = await platform.businessHealth(k, versions[k]);
		if (identities[k].state && (identities[k].state.phase !== 'open' || identities[k].state.updateId !== null))
			throw Error('Existing business protection cannot be initialized again');
	}
	if (identities.proxy.version !== identities.admin.version || identities.proxy.commit !== identities.admin.commit)
		throw Error('First deployment must use one verified release commit');
	const history = await platform.history();
	if (!history.length) throw Error('Initialize the original D1 schema before business enrollment');
	await control.request('initialize-business', { firstDeploymentConfirmed: true, versions });
	await platform.businessBaseline();
}

/** Deadline bounds waiting, never converts missing work into a zero counter. */
export async function waitBusinessIdle(control, { phase, field = 'active', timeoutMs = 900000,
	now = Date.now, wait = sleep } = {}) {
	const deadline = now() + timeoutMs;
	for (;;) {
		const s = await control.request('business-status', {}, { inspect: true });
		if (s.protocol !== 1 || s.updateId !== control.task.record.updateId || s.phase !== phase ||
			!s.versions || Object.values(s.versions).some((v) => !Number.isSafeInteger(v[field]) || v[field] < 0))
			throw Error('Business protection or invocation counts changed');
		if (Object.values(s.versions).every((v) => v[field] === 0)) return s;
		if (now() >= deadline) throw Object.assign(Error('Old work did not finish within the update drain budget'), { code: 'UPDATE_DRAIN_TIMEOUT' });
		await wait(Math.min(1000, Math.max(1, deadline - now())));
	}
}

/** Runs only on the exact new versions while ordinary business remains closed. */
export async function verifyOffline(platform, bundle, { now = Date.now, wait = sleep } = {}) {
	for (const k of ['proxy', 'admin']) await platform.probe(k, bundle.versions[k]);
	await platform.adminProbe(bundle.versions.admin);
	const proof = await platform.inferenceProbe(bundle.versions.proxy);
	if (!UUID.test(proof.requestId ?? '') || !Number.isFinite(proof.durationMs) ||
		proof.durationMs > platform.config.slo.maxProbeMs) throw Error('Offline inference probe identity or latency invalid');
	const deadline = now() + 25000;
	for (;;) {
		const rows = await platform.query(`SELECT id,status,charged_cost,metered_cost FROM api_key_request_logs WHERE id='${proof.requestId}'`);
		if (rows.length === 1) {
			const row = rows[0];
			if (row.id !== proof.requestId || row.status !== 'success' || row.charged_cost == null ||
				row.metered_cost == null || Number(row.charged_cost) !== 0 || !Number.isFinite(Number(row.metered_cost)))
				throw Error('Offline inference probe accounting failed');
			break;
		}
		if (rows.length || now() >= deadline) throw Error('Offline inference settlement is unknown');
		await wait(500);
	}
	const integrity = await platform.query('PRAGMA quick_check');
	if (integrity.length !== 1 || Object.values(integrity[0])[0] !== 'ok') throw Error('Original D1 integrity check failed');
	await platform.verifyResources(bundle.resources);
}
