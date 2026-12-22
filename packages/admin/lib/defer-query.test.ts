import assert from 'node:assert/strict';
import test from 'node:test';
import { deferQuery } from './defer-query';
import { createMaintenanceQuery } from './maintenance-query';

test('effect replay discards the first request but a later mount still loads fresh data', async () => {
	const calls: string[] = [];
	const mount = (query: string) => deferQuery(() => calls.push(query));
	const cleanup = mount('discarded');
	cleanup();
	const unmount = mount('first');
	await Promise.resolve();
	assert.deepEqual(calls, ['first']);
	unmount();
	mount('next');
	await Promise.resolve();
	assert.deepEqual(calls, ['first', 'next']);
});

test('unmount before the query runs cancels it without requiring another mount', async () => {
	const cancel = deferQuery(() => assert.fail('unexpected request'));
	cancel();
	await Promise.resolve();
});

test('maintenance banner and panel share pending reads, including failures, but never cache completed reads', async (t) => {
	let requests = 0;
	t.mock.method(globalThis, 'fetch', async () => {
		requests++;
		if (requests === 2) return Response.json({ success: false, message: 'offline' }, { status: 503 });
		return Response.json({ success: true, data: { config: { enabled: requests === 1 } } });
	});
	const query = createMaintenanceQuery();
	const [banner, panel] = await Promise.all([query(), query()]);
	assert.equal(requests, 1);
	assert.equal(banner.config.enabled, true);
	assert.equal(panel.config.enabled, true);
	await Promise.all([assert.rejects(query(), /offline/), assert.rejects(query(), /offline/)]);
	assert.equal(requests, 2);
	assert.equal((await query()).config.enabled, false);
	assert.equal(requests, 3);
});
