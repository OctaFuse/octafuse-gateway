import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { createSwarmLifecycle } from '@octafuse/core/lib/swarm-lifecycle';

test('Swarm drain preserves a live WebSocket until its deadline and closes its upstream before storage shutdown', { timeout: 5000 }, async t => {
	const upstream = new WebSocketServer({ host: '127.0.0.1', port: 0 });
	await once(upstream, 'listening');
	let upstreamClosed = false;
	let settle!: () => void;
	const settled = new Promise<void>(r => { settle = r; });
	upstream.on('connection', socket => {
		socket.on('message', data => socket.send(data));
		socket.on('close', () => { upstreamClosed = true; settle(); });
	});
	const lifecycle = createSwarmLifecycle({ version: 'test', check: async () => {}, propagationMs: 0, drainMs: 150, settleMs: 0 });
	const server = createServer(); const wss = new WebSocketServer({ noServer: true });
	const clients = new Set<WebSocket>(); const outbound = new Set<WebSocket>();
	server.on('upgrade', (request, socket, head) => wss.handleUpgrade(request, socket, head, downstream => {
		clients.add(downstream);
		const target = new WebSocket(`ws://127.0.0.1:${(upstream.address() as { port: number }).port}`); outbound.add(target);
		downstream.on('message', data => { if (target.readyState === WebSocket.OPEN) target.send(data); });
		target.on('message', data => { if (downstream.readyState === WebSocket.OPEN) downstream.send(data); });
		target.on('open', () => downstream.send('upstream-ready'));
		downstream.on('close', () => { clients.delete(downstream); target.close(); });
		target.on('close', () => outbound.delete(target));
	}));
	let storageClosed = false;
	const attached = lifecycle.attach(server, clients, async () => {
		await settled;
		assert.equal(upstreamClosed, true);
		storageClosed = true;
	});
	t.after(async () => {
		attached.detach(); for (const client of clients) client.terminate(); for (const client of outbound) client.terminate();
		for (const client of upstream.clients) client.terminate();
		server.closeAllConnections(); server.close(); await new Promise<void>(r => upstream.close(() => r()));
	});
	await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
	const client = new WebSocket(`ws://127.0.0.1:${(server.address() as { port: number }).port}`);
	await once(client, 'message');
	const closed = once(client, 'close');
	const draining = attached.drain();
	assert.equal(await lifecycle.ready(), false);
	const echoed = once(client, 'message'); client.send('still-in-flight');
	assert.equal(String((await echoed)[0]), 'still-in-flight');
	assert.equal(storageClosed, false);
	const [code] = await closed; await draining;
	assert.equal(code, 1012);
	assert.equal(storageClosed, true);
});
