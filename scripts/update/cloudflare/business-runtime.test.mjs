import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { signUpdateRequest } from '../../../packages/core/src/lib/update-control.ts';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const version = '12345678-1234-4123-8123-123456789abc';
const key = '__OCTAFUSE_UPDATE_BUSINESS_V1';
test('workerd/D1: real stream, delayed settlement, socket close, admission freeze and signed protected probes share one lifecycle', async () => {
	const source = `import {withUpdateBusiness,trackUpdateSocket} from './packages/core/src/lib/update-business';
export default {async fetch(request,env,ctx){return withUpdateBusiness(request,env,ctx,'proxy',async execution=>{
 const pathname=new URL(request.url).pathname;
 if(pathname==='/socket'){const pair=new WebSocketPair();pair[1].accept();trackUpdateSocket(pair[1]);
 pair[1].addEventListener('message',()=>execution.waitUntil(new Promise(resolve=>setTimeout(resolve,150))));
 pair[1].addEventListener('close',()=>pair[1].close());return new Response(null,{status:101,webSocket:pair[0]});}
 execution.waitUntil(new Promise(resolve=>setTimeout(resolve,150)).then(()=>env.DB.prepare('INSERT INTO settled VALUES(1)').run()));
 return new Response(new ReadableStream({start(c){c.enqueue(new TextEncoder().encode('first'));setTimeout(()=>c.close(),40)}}));
});}};`;
	const output = await build({ stdin: { contents: source, resolveDir: root, loader: 'ts' },
		tsconfig: path.join(root, 'packages/admin/tsconfig.json'), bundle: true, format: 'esm', platform: 'browser',
		external: ['node:async_hooks'], write: false });
	const secret = 'local-lifecycle-probe-'.repeat(3);
	const mf = new Miniflare({ ...convertV4MiniflareOptions({ cf: false, workers: [{ name: 'business-runtime',
		modules: true, script: output.outputFiles[0].text, compatibilityDate: '2025-11-25', compatibilityFlags: ['nodejs_compat'],
		d1Databases: { DB: 'business-test' }, bindings: { OCTAFUSE_UPDATE_BUSINESS_PROTOCOL: 'counter-v1',
			OCTAFUSE_UPDATE_INSTANCE: 'test', VERSION_METADATA: { id: version }, OCTAFUSE_UPDATE_PROBE_SECRET: secret } }] }), enableDevRegistry: false });
	try {
		const db = await mf.getD1Database('DB');
		await db.exec('CREATE TABLE system_config(key TEXT PRIMARY KEY,value TEXT); CREATE TABLE settled(id INTEGER)');
		const state = { protocol: 1, instance: 'test', phase: 'open', updateId: null, configFrozen: false,
			versions: { [version]: { component: 'proxy', active: 0, configActive: 0 } } };
		await db.prepare('INSERT INTO system_config VALUES(?,?)').bind(key, JSON.stringify(state)).run();
		const read = async () => JSON.parse((await db.prepare('SELECT value FROM system_config WHERE key=?').bind(key).first()).value);
		const waitIdle = async () => {
			for (let i = 0; i < 100; i++) {
				if ((await read()).versions[version].active === 0) return;
				await new Promise((resolve) => setTimeout(resolve, 20));
			}
			assert.fail('Invocation did not finish');
		};
		const response = await mf.dispatchFetch('http://localhost/stream');
		assert.equal(response.status, 200);
		assert.equal((await read()).versions[version].active, 1);
		assert.equal(await response.text(), 'first');
		await waitIdle();
		assert.equal((await db.prepare('SELECT count(*) AS n FROM settled').first()).n, 1);
		const concurrent = await Promise.all(Array.from({ length: 8 }, () => mf.dispatchFetch('http://localhost/stream')));
		assert.ok(concurrent.every((r) => r.status === 200));
		await Promise.all(concurrent.map((r) => r.text())); await waitIdle();
		assert.equal((await db.prepare('SELECT count(*) AS n FROM settled').first()).n, 9);
		const upgraded = await mf.dispatchFetch('http://localhost/socket', { headers: { Upgrade: 'websocket' } });
		assert.equal(upgraded.status, 101);
		upgraded.webSocket.accept();
		upgraded.webSocket.send('work');
		assert.equal((await read()).versions[version].active, 1);
		upgraded.webSocket.close(1000);
		await waitIdle();
		await db.prepare("UPDATE system_config SET value=json_set(value,'$.phase','verifying') WHERE key=?").bind(key).run();
		assert.equal((await mf.dispatchFetch('http://localhost/stream')).status, 503);
		const body = '{}';
		const signed = await signUpdateRequest(secret, 'POST', '/v1/embeddings', 'test', body);
		const probe = await mf.dispatchFetch('http://localhost/v1/embeddings', { method: 'POST', body, headers: signed });
		assert.equal(probe.status, 200); await probe.text(); await waitIdle();
		await db.prepare("UPDATE system_config SET value=json_set(value,'$.versions',json('{}'),'$.phase','open') WHERE key=?").bind(key).run();
		assert.equal((await mf.dispatchFetch('http://localhost/stream')).status, 503, 'Retired Worker cannot use global reopening');
	} finally { await mf.dispose(); }
});
