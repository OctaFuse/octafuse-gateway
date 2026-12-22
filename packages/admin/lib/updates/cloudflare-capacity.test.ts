import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { d1 } from '../../../core/test-support/sqlite-d1';
import { CloudflareUpdateStore } from './cloudflare-update-store';
import type { CloudflareTask } from './cloudflare-gradual-types';
import { UPDATE_CAPACITY, compactSuccess, reserveControlAction, stateBytes } from './cloudflare-capacity';

function task(id = crypto.randomUUID()): CloudflareTask {
	return {
		sourceCommit: 'b'.repeat(40), configFingerprint: 'c'.repeat(64), challenge: crypto.randomUUID(),
		phaseRevision: 1, observationGeneration: 1, receipts: [], operations: [],
		record: { updateId: id, previousVersion: '2.22.0', targetVersion: 'v2.22.1',
			state: 'succeeded', mode: 'install', step: 'done', terminalOutcome: 'installed',
			rolloutState: 'complete', maintenanceState: 'disabled', owner: 'runner',
			startedAt: new Date(0).toISOString(), finishedAt: new Date().toISOString(), error: null },
	};
}
function fill(t: CloudflareTask, receipts: number, operations: number) {
	t.receipts = Array.from({ length: receipts }, () => ({ id: crypto.randomUUID(),
		digest: 'd'.repeat(64), revision: 500, result: 'confirm' }));
	t.operations = Array.from({ length: operations }, () => ({ id: crypto.randomUUID(),
		digest: 'd'.repeat(64), kind: 'deployment', component: 'proxy', percentage: 100,
		state: 'confirmed', evidenceDigest: 'e'.repeat(64) }));
}
test('serialized worst-case evidence fits the active slot including online recovery reserve', () => {
	const t = task();
	fill(t, UPDATE_CAPACITY.receipts, UPDATE_CAPACITY.operations);
	assert.ok(stateBytes(t) < UPDATE_CAPACITY.taskBytes);
	fill(t, UPDATE_CAPACITY.receipts - UPDATE_CAPACITY.recoveryReceipts, 56);
	assert.throws(() => reserveControlAction(t, 'intent'));
	assert.doesNotThrow(() => reserveControlAction(t, 'confirm'));
	assert.doesNotThrow(() => reserveControlAction(t, 'pause'));
	assert.doesNotThrow(() => reserveControlAction(t, 'recover'));
	t.recoveryAction = 'rollback';
	assert.doesNotThrow(() => reserveControlAction(t, 'intent'));
	fill(t, 188, 60);
	assert.throws(() => reserveControlAction(t, 'intent'));
	fill(t, 187, 60);
	for (const action of ['intent', 'confirm', 'observe', 'complete']) {
		assert.doesNotThrow(() => reserveControlAction(t, action));
		t.receipts.push({ id: crypto.randomUUID(), digest: 'd'.repeat(64), revision: 501, result: action });
	}
});
test('successful compaction preserves only the final replay receipt; failed evidence stays intact', () => {
	const t = task();
	fill(t, 70, 24);
	const last = t.receipts.at(-1);
	t.execution = { executorId: 'cli', executionId: crypto.randomUUID(), epoch: crypto.randomUUID() };
	compactSuccess(t);
	assert.deepEqual(t.receipts, [last]);
	assert.equal(t.operations.length, 0);
	assert.equal(t.execution, undefined);
	assert.ok(stateBytes(t) < 2048);
	t.record.state = 'failed';
	fill(t, 70, 24);
	const before = JSON.stringify(t);
	compactSuccess(t);
	assert.equal(JSON.stringify(t), before);
});
test('capacity pressure removes only safe success history and preserves latest success, failure, ready and live evidence', async () => {
	const sqlite = new DatabaseSync(':memory:');
	try {
		sqlite.exec('CREATE TABLE system_config(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT)');
		const store = new CloudflareUpdateStore(d1(sqlite), 'capacity');
		const failed = task(), ready = task(), last = task();
		failed.record.state = 'failed';
		failed.record.manualReviewRequired = true;
		ready.record.state = 'ready';
		ready.record.step = 'awaiting_confirmation';
		await store.mutate((c) => {
			for (let i = 0; i < 15; i++) {
				const old = task(); old.record.finishedAt = new Date(i).toISOString();
				c.tasks[old.record.updateId] = old;
			}
			c.tasks[last.record.updateId] = last;
		});
		await store.mutate((c) => {
			c.tasks[failed.record.updateId] = failed;
			c.tasks[ready.record.updateId] = ready;
			c.latest = ready.record.updateId;
			c.live = [{ component: 'proxy', versionId: crypto.randomUUID(), contract: 'unknown-legacy', retireNotBefore: null }];
		});
		const c = (await store.load()).value;
		assert.equal(Object.keys(c.tasks).length, UPDATE_CAPACITY.tasks);
		for (const saved of [last, failed, ready]) assert.ok(c.tasks[saved.record.updateId]);
		assert.equal(c.live[0].contract, 'unknown-legacy');
		const before = JSON.stringify(c);
		await assert.rejects(store.mutate((next) => {
			for (let i = 0; i <= UPDATE_CAPACITY.tasks; i++) {
				const unresolved = task(); unresolved.record.state = 'failed';
				next.tasks[unresolved.record.updateId] = unresolved;
			}
		}));
		assert.equal(JSON.stringify((await store.load()).value), before);
	} finally { sqlite.close(); }
});
