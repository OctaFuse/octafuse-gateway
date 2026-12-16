import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { GatewayRepositories } from '@octafuse/core';
import { adminAppVersion } from '../app-version';
import { prepareUpdate, installUpdate, getUpdateStatus, maintenanceUpdateGuard } from '../services/admin/update-service';
import { atomicJson, activeLock, readStatus, deploymentFingerprint, releaseLock } from './update-files-node';
import { UpdateError, UPDATE_MAINTENANCE_INPUT, type UpdateRecord, type PrepareRequest } from './types';

// Run in an isolated Linux container with NO real Docker socket mounted.
const linux = { skip: process.platform !== 'linux' || process.env.OCTAFUSE_UPDATE_SOCKET_TEST !== '1' };
const id = '12345678-1234-4123-8123-123456789abc';
const principal = { type: 'console' as const, id: 'console:test' as const, username: 'test' };
const input: PrepareRequest = { updateId: id, targetVersion: 'v999.0.0' };
async function fixture(t: TestContext, fault = '', maintained = false) {
	const home = await mkdtemp(path.join(os.tmpdir(), 'octafuse-start-'));
	const envBefore = { ...process.env };
	Object.assign(process.env, { OCTAFUSE_UPDATE_ENABLED: 'true', OCTAFUSE_UPDATE_HOME: home, OCTAFUSE_UPDATE_PROJECT: 'test', OCTAFUSE_UPDATE_NETWORK: 'test_default',
		OCTAFUSE_UPDATE_HELPER_IMAGE: 'ghcr.io/octafuse/octafuse-gateway-update:2.0.0', DATABASE_URL: 'postgres://fixture-only/db' });
	for (const folder of ['', 'secrets', 'updates']) await mkdir(path.join(home, folder), { recursive: true, mode: 0o700 });
	for (const name of ['gateway.compose.yml', 'gateway.update.yml', '.env.gateway', 'images.current.yml', 'secrets/update-admin-key']) await writeFile(path.join(home, name), name.includes('key') ? 'fixture-key' : '', { mode: 0o600 });
	await atomicJson(path.join(home, 'images.current.yml'), { services: Object.fromEntries(['gateway-proxy', 'gateway-admin', 'migrate'].map((s) => [s, { image: `ghcr.io/octafuse/octafuse-gateway-${s.replace('gateway-', '')}:v${adminAppVersion}` }])) });
	let maintenance = JSON.stringify({ enabled: maintained }); let writes = 0; let creates = 0; let starts = 0; const helperStates: Record<string,string> = {prepare:'created',install:'created'}; let removed = false;
	const config = { home, project: 'test', network: 'test_default', helperImage: process.env.OCTAFUSE_UPDATE_HELPER_IMAGE! };
	const statusPath = path.join(home, 'updates', id, 'status.json');
	const repos = { systemConfig: {
		getConfig: async () => maintenance,
		upsertSystemConfigValue: async (_key: string, value: string) => { if (fault === 'maintenance') throw new Error(); writes++; maintenance = value; },
	}, adminAccess: { getActiveApiKeyBySecret: async (key: string) => key === 'fixture-key' ? { id: 'dedicated', permissionsJson: '["config.read","config.write"]' } : null } } as unknown as GatewayRepositories;
	t.mock.method(globalThis, 'fetch', async () => Response.json([{ tag_name: input.targetVersion, draft: false, prerelease: false }]));
	const server = createServer(async (req, res) => {
		const endpoint = new URL(req.url!, 'http://daemon');
		const route = endpoint.pathname.replace(/^\/v\d+\.\d+/, '');
		res.setHeader('Content-Type', 'application/json');
		const json = (value: unknown) => res.end(JSON.stringify(value));
		if (route === '/version') { json({ Os: 'linux', ApiVersion: '1.48' }); return; }
		if (route.startsWith('/images/')) {
			json({ Id: 'sha256:fixture-image', Config: { Labels: { 'io.octafuse.update.protocol': '2', 'org.opencontainers.image.version': adminAppVersion } } }); return;
		}
		if (route.startsWith('/networks/')) { json({}); return; }
		if (route === '/containers/json') {
			const filter = endpoint.searchParams.get('filters') || '';
			json((['gateway-proxy', 'gateway-admin']).filter((s) => !filter || filter.includes(s)).map((service) => ({ Id: service, Image: `ghcr.io/octafuse/octafuse-gateway-${service}` }))); return;
		}
		if (route === '/containers/create') {
			creates++; let data = ''; for await (const chunk of req) data += chunk;
			const body = JSON.parse(data);
			assert.ok(!data.includes('fixture-key')); assert.ok(!body.HostConfig.Privileged); assert.equal(body.HostConfig.AutoRemove, false);
			assert.equal(body.HostConfig.NetworkMode, 'test_default'); assert.ok(['prepare','install'].includes(body.Cmd[0])); assert.equal(body.Cmd[1],id);
			if (fault === 'create') { res.statusCode = 500; json({}); } else json({ Id: 'helper-id' }); return;
		}
		if (route.endsWith('/start')) {
			starts++;
			const mode = route.includes('update-install-') ? 'install' : 'prepare';
			const preparing = await getUpdateStatus(repos, {}, principal, id);
			assert.equal(preparing.update?.step, mode === 'prepare' ? 'preparing' : 'install_prechecking');
			assert.equal(preparing.update?.executionUncertain, false, 'created helper is normal during preparation');
			if (fault === 'start') { res.statusCode = 500; json({}); return; }
			helperStates[mode] = 'running';
			if (fault !== 'uncertain') {
				const status = JSON.parse(await readFile(statusPath, 'utf8'));
				await atomicJson(statusPath, { ...status, owner: 'helper', step: mode === 'prepare' ? 'pulling' : 'enabling_maintenance', executionUncertain: false });
			}
			if (fault === 'lost-start' || fault === 'uncertain') req.socket.destroy(); else { res.statusCode = 204; res.end(); } return;
		}
		if (req.method === 'DELETE') { removed = true; res.statusCode = 204; res.end(); return; }
		if (route.includes('/containers/test-update-')) {
			const helperState = helperStates[route.includes('update-install-') ? 'install' : 'prepare'];
			if (fault === 'uncertain' && helperState !== 'created') { res.statusCode = 500; json({}); return; }
			json({ Id: 'helper-id', State: { Running: helperState === 'running', Status: helperState } }); return;
		}
		const service = route.includes('gateway-proxy') ? 'gateway-proxy' : 'gateway-admin';
		json({ Id: service, Image: 'sha256:fixture-image', State: { Running: true },
			Config: { Env: [`DATABASE_URL=${process.env.DATABASE_URL}`], Labels: {} },
			Mounts: [{ Source: home, Destination: home, RW: true }, { Source: '/var/run/docker.sock', Destination: '/var/run/docker.sock', RW: true }], NetworkSettings: { Networks: { test_default: {} } } });
	});
	await new Promise<void>((resolve) => server.listen('/var/run/docker.sock', resolve));
	t.after(async () => {
		await new Promise<void>((resolve) => server.close(() => resolve())); await rm('/var/run/docker.sock', { force: true });
		await rm(home, { recursive: true, force: true });
		for (const key of Object.keys(process.env)) if (!(key in envBefore)) delete process.env[key];
		Object.assign(process.env, envBefore);
	});
	const ready = async () => {
    helperStates.prepare = 'exited';
    const prepared = {protocol:2,updateId:id,previousVersion:adminAppVersion,targetVersion:input.targetVersion,images:['proxy','admin','migrate'].map((s)=>'ghcr.io/octafuse/octafuse-gateway-'+s+'@sha256:'+'a'.repeat(64)),configFingerprint:await deploymentFingerprint(config),databaseIdentity:'a'.repeat(64),plan:{driver:'postgres',pendingFiles:[],planFingerprint:'a'.repeat(64)},preparedAt:new Date().toISOString(),expiresAt:new Date(Date.now()+86400000).toISOString()};
    const fingerprint=createHash('sha256').update(JSON.stringify(prepared)).digest('hex');
    await atomicJson(path.join(home,'updates',id,'prepared.json'),{...prepared,fingerprint});
    await atomicJson(statusPath,{...await readStatus(config,id),state:'ready',step:'awaiting_confirmation',preparedFingerprint:fingerprint,expiresAt:prepared.expiresAt});
    await releaseLock(config,id);
    return {installationConfirmed:true,backupConfirmed:true,downtimeConfirmed:true,maintenanceTakeoverConfirmed:false,preparedFingerprint:fingerprint};
  };
  return { ready, config, repos, statusPath, read: () => readStatus(config, id), counts: () => ({ writes, creates, starts, removed }), maintenance: () => JSON.parse(maintenance) };
}
test('preparation does not write maintenance; ready releases lock; install requires explicit confirmation', linux, async (t) => {
	const f = await fixture(t);
	await prepareUpdate(f.repos, {}, principal, input);
	assert.equal((await f.read()).step, 'pulling'); assert.equal(f.maintenance().enabled, false);
	await prepareUpdate(f.repos, {}, principal, input); assert.equal(f.counts().starts, 1); assert.equal(f.counts().writes, 0);
	await assert.rejects(() => prepareUpdate(f.repos, {}, principal, { ...input, targetVersion: 'v999.1.0' }), UpdateError);
	const before = await readFile(f.statusPath, 'utf8');
	await getUpdateStatus(f.repos, {}, principal, id); assert.equal(await readFile(f.statusPath, 'utf8'), before);
	const confirmation = await f.ready();
	assert.equal(await activeLock(f.config), null);
	await assert.rejects(() => installUpdate(f.repos, {}, principal, id, { ...confirmation, installationConfirmed: false }), UpdateError);
	await assert.rejects(() => installUpdate(f.repos, {}, principal, id, { ...confirmation, preparedFingerprint: 'b'.repeat(64) }), UpdateError);
	assert.equal(f.counts().starts, 1);
	await installUpdate(f.repos, {}, principal, id, confirmation);
	assert.equal((await f.read()).step, 'enabling_maintenance'); assert.equal(f.counts().starts, 2);
	await installUpdate(f.repos, {}, principal, id, confirmation); assert.equal(f.counts().starts, 2);
	const updateKey = { type: 'api_key' as const, id: 'admin_key:dedicated' as const, keyId: 'dedicated', permissions: ['config.read' as const, 'config.write' as const] };
	await maintenanceUpdateGuard(f.repos, {}, updateKey, id, UPDATE_MAINTENANCE_INPUT);
	await assert.rejects(() => maintenanceUpdateGuard(f.repos, {}, updateKey, id, { ...UPDATE_MAINTENANCE_INPUT, message: 'arbitrary' }), UpdateError);
	await assert.rejects(() => maintenanceUpdateGuard(f.repos, {}, updateKey, id, { enabled: false }), UpdateError);
	await atomicJson(f.statusPath, { ...await f.read(), step: 'disabling_maintenance' });
	await maintenanceUpdateGuard(f.repos, {}, updateKey, id, { enabled: false });
	for (const who of [principal, { ...updateKey, keyId: 'other' }]) await assert.rejects(() => maintenanceUpdateGuard(f.repos, {}, who, id, { enabled: false }), UpdateError);
});
for (const fault of ['create', 'start', 'lost-start', 'uncertain']) {
	test(`prepare startup failure handling: ${fault}`, linux, async (t) => {
		const f = await fixture(t, fault);
		if (fault === 'lost-start') { await prepareUpdate(f.repos, {}, principal, input); assert.equal((await f.read()).owner, 'helper'); }
		else await assert.rejects(() => prepareUpdate(f.repos, {}, principal, input), UpdateError);
		assert.equal(Boolean(await activeLock(f.config)), fault === 'lost-start' || fault === 'uncertain');
		assert.equal(f.maintenance().enabled, false); assert.equal(f.counts().writes, 0);
		if (fault === 'start') assert.equal(f.counts().removed, true);
	});
}
test('manual maintenance requires takeover only at install and concurrent installs start once', linux, async (t) => {
	const f = await fixture(t, '', true);
	await prepareUpdate(f.repos, {}, principal, input);
	const confirmation = await f.ready();
	await assert.rejects(() => installUpdate(f.repos, {}, principal, id, confirmation), (e: unknown) => e instanceof UpdateError && e.code === 'UPDATE_MAINTENANCE_TAKEOVER_REQUIRED');
	assert.equal(f.counts().writes, 0); assert.equal(await activeLock(f.config), null);
	const results = await Promise.allSettled([installUpdate(f.repos, {}, principal, id, { ...confirmation, maintenanceTakeoverConfirmed: true }), installUpdate(f.repos, {}, principal, id, { ...confirmation, maintenanceTakeoverConfirmed: true })]);
	assert.ok(results.some((r) => r.status === 'fulfilled')); assert.equal(f.counts().starts, 2);
});
test('expired and changed preparations cannot install or alter maintenance', linux, async (t) => {
	const f = await fixture(t);
	await prepareUpdate(f.repos, {}, principal, input); const confirmation = await f.ready();
	await writeFile(path.join(f.config.home, '.env.gateway'), 'changed');
	await assert.rejects(() => installUpdate(f.repos, {}, principal, id, confirmation), (e: unknown) => e instanceof UpdateError && e.code === 'UPDATE_PREPARATION_REQUIRED');
	assert.equal(f.counts().starts, 1); assert.equal(f.maintenance().enabled, false); assert.equal(await activeLock(f.config), null);
});
