import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { createSwarmLifecycle, type DrainWebSocket } from './swarm-lifecycle';

test('readiness is single-flight, hides DB errors, and draining cannot become ready again', async () => {
	let checks = 0; let complete!: () => void;
	const lifecycle = createSwarmLifecycle({ version: 'test', check: async () => { checks++; await new Promise<void>(r => { complete = r; }); }, propagationMs: 0, settleMs: 0 });
	const ready = lifecycle.ready(); const second = lifecycle.ready(); await Promise.resolve(); complete();
	assert.equal(await ready, true); assert.equal(await second, true); assert.equal(checks, 1);
	const server = createServer(); await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
	const attached = lifecycle.attach(server, new Set());
	await attached.drain(); attached.detach(); assert.equal(await lifecycle.ready(), false);
	const failed = createSwarmLifecycle({ version: 'test', check: async () => { throw new Error('secret'); } });
	assert.equal(await failed.ready(), false);
});

test('HTTP streams finish naturally and WebSockets remain until the deadline, then shutdown runs once', async () => {
	let shutdowns = 0; let ended = false; let wsClosed = false;
	const clients = new Set<DrainWebSocket>();
	clients.add({ close(code) { assert.equal(code, 1012); wsClosed = true; clients.clear(); } });
	const lifecycle = createSwarmLifecycle({ version: 'test', check: async () => {}, drainMs: 150, propagationMs: 5, settleMs: 5 });
	const server = createServer((req, res) => { void lifecycle.handle(req, res).then(handled => {
		if (handled) return; res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write('data: first\n\n');
		setTimeout(() => { ended = true; res.end('data: last\n\n'); }, 40);
	}); });
	const attached = lifecycle.attach(server, clients, async () => { shutdowns++; });
	await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
	const port = (server.address() as { port: number }).port;
	const response = await fetch(`http://127.0.0.1:${port}/stream`); const body = response.text();
	const start = Date.now(); const drain = attached.drain(); assert.equal(await lifecycle.ready(), false);
	assert.match(await body, /last/); await drain; await attached.drain(); attached.detach();
	assert.equal(ended, true); assert.equal(wsClosed, true); assert.equal(shutdowns, 1); assert.ok(Date.now() - start >= 140);
});

test('a stuck readiness check fails within a deadline without queuing more DB checks', async () => {
	let checks = 0; let complete!: () => void;
	const lifecycle = createSwarmLifecycle({ version: 'test', checkTimeoutMs: 25, check: async () => {
		checks++; await new Promise<void>(r => { complete = r; });
	} });
	const result = await Promise.race([lifecycle.ready(), new Promise<string>(r => setTimeout(() => r('hung'), 150))]);
	assert.equal(result, false);
	assert.equal(await lifecycle.ready(), false);
	assert.equal(checks, 1);
	complete(); await new Promise(r => setImmediate(r));
	// A late success from the expired probe cannot turn readiness green.
	assert.equal(await lifecycle.ready(), false);
});

test('repeated termination signals share one drain instead of terminating accounting early', { skip: process.platform === 'win32' }, async t => {
	const child = spawn(process.execPath, ['--input-type=module', '-e', `
		import { createServer } from 'node:http';
		const createSwarmLifecycle = ${createSwarmLifecycle.toString()};
		const lifecycle = createSwarmLifecycle({ version: 'test', check: async () => {}, propagationMs: 250, settleMs: 0 });
		const server = createServer();
		lifecycle.attach(server, new Set(), async () => { console.log('accounting-finished'); });
		server.listen(0, '127.0.0.1', () => console.log('ready'));
	`], { stdio: ['ignore', 'pipe', 'pipe'] });
	t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
	let output = '';
	child.stdout.on('data', chunk => { output += chunk; });
	const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
		child.on('error', reject); child.on('exit', (code, signal) => resolve({ code, signal }));
	});
	await new Promise<void>((resolve, reject) => {
		const timeout = setTimeout(() => reject(new Error('Child did not start')), 5000);
		child.stdout.on('data', () => { if (output.includes('ready')) { clearTimeout(timeout); resolve(); } });
	});
	child.kill('SIGTERM'); await new Promise(r => setTimeout(r, 30)); child.kill('SIGTERM');
	assert.deepEqual(await exited, { code: 0, signal: null });
	assert.equal(output.match(/accounting-finished/g)?.length, 1);
});
