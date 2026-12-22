import { AsyncLocalStorage } from 'node:async_hooks';
import type { D1Database, D1DatabaseSession } from '@cloudflare/workers-types';
import { verifyUpdateRequest, type UpdateRuntimeBindings } from '@octafuse/core/lib/update-control';
import { GatewayErrorCode } from '@octafuse/core/lib/gateway-error-codes';

export const UPDATE_BUSINESS_KEY = '__OCTAFUSE_UPDATE_BUSINESS_V1';
export const BUSINESS_PROTOCOL = 'counter-v1';
export type BusinessComponent = 'proxy' | 'admin';
export interface BusinessState {
	protocol: 1;
	instance: string;
	phase: 'open' | 'draining' | 'migrating' | 'verifying';
	updateId: string | null;
	configFrozen: boolean;
	versions: Record<string, { component: BusinessComponent; active: number; configActive: number }>;
}
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
export function parseBusinessState(raw: string | null, instance: string): BusinessState {
	const s = JSON.parse(raw ?? 'null') as BusinessState | null;
	if (!s || s.protocol !== 1 || s.instance !== instance ||
		!['open', 'draining', 'migrating', 'verifying'].includes(s.phase) ||
		!(s.updateId === null || (typeof s.updateId === 'string' && uuid.test(s.updateId))) ||
		typeof s.configFrozen !== 'boolean' || !s.versions || Array.isArray(s.versions) || Object.keys(s.versions).length > 64 ||
		Object.entries(s.versions).some(([id, v]) => !uuid.test(id) || !v ||
			!['proxy', 'admin'].includes(v.component) || !Number.isSafeInteger(v.active) || v.active < 0 ||
			!Number.isSafeInteger(v.configActive) || v.configActive < 0 || v.configActive > v.active))
		throw Error('Unverifiable update business state');
	return s;
}
export class UpdateBusinessStore {
	readonly db: D1Database | D1DatabaseSession;
	readonly instance: string;
	constructor(db: D1Database, instance: string) {
		this.instance = instance;
		this.db = db.withSession ? db.withSession('first-primary') : db;
	}
	async load() {
		const row = await this.db.prepare('SELECT value FROM system_config WHERE key=?')
			.bind(UPDATE_BUSINESS_KEY).first<{ value: string }>();
		return { raw: row?.value ?? null, value: parseBusinessState(row?.value ?? null, this.instance) };
	}
	async enter(version: string, component: BusinessComponent, configWrite = false, probe = false) {
		if (!uuid.test(version)) throw Error('Worker version identity required');
		const count = `$.versions."${version}".active`;
		const writes = `$.versions."${version}".configActive`;
		// Registration and closing admission serialize in D1. Never retry an uncertain increment.
		const r = await this.db.prepare(`UPDATE system_config SET value=json_set(value, ?, CAST(json_extract(value, ?) AS INTEGER)+1, ?, CAST(json_extract(value, ?) AS INTEGER)+CAST(? AS INTEGER))
			WHERE key=? AND json_extract(value,'$.protocol')=1 AND json_extract(value,'$.instance')=?
			AND json_type(value,'$.versions')='object' AND json_type(value,'$.configFrozen') IN ('true','false')
			AND json_type(value,'$.updateId') IN ('null','text')
			AND (json_extract(value,'$.phase')='open' OR (?=1 AND json_extract(value,'$.phase')='verifying'))
			AND (?=0 OR json_extract(value,'$.configFrozen')=0) AND json_extract(value,?)=?
			AND json_type(value,?) IN ('integer','real') AND json_extract(value,?) BETWEEN 0 AND 999999999
			AND json_type(value,?) IN ('integer','real') AND json_extract(value,?)>=0 AND json_extract(value,?)<=json_extract(value,?)
			AND json_extract(value,?)=CAST(json_extract(value,?) AS INTEGER) AND json_extract(value,?)=CAST(json_extract(value,?) AS INTEGER)`)
			.bind(count, count, writes, writes, Number(configWrite), UPDATE_BUSINESS_KEY, this.instance,
				Number(probe), Number(configWrite), `$.versions."${version}".component`, component,
				count, count, writes, writes, writes, count, count, count, writes, writes).run();
		if (r.meta.changes !== 1) throw Error('Business admission is closed or version is not allowed');
		let released = false;
		return async () => {
			if (released) return;
			released = true;
			// No retry: a lost decrement response must never decrement another invocation.
			const done = await this.db.prepare(`UPDATE system_config SET value=json_set(value, ?, CAST(json_extract(value, ?) AS INTEGER)-1, ?, CAST(json_extract(value, ?) AS INTEGER)-CAST(? AS INTEGER))
				WHERE key=? AND json_extract(value,'$.protocol')=1 AND json_extract(value,'$.instance')=?
				AND json_extract(value,?)=? AND json_extract(value,?)>0 AND json_extract(value,?)>=?`)
				.bind(count, count, writes, writes, Number(configWrite), UPDATE_BUSINESS_KEY, this.instance,
					`$.versions."${version}".component`, component, count, writes, Number(configWrite)).run();
			if (done.meta.changes !== 1) throw Error('Business completion could not be recorded');
		};
	}
}

interface Scope {
	track(promise: Promise<unknown>): void;
	sockets: WeakSet<object>;
	socketCount: number;
}
const scopes = new AsyncLocalStorage<Scope>();
/** Any delayed database work must remain inside the invocation's completion boundary. */
export function trackUpdateWork<T>(promise: Promise<T>): Promise<T> {
	scopes.getStore()?.track(promise);
	return promise;
}
export function trackUpdateSocket(socket: { addEventListener(type: 'close', listener: () => void): void }) {
	const scope = scopes.getStore();
	if (!scope || scope.sockets.has(socket)) return;
	scope.sockets.add(socket);
	scope.socketCount++;
	scope.track(new Promise<void>((resolve) => socket.addEventListener('close', resolve)));
}
export function businessUnavailable() {
	return Response.json({ success: false, error: { code: GatewayErrorCode.updating, message: 'Gateway update in progress. Retry later.' },
		code: GatewayErrorCode.updating }, { status: 503, headers: { 'Cache-Control': 'no-store', 'Retry-After': '30',
			'X-OctaFuse-Error-Code': GatewayErrorCode.updating } });
}

export function isUpdateConfigWrite(request: Request) {
	return !['GET', 'HEAD', 'OPTIONS'].includes(request.method) &&
		/^\/api\/admin\/(config|providers|models|routes|rest-services|business-timezone|maintenance)(\/|$)/.test(new URL(request.url).pathname);
}

async function probeBody(request: Request, limit = 24000) {
	if (Number(request.headers.get('Content-Length') ?? 0) > limit) throw Error('Probe body too large');
	const reader = request.clone().body?.getReader();
	if (!reader) return '';
	const chunks: Uint8Array[] = [];
	let size = 0;
	try {
		for (;;) {
			const { value, done } = await reader.read();
			if (done) break;
			size += value.byteLength;
			if (size > limit) throw Error('Probe body too large');
			chunks.push(value);
		}
		const data = new Uint8Array(size);
		let offset = 0;
		for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.byteLength; }
		return new TextDecoder().decode(data);
	} finally {
		void reader.cancel().catch(() => undefined);
		reader.releaseLock();
	}
}

export async function handleBusinessHealth(request: Request, env: UpdateRuntimeBindings & { DB?: D1Database },
	component: BusinessComponent, version: string) {
	if (request.method !== 'POST' || !env.DB) return new Response(null, { status: 404 });
	let raw: string;
	try { raw = await probeBody(request, 2048); } catch { return new Response(null, { status: 413 }); }
	const secret = component === 'proxy' ? env.OCTAFUSE_UPDATE_PROBE_SECRET : env.OCTAFUSE_UPDATE_CONTROL_SECRET;
	if (raw.length > 2048 || !await verifyUpdateRequest(secret, request, env.OCTAFUSE_UPDATE_INSTANCE, raw))
		return new Response(null, { status: 403 });
	try {
		const row = await env.DB.prepare('SELECT value FROM system_config WHERE key=?').bind(UPDATE_BUSINESS_KEY).first<{ value: string }>();
		const state = row ? parseBusinessState(row.value, env.OCTAFUSE_UPDATE_INSTANCE!) : null;
		return Response.json({ protocol: BUSINESS_PROTOCOL, enabled: env.OCTAFUSE_UPDATE_BUSINESS_PROTOCOL === BUSINESS_PROTOCOL,
			component, instance: env.OCTAFUSE_UPDATE_INSTANCE, versionId: env.VERSION_METADATA?.id,
			version, commit: env.OCTAFUSE_BUILD_COMMIT, state }, { headers: { 'Cache-Control': 'no-store' } });
	} catch { return businessUnavailable(); }
}

/** Opt-in baseline only. Unconfigured Cloudflare and all Node deployments keep their original path. */
export async function withUpdateBusiness<T extends { waitUntil(promise: Promise<unknown>): void }>(
	request: Request,
	env: UpdateRuntimeBindings & { DB?: D1Database },
	ctx: T,
	component: BusinessComponent,
	handle: (context: T) => Promise<Response>
): Promise<Response> {
	if (!env.OCTAFUSE_UPDATE_BUSINESS_PROTOCOL) return handle(ctx);
	if (env.OCTAFUSE_UPDATE_BUSINESS_PROTOCOL !== BUSINESS_PROTOCOL || !env.DB ||
		!env.OCTAFUSE_UPDATE_INSTANCE || !env.VERSION_METADATA?.id || !ctx?.waitUntil) return businessUnavailable();
	let release: () => Promise<void>;
	try {
		let probe = false;
		const path = new URL(request.url).pathname;
		if (/^[a-f0-9]{64}$/.test(request.headers.get('X-Octafuse-Signature') ?? '') &&
			(component === 'proxy' ? path === '/v1/embeddings' && request.method === 'POST'
				: path === '/api/admin/config' && request.method === 'GET')) {
			const body = await probeBody(request);
			probe = await verifyUpdateRequest(component === 'proxy'
				? env.OCTAFUSE_UPDATE_PROBE_SECRET : env.OCTAFUSE_UPDATE_CONTROL_SECRET,
				request, env.OCTAFUSE_UPDATE_INSTANCE, body);
		}
		release = await new UpdateBusinessStore(env.DB, env.OCTAFUSE_UPDATE_INSTANCE).enter(env.VERSION_METADATA.id,
			component, component === 'admin' && isUpdateConfigWrite(request), probe);
	}
	catch { return businessUnavailable(); }
	let pending = 0, responseDone = false, handlerDone = false, finished = false, failed = false;
	let settle!: () => void;
	const lifetime = new Promise<void>((resolve) => { settle = resolve; });
	const finish = () => {
		if (finished || failed || !handlerDone || !responseDone || pending) return;
		finished = true;
		void release().catch(() => {
			// A retained count blocks migration; expiration must never manufacture an idle state.
			console.error('[update] Business completion remains unverified');
		}).finally(settle);
	};
	const scope: Scope = {
		sockets: new WeakSet(), socketCount: 0,
		track(promise) {
			if (finished) throw Error('Background work started outside the update lifecycle');
			pending++;
			void Promise.resolve(promise).then(() => { pending--; finish(); }, () => {
				pending--; failed = true; settle();
			});
		},
	};
	ctx.waitUntil(lifetime);
	const wrapped = new Proxy(ctx, { get(target, key) {
		if (key === 'waitUntil') return (p: Promise<unknown>) => { scope.track(p); target.waitUntil(p); };
		const value = Reflect.get(target, key, target);
		return typeof value === 'function' ? value.bind(target) : value;
	} });
	try {
		const response = await scopes.run(scope, () => handle(wrapped));
		handlerDone = true;
		if (response.status === 101) {
			// Every reachable socket factory must register the accepted endpoint. Unknown WS stays counted.
			responseDone = scope.socketCount > 0;
			finish();
			return response;
		}
		if (!response.body || request.method === 'HEAD') {
			responseDone = true; finish(); return response;
		}
		const reader = response.body.getReader();
		const end = () => { responseDone = true; finish(); };
		const body = new ReadableStream<Uint8Array>({
			async pull(controller) {
				try {
					const item = await reader.read();
					if (item.done) { controller.close(); end(); } else controller.enqueue(item.value);
				} catch (error) { controller.error(error); end(); }
			},
			async cancel(reason) { try { await reader.cancel(reason); } finally { end(); } },
		});
		return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
	} catch (error) {
		handlerDone = true; responseDone = true; finish(); throw error;
	}
}
