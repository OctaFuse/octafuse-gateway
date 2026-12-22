import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { Miniflare, Log, LogLevel, convertV4MiniflareOptions } from 'miniflare';
import { unstable_splitSqlQuery } from 'wrangler';
import { mkdtemp, mkdir, readFile, readdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { builtinModules } from 'node:module';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { ControlClient } from './control-client.mjs';
import { CloudflarePlatform } from './platform.mjs';
import { catalogResponse } from '../test-catalog.mjs';
import { executeUpdate } from './execute.mjs';
import { initializeFirstBusiness } from './business.mjs';
import { hash } from './protocol.mjs';
import { TailWindow } from './observation.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const components = ['proxy', 'admin'];
const commits = { old: 'c'.repeat(40), fresh: 'b'.repeat(40) };
const secret = 'local-full-flow-control-'.repeat(3), probeSecret = 'local-full-flow-probe-'.repeat(3);
const token = 'local-full-flow-console-session';
const controlKey = '__OCTAFUSE_UPDATE_CONTROL_V2', businessKey = '__OCTAFUSE_UPDATE_BUSINESS_V1';

async function workerSource(component, version) {
	const adapter = component === 'proxy' ? `export {default} from './packages/proxy/src/index';` : `
import {createAdminApp} from './packages/admin/lib/admin-app';
import {createD1StorageContext} from '@octafuse/core';
import {authenticateAdminRequest} from './packages/admin/lib/auth';
import {rewriteToInternalAdminPath,isSameOriginBrowserWrite} from './packages/admin/lib/admin-request-rewrite';
import {handleCloudflareControl} from './packages/admin/lib/updates/cloudflare-control';
import {handleArchiveUpload} from './packages/admin/lib/updates/cloudflare-archive';
import {handleUpdateHealth} from '@octafuse/core/lib/update-health';
const nextWorker={async fetch(request,env,ctx){
 const pathname=new URL(request.url).pathname;
 if(pathname.startsWith('/api/internal/updates/'))return handleCloudflareControl(request,env,pathname.split('/').at(-1));
 if(pathname==='/api/internal/update-health')return handleUpdateHealth(request,{db:env.DB,instance:env.OCTAFUSE_UPDATE_INSTANCE,secret:env.OCTAFUSE_UPDATE_CONTROL_SECRET,version:'${version}',commit:env.OCTAFUSE_BUILD_COMMIT,versionId:env.VERSION_METADATA.id});
 if(pathname==='/api/internal/update-assets')return handleArchiveUpload(request,env);
 const storage=createD1StorageContext(env.DB);
 const identity=await authenticateAdminRequest(request,storage.repositories,env.ADMIN_USERNAME);
 if(!identity)return Response.json({success:false,message:'Unauthorized'},{status:401});
 return createAdminApp().fetch(rewriteToInternalAdminPath(request),{...env,STORAGE_CONTEXT:storage,ADMIN_IDENTITY:identity,ADMIN_CSRF_SAME_ORIGIN:isSameOriginBrowserWrite(request)},ctx);
}};export default nextWorker;`;
	const output = await build({ stdin: { contents: component === 'admin'
		? `export {default} from './packages/admin/worker';` : adapter, loader: 'ts', resolveDir: root },
		tsconfig: path.join(root, 'packages/admin/tsconfig.json'), bundle: true, format: 'esm', platform: 'browser',
		external: ['node:*'], write: false, plugins: [{ name: 'local-release-artifact', setup(b) {
			// These Node-only database drivers cannot run in Workers; fail if that path is ever reached.
			b.onResolve({ filter: /\/drizzle\/client-(postgres|mysql)$/ }, () => ({ path: 'node-database', namespace: 'full-flow' }));
			b.onLoad({ filter: /^node-database$/, namespace: 'full-flow' }, () => ({ contents:
				`export function initPostgresDrizzle(){throw Error('Node driver called in Worker')};export function initMySqlDrizzle(){throw Error('Node driver called in Worker')}`, loader: 'js' }));
			b.onResolve({ filter: /^[a-z_]+(?:\/[a-z_]+)?$/ }, ({ path: name }) =>
				builtinModules.includes(name) ? { path: `node:${name}`, external: true } : undefined);
			b.onResolve({ filter: /\/app-version$/ }, () => ({ path: 'version', namespace: 'full-flow' }));
			b.onLoad({ filter: /^version$/, namespace: 'full-flow' }, () => ({ contents:
				`export const adminAppVersion='${version}';export const proxyAppVersion='${version}';`, loader: 'js' }));
			if (component === 'admin') {
				b.onResolve({ filter: /\.open-next\/worker\.js$/ }, () => ({ path: 'next-adapter', namespace: 'full-flow' }));
				b.onLoad({ filter: /^next-adapter$/, namespace: 'full-flow' }, () => ({ contents: adapter, loader: 'ts', resolveDir: root }));
			}
		} }] });
	return output.outputFiles[0].text;
}

async function fixture(t, mode, cross = false) {
	const home = await mkdtemp(path.join(root, 'node_modules/.cache/issue300-full-flow-'));
	t.after(() => rm(home, { recursive: true, force: true }));
	const ids = Object.fromEntries(['old', 'fresh'].map((generation) => [generation,
		Object.fromEntries(components.map((k) => [k, randomUUID()]))]));
	const releases = { releaseSchema: 1, controlProtocol: 2, automaticUpdate: 'allowed', businessProtocol: 'counter-v1',
		updateProfile: mode === 'offline' ? 'S2-offline-d1' : 'S1-bounded-d1', offlineUpdateAllowed: true,
		targetVersion: cross ? 'v2.22.3' : 'v2.22.1', releases: cross ? [
			{ from: 'v2.22.0', to: 'v2.22.1', mode: 'online' },
			{ from: 'v2.22.1', to: 'v2.22.2', mode },
			{ from: 'v2.22.2', to: 'v2.22.3', mode: 'online' },
		] : [{ from: 'v2.22.0', to: 'v2.22.1', mode }], order: components,
		rollbackCompatibility: mode === 'offline' ? 'manual-only' : 'backward-compatible', d1Compatibility: 'backward-compatible',
		validationReportHash: 'a'.repeat(64), dataCompatibility: ['2.22.0'] };
	const directory = path.join(root, 'packages/core/migrations-d1');
	const names = (await readdir(directory)).filter((name) => name.endsWith('.sql')).sort();
	const files = await Promise.all(names.map(async name => ({ name, sha256: hash(await readFile(path.join(directory, name))) })));
	const migrations = {
		'0042_local_update.sql': "ALTER TABLE providers ADD COLUMN local_update_marker TEXT DEFAULT 'expanded'; CREATE TABLE local_update_evidence(id INTEGER PRIMARY KEY, message TEXT); INSERT INTO local_update_evidence VALUES(1,'migration completed');",
		...(cross ? { '0043_local_backfill.sql': "UPDATE local_update_evidence SET message='migration completed after cross-version backfill' WHERE id=1;" } : {}),
	};
	const entries = releases.releases.map(({ to, mode }) => ({ to, mode, description: 'Local full flow ' + to }));
	const { targetVersion, releases: legacyEntries, releaseSchema, ...policy } = releases;
	const catalog = { entries, artifact: { ...policy, sourceCommit: commits.fresh,
		files: [...files, ...Object.entries(migrations).map(([name, sql]) => ({ name, sha256: hash(sql) }))] } };
	const nativeFetch = globalThis.fetch;
	t.mock.method(globalThis, 'fetch', (input, options) => {
		const url = new URL(input instanceof Request ? input.url : input);
		return url.hostname === 'octafuse.dev' ? Promise.resolve(catalogResponse(url, catalog)) : nativeFetch(input, options);
	});
	let upstreamCalls = 0;
	let releaseHeld;
	const held = new Promise((resolve) => { releaseHeld = resolve; });
	const artifacts = [];
	for (const generation of ['old', 'fresh']) for (const component of components) {
		const version = generation === 'old' ? '2.22.0' : releases.targetVersion.slice(1);
		const script = await workerSource(component, version);
		await writeFile(path.join(home, `${component}-${generation}.mjs`), script);
		artifacts.push({ name: `${component}-${generation}`, modules: true, script,
			compatibilityDate: '2025-11-25', compatibilityFlags: ['nodejs_compat', 'enable_request_signal'],
			d1Databases: { DB: '12345678-1234-4123-8123-123456789abc' },
			...(component === 'admin' ? { r2Buckets: { UPDATE_STATIC_ARCHIVE: 'full-flow-static' } } : {}),
			bindings: { ADMIN_USERNAME: 'admin', VERSION_METADATA: { id: ids[generation][component] },
				OCTAFUSE_UPDATE_PROVIDER: 'cloudflare', OCTAFUSE_UPDATE_ENABLED: 'true', OCTAFUSE_UPDATE_STRATEGY: 'workers-gradual',
				OCTAFUSE_UPDATE_CONTROL_PROTOCOL: '2', OCTAFUSE_UPDATE_BUSINESS_PROTOCOL: 'counter-v1',
				OCTAFUSE_UPDATE_INSTANCE: 'full-flow', OCTAFUSE_UPDATE_EXECUTOR_ID: 'local-cli', OCTAFUSE_UPDATE_CONFIG_REVISION: '1',
				OCTAFUSE_BUILD_COMMIT: commits[generation], OCTAFUSE_UPDATE_CONTROL_SECRET: secret, OCTAFUSE_UPDATE_PROBE_SECRET: probeSecret },
			outboundService: async (request) => {
				const u = new URL(request.url);
				if (u.hostname === 'octafuse.dev') return catalogResponse(u, catalog);
				if (u.hostname === 'upstream.example.com' && u.pathname === '/v1/embeddings') {
					upstreamCalls++;
					const body = await request.json();
					if (body.input === 'slow-business') await sleep(350);
					return Response.json({ object: 'list', model: 'local-upstream', data: [{ object: 'embedding', index: 0, embedding: [0.1, 0.2] }],
						usage: { prompt_tokens: 10, total_tokens: 10 } });
				}
				if (u.hostname === 'upstream.example.com' && u.pathname === '/v1/chat/completions') {
					upstreamCalls++;
					return new Response(new ReadableStream({ start(controller) {
						controller.enqueue(new TextEncoder().encode('data: {"id":"local-chat","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"old stream alive"},"finish_reason":null}]}\n\n'));
						void held.then(() => {
							controller.enqueue(new TextEncoder().encode('data: {"id":"local-chat","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":2,"total_tokens":12}}\n\ndata: [DONE]\n\n'));
							controller.close();
						});
					} }), { headers: { 'Content-Type': 'text/event-stream' } });
				}
				throw Error(`Unexpected external request: ${u.hostname}${u.pathname}`);
			},
		});
	}
	const mf = new Miniflare({ ...convertV4MiniflareOptions({ cf: false, workers: artifacts }),
		enableDevRegistry: false, log: new Log(LogLevel.ERROR) });
	t.after(() => mf.dispose());
	const db = await mf.getD1Database('DB', 'admin-old');
	await db.exec('CREATE TABLE d1_migrations(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT UNIQUE,applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)');
	for (const name of names) {
		const sql = await readFile(path.join(directory, name), 'utf8');
		// D1 exec accepts newline-delimited complete statements; batch each original file atomically.
		await db.batch([...unstable_splitSqlQuery(sql).map((query) => db.prepare(query)),
			db.prepare('INSERT INTO d1_migrations(name) VALUES(?)').bind(name)]);
	}
	await db.batch([
		db.prepare("INSERT OR REPLACE INTO system_config(key,value) VALUES('MAINTENANCE_MODE','{\"enabled\":false}')"),
		db.prepare("INSERT INTO users(id,email,budget_max) VALUES('paid','paid@example.test',1)"),
		db.prepare("INSERT INTO users(id,email,budget_max,charged_cost_factors) VALUES('smoke','smoke@example.test',1,'{\"local-model\":0}')"),
		db.prepare("INSERT INTO api_keys(id,key,user_id) VALUES('paid-key','sk-local-paid','paid'),('smoke-key','sk-local-smoke','smoke')"),
		db.prepare("INSERT INTO providers(id,name,kind,api_key,endpoints) VALUES('provider','local-provider','__custom__','local-upstream-key',?)")
			.bind(JSON.stringify({ openai: { base: 'https://upstream.example.com/v1' } })),
		db.prepare("INSERT INTO models(id,display_name,pricing_profile) VALUES('local-model','Local model',?)")
			.bind(JSON.stringify({ tiers: [{ upto: null, input_price: 1, output_price: 0 }] })),
		db.prepare("INSERT INTO route_pools(id,model_id,name) VALUES('pool','local-model','local-pool')"),
		db.prepare("INSERT INTO model_surfaces(id,model_id,request_protocol,request_operation,route_pool_id) VALUES('surface','local-model','openai','embeddings','pool')"),
		db.prepare("INSERT INTO model_routes(id,model_id,provider_id,provider_model_name,route_pool_id,upstream_protocol,upstream_operation,adapter) VALUES('route','local-model','provider','local-upstream','pool','openai','embeddings','passthrough')"),
		db.prepare("INSERT INTO route_pools(id,model_id,name) VALUES('chat-pool','local-model','chat-pool')"),
		db.prepare("INSERT INTO model_surfaces(id,model_id,request_protocol,request_operation,route_pool_id) VALUES('chat-surface','local-model','openai','chat','chat-pool')"),
		db.prepare("INSERT INTO model_routes(id,model_id,provider_id,provider_model_name,route_pool_id,upstream_protocol,upstream_operation,adapter) VALUES('chat-route','local-model','provider','local-upstream','chat-pool','openai','chat','passthrough')"),
		db.prepare('INSERT INTO admin_sessions(token_hash,username,expires_at) VALUES(?,?,?)').bind(hash(token), 'admin', new Date(Date.now() + 3600000).toISOString()),
		db.prepare("INSERT INTO admin_api_keys(id,name,secret_key,key_prefix,permissions_json) VALUES('probe-key','probe','sk-admin-local-probe','sk-admin','[\"config.read\"]')"),
	]);
	const layouts = Object.fromEntries(components.map((k) => [k, { id: randomUUID(), versions: [{ versionId: ids.old[k], percentage: 100 }] }]));
	const uploaded = new Set(Object.values(ids.old));
	const traffic = [], events = [], choices = { proxy: 0, admin: 0 };
	let dropCompletionReply = false;
	const workers = Object.fromEntries(await Promise.all(artifacts.map(async ({ name }) => [name, await mf.getWorker(name)])));
	const routeRequest = async (component, request) => {
		const override = request.headers.get('Cloudflare-Workers-Version-Overrides')?.match(/="([a-f0-9-]+)"/)?.[1];
		let selected = override && uploaded.has(override) ? override : undefined;
		if (!selected) {
			const slot = choices[component]++ % 100;
			let total = 0;
			selected = layouts[component].versions.find((v) => slot < (total += v.percentage))?.versionId;
		}
		const generation = selected === ids.old[component] ? 'old' : selected === ids.fresh[component] ? 'fresh' : null;
		if (!generation) return new Response('Unknown local version', { status: 409 });
		const response = await workers[`${component}-${generation}`].fetch(request);
		if (new URL(request.url).pathname === '/v1/embeddings') traffic.push({ status: response.status, generation });
		return response;
	};
	const server = createServer(async (req, res) => {
		try {
			const path = req.url ?? '/', component = path.startsWith('/proxy/') ? 'proxy' : 'admin';
			const pathname = path.replace(/^\/(proxy|admin)(?=\/)/, '');
			const chunks = []; for await (const chunk of req) chunks.push(chunk);
			const body = Buffer.concat(chunks);
			const headers = new Headers();
			for (const [k, v] of Object.entries(req.headers)) if (v !== undefined && !['host', 'connection', 'content-length'].includes(k)) headers.set(k, String(v));
			headers.set('X-Forwarded-Host', req.headers.host); headers.set('X-Forwarded-Proto', 'http');
			const request = new Request(`https://${component}.example.com${pathname}`, { method: req.method, headers,
				...(!['GET', 'HEAD'].includes(req.method) ? { body } : {}) });
			const response = await routeRequest(component, request);
			if (dropCompletionReply && pathname.endsWith('/updates/complete') && JSON.parse(body.toString()).outcome === 'succeeded') {
				dropCompletionReply = false; events.push({ action: 'lost-terminal-reply' });
				void response.body?.cancel(); res.destroy(); return;
			}
			res.writeHead(response.status, Object.fromEntries(response.headers));
			if (response.body) for await (const chunk of response.body) res.write(chunk);
			res.end();
		} catch (error) { res.writeHead(500); res.end(String(error)); }
	});
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	t.after(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); });
	const base = `http://127.0.0.1:${server.address().port}`;
	const request = (pathname, body, extra = {}) => fetch(base + '/admin' + pathname, { ...extra,
		method: body === undefined ? 'GET' : 'POST', headers: { Cookie: `admin_session=${token}`,
			Origin: base, 'Content-Type': 'application/json', ...extra.headers },
		...(body === undefined ? {} : { body: JSON.stringify(body) }) });
	const inference = (input = 'business', key = 'sk-local-paid', extra = {}) => fetch(base + '/proxy/v1/embeddings', {
		method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', ...extra },
		body: JSON.stringify({ model: 'local-model', input }),
	});
	const chat = () => fetch(base + '/proxy/v1/chat/completions', { method: 'POST',
		headers: { Authorization: 'Bearer sk-local-paid', 'Content-Type': 'application/json' },
		body: JSON.stringify({ model: 'local-model', stream: true, messages: [{ role: 'user', content: 'local update test' }] }) });
	const status = async (id) => {
		const r = await request('/api/admin/updates/status' + (id ? '?updateId=' + id : ''));
		const payload = await r.json(); assert.equal(r.status, 200, JSON.stringify(payload)); return payload.data;
	};
	const business = async () => JSON.parse((await db.prepare('SELECT value FROM system_config WHERE key=?').bind(businessKey).first()).value);
	return { mf, db, home, ids, files, releases, entries, migrations, base, layouts, uploaded, events, traffic, request, inference, chat, releaseHeld, status, business,
		loseCompletionReply() { dropCompletionReply = true; },
		get upstreamCalls() { return upstreamCalls; } };
}

async function localExecutor(f, mode) {
	const control = new ControlClient({ instance: 'full-flow', executorId: 'local-cli', adminUrl: f.base + '/admin', businessProtocol: 'counter-v1' },
		{ control: secret }, f.home);
	const platform = new CloudflarePlatform({ businessProtocol: 'counter-v1', instance: 'full-flow', executorId: 'local-cli',
		accountId: 'a'.repeat(32), d1Id: '12345678-1234-4123-8123-123456789abc', d1Name: 'local-full-flow',
		adminUrl: f.base + '/admin', proxyUrl: f.base + '/proxy', proxyWorker: 'proxy', adminWorker: 'admin', archiveBucket: 'full-flow-static',
		routeZoneIds: [], nonBillableProbeConfirmed: true, smokeModel: 'local-model', slo: { maxProbeMs: 10000, maxNaturalP95Ms: 10000, maxErrorRate: 0.02 } },
		{ control: secret, probe: probeSecret, smokeKey: 'sk-local-smoke', adminProbeKey: 'sk-admin-local-probe' }, control, f.home);
	platform.api = async (route, options = {}) => {
		if (route === '/workers/domains') return [];
		if (route.includes('/d1/database/')) {
			const sql = JSON.parse(options.body).sql;
			return [{ success: true, results: (await f.db.prepare(sql).all()).results }];
		}
		const match = route.match(/^\/workers\/scripts\/(proxy|admin)\/(settings|versions|deployments)/);
		if (!match) throw Error('Unexpected simulated platform endpoint: ' + route);
		const [, k, resource] = match;
		if (resource === 'versions') return { items: Object.values(f.ids).map((v) => v[k]).filter((id) => f.uploaded.has(id)).map((id) => ({ id })) };
		if (resource === 'settings') return { compatibility_date: '2025-11-25', compatibility_flags: ['nodejs_compat'], bindings: [
			{ type: 'd1', name: 'DB', id: platform.config.d1Id },
			{ type: 'version_metadata', name: 'VERSION_METADATA' },
			...(k === 'admin' ? [{ type: 'r2_bucket', name: 'UPDATE_STATIC_ARCHIVE', bucket_name: platform.config.archiveBucket }] : []),
		] };
		if (options.method === 'POST') {
			const b = JSON.parse(options.body);
			f.events.push({ action: 'deploy', component: k, versions: b.versions });
			f.layouts[k] = { id: randomUUID(), versions: b.versions.map((v) => ({ versionId: v.version_id, percentage: v.percentage })) };
		}
		return { deployments: [{ id: f.layouts[k].id, versions: f.layouts[k].versions.map((v) => ({ version_id: v.versionId, percentage: v.percentage })) }] };
	};
	const baseline = { key: '_next/static/old-release.js', sha256: hash('old-release') };
	const bucket = await f.mf.getR2Bucket('UPDATE_STATIC_ARCHIVE', 'admin-old');
	await bucket.put(baseline.key, 'old-release', { customMetadata: { sha256: baseline.sha256 }, httpMetadata: { contentType: 'application/javascript' } });
	platform.config.baselineResourcesFile = path.join(f.home, 'baseline-resources.json');
	await writeFile(platform.config.baselineResourcesFile, JSON.stringify({ files: [baseline] }));
	platform.history = async () => (await f.db.prepare('SELECT name FROM d1_migrations ORDER BY id').all()).results.map((r) => r.name);
	platform.build = async (task) => {
		assert.equal(task.sourceCommit, commits.fresh);
		const sqlDir = path.join(platform.target, 'packages/core/migrations-d1');
		await mkdir(sqlDir, { recursive: true });
		for (const file of f.files) await writeFile(path.join(sqlDir, file.name), await readFile(path.join(root, 'packages/core/migrations-d1', file.name)));
		for (const [name, sql] of Object.entries(f.migrations)) await writeFile(path.join(sqlDir, name), sql);
		const staticDir = path.join(platform.target, 'packages/admin/.open-next/assets/_next/static');
		await mkdir(staticDir, { recursive: true }); await writeFile(path.join(staticDir, 'new-release.js'), 'new-release');
		await mkdir(path.join(platform.target, 'release'), { recursive: true });
		await writeFile(path.join(platform.target, 'release/cloudflare-update.json'), JSON.stringify({
			releaseSchema: 1, releases: [{ to: 'v2.22.0', mode: 'online', description: '' }, ...f.entries],
		}));
		f.events.push({ action: 'local-artifacts', proxy: hash(await readFile(path.join(f.home, 'proxy-fresh.mjs'))),
			admin: hash(await readFile(path.join(f.home, 'admin-fresh.mjs'))) });
	};
	// Official network and real-account reports remain isolated fixtures, not production evidence.
	platform.assertRuntimeContracts = async (release, baselineCommits, target) => {
		assert.equal(target, commits.fresh); assert.deepEqual(Object.values(baselineCommits), [commits.old, commits.old]);
		assert.equal(release.businessProtocol, 'counter-v1');
	};
	platform.support = async () => assert.equal(await platform.businessBaseline(), 'counter-v1');
	platform.checkMigrationReport = async (_, plan) => assert.deepEqual(plan.pendingFiles, f.releases.targetVersion === 'v2.22.3'
		? ['0042_local_update.sql', '0043_local_backfill.sql'] : ['0042_local_update.sql']);
	platform.upload = async (k) => {
		f.uploaded.add(f.ids.fresh[k]); f.events.push({ action: 'upload', component: k, versionId: f.ids.fresh[k] });
		return f.ids.fresh[k];
	};
	platform.applyOne = async (configFile) => {
		const config = JSON.parse(await readFile(configFile, 'utf8'));
		const sqlDir = path.join(path.dirname(configFile), config.d1_databases[0].migrations_dir);
		const names = await readdir(sqlDir); assert.equal(names.length, 1);
		assert.ok(['0042_local_update.sql', '0043_local_backfill.sql'].includes(names[0]));
		const sql = await readFile(path.join(sqlDir, names[0]), 'utf8');
		const business = await f.business();
		assert.equal(business.phase, mode === 'offline' ? 'migrating' : 'open');
		if (mode === 'offline') assert.ok(Object.values(business.versions).every((v) => v.active === 0));
		await f.db.batch([...unstable_splitSqlQuery(sql).map((q) => f.db.prepare(q)),
			f.db.prepare('INSERT INTO d1_migrations(name) VALUES(?)').bind(names[0])]);
		f.events.push({ action: 'migration', file: names[0] });
	};
	return { control, platform };
}

function localObservation(f, platform) {
	const baselines = {};
	return async ({ component, percentage, oldId, newId }) => {
		const start = Date.now(), window = new TailWindow({ ...platform.config,
			cohorts: { proxy: '/v1/embeddings', admin: '/api/admin/config' } }, {}, f.home);
		const record = (k, id, pathname, status, duration) => window.accept(k, { scriptVersion: { id }, wallTime: duration,
			outcome: 'ok', event: { request: { url: `https://${k}.example.com${pathname}`, headers: {} }, response: { status } } });
		const identities = async () => {
			await platform.control.heartbeat();
			for (const k of components) {
				const id = k === component ? newId : f.layouts[k].versions.find((v) => v.percentage > 0).versionId;
				const before = Date.now(); await platform.probe(k, id); record(k, id, '/internal/update-health', 200, Date.now() - before);
			}
		};
		if (percentage === 0) {
			for (let i = 0; i < 10; i++) { await identities(); await sleep(2000); }
			return { identityHealthy: true, probesHealthy: true, collectionHealthy: true, accountingHealthy: true,
				absoluteSloHealthy: true, durationMs: Date.now() - start, probeSamples: 10, samples: 0, comparisonHealthy: false };
		}
		const ids = [];
		const natural = async () => {
			const before = Date.now();
			const r = component === 'proxy' ? await f.inference('online-business') : await f.request('/api/admin/config');
			const versionId = r.headers.get('X-OctaFuse-Worker-Version');
			await r.arrayBuffer();
			record(component, versionId, component === 'proxy' ? '/v1/embeddings' : '/api/admin/config', r.status, Date.now() - before);
			assert.equal(r.status, 200, 'Online natural business must remain available');
			if (component === 'proxy') ids.push(r.headers.get('X-OctaFuse-Request-Id'));
		};
		// 10% needs at least 1,000 actual, non-directed requests to gather 100 candidate samples.
		for (let i = 0; i < (percentage === 10 ? 1000 : 240); i += 8) {
			await Promise.all(Array.from({ length: 8 }, natural));
			if (i % 80 === 0) await identities();
		}
		let probes = 0;
		for (let i = 0; i < 20; i++) {
			if (component === 'admin') await platform.adminProbe(newId);
			else {
				const p = await platform.inferenceProbe(newId);
				for (let n = 0; ; n++) {
					const rows = await platform.query(`SELECT status,charged_cost FROM api_key_request_logs WHERE id='${p.requestId}'`);
					if (rows.length) { assert.equal(rows[0].status, 'success'); assert.equal(rows[0].charged_cost, 0); break; }
					assert.ok(n < 50, 'Synthetic probe must settle'); await sleep(100);
				}
			}
			probes++;
		}
		while (Date.now() - start < 120000) { await natural(); await identities(); await sleep(2000); }
		await identities();
		for (let i = 0; i < ids.length; i += 100) {
			const list = ids.slice(i, i + 100); assert.ok(list.every((id) => /^[a-f0-9-]{36}$/.test(id)));
			const rows = await platform.query(`SELECT id,status,charged_cost FROM api_key_request_logs WHERE id IN (${list.map((id) => `'${id}'`).join(',')})`);
			assert.equal(rows.length, list.length); assert.ok(rows.every((r) => r.status === 'success' && r.charged_cost > 0));
		}
		const summary = window.summary(component, oldId, newId, percentage === 100 ? baselines[component] : undefined);
		assert.equal(summary.collectionHealthy, true); assert.equal(summary.comparisonHealthy, true);
		assert.equal(summary.absoluteSloHealthy, true); assert.ok(summary.samples >= 100);
		if (percentage === 50) baselines[component] = summary.old;
		f.events.push({ action: 'observed', component, percentage, samples: summary.samples, durationMs: Date.now() - start });
		console.log(`[local update] ${component} ${percentage}% observed ${summary.samples} candidate requests over ${Date.now() - start}ms`);
		return { ...summary, identityHealthy: true, probesHealthy: true, accountingHealthy: true,
			durationMs: Date.now() - start, probeSamples: probes };
	};
}

for (const { mode, cross = false } of [{ mode: 'offline' }, { mode: 'online' }, { mode: 'offline', cross: true }]) test(`full local HTTP ${mode}${cross ? ' cross-version' : ''} update: real Workers, original D1, inference and executor`, {
	timeout: mode === 'offline' ? 120000 : 1200000,
	skip: mode === 'online' && process.env.OCTAFUSE_LOCAL_UPDATE_FULL_OBSERVATION !== '1',
}, async (t) => {
	const f = await fixture(t, mode, cross);
	const unauthorized = await f.request('/api/admin/updates/status', undefined, { headers: { Cookie: '' } });
	assert.equal(unauthorized.status, 401, await unauthorized.text());
	const { control, platform } = await localExecutor(f, mode);
	await initializeFirstBusiness({ control, platform });
	const response = await f.inference();
	const result = await response.json();
	assert.equal(response.status, 200, JSON.stringify(result));
	assert.deepEqual(result.data[0].embedding, [0.1, 0.2]);
	assert.ok(response.headers.get('X-OctaFuse-Request-Id'));
	await control.heartbeat();
	const updateId = randomUUID();
	const check = await f.request('/api/admin/updates/status?check=true');
	const discovered = await check.json(); assert.equal(discovered.data.availableRelease.version, f.releases.targetVersion);
	assert.equal(discovered.data.availableRelease.installationMode, mode);
	assert.equal(f.events.length, 0, 'Discovery cannot build, upload or apply SQL');
	const prepared = await f.request('/api/admin/updates/prepare', { updateId, targetVersion: f.releases.targetVersion });
	assert.equal(prepared.status, 202, await prepared.text());
	await control.claim(updateId, 'prepare');
	await executeUpdate({ mode: 'prepare', control, platform, home: f.home });
	assert.equal((await f.status(updateId)).update.state, 'ready');
	assert.equal((await f.status(updateId)).locked, false);
	assert.equal((await platform.plan()).pendingFiles.length, cross ? 2 : 1);
	assert.ok(components.every((k) => f.layouts[k].versions[0].versionId === f.ids.old[k]));
	const deferredBusiness = await f.inference('not-now'); assert.equal(deferredBusiness.status, 200); await deferredBusiness.arrayBuffer();
	assert.equal(f.events.filter((e) => e.action === 'migration' || e.action === 'deploy').length, 0);
	assert.equal(await (await fetch(f.base + '/admin/_next/static/old-release.js')).text(), 'old-release');
	const ready = (await f.status(updateId)).update;
	let stream, reader;
	if (mode === 'offline') {
		stream = await f.chat(); assert.equal(stream.status, 200);
		reader = stream.body.getReader();
		assert.match(new TextDecoder().decode((await reader.read()).value), /old stream alive/);
	}
	const installation = await f.request(`/api/admin/updates/${updateId}/install`, { strategy: 'workers-gradual',
		installationConfirmed: true, backupConfirmed: true, ...(mode === 'offline'
			? { downtimeConfirmed: true, manualHandlingConfirmed: true } : { gradualConfirmed: true }),
		preparedFingerprint: ready.preparedFingerprint });
	assert.equal(installation.status, 202, await installation.text());
	await control.claim(updateId, 'install');
	if (mode === 'offline') f.loseCompletionReply();
	const execution = executeUpdate({ mode: 'install', control, platform, home: f.home, observe: localObservation(f, platform) });
	if (mode === 'offline') {
		try {
			let closed = false;
			for (let i = 0; i < 200; i++) {
				const state = await f.business();
				if (state.phase === 'draining') { closed = true; break; }
				await sleep(50);
			}
			assert.equal(closed, true, 'Update must close admission before waiting for the SSE');
			assert.ok((await f.business()).versions[f.ids.old.proxy].active > 0);
			assert.equal(f.events.filter((e) => e.action === 'migration').length, 0);
			const upstreamBefore = f.upstreamCalls;
			assert.equal((await f.inference('must-be-rejected')).status, 503);
			assert.equal(f.upstreamCalls, upstreamBefore, 'Rejected business must never reach the upstream');
		} finally { f.releaseHeld(); }
		let remainder = '';
		for (;;) { const item = await reader.read(); if (item.done) break; remainder += new TextDecoder().decode(item.value); }
		assert.match(remainder, /\[DONE\]/);
	}
	await execution;
	assert.equal((await f.status(updateId)).update.state, 'succeeded');
	assert.equal((await f.business()).phase, 'open');
	assert.deepEqual((await f.db.prepare('SELECT * FROM local_update_evidence').all()).results,
		[{ id: 1, message: cross ? 'migration completed after cross-version backfill' : 'migration completed' }]);
	const after = await f.inference(); assert.equal(after.status, 200); await after.arrayBuffer();
	for (let i = 0; i < 100; i++) {
		if (Object.values((await f.business()).versions).every((v) => v.active === 0)) break;
		await sleep(50);
	}
	const billing = await f.db.prepare("SELECT (SELECT budget_spent FROM users WHERE id='paid') AS spent,(SELECT sum(charged_cost) FROM api_key_request_logs WHERE user_id='paid') AS logged").first();
	assert.ok(billing.spent > 0); assert.ok(Math.abs(billing.spent - billing.logged) < 1e-10, 'Budget debit and actual request logs must match');
	assert.equal((await f.db.prepare("SELECT count(*) AS n FROM api_key_request_logs WHERE user_id='smoke' AND charged_cost<>0").first()).n, 0);
	assert.equal((await f.status(updateId)).locked, false);
	if (mode === 'offline') {
		const upstreamBefore = f.upstreamCalls;
		assert.equal((await f.inference('retired-version', 'sk-local-paid', {
			'Cloudflare-Workers-Version-Overrides': `proxy="${f.ids.old.proxy}"`,
		})).status, 503);
		assert.equal(f.upstreamCalls, upstreamBefore, 'Global reopening must not revive the retired Worker');
	}
	const terminal = JSON.parse((await f.db.prepare('SELECT value FROM system_config WHERE key=?').bind(controlKey).first()).value);
	assert.equal(terminal.tasks[updateId].receipts.length, 1);
	assert.equal(terminal.tasks[updateId].operations.length, 0);
	if (mode === 'offline') assert.equal(f.events.filter((e) => e.action === 'lost-terminal-reply').length, 1);
	assert.equal(await (await fetch(f.base + '/admin/_next/static/old-release.js')).text(), 'old-release');
	assert.equal(await (await fetch(f.base + '/admin/_next/static/new-release.js')).text(), 'new-release');
	assert.deepEqual(f.events.filter((e) => e.action === 'deploy').map((e) => [e.component,
		e.versions.find((v) => v.version_id === f.ids.fresh[e.component]).percentage]),
		components.flatMap((k) => (mode === 'offline' ? [100] : [0, 10, 50, 100]).map((p) => [k, p])));
	console.log('[local update result]', JSON.stringify({ mode, paidSpent: billing.spent, chargedInLogs: billing.logged,
		requests: f.traffic.length, errors: f.traffic.filter((r) => r.status >= 500).length,
		deployments: f.events.filter((e) => e.action === 'deploy').length }));
});

test('full local failure: applied SQL with lost reply retains real database progress, closed business and unresolved intent', { timeout: 120000 }, async (t) => {
	const f = await fixture(t, 'offline'), { control, platform } = await localExecutor(f, 'offline');
	await initializeFirstBusiness({ control, platform }); await control.heartbeat();
	const updateId = randomUUID();
	const r = await f.request('/api/admin/updates/prepare', { updateId, targetVersion: 'v2.22.1' });
	assert.equal(r.status, 202); await control.claim(updateId, 'prepare');
	await executeUpdate({ mode: 'prepare', control, platform, home: f.home });
	const ready = (await f.status(updateId)).update;
	assert.equal((await f.request(`/api/admin/updates/${updateId}/install`, { strategy: 'workers-gradual', installationConfirmed: true,
		backupConfirmed: true, downtimeConfirmed: true, manualHandlingConfirmed: true, preparedFingerprint: ready.preparedFingerprint })).status, 202);
	await control.claim(updateId, 'install');
	const apply = platform.applyOne.bind(platform);
	platform.applyOne = async (file) => { await apply(file); throw Error('Local simulated lost SQL reply'); };
	await assert.rejects(executeUpdate({ mode: 'install', control, platform, home: f.home }), /lost SQL reply/);
	const status = await f.status(updateId);
	assert.equal(status.locked, true); assert.equal(status.update.rolloutState, 'needs_review');
	assert.equal((await f.business()).phase, 'migrating');
	assert.deepEqual((await platform.history()).at(-1), '0042_local_update.sql');
	assert.equal((await f.inference()).status, 503);
	assert.equal(f.events.filter((e) => e.action === 'deploy').length, 0);
	assert.equal(f.events.filter((e) => e.action === 'migration').length, 1);
	assert.equal(control.task.operations.at(-1).state, 'intent');
});
