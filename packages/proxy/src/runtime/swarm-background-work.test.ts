import assert from 'node:assert/strict';
import test from 'node:test';
import { enableSwarmBackgroundTracking, trackSwarmBackgroundWork, drainSwarmBackgroundWork, SWARM_ACCOUNTING_TIMEOUT_MS } from './swarm-background-work';
import { MAX_DRAIN_SECONDS } from '@octafuse/core/lib/client-abort-policy';

test('Swarm shutdown awaits accounting, reports unresolved work and tolerates rejected tracked promises', async () => {
	enableSwarmBackgroundTracking();
	let finish!: () => void;
	trackSwarmBackgroundWork(new Promise<void>(resolve => { finish = resolve; }));
	await assert.rejects(() => drainSwarmBackgroundWork(10), /accounting/);
	finish(); await drainSwarmBackgroundWork();
	trackSwarmBackgroundWork(Promise.reject(new Error('simulated accounting failure')));
	await drainSwarmBackgroundWork();
	assert.ok(true);
});

test('shutdown includes late accounting registered by a still-running HTTP handler', async () => {
	enableSwarmBackgroundTracking();
	let accounted = false;
	const handler = new Promise<void>(resolve => setTimeout(() => {
		trackSwarmBackgroundWork(new Promise<void>(done => setTimeout(() => { accounted = true; done(); }, 25)));
		resolve();
	}, 10));
	trackSwarmBackgroundWork(handler);
	await drainSwarmBackgroundWork(200);
	assert.equal(accounted, true);
	assert.ok(SWARM_ACCOUNTING_TIMEOUT_MS > MAX_DRAIN_SECONDS * 1000, 'shutdown must cover the maximum supported cancellation window plus the DB write');
});
