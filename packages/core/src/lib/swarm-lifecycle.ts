import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { Socket } from 'node:net';

export interface DrainWebSocket { close(code: number, reason: string): void }
/** Node-only, explicitly enabled by the Swarm runtime. Existing runtimes keep their lifecycle. */
export function createSwarmLifecycle(options: { check: () => Promise<void>; version: string; checkTimeoutMs?: number; drainMs?: number; propagationMs?: number; settleMs?: number }) {
	let draining = false;
	let pending: Promise<boolean> | undefined;
	let checkedAt = Number.NEGATIVE_INFINITY;
	let healthy = false;
	const ready = async () => {
		if (draining) return false;
		if (Date.now() - checkedAt < 1000) return healthy;
		pending ??= new Promise<boolean>((resolve) => {
			let finished = false;
			const finish = (ok: boolean) => {
				if (finished) return;
				finished = true; clearTimeout(timer);
				healthy = ok; checkedAt = Date.now(); resolve(ok);
			};
			const timer = setTimeout(() => finish(false), options.checkTimeoutMs ?? 1000);
			// A timed-out SQL call may still be running. Keep single-flight ownership
			// until it settles, and never accept its late result as a fresh probe.
			void Promise.resolve().then(options.check).then(() => { pending = undefined; finish(true); }, () => { pending = undefined; finish(false); });
		});
		return await pending && !draining;
	};
	const handle = async (req: IncomingMessage, res: ServerResponse) => {
		if (req.url?.split('?')[0] !== '/internal/ready') return false;
		const ok = req.method === 'GET' && await ready();
		res.writeHead(ok ? 200 : 503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
		res.end(JSON.stringify({ ready: ok, version: options.version, runtime: 'swarm-v1', taskId: process.env.OCTAFUSE_SWARM_TASK_ID, databaseDriver: process.env.DATABASE_DRIVER }));
		return true;
	};
	const attach = (server: Server, clients: Set<DrainWebSocket>, shutdown: () => Promise<void> = async () => {}) => {
		const sockets = new Set<Socket>();
		server.on('connection', (socket) => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)); });
		let operation: Promise<void> | undefined;
		const drain = () => operation ??= (async () => {
			draining = true;
			// Keep serving races while the ingress removes this task from new-request routing.
			await new Promise((r) => setTimeout(r, options.propagationMs ?? 3000));
			const closed = new Promise<void>((resolve) => server.close(() => resolve()));
			let finishWebSockets: () => void;
			const webSocketsClosed = new Promise<void>((resolve) => { finishWebSockets = resolve; });
			const poll = setInterval(() => { if (!clients.size) finishWebSockets(); }, 50);
			const deadline = setTimeout(() => {
				for (const client of clients) client.close(1012, 'Service restart; reconnect');
				for (const socket of sockets) socket.destroy();
				finishWebSockets();
			}, options.drainMs ?? 120_000);
			try { await Promise.all([closed, webSocketsClosed]); }
			finally { clearTimeout(deadline); clearInterval(poll); }
			// Socket cancellation propagates asynchronously into stream accounting.
			await new Promise((r) => setTimeout(r, options.settleMs ?? 5000));
			await shutdown();
		})();
		const signal = () => { void drain().then(() => process.exit(0), () => process.exit(1)); };
		// Keep handlers installed throughout the drain. With once(), a second
		// SIGTERM restores Node's default immediate exit and loses accounting.
		process.on('SIGTERM', signal);
		process.on('SIGINT', signal);
		return { drain, detach: () => { process.off('SIGTERM', signal); process.off('SIGINT', signal); } };
	};
	return { ready, handle, attach, get draining() { return draining; } };
}
