import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it, type TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { dispatchOpenAiRoute } from './egress/openai-driver';
import { dispatchOpenAiResponsesRoute } from './egress/openai-responses-driver';
import { dispatchAnthropicRoute } from './egress/anthropic-driver';
import { dispatchGeminiRoute } from './egress/gemini-driver';
import { applyMigration, d1, migrations } from '../../../core/test-support/sqlite-d1';
import { failoverDispatch } from './failover-dispatch';
import { markProviderFailure, resetProviderCircuitStateForTests } from './provider-circuit-breaker';
import { resetAlertWebhookDedupForTests } from './alert-webhook';
import { resetAlertWebhookPolicyCacheForTests } from '@octafuse/core/lib/alert-webhook-policy';
import { Hono } from 'hono';
import { createD1StorageContext, type GatewayRepositories } from '@octafuse/core';
import { defaultHasUsage, modelDisplayName, parseJsonModelBody, runProxyPipeline, type AuthedEnv } from './proxy-pipeline';
import { EMPTY_USAGE, type UsageFromStream } from './proxy';
import { GATEWAY_REQUEST_ID_HEADER, GatewayErrorCode, NO_AVAILABLE_ROUTE_MESSAGE } from './gateway-error-codes';
import { describeChatOutcome } from './accounting';
import { buildRouteRequestBody } from './route-default-params';

describe('proxy pipeline helpers', () => {
	it('treats any token counter as usage for chat-family endpoints', () => {
		assert.equal(defaultHasUsage(EMPTY_USAGE), false);
		assert.equal(defaultHasUsage({ ...EMPTY_USAGE, input_tokens: 3 }), true);
		assert.equal(defaultHasUsage({ ...EMPTY_USAGE, output_tokens: 1 }), true);
		assert.equal(defaultHasUsage({ ...EMPTY_USAGE, total_tokens: 8 }), true);
	});

	it('does not treat reasoning-only usage as complete for the default helper', () => {
		const usage: UsageFromStream = { ...EMPTY_USAGE, reasoning_tokens: 12 };
		assert.equal(defaultHasUsage(usage), false);
	});

	it('prefers a non-empty display name', () => {
		assert.equal(modelDisplayName({ display_name: '  GPT  ' }, 'gpt-x'), 'GPT');
		assert.equal(modelDisplayName({ display_name: '' }, 'gpt-x'), 'gpt-x');
		assert.equal(modelDisplayName({ display_name: null }, 'gpt-x'), 'gpt-x');
	});

	it('keeps empty-route errors distinct from model not found', () => {
		assert.equal(NO_AVAILABLE_ROUTE_MESSAGE, 'No available route');
		assert.equal(GatewayErrorCode.noRoute, 'gateway.no_route');
		assert.notEqual(GatewayErrorCode.noRoute, GatewayErrorCode.modelNotFound);
		assert.notEqual(NO_AVAILABLE_ROUTE_MESSAGE, 'Model not found');
	});
});

type StreamCase = {
	driver: 'chat' | 'responses' | 'anthropic' | 'gemini';
	signal?: AbortSignal;
	drive: (send: (chunk: string) => Promise<void>, db: DatabaseSync) => Promise<void>;
};

async function runChat(t: TestContext, result: {
	response: Response;
	usage: UsageFromStream;
} | StreamCase | 'all-cooling') {
	const stream = result !== 'all-cooling' && 'driver' in result ? result : null;
	if (stream) t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
	let upstream!: ReadableStreamDefaultController<Uint8Array>;
	const db = new DatabaseSync(':memory:');
	t.after(() => {
		db.close();
		resetProviderCircuitStateForTests();
		resetAlertWebhookDedupForTests();
		resetAlertWebhookPolicyCacheForTests();
	});
	db.exec('PRAGMA foreign_keys = ON');
	for (const migration of migrations) applyMigration(db, migration);
	db.exec(`
		INSERT INTO users (id, email, budget_max) VALUES ('test-user', 'user@example.test', 1);
		INSERT INTO api_keys (id, key, user_id) VALUES ('test-key-id', 'sk-test', 'test-user');
		INSERT OR REPLACE INTO system_config (key, value) VALUES ('ALERT_WEBHOOK_WECOM_URL', 'https://alerts.example/test');
	`);
	const webhook = t.mock.method(globalThis, 'fetch', async () => Response.json({ errcode: 0 }));
	const { repositories } = createD1StorageContext(d1(db));
	const repos = {
		...repositories,
		modelRouting: {
			getModelById: async () => ({
				id: 'model', status: 'active',
				pricing_profile: JSON.stringify({ tiers: [{ upto: null, input_price: 1, output_price: 2 }] }),
			}),
			resolveModelSurface: async () => ({ id: 'surface', route_pool_id: 'pool' }),
			getModelRoutesByPoolId: async () => ['first', 'final'].map((id) => ({
				id, priority: id === 'first' ? 10 : 0, model_id: 'model', provider_id: id, provider_model_name: `upstream-${id}`,
				upstream_protocol: 'openai', upstream_operation: 'chat', adapter: 'passthrough',
				custom_params: JSON.stringify({ body: { temperature: id === 'final' ? 0.4 : 0.9 } }),
			})),
		},
		providers: {
			getProviderById: async (id: string) => ({
				id, name: id, api_key: 'test-key', status: 'active', endpoints: '{}',
				custom_params: JSON.stringify({ openai: { body: { max_tokens: id === 'final' ? 256 : 1024 } } }),
			}),
		},
	} as unknown as GatewayRepositories;
	const called: string[] = [];
	const app = new Hono<AuthedEnv>();
	app.post('/', (c) => {
		c.set('repositories', repos);
		c.set('apiKey', {
			keyId: 'test-key-id', userId: 'test-user', userEmail: null, budgetMax: 1, budgetSpent: 0,
			walletGranted: 0, walletSpent: 0, budgetPeriod: 'monthly', budgetResetAt: null, metadata: null,
			chargedCostFactors: null, rateLimit: null, userRateLimit: null, ingressHost: null,
		});
		return runProxyPipeline(c, {
			requestProtocol: 'openai', requestOperation: 'chat', strategyCapability: 'chat', logTag: 'test',
			parseRequest: parseJsonModelBody,
			dispatch: async ({ routes, options, requestSignal }) => {
				if (result === 'all-cooling') {
					for (const route of routes) {
						markProviderFailure(route.providerId, GatewayErrorCode.upstreamRateLimited, 60_000);
					}
				}
				return failoverDispatch(repos, routes, 'openai', async (route, _signal, timing, attempt) => {
					called.push(route.providerId);
					if (result === 'all-cooling') throw new Error('Unexpected upstream call');
					const final = route.providerId === 'final';
					if (final && 'driver' in result) {
						webhook.mock.mockImplementationOnce(async () => new Response(new ReadableStream<Uint8Array>({
							start(controller) { upstream = controller; },
						}), { headers: { 'Content-Type': 'text/event-stream' } }));
						const target = { ...route, providerEndpoints: {
							openai: { base: 'https://example.test/v1' }, anthropic: { base: 'https://example.test' },
							gemini: { base: 'https://example.test/v1beta/models' },
						} };
						const body = { stream: true };
						switch (result.driver) {
							case 'chat': return dispatchOpenAiRoute(target, body, result.signal);
							case 'responses': return dispatchOpenAiResponsesRoute(target, body);
							case 'anthropic': return dispatchAnthropicRoute(target, body);
							case 'gemini': return dispatchGeminiRoute(target, body, 'streamGenerateContent', '');
						}
					}
					const response = final && 'response' in result ? result.response : Response.json({ error: 'busy' }, { status: 503 });
					timing?.markAttemptHeaders(attempt, response.status);
					return {
						response,
						usagePromise: Promise.resolve(final && 'usage' in result ? result.usage : EMPTY_USAGE),
						upstreamRequestId: null,
					};
				}, requestSignal, options);
			},
			accounting: {
				requestBodyForLog: (body) => JSON.stringify(body),
				upstreamWireBodyForLog: (route, body) => JSON.stringify({
					...buildRouteRequestBody(route, body), model: route.providerModelName,
				}),
				requestBodyForSources: (body) => body,
				describeOutcome: describeChatOutcome,
			},
		});
	});
	const tasks: Promise<unknown>[] = [];
	const response = await app.request('/', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ model: 'model' }),
	}, stream ? { USAGE_SAFETY_TIMEOUT_MS: '100' } : {}, {
		props: {},
		waitUntil: (task: Promise<unknown>) => { tasks.push(task); },
		passThroughOnException: () => {},
	});
	if (stream) {
		const drained = response.text();
		await stream.drive(async (chunk) => {
			upstream.enqueue(new TextEncoder().encode(chunk));
			await setImmediate();
		}, db);
		upstream.close();
		await drained;
	}
	await Promise.all(tasks);
	assert.deepEqual(called, result === 'all-cooling' ? [] : ['first', 'final']);
	const rows = db.prepare('SELECT * FROM api_key_request_logs').all();
	assert.equal(rows.length, 1);
	const row = rows[0]!;
	assert.equal(row.id, response.headers.get(GATEWAY_REQUEST_ID_HEADER));
	const audits = db.prepare("SELECT * FROM user_audit_logs WHERE event_type = 'usage_charge'").all();
	return { response, row, audits, webhook };
}

const terminalUsage = {
	chat: { usage: { prompt_tokens: 1000, completion_tokens: 500 } },
	responses: { type: 'response.completed', response: { usage: { input_tokens: 1000, output_tokens: 500 } } },
	anthropic: { type: 'message_delta', usage: { input_tokens: 1000, output_tokens: 500 } },
	gemini: { usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 500, totalTokenCount: 1500 } },
};

for (const driver of ['chat', 'responses', 'anthropic', 'gemini'] as const) {
	it(`waits across multiple safety windows for final ${driver} usage`, async (t) => {
		const { row, audits } = await runChat(t, { driver, async drive(send, db) {
			for (let i = 0; i < 4; i++) {
				t.mock.timers.tick(60);
				await send('data: {"delta":"text"}\n\n');
				assert.equal(db.prepare('SELECT * FROM api_key_request_logs').all().length, 0);
			}
			await send(`data: ${JSON.stringify(terminalUsage[driver])}\n\n`);
		} });
		assert.equal(row.status, 'success');
		assert.equal(row.charged_cost, 0.002);
		assert.equal(audits.length, 1);
	});
}

it('settles partial usage once despite split comment heartbeats and late usage', async (t) => {
	const { row, audits } = await runChat(t, { driver: 'chat', async drive(send, db) {
		t.mock.timers.tick(60);
		await send('data: {"usage":{"prompt_tokens":1000}}\n\n');
		t.mock.timers.tick(50);
		await send(': keep-');
		t.mock.timers.tick(49);
		await send('alive\n\n');
		assert.equal(db.prepare('SELECT * FROM api_key_request_logs').all().length, 0);
		t.mock.timers.tick(1);
		await setImmediate();
		assert.equal(db.prepare('SELECT * FROM api_key_request_logs').all().length, 1);
		await send(`data: ${JSON.stringify(terminalUsage.chat)}\n\n`);
	} });
	assert.equal(row.status, 'incomplete');
	assert.equal(row.error_message, 'Stream usage timeout (partial usage recorded)');
	assert.equal(row.charged_cost, 0.001);
	assert.equal(audits.length, 1);
});

it('settles Anthropic start usage once when the safety window expires before the final usage', async (t) => {
	const { row, audits } = await runChat(t, { driver: 'anthropic', async drive(send, db) {
		await send('data: {"type":"message_start","message":{"usage":{"input_tokens":62,"output_tokens":1}}}\n\n');
		t.mock.timers.tick(100);
		await setImmediate();
		assert.equal(db.prepare('SELECT * FROM api_key_request_logs').all().length, 1);
		await send('data: {"type":"message_delta","usage":{"output_tokens":384}}\n\n');
	} });
	assert.equal(row.status, 'incomplete');
	assert.equal(row.error_message, 'Stream usage timeout (partial usage recorded)');
	assert.equal(row.input_tokens, 62);
	assert.equal(row.output_tokens, 1);
	assert.equal(row.charged_cost, 0.000064);
	assert.equal(audits.length, 1);
});

it('does not extend the first safety window for comment-only traffic', async (t) => {
	const { row, audits } = await runChat(t, { driver: 'chat', async drive(send, db) {
		t.mock.timers.tick(80);
		await send(': ping\n\n');
		t.mock.timers.tick(20);
		await setImmediate();
		assert.equal(db.prepare('SELECT * FROM api_key_request_logs').all().length, 1);
	} });
	assert.equal(row.status, 'incomplete');
	assert.equal(row.error_message, 'Stream usage timeout (no usage within limit)');
	assert.equal(audits.length, 0);
});

it('preserves cancellation when the usage safety window expires while draining', async (t) => {
	const client = new AbortController();
	const { row, audits } = await runChat(t, { driver: 'chat', signal: client.signal, async drive(send) {
		await send('data: {"usage":{"prompt_tokens":1000}}\n\n');
		client.abort();
		t.mock.timers.tick(100);
		await setImmediate();
		await send(`data: ${JSON.stringify(terminalUsage.chat)}\n\n`);
	} });
	assert.equal(row.status, 'cancelled');
	assert.equal(row.charged_cost, 0.001);
	assert.equal(audits.length, 1);
});

it('logs the final route snapshot without alerting on an earlier failed attempt', async (t) => {
	const { response, row, webhook } = await runChat(t, {
		response: Response.json({ ok: true }),
		usage: { ...EMPTY_USAGE, total_tokens: 1, input_tokens: 1 },
	});
	assert.equal(response.status, 200);
	assert.equal(row.status, 'success');
	assert.equal(webhook.mock.callCount(), 0);
	assert.equal(row.route_target_id, 'final');
	assert.equal(row.upstream_attempt_count, 2);
	assert.equal(row.upstream_failover_count, 1);
	assert.deepEqual(JSON.parse(String(row.upstream_request_body)), { model: 'upstream-final', max_tokens: 256, temperature: 0.4 });
	assert.deepEqual(JSON.parse(String(row.route_trace)).request_sources, { body: 'pr.', headers: [] });
});

it('links a cancelled stream with drained usage to its charge audit without sending an alert', async (t) => {
	const { row, audits, webhook } = await runChat(t, {
		response: new Response(null, { headers: { 'Content-Type': 'text/event-stream' } }),
		usage: { ...EMPTY_USAGE, cancelled: true, input_tokens: 1000, total_tokens: 1000 },
	});
	assert.equal(row.status, 'cancelled');
	assert.equal(row.charged_cost, 0.001);
	assert.equal(audits.length, 1);
	const audit = audits[0]!;
	assert.equal(audit.request_log_id, row.id);
	assert.equal(audit.correlation_id, row.id);
	assert.equal(audit.api_key_id, 'test-key-id');
	assert.equal(audit.user_id, 'test-user');
	assert.equal(audit.actor_id, 'system:gateway');
	assert.equal(audit.source, 'gateway_usage');
	assert.equal(audit.reason_code, 'request_usage_charged_cost');
	assert.equal(webhook.mock.callCount(), 0);
});

it('sanitizes upstream authentication errors for callers and keeps the internal classification for alerts', async (t) => {
	const { response, row, audits, webhook } = await runChat(t, {
		response: Response.json({ error: { message: 'provider credential rejected' } }, { status: 401 }),
		usage: EMPTY_USAGE,
	});
	assert.equal(response.status, 503);
	assert.equal(response.headers.get('X-OctaFuse-Error-Code'), 'upstream.provider_unavailable');
	assert.doesNotMatch(await response.text(), /provider credential rejected/);
	assert.equal(row.status, 'error');
	assert.match(String(row.error_message), /provider credential rejected/);
	assert.equal(audits.length, 0);
	assert.equal(webhook.mock.callCount(), 1);
	const [url, init] = webhook.mock.calls[0]!.arguments;
	assert.equal(String(url), 'https://alerts.example/test');
	assert.match(JSON.parse(String(init?.body)).text.content, /upstream\.auth_failed/);
});

it('logs a capacity short circuit without calling an upstream or sending another alert', async (t) => {
	const { response, row, audits, webhook } = await runChat(t, 'all-cooling');
	assert.equal(response.status, 429);
	assert.equal(row.upstream_attempt_count, 0);
	assert.equal(response.headers.get('X-OctaFuse-Error-Code'), 'circuit.upstream_capacity_exhausted');
	assert.equal(row.status, 'error');
	assert.equal(audits.length, 0);
	assert.equal(webhook.mock.callCount(), 0);
});
