import test from 'node:test';
import assert from 'node:assert/strict';
import { waitBusinessIdle, verifyOffline, initializeFirstBusiness } from './business.mjs';

test('drain deadline never expires or clears a still-active count', async () => {
	let clock = 0, queries = 0;
	const control = { task: { record: { updateId: 'task' } }, async request(action) {
		assert.equal(action, 'business-status'); queries++;
		return { protocol: 1, updateId: 'task', phase: 'draining', versions: { old: { active: 1 } } };
	} };
	await assert.rejects(waitBusinessIdle(control, { phase: 'draining', timeoutMs: 10,
		now: () => clock, wait: async (ms) => { clock += ms; } }), (e) => e.code === 'UPDATE_DRAIN_TIMEOUT');
	assert.equal(queries, 2);
});
test('idle proof rejects wrong protection owner, phase and malformed counts', async () => {
	for (const patch of [{ updateId: 'other' }, { phase: 'open' }, { versions: { old: { active: null } } }]) {
		const control = { task: { record: { updateId: 'task' } }, async request() {
			return { protocol: 1, updateId: 'task', phase: 'draining', versions: { old: { active: 0 } }, ...patch };
		} };
		await assert.rejects(waitBusinessIdle(control, { phase: 'draining' }));
	}
});
test('offline business verification checks real settlement and original database integrity', async () => {
	const id = '12345678-1234-4123-8123-123456789abc';
	const platform = { config: { slo: { maxProbeMs: 100 } }, async probe() {}, async adminProbe() {},
		async inferenceProbe() { return { requestId: id, durationMs: 1 }; }, async verifyResources() {},
		async query(sql) { return sql === 'PRAGMA quick_check' ? [{ quick_check: 'ok' }] :
			[{ id, status: 'success', charged_cost: 0, metered_cost: 1 }]; } };
	const bundle = { versions: { proxy: 'proxy', admin: 'admin' }, resources: {} };
	await verifyOffline(platform, bundle);
	platform.query = async () => [{ id, status: 'success', charged_cost: 1, metered_cost: 1 }];
	await assert.rejects(verifyOffline(platform, bundle), /accounting/);
});
test('first enrollment rejects mismatched Worker commits without any control mutation', async () => {
	let writes = 0;
	await assert.rejects(initializeFirstBusiness({ control: { async request() { writes++; } }, platform: {
		config: { businessProtocol: 'counter-v1' }, async deployment(k) { return { versions: [{ versionId: k, percentage: 100 }] }; },
		async businessHealth(k) { return { commit: k, version: '2.22.0', state: null }; },
	} }), /one verified release/);
	assert.equal(writes, 0);
});
