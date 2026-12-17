import {
	createMySqlStorageContext,
	createPostgresStorageContext,
	resolveNodeDatabaseConfig,
	type StorageContext,
	setApiKeyRateLimitStore,
} from '@octafuse/core';
import { createAdaptorServer } from '@hono/node-server';
import type { IncomingMessage, Server } from 'node:http';
import { pathToFileURL } from 'node:url';
import { createSwarmLifecycle } from '@octafuse/core/lib/swarm-lifecycle';
import { createPostgresRateLimitStore, prunePostgresRateWindows, createMySqlRateLimitStore, pruneMySqlRateWindows } from '@octafuse/core/lib/swarm-rate-limit';
import { proxyAppVersion } from '../app-version';
import { enableSwarmBackgroundTracking, drainSwarmBackgroundWork, trackSwarmBackgroundWork } from './swarm-background-work';
import { createProxyApp } from '../app';
import { isRealtimeUpgradePath } from '@octafuse/core/realtime-protocol';
import {
	createNodeDashScopeDeferredRuntime,
	createNodeDashScopeRealtimeDispatch,
	createNodeElevenLabsRealtimeDispatch,
	createNodeWebSocketServer,
	type NodeWebSocket,
} from './node-realtime';

let nodeStoragePromise: Promise<StorageContext> | null = null;

async function resolveNodeStorage(): Promise<StorageContext> {
	const config = resolveNodeDatabaseConfig(process.env);
	if (nodeStoragePromise === null) {
		const p =
			config.driver === 'mysql'
				? createMySqlStorageContext(config.connectionString)
				: createPostgresStorageContext(config.connectionString);
		nodeStoragePromise = p.catch((err) => {
			nodeStoragePromise = null;
			throw err;
		});
	}
	return nodeStoragePromise;
}

export function createNodeApp() {
	return createProxyApp(async () => resolveNodeStorage());
}

function redactDatabaseConnectionUrl(connectionString: string): string {
	try {
		const u = new URL(connectionString);
		if (u.password) {
			u.password = '***';
		}
		return u.toString();
	} catch {
		return '（连接串无法解析为 URL，已省略）';
	}
}

function printNodeStartupBanner(
	port: number,
	dbKind: 'postgres' | 'mysql',
	redactedUrl: string
): void {
	const base = `http://127.0.0.1:${port}`;
	const dbDriver = process.env.DATABASE_DRIVER?.trim() || 'postgres（默认）';
	const nodeEnv = process.env.NODE_ENV?.trim() ?? '（未设置）';
	const runtimeLabel = dbKind === 'mysql' ? 'Node（MySQL）' : 'Node（Postgres）';
	const dbLineLabel = dbKind === 'mysql' ? 'MySQL' : 'Postgres';
	const lines = [
		'',
		'────────────────────────────────────────────────────────────',
		`  octafuse · gateway-proxy · ${runtimeLabel}`,
		'────────────────────────────────────────────────────────────',
		`  服务地址       ${base}`,
		`  健康检查       GET  ${base}/health`,
		`  Chat           POST ${base}/v1/chat/completions`,
		`  Responses      POST ${base}/v1/responses`,
		`  Images         POST ${base}/v1/images/generations`,
		`  Image edits    POST ${base}/v1/images/edits`,
		`  Anthropic      POST ${base}/v1/messages`,
		`  Gemini         POST ${base}/v1beta/models/{model}:generateContent`,
		`  Web search     POST ${base}/v1/tools/web-search`,
		`  DashScope WS   GET  ${base}/dashscope/api-ws/v1/inference`,
		`  DashScope WS   GET  ${base}/dashscope/api-ws/v1/realtime?model=`,
		`  DashScope WS   GET  ${base}/v1/dashscope/realtime（旧别名）`,
		`  ElevenLabs WS  GET  ${base}/elevenlabs/v1/text-to-speech/{voice_id}/stream-input?model_id=`,
		`  ElevenLabs WS  GET  ${base}/elevenlabs/v1/speech-to-text/realtime?model_id=`,
		'',
		`  数据库         ${dbLineLabel}  ${redactedUrl}`,
		`  DATABASE_DRIVER ${dbDriver}`,
		`  NODE_ENV       ${nodeEnv}`,
		`  Admin API/UI   独立部署（本进程不含 /admin）`,
		'────────────────────────────────────────────────────────────',
		'',
	];
	console.log(lines.join('\n'));
}

export async function startNodeServer(port = Number(process.env.PORT ?? 8787)): Promise<void> {
	let redactedUrl = '';
	let dbKind: 'postgres' | 'mysql' = 'postgres';
	try {
		const cfg = resolveNodeDatabaseConfig(process.env);
		dbKind = cfg.driver === 'mysql' ? 'mysql' : 'postgres';
		redactedUrl = redactDatabaseConnectionUrl(cfg.connectionString);
	} catch (err) {
		console.error(
			'[Gateway Proxy Node] 启动前校验失败（请检查 DATABASE_URL、DATABASE_DRIVER=postgres|mysql 等）：'
		);
		console.error(err);
		process.exit(1);
	}

	printNodeStartupBanner(port, dbKind, redactedUrl);

	process.on('unhandledRejection', (reason) => {
		console.error('[Gateway Proxy] unhandledRejection', reason);
	});
	process.on('uncaughtException', (err) => {
		console.error('[Gateway Proxy] uncaughtException', err);
	});

	const swarm = process.env.OCTAFUSE_RUNTIME === 'swarm';
	const storage = swarm ? await resolveNodeStorage() : null;
	const pg = storage?.client.driver === 'postgres' ? storage.client.raw : null;
	const mysql = storage?.client.driver === 'mysql' ? storage.client.raw : null;
	if (pg) {
		enableSwarmBackgroundTracking();
		await pg`SELECT subject FROM octafuse_gateway.swarm_rate_windows LIMIT 0`;
		setApiKeyRateLimitStore(createPostgresRateLimitStore(pg));
	}
	if (mysql) {
		enableSwarmBackgroundTracking();
		await mysql.query('SELECT subject FROM swarm_rate_windows LIMIT 0');
		setApiKeyRateLimitStore(createMySqlRateLimitStore(mysql));
	}
	const lifecycle = pg || mysql ? createSwarmLifecycle({ version: proxyAppVersion, check: async () => {
		if (pg) await pg`SELECT subject FROM octafuse_gateway.swarm_rate_windows LIMIT 0`;
		else await mysql!.query('SELECT subject FROM swarm_rate_windows LIMIT 0');
	} }) : null;
	const app = createNodeApp();
	const fetch: typeof app.fetch = (...args) => {
		const response = app.fetch(...args);
		if (swarm) trackSwarmBackgroundWork(Promise.resolve(response));
		return response;
	};
	const server = createAdaptorServer({ fetch });
	// Readiness bypasses business admission and is not routed through the public API.
	if (lifecycle) {
		const handlers = server.listeners('request');
		server.removeAllListeners('request');
		server.on('request', (req, res) => { void lifecycle.handle(req, res).then((handled) => {
			if (!handled) for (const handler of handlers) handler.call(server, req, res);
		}).catch(() => { res.writeHead(503); res.end(); }); });
	}
	const websocketServer = createNodeWebSocketServer();
	const drainingClients = new Set<NodeWebSocket>();
	if (lifecycle) {
		const cleanup = setInterval(() => { void (pg ? prunePostgresRateWindows(pg) : pruneMySqlRateWindows(mysql!)).catch(() => {}); }, 60_000);
		cleanup.unref();
		lifecycle.attach(server as Server, drainingClients, async () => { clearInterval(cleanup); await drainSwarmBackgroundWork(); if (pg) await pg.end({ timeout: 5 }); else await mysql!.end(); });
	}
	// HTTP upgrade 先由 ws 完成握手，再把已接受的 socket 注入共享 Hono 路由。
	server.on('upgrade', (request, socket, head) => {
		const pathname = new URL(
			request.url ?? '/',
			`http://${request.headers.host ?? '127.0.0.1'}`
		).pathname;
		if (!isRealtimeUpgradePath(pathname)) {
			socket.destroy();
			return;
		}
		websocketServer.handleUpgrade(request, socket, head, (client) => {
			if (lifecycle) { drainingClients.add(client); client.on('close', () => drainingClients.delete(client)); }
			// 握手完成后立刻暂停读，避免鉴权/连上游窗口内无 message 监听器而丢弃 run-task。
			client.pause();
			const handling = handleNodeRealtimeUpgrade(app, request, client);
			if (swarm) trackSwarmBackgroundWork(handling);
			void handling;
		});
	});
	server.listen(port);
}

/**
 * 路由拒绝了已接受的升级：先恢复读取再关闭。升级后下游处于暂停读状态，
 * 不恢复的话收不到对端的 Close 回包，关闭握手要等到 ws 的 30 秒超时才结束。
 */
function closeRejectedUpgrade(client: NodeWebSocket, code: number, message: string): void {
	if (client.readyState === 3) return;
	client.resume();
	client.close(code, message.slice(0, 123));
}

async function handleNodeRealtimeUpgrade(
	app: ReturnType<typeof createNodeApp>,
	request: IncomingMessage,
	client: NodeWebSocket
): Promise<void> {
	const protocol = (request.socket as { encrypted?: boolean }).encrypted ? 'https' : 'http';
	const url = `${protocol}://${request.headers.host ?? '127.0.0.1'}${request.url ?? '/'}`;
	const headers = new Headers();
	for (const [key, value] of Object.entries(request.headers)) {
		if (typeof value === 'string') headers.set(key, value);
		else if (Array.isArray(value)) headers.set(key, value.join(', '));
	}
	const fetchRequest = new Request(url, {
		method: 'GET',
		headers,
	});
	try {
		const response = await app.fetch(fetchRequest, {
			NODE_REALTIME_DISPATCH: createNodeDashScopeRealtimeDispatch(client),
			NODE_ELEVENLABS_REALTIME_DISPATCH: createNodeElevenLabsRealtimeDispatch(client),
			// 延迟连接入口（inference）按需调用，此时才开始订阅下游帧。
			NODE_REALTIME_DEFERRED: () => createNodeDashScopeDeferredRuntime(client),
		});
		if (response.headers.get('x-octafuse-realtime-upgrade') === '1') {
			client.resume();
			return;
		}
		const message = (await response.clone().text()).trim() || `HTTP ${response.status}`;
		closeRejectedUpgrade(client, 1008, message);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		closeRejectedUpgrade(client, 1011, message);
	}
}

if (import.meta.url === pathToFileURL(process.argv[1]!).href) {
	startNodeServer().catch((err) => {
		console.error(err);
		process.exit(1);
	});
}
