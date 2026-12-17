import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createServer } from 'node:http';
import { prepareSwarmAssets } from './swarm-assets-node';

test('rolling admins retain old immutable assets, reject collisions and traversal', { skip: process.platform !== 'linux' }, async t => {
	const home = await mkdtemp(path.join(os.tmpdir(), 'swarm-assets-'));
	t.after(() => rm(home, { recursive: true, force: true }));
	const oldDir = path.join(home, 'old'); const newDir = path.join(home, 'new');
	for (const dir of [oldDir, newDir]) await mkdir(path.join(dir, '.next/static/chunks'), { recursive: true });
	await writeFile(path.join(oldDir, '.next/static/chunks/old.js'), 'old');
	await writeFile(path.join(newDir, '.next/static/chunks/new.js'), 'new');
	await prepareSwarmAssets(oldDir, home);
	const [handler] = await Promise.all([prepareSwarmAssets(newDir, home), prepareSwarmAssets(newDir, home)]);
	const server = createServer((req, res) => { void handler(req, res).then(handled => { if (!handled) { res.writeHead(404); res.end(); } }); });
	await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
	t.after(() => new Promise<void>(r => server.close(() => r())));
	const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
	assert.equal(await (await fetch(base + '/_next/static/chunks/old.js')).text(), 'old');
	assert.equal(await (await fetch(base + '/_next/static/chunks/new.js')).text(), 'new');
	assert.equal((await fetch(base + '/_next/static/chunks/%2e%2e%2fsecrets')).status, 404);
	await writeFile(path.join(newDir, '.next/static/chunks/old.js'), 'conflicting');
	await assert.rejects(() => prepareSwarmAssets(newDir, home), /collision/);
});
