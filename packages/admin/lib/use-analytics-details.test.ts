import assert from 'node:assert/strict';
import test from 'node:test';
import { createAnalyticsDetails, type AnalyticsDetail } from './use-analytics-details';

const initial = { preset: 'today', start_date: '2026-12-16 16:00:00', end_date: '2026-12-17 03:00:00' } as const;
const refreshed = { ...initial, end_date: '2026-12-17 03:00:10' };

function setup() {
	let details: ReadonlyMap<string, AnalyticsDetail<number>> = new Map();
	const actions = createAnalyticsDetails<string, number>({
		endpoint: 'providers',
		key: (group) => group,
		setFilter(params, group) {
			params.set('model_id', 'demo');
			params.set('route_group', group);
		},
	}, (next) => { details = next; });
	return { ...actions, get: (group: string) => details.get(group) };
}

test('refresh reloads only expanded groups still present, using the new summary range', async (t) => {
	const requests: URL[] = [];
	t.mock.method(globalThis, 'fetch', async (url: string) => {
		requests.push(new URL(url, 'http://localhost'));
		return Response.json({ success: true, data: [requests.length] });
	});
	const { toggle, refreshDetails, get } = setup();
	await toggle('free', initial);
	await toggle('default', initial);
	await toggle('default', initial);
	await toggle('gone', initial);
	const pending = refreshDetails(['default', 'free'], refreshed);
	assert.equal(get('free')?.status, 'loading');
	assert.equal(await pending, true);
	assert.equal(requests.length, 4);
	assert.equal(requests[3].pathname, '/api/admin/analytics/providers');
	assert.deepEqual(Object.fromEntries(requests[3].searchParams), {
		start_date: refreshed.start_date, end_date: refreshed.end_date, model_id: 'demo', route_group: 'free',
	});
	assert.deepEqual(get('free'), { expanded: true, status: 'ready', rows: [4] });
	assert.equal(get('gone'), undefined);
	assert.equal(get('default'), undefined);
	await toggle('default', refreshed);
	assert.deepEqual(get('default')?.rows, [5]);
});

test('late responses cannot overwrite refreshed data or reopen a collapsed row', async (t) => {
	const old = Promise.withResolvers<Response>();
	const current = Promise.withResolvers<Response>();
	t.mock.method(globalThis, 'fetch', (url: string) =>
		new URL(url, 'http://localhost').searchParams.get('end_date') === initial.end_date ? old.promise : current.promise);
	const { toggle, refreshDetails, get, resetDetails } = setup();
	const first = toggle('free', initial);
	const refresh = refreshDetails(['free'], refreshed);
	await toggle('free', refreshed);
	current.resolve(Response.json({ success: true, data: [152] }));
	assert.equal(await refresh, true);
	old.resolve(Response.json({ success: true, data: [151] }));
	await first;
	assert.deepEqual(get('free'), { expanded: false, status: 'ready', rows: [152] });
	resetDetails();
	assert.equal(get('free'), undefined);
});

test('a failed detail refresh is distinct from an empty result and can be retried', async (t) => {
	t.mock.method(console, 'error', () => {});
	const responses = [
		Response.json({ success: true, data: [151] }),
		Response.json({ success: false }, { status: 500 }),
		Response.json({ success: true, data: [] }),
	];
	t.mock.method(globalThis, 'fetch', async () => responses.shift());
	const { toggle, refreshDetails, get } = setup();
	await toggle('free', initial);
	assert.equal(await refreshDetails(['free'], refreshed), false);
	assert.equal(get('free')?.status, 'error');
	await toggle('free', refreshed);
	await toggle('free', refreshed);
	assert.deepEqual(get('free'), { expanded: true, status: 'ready', rows: [] });
});

test('cancel aborts in-flight reads without blocking later toggles after effect replay', async (t) => {
	let requests = 0;
	t.mock.method(globalThis, 'fetch', async (_url: string, init?: RequestInit) => {
		requests++;
		assert.equal(init?.signal?.aborted, false);
		return Response.json({ success: true, data: [requests] });
	});
	const { toggle, cancel, get } = setup();
	cancel();
	await toggle('free', initial);
	assert.equal(requests, 1);
	assert.deepEqual(get('free'), { expanded: true, status: 'ready', rows: [1] });
});
