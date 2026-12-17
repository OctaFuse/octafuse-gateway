import assert from 'node:assert/strict';
import test from 'node:test';
import { UpdateDockerClient } from './docker-client-node';

const config = { home: '/opt/gateway', project: 'test', network: 'test_overlay', helperImage: 'ghcr.io/octafuse/octafuse-gateway-update:3.0.0' };
const id = '12345678-1234-4123-8123-123456789abc';
test('helper creation is fixed-purpose, independent from application tasks, and never embeds credentials', async () => {
	const calls: Array<{ method: string; route: string; body: any }> = [];
	const client = new UpdateDockerClient(config, async (method: string, route: string, body: unknown) => {
		calls.push({ method, route, body });
		if (route === '/version') return { Os: 'linux', ApiVersion: '1.48' };
		return { Id: 'helper', State: { Status: 'created' } };
	});
	await client.connect(); await client.create(id, 'sha256:pinned-tool', 'install');
	const created = calls[1]; assert.equal(created.route, `/v1.48/containers/create?name=test-update-install-${id}`);
	assert.deepEqual(created.body.Cmd, ['install', id]); assert.equal(created.body.HostConfig.AutoRemove, false);
	assert.equal(created.body.HostConfig.NetworkMode, config.network);
	assert.equal(created.body.HostConfig.Privileged, undefined);
	assert.ok(!created.body.Env.some((line: string) => /DATABASE_URL|PASSWORD|TOKEN/.test(line)));
	await client.removeUnstarted(id, 'install'); assert.equal(calls.at(-1)?.method, 'DELETE');
});
test('helper cleanup never removes a potentially started job and protocol 2 tools fail before daemon mutations', async () => {
	const calls: string[] = [];
	const client = new UpdateDockerClient(config, async (method: string, route: string) => {
		calls.push(method);
		if (route === '/version') return { Os: 'linux', ApiVersion: '1.48' };
		if (route.includes('/containers/')) return { State: { Status: 'exited' } };
		return { Config: { Labels: { 'io.octafuse.update.protocol': '2' } } };
	});
	await client.connect(); await assert.rejects(() => client.removeUnstarted(id));
	await assert.rejects(() => client.preflight(), /protocol 3/);
	assert.ok(calls.every(method => method === 'GET'));
});
