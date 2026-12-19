import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../../../', import.meta.url));
test('real workerd release queries support manual redirects and never follow a redirected release source', async () => {
	const source = `import {resolveOfficialRelease,assertLatestOfficialRelease,officialUpgradeMode} from './packages/admin/lib/updates/cloudflare-release-source';import {cloudflareReleaseStatus} from './packages/admin/lib/updates/cloudflare-release-cache';export default {async fetch(request,env){try{const url=new URL(request.url);if(url.pathname==='/source')return Response.json({commit:await resolveOfficialRelease('v2.22.1')});if(url.pathname==='/admission'){await assertLatestOfficialRelease('v2.22.1');return Response.json({mode:await officialUpgradeMode('a'.repeat(40),'2.22.0','v2.22.1')})}return Response.json(await cloudflareReleaseStatus(env.DB));}catch(error){return Response.json({code:error.code,message:error.message},{status:error.status||500});}}};`;
	const output = await build({
		stdin: { contents: source, resolveDir: root, loader: 'ts' },
		tsconfig: path.join(root, 'packages/admin/tsconfig.json'),
		bundle: true,
		format: 'esm',
		platform: 'browser',
		write: false,
	});
	let redirected = false, manifestMode = 'online', oversized = false,
		calls = [];
	const mf = new Miniflare({
		...convertV4MiniflareOptions({
			cf: false,
			workers: [
				{
					name: 'release-runtime',
					modules: true,
					script: output.outputFiles[0].text,
					compatibilityDate: '2025-11-25',
					compatibilityFlags: ['nodejs_compat'],
					d1Databases: { DB: 'release-test' },
					outboundService: async (request) => {
						const url = new URL(request.url);
						calls.push(url.hostname + url.pathname);
						assert.ok(['api.github.com', 'raw.githubusercontent.com'].includes(url.hostname));
						if (redirected)
							return new Response(null, {
								status: 302,
								headers: { Location: 'https://untrusted.example/source' },
							});
						if (url.pathname.includes('/releases/tags/'))
							return Response.json({ tag_name: 'v2.22.1', draft: false, prerelease: false });
						if (url.pathname.includes('/commits/')) return Response.json({ sha: 'a'.repeat(40) });
						if (url.hostname === 'raw.githubusercontent.com') {
							assert.ok(url.pathname.includes('/' + 'a'.repeat(40) + '/release/'));
							return oversized ? new Response(' '.repeat(131073)) : Response.json({ releaseSchema: 1,
								releases: [{ from: 'v2.22.0', to: 'v2.22.1', mode: manifestMode }] });
						}
						return Response.json([
							{
								tag_name: 'v2.22.1',
								draft: false,
								prerelease: false,
								html_url: 'https://github.com/OctaFuse/octafuse-gateway/releases/tag/v2.22.1',
							},
						]);
					},
				},
			],
		}),
		enableDevRegistry: false,
	});
	try {
		const db = await mf.getD1Database('DB');
		await db.exec('CREATE TABLE system_config(key TEXT PRIMARY KEY,value TEXT)');
		const sourceResponse = await mf.dispatchFetch('http://localhost/source');
		assert.equal(sourceResponse.status, 200);
		assert.equal((await sourceResponse.json()).commit, 'a'.repeat(40));
		const cache = await mf.dispatchFetch('http://localhost/cache');
		assert.equal(cache.status, 200);
		assert.equal((await cache.json()).availableRelease.version, 'v2.22.1');
		assert.equal((await (await mf.dispatchFetch('http://localhost/admission')).json()).mode, 'online');
		manifestMode = 'offline';
		assert.equal((await (await mf.dispatchFetch('http://localhost/admission')).json()).mode, 'offline');
		oversized = true;
		assert.equal((await mf.dispatchFetch('http://localhost/admission')).status, 409);
		redirected = true;
		const before = calls.length;
		const redirect = await mf.dispatchFetch('http://localhost/source');
		assert.equal(redirect.status, 503);
		assert.equal(calls.length, before + 1);
		assert.equal(
			calls.some((c) => c.includes('untrusted.example')),
			false
		);
	} finally {
		await mf.dispose();
	}
});
