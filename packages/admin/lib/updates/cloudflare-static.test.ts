import test from 'node:test';
import assert from 'node:assert/strict';
import type { R2Bucket } from '@cloudflare/workers-types';
import { archivedStatic } from './cloudflare-static';

test('shared immutable archive serves both generations with GET, HEAD, ETag and visible failure', async () => {
	const files = new Map([
		['_next/static/old.js', 'old'],
		['_next/static/new.js', 'new'],
	]);
	const bucket = {
		async get(key: string) {
			const content = files.get(key);
			return content
				? {
						body: new Response(content).body,
						httpEtag: '"' + key + '"',
						httpMetadata: { contentType: 'application/javascript' },
				  }
				: null;
		},
	} as unknown as R2Bucket;
	for (const name of ['old', 'new']) {
		const response = await archivedStatic(
			new Request(`https://admin.example.com/_next/static/${name}.js`),
			bucket
		);
		assert.equal(response?.status, 200);
		assert.equal(await response?.text(), name);
		assert.equal(response?.headers.get('Cache-Control'), 'public, max-age=31536000, immutable');
	}
	const head = await archivedStatic(
		new Request('https://admin.example.com/_next/static/old.js', { method: 'HEAD' }),
		bucket
	);
	assert.equal(await head?.text(), '');
	assert.equal(
		(
			await archivedStatic(
				new Request('https://admin.example.com/_next/static/old.js', {
					headers: { 'If-None-Match': '"_next/static/old.js"' },
				}),
				bucket
			)
		)?.status,
		304
	);
	assert.equal(
		(await archivedStatic(new Request('https://admin.example.com/_next/static/missing.js'), bucket))?.status,
		404
	);
	assert.equal(await archivedStatic(new Request('https://admin.example.com/dashboard'), bucket), null);
	const broken = {
		async get() {
			throw Error('R2 down');
		},
	} as unknown as R2Bucket;
	assert.equal(
		(await archivedStatic(new Request('https://admin.example.com/_next/static/old.js'), broken))?.status,
		503
	);
	assert.equal(
		(await archivedStatic(new Request('https://admin.example.com/_next/static/%5csecret'), bucket))?.status,
		400
	);
});
