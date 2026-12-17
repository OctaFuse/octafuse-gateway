import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runUpdate, atomicJson, imageOverride } from './run-update.mjs';
import { assertSwarm, assertRelease, nextServiceSpec, COMPONENTS, imageRepository, assertIndependentDeployment, prefetchServiceName, registryAuthHeaders } from '../../packages/admin/lib/updates/swarm-policy.mjs';

const id = '12345678-1234-4123-8123-123456789abc';
const epoch = '22345678-1234-4123-8123-123456789abc';
const image = (i, target = false) => `${imageRepository(COMPONENTS[i])}@sha256:${String(i + (target ? 4 : 1)).repeat(64)}`;
const info = { ServerVersion: '28.3.3', Swarm: { ControlAvailable: true, LocalNodeState: 'active', NodeID: 'manager' } };
const node = id => ({ ID: id, Status: { State: 'ready' }, Spec: { Availability: 'active' }, Description: { Engine: { EngineVersion: '28.3.3' }, Platform: { OS: 'linux', Architecture: 'x86_64' } } });
const nodes = [node('manager'), node('worker')];
const release = { protocol: 3, automaticUpdate: 'allowed', databaseCompatibility: 'backward-compatible', rollbackCompatibility: 'backward-compatible', databases: ['postgres', 'mysql'], fromVersions: ['2.22.0'], targetVersion: 'v2.23.0', order: ['proxy', 'admin'] };
const databaseUrl = 'postgres://fixture-secret@example/db';
const linuxTest = (name, action) => test(name, { skip: process.platform !== 'linux' }, action);
const ingressSpec = { Name: 'test_gateway-ingress', Labels: { 'io.octafuse.swarm.ingress': '1' }, Mode: { Replicated: { Replicas: 1 } }, TaskTemplate: { Placement: { Constraints: ['node.id==manager'] } }, EndpointSpec: { Ports: [8787, 8789].map(port => ({ TargetPort: port, PublishMode: 'host' })) } };
test('private registry credentials use Engine AuthConfig, preserving colons in passwords without leaking storage auth', () => {
	const headers = registryAuthHeaders({ auths: { 'ghcr.io': { auth: Buffer.from('test-user:test:password').toString('base64') } } });
	assert.deepEqual(JSON.parse(Buffer.from(headers['X-Registry-Auth'], 'base64').toString()), { username: 'test-user', password: 'test:password', serveraddress: 'ghcr.io' });
	assert.deepEqual(registryAuthHeaders({}), {});
	assert.throws(() => registryAuthHeaders({ auths: { 'ghcr.io': { auth: 'not base64' } } }), /Invalid registry authentication/);
});
test('prefetch names fit the real Engine limit and distinguish updates, nodes and components', () => {
	const project = 'p'.repeat(40); const node = 'n'.repeat(25);
	const name = prefetchServiceName(project, id, 0, node);
	assert.ok(name.length <= 63);
	assert.match(name, /^[a-z0-9][a-z0-9_-]*$/);
	assert.equal(name, prefetchServiceName(project, id, 0, node));
	assert.equal(new Set([name, prefetchServiceName(project, epoch, 0, node), prefetchServiceName(project, id, 1, node), prefetchServiceName(project, id, 0, 'other-node')]).size, 4);
});
export function serviceFixture(home, i) {
	return { ID: `service-${i}`, Version: { Index: 10 + i }, Spec: { Name: `test_gateway-${COMPONENTS[i]}`, Mode: { Replicated: { Replicas: 2 } }, EndpointSpec: { Mode: 'dnsrr' },
		UpdateConfig: { Order: 'start-first', Parallelism: 1, FailureAction: 'pause', Monitor: 30e9, MaxFailureRatio: 0 },
		TaskTemplate: { Placement: { Constraints: ['node.id==manager'] }, Networks: [{ Target: 'network' }], Resources: { Reservations: { MemoryBytes: 128e6 }, Limits: { MemoryBytes: 512e6 } },
			ContainerSpec: { Image: image(i), StopGracePeriod: i === 0 ? 780e9 : 150e9, Healthcheck: { Test: ['CMD', 'node', '/internal/ready'] },
				Env: [`DATABASE_URL=${databaseUrl}`, 'DATABASE_DRIVER=postgres', 'OCTAFUSE_SWARM_TASK_ID={{.Task.ID}}', 'AUTO_MIGRATE=false', 'OCTAFUSE_RUNTIME=swarm', 'OCTAFUSE_UPDATE_STRATEGY=swarm-start-first', `OCTAFUSE_UPDATE_HOME=${home}`, 'OCTAFUSE_UPDATE_PROJECT=test'],
				Mounts: [{ Type: 'bind', Source: home, Target: home, ReadOnly: false }, { Type: 'bind', Source: '/var/run/docker.sock', Target: '/var/run/docker.sock' }] } } } };
}
test('policy supports worker nodes and rejects unhealthy nodes, stop-first, missing readiness, DB drift and unsafe releases', () => {
	const services = [serviceFixture('/opt/test', 0), serviceFixture('/opt/test', 1)];
	const snapshot = { info, nodes, services, ingress: { ID: 'ingress', Version: { Index: 1 }, Spec: ingressSpec }, config: { independentDatabase: true, protocol: 3, engineVersion: '28.3.3' }, home: '/opt/test', project: 'test', networkId: 'network', databaseUrl };
	assert.ok(assertSwarm(snapshot));
	for (const mutate of [s => { s.config.independentDatabase = false; }, s => { s.nodes[1].Status.State = 'down'; }, s => { s.services[0].Spec.UpdateConfig.Order = 'stop-first'; }, s => { delete s.services[1].Spec.TaskTemplate.ContainerSpec.Healthcheck; }, s => { s.databaseUrl = 'other'; },
		s => { delete s.services[0].Spec.TaskTemplate.ContainerSpec.StopGracePeriod; }, s => { delete s.services[0].Spec.UpdateConfig.Monitor; }, s => { s.services[0].Spec.TaskTemplate.ContainerSpec.StopGracePeriod = 150e9; }]) {
		const s = structuredClone(snapshot); mutate(s); assert.throws(() => assertSwarm(s));
	}
	assertRelease(release, '2.22.0', 'v2.23.0');
	for (const patch of [{ automaticUpdate: 'manual' }, { databaseCompatibility: 'unreviewed' }, { fromVersions: [] }, { targetVersion: 'v2.24.0' }]) assert.throws(() => assertRelease({ ...release, ...patch }, '2.22.0', 'v2.23.0'));
	const before = structuredClone(services[0]); const next = nextServiceSpec(before, image(0, true));
	assert.equal(before.Spec.TaskTemplate.ContainerSpec.Image, image(0)); next.TaskTemplate.ContainerSpec.Image = image(0); assert.deepEqual(next, before.Spec);
});
test('independent deployments may update different databases; known shared writers are refused even with different credentials', () => {
	const own = serviceFixture('/opt/test', 0); const other = serviceFixture('/opt/other', 0); other.Spec.Name = 'other_gateway-proxy';
	other.Spec.TaskTemplate.ContainerSpec.Env = ['DATABASE_URL=postgres://different:password@example:5432/db'];
	assert.throws(() => assertIndependentDeployment([own, other], 'test', databaseUrl), /Another deployment/);
	other.Spec.TaskTemplate.ContainerSpec.Env = ['DATABASE_URL=postgres://different:password@example:5432/separate'];
	assert.doesNotThrow(() => assertIndependentDeployment([own, other], 'test', databaseUrl));
	assert.doesNotThrow(() => assertIndependentDeployment([own], 'test', databaseUrl));
});

async function fixture(t, driver = 'postgres') {
	const dbUrl = driver === 'mysql' ? 'mysql://fixture-secret@example/db' : databaseUrl;
	const home = await mkdtemp(path.join(os.tmpdir(), 'swarm-update-'));
	t.after(() => rm(home, { recursive: true, force: true }));
	for (const name of ['', 'secrets', 'updates', `updates/${id}`, 'updates/active.lock']) await mkdir(path.join(home, name), { recursive: true, mode: 0o700 });
	const dir = path.join(home, 'updates', id); const file = name => path.join(dir, name);
	await atomicJson(path.join(home, 'updates/active.lock/owner.json'), { updateId: id, epoch });
	await atomicJson(path.join(home, 'swarm.json'), { independentDatabase: true, protocol: 3, engineVersion: '28.3.3' });
	await atomicJson(path.join(home, 'images.current.yml'), imageOverride(COMPONENTS.map((_, i) => image(i))));
	await writeFile(path.join(home, 'secrets/database.env'), `DATABASE_DRIVER=${driver}\nDATABASE_URL=${dbUrl}\n`, { mode: 0o600 });
	await writeFile(path.join(home, 'secrets/update-admin-key'), 'fixture-key', { mode: 0o600 });
	await atomicJson(file('request.json'), { updateId: id, previousVersion: '2.22.0', targetVersion: 'v2.23.0' });
	await atomicJson(file('status.json'), { updateId: id, strategy: 'swarm-start-first', state: 'running', owner: 'admin', mode: 'prepare', step: 'preparing', maintenanceState: 'disabled' });
	const services = [serviceFixture(home, 0), serviceFixture(home, 1)]; services[0].Spec.TaskTemplate.Placement = { Preferences: [{ Spread: { SpreadDescriptor: 'node.id' } }] };
	for (const s of services) s.Spec.TaskTemplate.ContainerSpec.Env = s.Spec.TaskTemplate.ContainerSpec.Env.map(e => e.startsWith('DATABASE_DRIVER=') ? `DATABASE_DRIVER=${driver}` : e.startsWith('DATABASE_URL=') ? `DATABASE_URL=${dbUrl}` : e);
	const calls = []; const jobs = new Map(); const prefetch = new Map(); let fault = ''; let tick = 0; let migrations = 0; let planned = false;
	const api = async (method, endpoint, body) => {
		calls.push([method, endpoint]);
		if (endpoint === '/info') return structuredClone(info);
		if (endpoint === '/nodes') { const actual = structuredClone(nodes); if (fault === 'late-node' && services[1].UpdateStatus) actual[1].Status.State = 'down'; return actual; }
		if (endpoint === '/services') {
			if (fault === 'shared-db') { const other = structuredClone(services[0]); other.Spec.Name = 'other_gateway-proxy'; return [...services, other]; }
			return structuredClone(services);
		}
		if (endpoint.startsWith('/networks/')) return { Id: 'network', Driver: 'overlay', Attachable: true };
		if (endpoint === '/services/test_gateway-ingress') return { ID: 'ingress', Version: { Index: 1 }, Spec: ingressSpec };
		if (endpoint === '/services/create') { assert.ok(body.Name.length <= 63, 'Engine rejects service names over 63 characters'); const nodeId = body.TaskTemplate.Placement.Constraints[0].slice('node.id=='.length); prefetch.set(body.Name, { nodeId }); if (fault === 'lost-prefetch-create') throw new Error('lost response'); return { ID: body.Name }; }
		if (method === 'DELETE') { prefetch.delete(endpoint.slice('/services/'.length)); return null; }
		if (endpoint.startsWith('/services/')) {
			if (method === 'POST') {
				const s = services.find(s => endpoint.startsWith(`/services/${s.ID}/`)); assert.ok(s); assert.ok(endpoint.endsWith(`version=${s.Version.Index}`));
				s.Spec = body; s.Version.Index++; s.UpdateStatus = { State: fault === 'paused' ? 'paused' : 'completed' };
				if (fault === 'lost-update') throw new Error('fixture-secret: response lost'); return null;
			}
			return structuredClone(services.find(s => endpoint.endsWith(s.Spec.Name)));
		}
		if (endpoint.startsWith('/tasks?')) {
			const filters = JSON.parse(decodeURIComponent(endpoint.split('filters=')[1]));
			if (prefetch.has(filters.service[0])) return [{ NodeID: prefetch.get(filters.service[0]).nodeId, Status: { State: fault === 'node-pull' ? 'rejected' : 'complete', ContainerStatus: { ExitCode: 0 } } }];
			const index = endpoint.includes('service-0') ? 0 : 1; const s = services[index];
			const active = [0, 1].map(slot => ({ ID: `task-${index}-${slot}`, NodeID: index === 0 && slot === 1 ? 'worker' : 'manager', NetworksAttachments: [{ Network: { ID: 'network' }, Addresses: [`10.0.${index}.${slot + 2}/24`] }], ServiceID: s.ID, DesiredState: 'running', Spec: { ContainerSpec: { Image: s.Spec.TaskTemplate.ContainerSpec.Image } }, Status: { State: fault === 'capacity' && s.UpdateStatus ? 'pending' : 'running', ContainerStatus: { ContainerID: `task-${index}-${slot}` } } }));
			if (fault === 'old-draining' && s.UpdateStatus) active.push({ DesiredState: 'shutdown', Status: { State: 'running' } });
			return active;
		}
		if (endpoint.startsWith('/images/')) {
			const ref = decodeURIComponent(endpoint.slice(8, -5)); const i = COMPONENTS.findIndex(k => ref.startsWith(imageRepository(k))); const target = ref.includes(':v2.23.0') || ref === image(i, true);
			return { RepoDigests: fault === 'digest-mismatch' ? [image(i)] : [image(i), image(i, target)], Config: { Labels: { 'org.opencontainers.image.version': target ? '2.23.0' : '2.22.0', 'io.octafuse.swarm.runtime': '1' } } };
		}
		if (endpoint.startsWith('/containers/')) {
			const name = endpoint.slice(12, -5); if (name.startsWith('task-')) return { State: { Health: { Status: fault === 'unhealthy' ? 'unhealthy' : 'healthy' } } };
			if (!jobs.has(name)) throw new Error('unknown job');
			return { State: { Status: fault === 'orphan' && name.includes('-migrate-') ? 'running' : 'exited', ExitCode: fault === 'migration' && name.includes('-migrate-') ? 1 : 0 } };
		}
		throw new Error(`Unexpected ${endpoint}`);
	};
	const exec = async args => {
		if (args[0] === 'manifest') { if (fault === 'registry-down') throw new Error('registry unavailable'); return JSON.stringify({ manifests: [{ platform: { os: 'linux', architecture: fault === 'architecture' ? 'arm64' : 'amd64' } }] }); }
		calls.push(args); if (args[0] === 'pull') { if (fault === 'pull') throw new Error('fixture-secret'); if (fault === 'missing-digest') return ''; const i = COMPONENTS.findIndex(kind => args[1].startsWith(imageRepository(kind))); return `Digest: ${image(i, true).split('@')[1]}`; }
		if (args[0] === 'create') { jobs.set(args[args.indexOf('--name') + 1], true); return 'created'; }
		if (args[0] === 'start') { if (args[1].includes('-migrate-')) { migrations++; if (fault === 'orphan') throw new Error('lost start'); } return ''; }
		if (args[0] === 'logs') { if (args[1].includes('install-plan')) planned = true; return JSON.stringify(args[1].includes('-release-') ? { ...release, ...(fault === 'unreviewed' ? { automaticUpdate: 'manual' } : {}) } : { driver, pendingFiles: fault === 'unapplied' && args[1].includes('verify-plan') ? ['unapplied.sql'] : [], planFingerprint: (fault === 'plan-drift' && args[1].includes('install') ? 'b' : 'a').repeat(64) }); }
		throw new Error(`Unexpected command ${args[0]}`);
	};
	const get = async (url, options = {}) => {
		if (url.endsWith('/internal/ready')) {
			const match = /10\.0\.(\d)\.(\d)/.exec(url); const i = Number(match[1]); const slot = Number(match[2]) - 2;
			return { ready: !(fault === 'pre-migration-unready' && planned) && (fault !== 'unhealthy' || !services[i].UpdateStatus) && !(fault === 'late-proxy' && i === 0 && slot === 1 && services[1].UpdateStatus), taskId: fault === 'identity' && services[i].UpdateStatus ? 'wrong' : `task-${i}-${slot}`, version: services[i].Spec.TaskTemplate.ContainerSpec.Image === image(i) ? '2.22.0' : '2.23.0', runtime: 'swarm-v1', databaseDriver: driver };
		}
		if (options.expectedStatus) { assert.equal(options.expectedStatus, 401); if (fault === 'admission') throw new Error('Admission still unavailable'); return { error: 'Unauthorized' }; }
		assert.ok(!url.includes('fixture-key')); if (url.endsWith('/maintenance')) return { success: true, data: { config: { enabled: fault === 'maintenance' } } };
		return url.endsWith('/') ? { version: '2.23.0' } : { data: { adminVersion: '2.23.0' } };
	};
	const run = mode => runUpdate({ home, project: 'test', network: 'test_overlay', id, mode, exec, api, get, sleep: async () => { tick += 1000; }, now: () => tick, limits: { rollout: 2000, job: 2000, observe: 0 } });
	const install = async () => {
		const ready = JSON.parse(await readFile(file('status.json'), 'utf8'));
		await mkdir(path.join(home, 'updates/active.lock'), { mode: 0o700 }); await atomicJson(path.join(home, 'updates/active.lock/owner.json'), { updateId: id, epoch });
		await atomicJson(file('status.json'), { ...ready, state: 'running', owner: 'admin', mode: 'install', step: 'install_prechecking' });
		await atomicJson(file('installation.json'), { installationConfirmed: true, backupConfirmed: true, rollingConfirmed: true, preparedFingerprint: ready.preparedFingerprint });
		return run('install');
	};
	return { run, install, calls, home, file, services, get migrations() { return migrations; }, set fault(value) { fault = value; } };
}

linuxTest('a baseline replica becoming unready during install preparation prevents SQL submission', async t => {
	const f = await fixture(t); await f.run('prepare'); f.fault = 'pre-migration-unready';
	const result = await f.install(); assert.equal(result.state, 'failed'); assert.equal(f.migrations, 0);
});
linuxTest('a node going down during the second rollout cannot be reported as success', async t => {
	const f = await fixture(t); await f.run('prepare'); f.fault = 'late-node';
	const result = await f.install(); assert.equal(result.state, 'failed'); assert.equal(result.manualReviewRequired, true);
});

for (const fault of ['registry-down', 'lost-prefetch-create']) linuxTest(`${fault}: preparation cannot authorize SQL or traffic changes`, async t => {
	const f = await fixture(t); f.fault = fault; const result = await f.run('prepare');
	assert.equal(result.state, 'failed'); assert.equal(f.migrations, 0);
	assert.equal(result.executionUncertain, fault === 'lost-prefetch-create');
	assert.ok(!f.calls.some(c => c[0] === 'POST' && c[1].includes('/update?')));
});

for (const fault of ['capacity', 'old-draining', 'unapplied']) linuxTest(`${fault}: timeout or incomplete work retains lock and stops before admin rollout`, async t => {
	const f = await fixture(t); await f.run('prepare'); f.fault = fault; const result = await f.install();
	assert.equal(result.state, 'failed'); assert.equal(result.executionUncertain, true); assert.equal(f.migrations, 1);
	assert.ok(f.calls.filter(c => c[0] === 'POST' && c[1].includes('/update?')).length <= 1);
});

for (const mutation of ['expired', 'tampered', 'files-changed']) linuxTest(`${mutation}: deferred preparation is revalidated before any migration`, async t => {
	const f = await fixture(t); await f.run('prepare');
	if (mutation === 'files-changed') await writeFile(path.join(f.home, 'images.current.yml'), 'changed');
	else {
		const prepared = JSON.parse(await readFile(f.file('prepared.json'), 'utf8'));
		if (mutation === 'expired') { prepared.expiresAt = new Date(0).toISOString(); const { fingerprint, ...data } = prepared; prepared.fingerprint = (await import('../../packages/admin/lib/updates/swarm-policy.mjs')).digest(JSON.stringify(data)); }
		else prepared.images[0] = image(0);
		await atomicJson(f.file('prepared.json'), prepared);
	}
	assert.equal((await f.install()).state, 'failed'); assert.equal(f.migrations, 0);
});

linuxTest('prepare never changes traffic/SQL; confirmed install updates both services once without maintenance or Compose', async t => {
	const f = await fixture(t); assert.equal((await f.run('prepare')).state, 'ready'); assert.equal(f.migrations, 0);
	assert.ok(!f.calls.some(c => c[0] === 'POST' && c[1].includes('/update?')));
	assert.equal((await f.install()).state, 'succeeded'); assert.equal(f.migrations, 1);
	const prepared = JSON.parse(await readFile(f.file('prepared.json'), 'utf8'));
	assert.deepEqual(prepared.images, COMPONENTS.map((_, i) => image(i, true)), 'pull digest takes precedence over unrelated cached RepoDigests');
	assert.equal(f.calls.filter(c => c[0] === 'POST' && c[1].includes('/update?')).length, 2);
	assert.ok(!f.calls.some(c => c.includes('compose') || c.includes('stop')));
	assert.ok(f.calls.filter(c => c[0] === 'create' && c.includes('--driver')).every(c => c.includes('--rolling')), 'Only rolling migrations use bounded live-DB lock waits');
	await assert.rejects(() => readFile(path.join(f.home, 'updates/active.lock/owner.json')));
});
linuxTest('MySQL uses its own migration driver and remote task verification for a full update', async t => {
	const f = await fixture(t, 'mysql'); assert.equal((await f.run('prepare')).state, 'ready');
	assert.equal((await f.install()).state, 'succeeded'); assert.equal(f.migrations, 1);
	assert.ok(f.calls.filter(c => c[0] === 'create' && c.includes('--driver')).every(c => c[c.indexOf('--driver') + 1] === 'mysql'));
});
for (const fault of ['node-pull', 'architecture', 'missing-digest', 'digest-mismatch']) linuxTest(`${fault}: never starts migrations when cluster image preparation fails`, async t => {
	const f = await fixture(t); f.fault = fault; const result = await f.run('prepare');
	assert.equal(result.state, 'failed'); assert.equal(f.migrations, 0);
	assert.ok(!f.calls.some(c => c[0] === 'POST' && c[1].includes('/update?')));
});
for (const fault of ['migration', 'orphan', 'paused', 'lost-update', 'unhealthy', 'admission', 'identity', 'late-proxy']) linuxTest(`${fault}: retain lock/evidence after potentially mutating work, never replay`, async t => {
	const f = await fixture(t); await f.run('prepare'); f.fault = fault;
	const result = await f.install(); assert.equal(result.state, 'failed'); assert.equal(result.manualReviewRequired, true);
	assert.equal(JSON.parse(await readFile(path.join(f.home, 'updates/active.lock/owner.json'), 'utf8')).updateId, id);
	assert.ok(!JSON.stringify(result).includes('fixture-secret')); assert.equal(f.migrations, 1);
	await assert.rejects(() => f.run('install'));
});
for (const fault of ['maintenance', 'unreviewed', 'plan-drift', 'shared-db']) linuxTest(`${fault}: fail before migrations or changing service specs`, async t => {
	const f = await fixture(t); await f.run('prepare'); f.fault = fault;
	assert.equal((await f.install()).state, 'failed'); assert.equal(f.migrations, 0);
	assert.ok(!f.calls.some(c => c[0] === 'POST' && c[1].includes('/update?')));
});
linuxTest('external service change invalidates a prepared update', async t => {
	const f = await fixture(t); await f.run('prepare'); f.services[0].Version.Index++;
	assert.equal((await f.install()).state, 'failed'); assert.equal(f.migrations, 0);
});
linuxTest('one independent deployment failing does not block another deployment updating successfully', async t => {
	const a = await fixture(t); const b = await fixture(t, 'mysql');
	const prepared = await Promise.all([a.run('prepare'), b.run('prepare')]);
	assert.ok(prepared.every(task => task.state === 'ready'));
	a.fault = 'migration';
	const [failed, completed] = await Promise.all([a.install(), b.install()]);
	assert.equal(failed.state, 'failed'); assert.equal(completed.state, 'succeeded');
	assert.equal(JSON.parse(await readFile(path.join(a.home, 'updates/active.lock/owner.json'), 'utf8')).updateId, id);
	await assert.rejects(() => readFile(path.join(b.home, 'updates/active.lock/owner.json')));
});
linuxTest('missing or malformed local ownership is never treated as permission to execute', async t => {
	const f = await fixture(t);
	await atomicJson(path.join(f.home, 'updates/active.lock/owner.json'), { updateId: id });
	await assert.rejects(() => f.run('prepare'), /epoch/); assert.equal(f.calls.length, 0);
});
