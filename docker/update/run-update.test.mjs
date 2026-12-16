import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runUpdate, composeArgs, imageOverride, assertCompose } from './run-update.mjs';

const id = '12345678-1234-4123-8123-123456789abc';
const services = ['gateway-proxy', 'gateway-admin', 'migrate'];
const repos = services.map((s) => `ghcr.io/octafuse/octafuse-gateway-${s.replace('gateway-', '')}`);
function config(home, images) {
	return { name: 'test', networks: { default: { name: 'test_default' } }, services: Object.fromEntries(services.map((s, i) => [s, {
		image: images[i], networks: { default: null }, environment: { DATABASE_URL: 'postgres://fixture-secret@example/db', DATABASE_DRIVER: 'postgres', AUTO_MIGRATE: 'false',
			...(i === 1 ? { OCTAFUSE_UPDATE_ENABLED: 'true', OCTAFUSE_UPDATE_HOME: home, OCTAFUSE_UPDATE_PROJECT: 'test', OCTAFUSE_UPDATE_NETWORK: 'test_default' } : {}) },
		...(i === 1 ? { volumes: [{ type: 'bind', source: home, target: home }, { type: 'bind', source: '/var/run/docker.sock', target: '/var/run/docker.sock' }] } : {}),
	}])) };
}
test('Compose uses fixed project/files; command arguments remain separate', () => {
	const args = composeArgs('/opt/octafuse', 'test', '/opt/octafuse/images.current.yml', ['up', '-d']);
	assert.deepEqual(args.slice(-2), ['up', '-d']); assert.ok(args.includes('--project-directory')); assert.equal(args.filter((a) => a === '-f').length, 3);
});
test('reject automatic migrations, different databases, custom commands and missing mounts', () => {
	const initial = config('/opt/octafuse', ['a', 'b', 'c']);
	assert.equal(assertCompose(initial, '/opt/octafuse', 'test', 'test_default'), 'postgres://fixture-secret@example/db');
	for (const change of [(c) => { c.services.migrate.environment.DATABASE_URL = 'other'; }, (c) => { c.services['gateway-proxy'].environment.AUTO_MIGRATE = 'true'; },
		(c) => { c.services['gateway-admin'].volumes = []; }, (c) => { c.services.migrate.command = 'unsafe'; }]) {
		const value = structuredClone(initial); change(value); assert.throws(() => assertCompose(value, '/opt/octafuse', 'test', 'test_default'));
	}
});

async function fixture(t, fault = '', prepareOnly = false) {
	const home = await mkdtemp(path.join(os.tmpdir(), 'octafuse-update-'));
	t.after(() => rm(home, { recursive: true, force: true }));
	const dir = path.join(home, 'updates', id);
	await mkdir(dir, { recursive: true }); await mkdir(path.join(home, 'updates/active.lock')); await mkdir(path.join(home, 'secrets'));
	const write = (file, value) => writeFile(file, JSON.stringify(value), { mode: 0o600 });
	await write(path.join(home, 'updates/active.lock/owner.json'), { updateId: id });
	await write(path.join(dir, 'request.json'), { updateId: id, targetVersion: 'v2.23.0', previousVersion: '2.22.0' });
	await write(path.join(dir, 'status.json'), { updateId: id, targetVersion: 'v2.23.0', previousVersion: '2.22.0', state: 'running', owner: 'admin', step: 'preparing', maintenanceState: 'disabled', mode: 'prepare' });
	await writeFile(path.join(home, 'secrets/update-admin-key'), 'fixture-key', { mode: 0o600 });
	await write(path.join(home, 'images.current.yml'), imageOverride(repos.map((r) => `${r}:v2.22.0`)));
	for (const name of ['gateway.compose.yml', 'gateway.update.yml', '.env.gateway']) await writeFile(path.join(home, name), 'fixture');
	let maintained = false; let stopped = false; let migrated = false; let started = false; let tick = 0; let puts = 0; let dbChecks = 0;
	const calls = [];
	const exec = async (args) => {
		calls.push(args);
		if (args[0] === 'compose') {
			const images = args[args.lastIndexOf('-f') + 1];
			const tail = args.slice(args.indexOf('--profile') + 2);
			const [op] = tail;
			if (op === 'config') {
				if (tail.includes('--quiet')) return '';
				const refs = JSON.parse(await readFile(images, 'utf8'));
				return JSON.stringify(config(home, services.map((s) => refs.services[s].image)));
			}
			if (op === 'pull') { if (fault === 'pull') throw new Error('fixture-secret must never be logged'); return ''; }
			if (op === 'ps') return `${started ? 'new' : 'old'}-${tail.at(-1)}`;
			if (op === 'stop') { stopped = true; return ''; }
			if (op === 'run') { if (tail.at(-1) === 'json') return ''; migrated = true; if (fault === 'orphan') throw new Error('lost run response'); return ''; }
			if (op === 'up') { if (fault === 'start') throw new Error('fixture failure'); started = true; return ''; }
		}
		if (args[0] === 'image') {
			const ref = args.at(-1); const i = repos.findIndex((r) => ref.startsWith(r));
			const target = !ref.endsWith(':v2.22.0');
			return JSON.stringify([{ Id: `image-${i}-${target ? 'new' : 'old'}`, RepoDigests: [`${repos[i]}@sha256:${String(i + 1).repeat(64)}`], Config: { Labels: { 'org.opencontainers.image.version': target ? '2.23.0' : '2.22.0' } } }]);
		}
		if (args[0] === 'logs') return JSON.stringify({driver:'postgres',pendingFiles:[],planFingerprint: fault === 'plan-change' && maintained ? 'b'.repeat(64) : 'a'.repeat(64)});
		if (args[0] === 'container') {
			const name = args.at(-1);
			if (name.includes('-plan-')) return JSON.stringify([{Id:name, State:{Running:false,Status:'exited',ExitCode:0}}]);
			if (name.includes('-migrate-')) return JSON.stringify([{ Id: 'migration-id', State: { Running: fault === 'orphan', Status: fault === 'orphan' ? 'running' : 'exited', ExitCode: fault === 'migration' ? 1 : 0 } }]);
			const i = name.endsWith('gateway-proxy') ? 0 : 1;
			return JSON.stringify([{ Id: name, Image: `image-${i}-${name.startsWith('new') ? 'new' : 'old'}`, State: { Running: name.startsWith('new') || !stopped, Health: { Status: 'healthy' } },
				Config: { Env: ['DATABASE_URL=postgres://fixture-secret@example/db'], Labels: { 'com.docker.compose.project': 'test', 'com.docker.compose.service': services[i] } } }]);
		}
		if (args[0] === 'exec') {
			dbChecks++;
			if (fault === 'proxy-db' || (fault === 'recovery-db' && !maintained)) throw new Error('Database read failed');
			return `database:ok maintenance:${maintained}`;
		}
		if (args[0] === 'stop') return '';
		throw new Error(`Unexpected test command ${args[0]}`);
	};
	const http = async (url, options = {}) => {
		if (url.endsWith('/maintenance')) {
			if (options.method === 'PUT') {
				const enabling = JSON.parse(options.body).enabled;
				if (enabling) { maintained = true; return { body: { success: true, data: { config: { enabled: true } } }, headers: new Headers() }; }
				puts++; assert.equal(options.headers['X-OctaFuse-Update-Id'], id);
				if (fault !== 'close-stays-enabled') maintained = false;
				if (fault === 'lost-put' || fault === 'unknown-close') throw new Error('Response lost');
			}
			if (fault === 'unknown-close' && puts) throw new Error('Read failed');
			return { body: { success: true, data: { config: { enabled: maintained } } }, headers: new Headers() };
		}
		if (url.endsWith('/health')) return { body: { service: 'octafuse-proxy', ...(maintained ? { maintenance: true } : {}) }, headers: new Headers(maintained ? { 'X-OctaFuse-Maintenance': '1' } : {}) };
		if (url.includes('/updates/status')) return { body: { success: true, data: { adminVersion: fault === 'version' ? '2.22.0' : '2.23.0' } }, headers: new Headers() };
		return { body: { version: '2.23.0' }, headers: new Headers() };
	};
	const options = { home, project: 'test', network: 'test_default', id, exec, http, sleep: async () => { tick += 3001; }, now: () => tick, limits: { retry: 3000, recovery: 3000, migration: 3000 } };
	let result = await runUpdate({ ...options, mode: 'prepare' });
	if (result.state === 'ready') {
		assert.equal(maintained, false, 'preparation must not enable maintenance'); assert.equal(stopped, false); assert.equal(migrated, false); assert.equal(started, false);
		assert.ok((await readFile(path.join(home, 'images.current.yml'),'utf8')).includes(':v2.22.0'));
		if (!prepareOnly) {
			await mkdir(path.join(home,'updates/active.lock')); await write(path.join(home,'updates/active.lock/owner.json'),{updateId:id});
			const prepared=JSON.parse(await readFile(path.join(dir,'prepared.json'),'utf8'));
			if(fault === 'config-change') await writeFile(path.join(home,'.env.gateway'),'changed');
			await write(path.join(dir,'installation.json'), {installationConfirmed:true, backupConfirmed:true, downtimeConfirmed:true, preparedFingerprint:prepared.fingerprint, maintenance:{enabled:false}});
			await write(path.join(dir,'status.json'),{...result,state:'running',owner:'admin',step:'install_prechecking',mode:'install'});
			const before=calls.length; result=await runUpdate({...options,mode:'install'});
			assert.ok(!calls.slice(before).some((c)=>c[0]==='compose' && c.includes('pull')), 'install must never pull images');
		}
	}
	let locked = true; try { await readFile(path.join(home, 'updates/active.lock/owner.json')); } catch { locked = false; }
	const log = await readFile(path.join(dir, 'update.log'), 'utf8');
	assert.ok(!log.includes('fixture-secret')); assert.ok(!log.includes('fixture-key'));
	return { result, calls, stopped, migrated, started, puts, dbChecks, locked, home };
}
for (const fault of ['', 'lost-put', 'pull', 'migration', 'orphan', 'start', 'version', 'proxy-db', 'recovery-db', 'unknown-close', 'close-stays-enabled', 'config-change', 'plan-change']) {
	test(`update flow: ${fault || 'success'}`, { skip: process.platform !== 'linux' }, async (t) => {
		const f = await fixture(t, fault);
		if (!fault || fault === 'lost-put') {
			assert.equal(f.result.state, 'succeeded'); assert.equal(f.result.maintenanceState, 'disabled'); assert.equal(f.locked, false); assert.equal(f.dbChecks, 2);
			const current = JSON.parse(await readFile(path.join(f.home, 'images.current.yml'), 'utf8'));
			assert.ok(services.every((s) => current.services[s].image.includes('@sha256:')));
		} else {
			assert.equal(f.result.state, 'failed'); assert.equal(f.locked, !['pull','config-change'].includes(fault));
			if (!['recovery-db', 'unknown-close', 'close-stays-enabled'].includes(fault)) assert.equal(f.puts, 0);
			if (fault === 'pull') { assert.equal(f.stopped, false); assert.equal(f.migrated, false); }
			if (fault === 'unknown-close') assert.equal(f.result.maintenanceState, 'unknown');
			if (fault === 'recovery-db') assert.equal(f.result.maintenanceState, 'disabled');
			if (fault === 'orphan') { assert.equal(f.result.executionUncertain, true); assert.ok(f.calls.some((c) => c[0] === 'stop')); }
		}
		for (const call of f.calls.filter((c) => c[0] === 'compose' && c.includes('up'))) { assert.ok(call.includes('--no-build')); assert.ok(call.includes('never')); }
	});
}

test('preparation stops at ready and does not install without confirmation', { skip: process.platform !== 'linux' }, async(t)=>{const f=await fixture(t,'',true); assert.equal(f.result.state,'ready');assert.equal(f.locked,false);assert.equal(f.puts,0);assert.equal(f.stopped,false);});
