import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { d1 } from '../../test-support/sqlite-d1';
import { BUSINESS_PROTOCOL, UPDATE_BUSINESS_KEY, UpdateBusinessStore, withUpdateBusiness,
	trackUpdateSocket, trackUpdateWork, type BusinessState } from './update-business';

const proxy = '12345678-1234-4123-8123-123456789abc';
const admin = '22345678-1234-4123-8123-123456789abc';
function deferred() { let resolve!: () => void; const promise = new Promise<void>((done) => { resolve = done; }); return { promise, resolve }; }
function fixture(t: { after(fn: () => void): void }) {
	const sqlite = new DatabaseSync(':memory:');
	sqlite.exec('CREATE TABLE system_config(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT)');
	t.after(() => sqlite.close());
	const state: BusinessState = { protocol: 1, instance: 'test', phase: 'open', updateId: null, configFrozen: false,
		versions: { [proxy]: { component: 'proxy', active: 0, configActive: 0 }, [admin]: { component: 'admin', active: 0, configActive: 0 } } };
	sqlite.prepare('INSERT INTO system_config(key,value) VALUES (?,?)').run(UPDATE_BUSINESS_KEY, JSON.stringify(state));
	const DB = d1(sqlite), store = new UpdateBusinessStore(DB, 'test');
	const env = { DB, OCTAFUSE_UPDATE_BUSINESS_PROTOCOL: BUSINESS_PROTOCOL, OCTAFUSE_UPDATE_INSTANCE: 'test', VERSION_METADATA: { id: proxy } };
	const pending: Promise<unknown>[] = [], ctx = { waitUntil(p: Promise<unknown>) { pending.push(p); } };
	const read = async () => (await store.load()).value;
	const patch = (change: Partial<BusinessState>) => {
		const current = JSON.parse(sqlite.prepare('SELECT value FROM system_config WHERE key=?').get(UPDATE_BUSINESS_KEY)!.value as string);
		sqlite.prepare('UPDATE system_config SET value=? WHERE key=?').run(JSON.stringify({ ...current, ...change }), UPDATE_BUSINESS_KEY);
	};
	return { sqlite, DB, store, env, ctx, pending, read, patch };
}
test('admission closes atomically and completion is once-only without expiring an active count', async (t) => {
	const f = fixture(t);
	const finish = await f.store.enter(proxy, 'proxy');
	f.patch({ phase: 'draining', updateId: admin });
	await assert.rejects(f.store.enter(proxy, 'proxy'));
	assert.equal((await f.read()).versions[proxy].active, 1);
	await finish(); await finish();
	assert.equal((await f.read()).versions[proxy].active, 0);
	f.patch({ phase: 'open', versions: { [admin]: { component: 'admin', active: 0, configActive: 0 } } });
	await assert.rejects(f.store.enter(proxy, 'proxy'));
});

test('repeated admissions keep integral JSON counters across numeric D1 bindings', async (t) => {
	const f = fixture(t);
	for (let i = 0; i < 10; i++) {
		const end = await f.store.enter(proxy, 'proxy');
		const save = await f.store.enter(admin, 'admin', true);
		await end(); await save();
	}
	assert.equal((await f.read()).versions[proxy].active, 0);
	assert.equal((await f.read()).versions[admin].configActive, 0);
	assert.equal(f.sqlite.prepare("SELECT json_type(value, ?) AS kind FROM system_config").get(`$.versions."${proxy}".configActive`)!.kind, 'integer');
});
test('configuration freeze coordinates only configuration writers; normal business keeps serving', async (t) => {
	const f = fixture(t);
	const finish = await f.store.enter(admin, 'admin', true);
	f.patch({ configFrozen: true, updateId: admin });
	await assert.rejects(f.store.enter(admin, 'admin', true));
	const ordinary = await f.store.enter(proxy, 'proxy');
	assert.equal((await f.read()).versions[admin].configActive, 1);
	await finish(); await ordinary();
	assert.equal((await f.read()).versions[admin].configActive, 0);
});
test('HTTP completion waits for the response and all delayed settlement, including nested work', async (t) => {
	const f = fixture(t), settle = deferred(), child = deferred();
	const response = await withUpdateBusiness(new Request('https://proxy.example.com/'), f.env, f.ctx, 'proxy', async (ctx) => {
		ctx.waitUntil(settle.promise.then(() => { ctx.waitUntil(child.promise); }));
		return new Response('ok');
	});
	assert.equal((await f.read()).versions[proxy].active, 1);
	assert.equal(await response.text(), 'ok');
	settle.resolve(); await Promise.resolve();
	assert.equal((await f.read()).versions[proxy].active, 1);
	child.resolve(); await Promise.all(f.pending);
	assert.equal((await f.read()).versions[proxy].active, 0);
});
test('client cancellation does not declare late settlement idle', async (t) => {
	const f = fixture(t), settle = deferred();
	const response = await withUpdateBusiness(new Request('https://proxy.example.com/'), f.env, f.ctx, 'proxy', async (ctx) => {
		ctx.waitUntil(settle.promise);
		return new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array([1])); } }));
	});
	await response.body!.cancel();
	assert.equal((await f.read()).versions[proxy].active, 1);
	settle.resolve(); await Promise.all(f.pending);
	assert.equal((await f.read()).versions[proxy].active, 0);
});
test('socket close and a still-running authorization check both remain inside completion', async (t) => {
	const f = fixture(t), check = deferred(), socket = new EventTarget();
	const response = await withUpdateBusiness(new Request('https://proxy.example.com/'), f.env, f.ctx, 'proxy', async () => {
		trackUpdateSocket(socket); trackUpdateSocket(socket);
		trackUpdateWork(check.promise);
		return new Response('socket simulation');
	});
	await response.text();
	socket.dispatchEvent(new Event('close'));
	assert.equal((await f.read()).versions[proxy].active, 1);
	check.resolve(); await Promise.all(f.pending);
	assert.equal((await f.read()).versions[proxy].active, 0);
});
test('unknown or missing state fails closed; unconfigured requests never query the update key', async (t) => {
	const f = fixture(t);
	f.sqlite.prepare('DELETE FROM system_config').run();
	let called = false;
	assert.equal((await withUpdateBusiness(new Request('https://proxy.example.com/'), f.env, f.ctx, 'proxy', async () => {
		called = true; return new Response();
	})).status, 503);
	assert.equal(called, false);
	const DB = { prepare() { throw Error('Must not query'); } } as never;
	assert.equal((await withUpdateBusiness(new Request('https://proxy.example.com/'), { DB }, f.ctx, 'proxy', async () => new Response())).status, 200);
});

test('malformed guard fields and oversized signed probe bodies never enter business', async (t) => {
	const f = fixture(t);
	f.sqlite.prepare("UPDATE system_config SET value=json_set(value,'$.configFrozen',0)").run();
	await assert.rejects(f.store.enter(proxy, 'proxy'));
	f.patch({ configFrozen: false, phase: 'verifying', updateId: admin });
	let called = false;
	const r = await withUpdateBusiness(new Request('https://proxy.example.com/v1/embeddings', {
		method: 'POST', body: 'x'.repeat(24001), headers: { 'X-Octafuse-Signature': 'a'.repeat(64) },
	}), f.env, f.ctx, 'proxy', async () => { called = true; return new Response(); });
	assert.equal(r.status, 503); assert.equal(called, false);
	assert.equal((await f.read()).versions[proxy].active, 0);
});
test('rejected background work retains the counter instead of authorizing destructive SQL', async (t) => {
	const f = fixture(t);
	const response = await withUpdateBusiness(new Request('https://proxy.example.com/'), f.env, f.ctx, 'proxy', async (ctx) => {
		ctx.waitUntil(Promise.reject(Error('Unsettled write'))); return new Response('ok');
	});
	await response.text(); await Promise.allSettled(f.pending);
	assert.equal((await f.read()).versions[proxy].active, 1);
});
