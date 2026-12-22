import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { catalogResponse } from '../test-catalog.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
test('workerd checks the website catalog and rejects redirected and oversized metadata', async () => {
	const source = `import {verifyCatalogTarget} from './packages/admin/lib/updates/cloudflare-release-source';import {cloudflareReleaseStatus} from './packages/admin/lib/updates/cloudflare-release-cache';export default {async fetch(request){try{if(new URL(request.url).pathname==='/admission')return Response.json(await verifyCatalogTarget('cloudflare','v2.25.1'));return Response.json(await cloudflareReleaseStatus(true));}catch(error){return Response.json({code:error.code,message:error.message},{status:error.status||500});}}};`;
	const output = await build({
		stdin: { contents: source, resolveDir: root, loader: 'ts' },
		tsconfig: path.join(root, 'packages/admin/tsconfig.json'),
		bundle: true, format: 'esm', platform: 'browser', write: false,
	});
	let redirected = false, mode = 'online', oversized = false;
	const calls = [];
	const mf = new Miniflare({
		...convertV4MiniflareOptions({ cf: false, workers: [{
			name: 'release-runtime', modules: true, script: output.outputFiles[0].text,
			compatibilityDate: '2025-11-25', compatibilityFlags: ['nodejs_compat'],
			outboundService: async request => {
				const url = new URL(request.url);
				calls.push(url.hostname);
				assert.equal(url.hostname, 'octafuse.dev');
				if (redirected) return new Response(null, { status: 302, headers: { Location: 'https://untrusted.example/source' } });
				if (oversized) return new Response(' '.repeat(1048577));
				return catalogResponse(url, { baseline: url.searchParams.get('current') ?? 'v2.22.0',
					entries: [{ to: 'v2.25.1', mode, description: 'Runtime notes' }],
					artifact: { sourceCommit: 'a'.repeat(40), automaticUpdate: 'allowed' } });
			},
		}] }),
		enableDevRegistry: false,
	});
	try {
		const discovery = await mf.dispatchFetch('http://localhost/cache');
		assert.equal((await discovery.json()).availableRelease?.version, 'v2.25.1');
		assert.equal((await (await mf.dispatchFetch('http://localhost/admission')).json()).installationMode, 'online');
		mode = 'offline';
		assert.equal((await (await mf.dispatchFetch('http://localhost/admission')).json()).installationMode, 'offline');
		oversized = true;
		assert.equal((await mf.dispatchFetch('http://localhost/admission')).status, 503);
		redirected = true;
		const before = calls.length;
		assert.equal((await mf.dispatchFetch('http://localhost/admission')).status, 503);
		assert.equal(calls.length, before + 1);
		assert.ok(!calls.includes('untrusted.example'));
	} finally { await mf.dispose(); }
});
