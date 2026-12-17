import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { executeUpdate } from './execute.mjs';
import { recoverUpdate } from './recovery.mjs';
import { buildD1Plan, hash } from './protocol.mjs';

async function fixture(t) {
	const home = await mkdtemp(path.join(os.tmpdir(), 'cf-gradual-'));
	t.after(() => rm(home, { recursive: true, force: true }));
	const old = { proxy: randomUUID(), admin: randomUUID() },
		versions = { proxy: randomUUID(), admin: randomUUID() };
	const original = Object.fromEntries(
		['proxy', 'admin'].map((k) => [
			k,
			{
				settings: 'fixed-' + k,
				deployment: { id: randomUUID(), versions: [{ versionId: old[k], percentage: 100 }] },
			},
		])
	);
	const snapshot = structuredClone(original),
		writes = [],
		messages = [];
	let fault = '',
		failedOnce = false;
	const task = {
		record: {
			updateId: randomUUID(),
			mode: 'prepare',
			state: 'running',
			previousVersion: '2.22.0',
			targetVersion: 'v2.22.1',
			step: 'queued',
		},
		sourceCommit: 'a'.repeat(40),
		configFingerprint: 'b'.repeat(64),
		operations: [],
		phaseRevision: 0,
		observationGeneration: 0,
		observations: {},
	};
	const control = {
		executionId: randomUUID(),
		task,
		live: [],
		async request(action, b = {}) {
			messages.push({ action, ...b });
			if (action === 'intent') {
				task.operations.push({
					id: b.operationId,
					kind: b.kind,
					component: b.component,
					percentage: b.percentage,
					state: 'intent',
				});
				if (b.kind === 'deployment') {
					task.record.currentComponent = b.component;
					task.record.currentPercentage = b.percentage;
					task.observationGeneration++;
				}
			}
			if (action === 'confirm') {
				const op = task.operations.find((o) => o.id === b.operationId);
				op.state = 'confirmed';
				if (b.deployment) {
					task.deployments ??= Object.fromEntries(
						['proxy', 'admin'].map((k) => [k, structuredClone(original[k].deployment)])
					);
					task.deployments[op.component] = b.deployment;
				}
			}
			if (action === 'checkpoint') task.record.step = b.step;
			if (action === 'observe') task.observations[b.component] = { percentage: b.percentage };
			if (action === 'pause') {
				task.record.rolloutState = b.uncertain ? 'needs_review' : 'paused';
				task.record.pauseReason = b.reason;
			}
			if (action === 'recover') {
				task.recoveryAction = this.recoveryAction;
				task.execution = { executionId: this.executionId };
				task.observationGeneration++;
			}
			if (action === 'complete') {
				if (b.outcome === 'ready') {
					task.prepared = b.prepared;
					task.record.state = 'ready';
					this.live = ['proxy', 'admin'].map((component) => ({
						component,
						versionId: old[component],
						contract: '2.22.0',
						retireNotBefore: null,
					}));
				} else task.record.state = b.outcome === 'succeeded' ? 'succeeded' : 'failed';
			}
			if (!['operation-result', 'heartbeat'].includes(action)) task.phaseRevision++;
			return { task, live: this.live };
		},
	};
	task.execution = { executionId: control.executionId };
	const plan = buildD1Plan([{ name: '0001_init.sql', sha256: hash('SELECT 1;') }], ['0001_init.sql']);
	const platform = {
		async assertRuntimeContracts(){},
		target: path.join(home, 'target'),
		config: {},
		async snapshot() {
			return structuredClone(snapshot);
		},
		async history() {
			return [...plan.history];
		},
		async probe(k, id) {
			return { version: '2.22.0', versionId: id };
		},
		async build() {},
		async plan() {
			return structuredClone(plan);
		},
		async release() {
			return { updateProfile: 'S0-code-only' };
		},
		async support() {},
		async checkVersions() {},
		async checkMigrationReport() {},
		async archive() {
			return { files: [], digest: hash('[]') };
		},
		async verifyResources() {},
		async upload(k) {
			writes.push(['upload', k]);
			return versions[k];
		},
		async deploy(k, oldId, newId, percentage) {
			writes.push(['deploy', k, percentage]);
			snapshot[k].deployment = {
				id: randomUUID(),
				versions:
					percentage === 100
						? [{ versionId: newId, percentage: 100 }]
						: [
								{ versionId: oldId, percentage: 100 - percentage },
								{ versionId: newId, percentage },
						  ],
			};
			if (fault === 'lost-deployment' && k === 'proxy' && percentage === 10)
				throw Error('Lost response after platform accepted deployment');
			return structuredClone(snapshot[k].deployment);
		},
	};
	const observe = async ({ component, percentage }) => {
		if (fault === 'observation-50' && !failedOnce && component === 'proxy' && percentage === 50) {
			failedOnce = true;
			throw Object.assign(Error('Tail disconnected'), { code: 'OBSERVABILITY_UNRELIABLE' });
		}
		return { collectionHealthy: true, samples: 100, probeSamples: 100, comparisonHealthy: true };
	};
	const prepare = () => executeUpdate({ mode: 'prepare', control, platform, home, observe });
	const install = async () => {
		task.record.mode = 'install';
		task.record.state = 'running';
		task.execution = { executionId: control.executionId };
		task.operations = [];
		return executeUpdate({ mode: 'install', control, platform, home, observe });
	};
	return {
		home,
		old,
		versions,
		original,
		snapshot,
		writes,
		messages,
		control,
		platform,
		task,
		observe,
		prepare,
		install,
		setFault: (value) => {
			fault = value;
		},
	};
}

test('independent CLI prepares without cutting traffic, then rolls proxy and admin 0/10/50/100 without maintenance', async (t) => {
	const f = await fixture(t);
	await f.prepare();
	assert.deepEqual(f.snapshot, f.original);
	assert.equal(f.task.record.state, 'ready');
	assert.deepEqual(
		f.writes.map((x) => x[0]),
		['upload', 'upload']
	);
	await f.install();
	assert.equal(f.task.record.state, 'succeeded');
	assert.deepEqual(
		f.writes.filter((x) => x[0] === 'deploy'),
		['proxy', 'admin'].flatMap((k) => [0, 10, 50, 100].map((p) => ['deploy', k, p]))
	);
	assert.ok(f.messages.every((x) => !['maintenance', 'dispatch'].includes(x.action)));
	assert.equal(
		f.task.operations.every((o) => o.state === 'confirmed'),
		true
	);
	for (const k of ['proxy', 'admin'])
		assert.deepEqual(f.snapshot[k].deployment.versions, [{ versionId: f.versions[k], percentage: 100 }]);
});

test('accepted deployment with lost response retains an unresolved intent and never retries or advances', async (t) => {
	const f = await fixture(t);
	await f.prepare();
	f.setFault('lost-deployment');
	await assert.rejects(f.install(), /Lost response/);
	assert.equal(f.task.record.rolloutState, 'needs_review');
	assert.equal(f.task.operations.filter((o) => o.state !== 'confirmed').length, 1);
	assert.deepEqual(
		f.writes.filter((x) => x[0] === 'deploy'),
		[
			['deploy', 'proxy', 0],
			['deploy', 'proxy', 10],
		]
	);
});

test('resume at confirmed 50% re-observes the current stage without re-upload or repeating the deployment', async (t) => {
	const f = await fixture(t);
	await f.prepare();
	f.setFault('observation-50');
	await assert.rejects(f.install(), /disconnected/);
	assert.equal(f.task.record.rolloutState, 'paused');
	f.control.executionId = randomUUID();
	f.task.execution = { executionId: f.control.executionId };
	await executeUpdate({ mode: 'install', ...f, recovery: true });
	assert.equal(f.task.record.state, 'succeeded');
	assert.equal(f.writes.filter((x) => x[0] === 'upload').length, 2);
	assert.equal(f.writes.filter((x) => x[1] === 'proxy' && x[2] === 50).length, 1);
});

test('configuration drift before install changes no traffic and does not manufacture success', async (t) => {
	const f = await fixture(t);
	await f.prepare();
	f.snapshot.proxy.settings = 'external-change';
	await assert.rejects(f.install(), /drift/);
	assert.equal(f.writes.filter((x) => x[0] === 'deploy').length, 0);
	assert.equal(f.task.record.rolloutState, 'paused');
});

test('recovery rollback restores admin first, then proxy, retaining the original task and D1', async (t) => {
	const f = await fixture(t);
	await f.prepare();
	f.setFault('observation-50');
	await assert.rejects(f.install());
	f.control.executionId = randomUUID();
	f.control.recoveryAction = 'rollback';
	const report = {
		updateId: f.task.record.updateId,
		executionId: f.control.executionId,
		phaseRevision: f.task.phaseRevision,
		snapshot: structuredClone(f.snapshot),
		history: await f.platform.history(),
	};
	await recoverUpdate({ action: 'rollback', authorizationId: randomUUID(), report, ...f });
	assert.equal(f.task.record.state, 'failed');
	assert.deepEqual(f.writes.filter((x) => x[0] === 'deploy').slice(-2), [
		['deploy', 'admin', 100],
		['deploy', 'proxy', 100],
	]);
	for (const k of ['proxy', 'admin'])
		assert.deepEqual(f.snapshot[k].deployment.versions, [{ versionId: f.old[k], percentage: 100 }]);
});
