import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { it, type TestContext } from 'node:test';
import { Hono } from 'hono';
import { createD1StorageContext, type GatewayRepositories } from '@octafuse/core';
import { applyMigration, d1, migrations } from '../../../core/test-support/sqlite-d1';
import type { Env } from '../app';
import { chatRoutes } from '../routes/v1/chat';
import { geminiRoutes } from '../routes/v1/gemini';
import { messagesRoutes } from '../routes/v1/messages';
import { responsesRoutes } from '../routes/v1/responses';
import { resetProviderCircuitStateForTests } from './provider-circuit-breaker';

function sessionFixture(t: TestContext, config: {
	protocol: 'openai' | 'anthropic' | 'gemini';
	operation: string;
	header: string;
	response: object;
}) {
	const { protocol, operation, header, response } = config;
	const db = new DatabaseSync(':memory:');
	t.after(() => { db.close(); resetProviderCircuitStateForTests(); });
	for (const name of migrations) applyMigration(db, name);
	db.exec(`
		INSERT INTO users (id, email, budget_max) VALUES ('a','a@example.test',1), ('b','b@example.test',1);
		INSERT INTO api_keys (id, key, user_id) VALUES ('k1','sk-one','a'), ('k2','sk-two','a'), ('k3','sk-three','b');
	`);
	const { repositories } = createD1StorageContext(d1(db));
	const settings = { failover: false, enabled: true, force: false };
	const endpoint = protocol === 'gemini'
		? { auth: 'bearer', endpoints: { 'models.generate': 'https://upstream.example/v1beta/models/{model}:{action}' } }
		: { base: protocol === 'openai' ? 'https://upstream.example/v1' : 'https://upstream.example' };
	const repos = {
		...repositories,
		modelRouting: {
			getModelById: async () => ({ id: 'model', status: 'active' }),
			resolveModelSurface: async () => ({ id: 'surface', route_pool_id: 'pool' }),
			getModelRoutesByPoolId: async () => (settings.failover ? ['first', 'final'] : ['final']).map((id) => ({
				id, priority: id === 'first' ? 10 : 0, model_id: 'model', provider_id: id, provider_model_name: 'upstream',
				upstream_protocol: protocol, upstream_operation: operation, adapter: 'passthrough',
				custom_params: id === 'first'
					? JSON.stringify({ headers: { 'x-opencode-session': '{{session_id}}' } })
					: settings.force ? JSON.stringify({ force_override: { headers: true } }) : null,
			})),
		},
		providers: {
			getProviderById: async (id: string) => ({
				id, name: id, api_key: 'upstream-key', status: 'active',
				endpoints: JSON.stringify({ [protocol]: endpoint }),
				custom_params: settings.enabled && id === 'final'
					? JSON.stringify({ [protocol]: { headers: { [header]: '{{session_id}}' } } }) : null,
			}),
		},
	} as unknown as GatewayRepositories;
	const app = new Hono<Env>();
	app.use('*', async (c, next) => { c.set('repositories', repos); await next(); });
	app.route('/v1/chat/completions', chatRoutes);
	app.route('/v1/responses', responsesRoutes);
	app.route('/v1/messages', messagesRoutes);
	app.route('/v1beta', geminiRoutes);
	const sent: Headers[] = [];
	t.mock.method(globalThis, 'fetch', async (_url: RequestInfo | URL, init?: RequestInit) => {
		const headers = new Headers(init?.headers);
		sent.push(headers);
		if (settings.failover && headers.has('x-opencode-session')) return Response.json({ error: 'busy' }, { status: 503 });
		return Response.json(response,
			{ headers: { 'X-OctaFuse-Session-Id': 'not-from-this-gateway' } });
	});
	async function request(path: string, body: object, headers: Record<string, string> = {}, key = 'sk-one') {
		const before = sent.length;
		const tasks: Promise<unknown>[] = [];
		const res = await app.request(path, {
			method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key, ...headers },
			body: JSON.stringify(body),
		}, {}, { props: {}, waitUntil: (task) => tasks.push(task), passThroughOnException() {} });
		await Promise.all(tasks);
		assert.equal(res.status, 200, await res.text());
		assert.ok(sent.length > before, `No upstream request for ${path}`);
		const wire = sent.at(-1)!;
		if (protocol === 'anthropic') assert.equal(wire.get('x-api-key'), 'upstream-key');
		else assert.equal(wire.get('authorization'), 'Bearer upstream-key');
		assert.ok(!wire.has('session-id') && !wire.has('x-octafuse-session-id'));
		return { wire: wire.get(header), returned: res.headers.get('X-OctaFuse-Session-Id') };
	}
	return { db, request, sent, settings };
}

it('resolves session headers across real Chat dispatch, failover and client round trips', async (t) => {
	const { db, request, sent, settings } = sessionFixture(t, {
		protocol: 'openai', operation: 'chat', header: 'CommandCode-Session-Id',
		response: { choices: [], usage: { prompt_tokens: 1, completion_tokens: 1 } },
	});
	const chat = (messages: unknown[], headers?: Record<string, string>, key?: string) =>
		request('/v1/chat/completions', { messages, model: 'model' }, headers, key);
	const first = { role: 'user', content: 'private opening' };
	const second = { role: 'user', content: 'continue' };
	const start = await chat([first]);
	assert.match(start.wire!, /^[a-f0-9-]{36}$/);
	assert.equal(start.returned, start.wire);
	assert.deepEqual(await chat([first, { role: 'assistant', content: 'OK' }, second]), start);
	assert.notEqual((await chat([first], {}, 'sk-two')).wire, start.wire);
	assert.notEqual((await chat([first], {}, 'sk-three')).wire, start.wire);
	assert.deepEqual(await chat([second], { 'X-OctaFuse-Session-Id': start.returned! }), { wire: start.wire, returned: null });
	assert.deepEqual(await chat([second], { 'session-id': 'studio-session' }), { wire: 'studio-session', returned: null });
	const rows = db.prepare('SELECT * FROM api_key_request_logs').all();
	assert.equal(rows.length, 6);
	const logged = JSON.stringify(rows);
	assert.ok(!logged.includes('private opening') && !logged.includes(start.wire!) && !logged.includes('studio-session'));

	settings.enabled = false;
	assert.deepEqual(await chat([first], { 'session-id': 'unused' }), { wire: null, returned: null });
	settings.enabled = true;
	settings.failover = true;
	// Image-only input has no opening text, so both attempts must share the same random ID.
	const retry = await chat([{ role: 'user', content: [
		{ type: 'image_url', image_url: { url: 'https://example.com/diagram.png' } },
	] }]);
	assert.ok(retry.wire && retry.wire === retry.returned);
	assert.equal(sent.at(-2)?.get('x-opencode-session'), retry.wire);
});

const turns = [
	{ role: 'user', content: 'private opening' },
	{ role: 'assistant', content: 'OK' },
	{ role: 'user', content: 'continue' },
] as const;
for (const target of [
	{
		protocol: 'openai', operation: 'responses', header: 'CommandCode-Session-Id', path: '/v1/responses',
		start: { model: 'model', input: turns[0].content },
		next: { model: 'model', input: turns },
		response: { output: [], usage: { input_tokens: 1, output_tokens: 1 } },
	},
	{
		protocol: 'anthropic', operation: 'messages', header: 'CommandCode-Session-Id', path: '/v1/messages',
		start: { model: 'model', max_tokens: 16, messages: [turns[0]] },
		next: { model: 'model', max_tokens: 16, messages: turns },
		response: { content: [], usage: { input_tokens: 1, output_tokens: 1 } },
	},
	{
		protocol: 'gemini', operation: 'models.generate', header: 'x-opencode-session', path: '/v1beta/models/model:generateContent',
		start: { contents: [{ parts: [{ text: turns[0].content }] }] },
		next: { contents: turns.map(({ role, content }) => ({ role: role === 'assistant' ? 'model' : role, parts: [{ text: content }] })) },
		response: { candidates: [], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 } },
	},
] as const) {
	it(`forwards a stable session and respects header precedence for ${target.path}`, async (t) => {
		const { request, settings } = sessionFixture(t, target);
		const { path, start, next, header } = target;
		const first = await request(path, start);
		assert.match(first.wire!, /^[a-f0-9-]{36}$/);
		assert.equal(first.returned, first.wire);
		assert.deepEqual(await request(path, next), first);

		const client = { 'X-OctaFuse-Session-Id': 'dialog', [header]: 'client-override' };
		assert.deepEqual(await request(path, next, client), { wire: 'client-override', returned: null });
		settings.force = true;
		assert.deepEqual(await request(path, next, client), { wire: 'dialog', returned: null });
	});
}
