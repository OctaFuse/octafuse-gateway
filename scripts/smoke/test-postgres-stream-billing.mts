/// <reference types="@cloudflare/workers-types" />
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, type Server, type ServerResponse } from 'node:http';
import { setTimeout as wait } from 'node:timers/promises';
import { getRequestListener } from '@hono/node-server';
import type { StorageContext } from '../../packages/core/src/storage/context';
import { GATEWAY_REQUEST_ID_HEADER } from '../../packages/core/src/lib/gateway-error-codes';
import { createProxyApp } from '../../packages/proxy/src/app';

async function listen(server: Server) {
	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	const address = server.address();
	assert.ok(address && typeof address !== 'string');
	return `http://127.0.0.1:${address.port}`;
}

function event(type: string, fields: object = {}) {
	return `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`;
}

// 从 Haiku 实测保留计费相关事件和累计计数，替换正文和标识，省略无关字段。
const cases = [
	{ name: 'complete', input: 34, output: 86, status: 'success', cost: 206 },
	{ name: 'drain', input: 48, output: 44, status: 'cancelled', cost: 136 },
	{ name: 'deadline', input: 62, output: 1, status: 'cancelled', cost: 64 },
] as const;

export async function smokePostgresStreamBilling(ctx: StorageContext, userId: string, key: string) {
	assert.ok(ctx.client.driver === 'postgres');
	const sql = ctx.client.raw;
	const model = 'smoke-stream-' + crypto.randomUUID();
	// 仅缩短测试实例的断连等待期，避免改动同库其他实例的取消策略。
	const { systemConfig } = ctx.repositories;
	const app = createProxyApp(async () => ({
		...ctx,
		repositories: {
			...ctx.repositories,
			systemConfig: {
				...systemConfig,
				getConfig: async (key) => key === 'CLIENT_ABORT_POLICY'
					? '{"before_first_event":"drain","drain_timeout_ms":1000}'
					: systemConfig.getConfig(key),
			},
		},
	}));

	let requestSignal: AbortSignal | undefined;
	const proxy = createServer(getRequestListener(request => {
		requestSignal = request.signal;
		return app.fetch(request);
	}));
	let reply: ServerResponse | undefined;
	let inputTokens: number;
	const upstream = createServer((req, res) => {
		req.resume();
		reply = res;
		res.writeHead(200, { 'Content-Type': 'text/event-stream' });
		res.write(event('message_start', { message: {
			id: 'msg_' + crypto.randomUUID(), usage: { input_tokens: inputTokens, output_tokens: 1 },
		} }));
		res.write(event('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }));
		res.write(event('content_block_delta', { index: 0, delta: { type: 'text_delta', text: '春风' } }));
	});

	try {
		const base = await listen(upstream);
		const gateway = await listen(proxy);
		const endpoints = JSON.stringify({ anthropic: { base } });
		// 每百万输入 1 美元、输出 2 美元，断言以微美元为单位。
		const pricing = JSON.stringify({ tiers: [{ upto: null, input_price: 1, output_price: 2 }] });
		await sql.begin(async tx => {
			await tx`INSERT INTO providers(id, name, endpoints, api_key) VALUES (${model}, ${model}, ${endpoints}, 'local')`;
			await tx`INSERT INTO models(id, pricing_profile) VALUES (${model}, ${pricing})`;
			await tx`INSERT INTO route_pools(id, model_id, name) VALUES (${model}, ${model}, ${model})`;
			await tx`INSERT INTO model_surfaces(id, model_id, request_protocol, request_operation, route_pool_id)
				VALUES (${model}, ${model}, 'anthropic', 'messages', ${model})`;
			await tx`INSERT INTO model_routes(id, model_id, provider_id, provider_model_name, upstream_protocol, upstream_operation, route_pool_id)
				VALUES (${model}, ${model}, ${model}, ${model}, 'anthropic', 'messages', ${model})`;
		});

		for (const sample of cases) {
			inputTokens = sample.input;
			const [before] = await sql`SELECT budget_spent FROM users WHERE id = ${userId}`;
			const signal = AbortSignal.timeout(10_000);
			const client = new AbortController();
			const response = await fetch(gateway + '/v1/messages', {
				method: 'POST',
				headers: { 'x-api-key': key, 'content-type': 'application/json', 'anthropic-version': '2023-06-01' },
				body: JSON.stringify({ model, messages: [{ role: 'user', content: '写一首诗' }], stream: true, max_tokens: 96 }),
				signal: AbortSignal.any([signal, client.signal]),
			});
			assert.equal(response.status, 200);
			const id = response.headers.get(GATEWAY_REQUEST_ID_HEADER);
			assert.ok(id && response.body);
			const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
			let text = '';
			while (!text.includes('春风')) {
				const { done, value } = await reader.read();
				assert.ok(!done, 'stream ended before the first text delta');
				text += value;
			}

			// 等 Node 确认下游连接已关闭，再让上游发末帧，避免与客户端取消竞速。
			assert.ok(requestSignal && reply);
			const start = Date.now();
			const closed = sample.name === 'deadline' ? once(reply, 'close', { signal }) : undefined;
			if (sample.name !== 'complete') {
				const disconnected = once(requestSignal, 'abort', { signal });
				client.abort();
				await disconnected;
			}
			if (closed) {
				await closed;
				assert.ok(Date.now() - start >= 900, 'upstream cancelled before the drain window elapsed');
			} else {
				reply.end(event('content_block_stop', { index: 0 }) +
					event('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { input_tokens: sample.input, output_tokens: sample.output } }) +
					event('message_stop'));
				if (sample.name === 'complete') {
					while (true) {
						const { done, value } = await reader.read();
						if (done) break;
						text += value;
					}
					assert.match(text, /event: message_stop/);
				}
			}

			// Node 在响应结束后异步提交记账事务，按网关请求 ID 等待可见。
			const read = () => sql`SELECT l.status, l.input_tokens, l.output_tokens, l.charged_cost * 1000000 AS cost,
				(u.budget_spent - ${before.budget_spent}) * 1000000 AS spent,
				(SELECT count(*) FROM user_audit_logs a WHERE a.request_log_id = l.id AND a.event_type = 'usage_charge') AS audits
				FROM api_key_request_logs l JOIN users u ON u.id = l.user_id WHERE l.id = ${id} AND u.id = ${userId}`;
			let [row] = await read();
			while (!row) {
				await wait(25, undefined, { signal });
				[row] = await read();
			}
			assert.deepEqual(
				[row.status, row.input_tokens, row.output_tokens, Number(row.cost), Number(row.spent), Number(row.audits)],
				[sample.status, sample.input, sample.output, sample.cost, sample.cost, 1],
				sample.name,
			);
			console.log('[stream-billing] %s ok', sample.name);
		}
	} finally {
		for (const server of [proxy, upstream]) {
			server.close();
			server.closeAllConnections();
		}
		await sql.begin(async tx => {
			await tx`DELETE FROM model_routes WHERE id = ${model}`;
			await tx`DELETE FROM models WHERE id = ${model}`;
			await tx`DELETE FROM providers WHERE id = ${model}`;
		});
	}
}
