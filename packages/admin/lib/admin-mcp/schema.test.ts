import assert from 'node:assert/strict';
import { test } from 'node:test';
import { z } from 'zod';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';
import { getProviderQuotaAdapter } from '@octafuse/core/provider-quota';
import { getAdminApp } from '@/lib/admin-app';
import { callTool, listVisibleTools, toolRoutes } from './router';
import { resultSchema } from './result';
import { fixture, pricing } from './test-fixture';

test('all discovered definitions are stable, self-contained, documented and accurately annotated', async (t) => {
	const f = fixture(t);
	const first = (await listVisibleTools(f.context(['models.write', 'providers.write']))).tools;
	assert.deepEqual(first, (await listVisibleTools(f.context(['models.write', 'providers.write']))).tools);
	assert.equal(first.length, 15);
	assert.deepEqual(first.map((tool) => tool.name), [...first.map((tool) => tool.name)].sort());
	const validator = new AjvJsonSchemaValidator();
	function checkFields(schema: Record<string, unknown>) {
		for (const value of Object.values(schema.properties ?? {})) {
			const field = value as Record<string, unknown>;
			assert.equal(typeof field.description, 'string', JSON.stringify(field));
			assert.equal(Object.hasOwn(field, 'default'), false);
			checkFields(field);
		}
		if (schema.items && typeof schema.items === 'object') checkFields(schema.items as Record<string, unknown>);
		for (const key of ['anyOf', 'allOf', 'oneOf']) for (const branch of (schema[key] ?? []) as Record<string, unknown>[]) checkFields(branch);
	}
	for (const tool of first) {
		assert.equal(tool.inputSchema.type, 'object');
		assert.equal(tool.inputSchema.additionalProperties, false);
		assert.equal(tool.outputSchema.type, 'object');
		checkFields(tool.inputSchema);
		const read = toolRoutes[tool.name].effect === 'read';
		assert.deepEqual(tool.annotations, { readOnlyHint: read, destructiveHint: !read, idempotentHint: read, openWorldHint: true });
		if (!read) assert.match(tool.description, /never.*automatically retry writes/i);
		assert.doesNotMatch(tool.description, /require Postgres/);
		const validate = validator.getValidator(tool.outputSchema);
		assert.equal(validate({ ok: true, outcome: 'success', data: {}, meta: {
			contract_version: '2', module: 'models', tool: tool.name, request_id: 'test',
		} }).valid, false, `${tool.name} cannot accept empty successful data`);
	}
	assert.equal((await listVisibleTools(f.context(['models.read']))).tools.length, 4);
	assert.equal((await listVisibleTools(f.context(['providers.read']))).tools.length, 4);
});

test('all 15 model and provider tools return projected REST data that passes both Zod and the published JSON Schema', async (t) => {
	const f = fixture(t, 'postgres'); f.seedModel(); f.seedProvider();
	const discovered = (await listVisibleTools(f.context())).tools;
	const validator = new AjvJsonSchemaValidator();
	const seen = new Set<string>();
	async function check(name: string, args: Record<string, unknown> = {}) {
		seen.add(name);
		const response = await callTool(name, args, f.context());
		const body = response.structuredContent;
		assert.equal(resultSchema(toolRoutes[name].output).safeParse(body).success, true, JSON.stringify(body));
		const validation = validator.getValidator(discovered.find((tool) => tool.name === name)!.outputSchema)(body);
		assert.equal(validation.valid, true, JSON.stringify(validation));
		assert.deepEqual(JSON.parse(response.content[0].text), body);
		assert.equal(response.isError, !body.ok);
		assert.equal(body.error, undefined, JSON.stringify(body));
		return body;
	}
	await check('model_list'); await check('model_get', { id: 'one' });
	await check('model_import_catalog', { vendor: 'openai' });
	await check('model_create', { id: 'new', pricing_profile: pricing });
	const changed = await check('model_update', { id: 'new', patch: { note: null, tags: [] } });
	assert.equal('data' in changed.data, false);
	const imported = await check('model_import', { ids: ['test-llm-dual', 'missing'] });
	assert.equal(imported.outcome, 'partial');
	f.db.prepare('UPDATE models SET display_name=?,pricing_profile=? WHERE id=?').run('Different', JSON.stringify(pricing), 'test-llm-dual');
	const diff = await check('model_sync_diff');
	assert.ok((diff.data.data as { groups: unknown[] }).groups.length);
	await check('model_sync_apply', { items: [{ model_id: 'test-llm-dual', fields: ['display_name'] }, { model_id: 'missing', fields: ['vendor'] }] });
	await check('model_delete', { id: 'new' });
	await check('provider_list'); await check('provider_get', { provider_id: 'one' });
	await check('provider_import_catalog');
	await check('provider_update', { provider_id: 'one', patch: { status: 'disabled' } });
	await check('provider_import', { ids: ['Sample', 'missing'], locale: 'locale-fallback' });
	f.db.prepare('UPDATE providers SET kind=? WHERE id=?').run('DeepSeek', 'one');
	const fetchQuota = t.mock.method(getProviderQuotaAdapter('DeepSeek')!, 'fetch', async (_input: { apiKey: string }) => ({
		adapter: 'deepseek', checkedAt: '2026-12-24T00:00:00Z', state: 'unknown', balances: [],
		windows: [{ id: 'weekly', unit: 'tokens', resetsAt: null }],
	}));
	const quota = await check('provider_quota', { provider_id: 'one' });
	assert.equal(fetchQuota.mock.calls[0]?.arguments[0]?.apiKey, 'private-test-value');
	assert.doesNotMatch(JSON.stringify(quota), /private-test-value/);
	assert.deepEqual([...seen].sort(), Object.keys(toolRoutes).filter((name) => ['models', 'providers'].includes(toolRoutes[name].moduleId)).sort());
});

test('input compatibility retains optional, nullable, object, string and dynamic catalog values', () => {
	for (const [name, args] of [
		['model_update', { id: 'one', patch: { pricing_profile: null, display_name: null, max_tokens: null, tags: [] } }],
		['model_update', { id: 'one', patch: { input_modalities: 'legacy', output_modalities: ['text'], context_window: 0.5 } }],
		['model_create', { id: 'one', pricing_profile: JSON.stringify(pricing), metadata: { extensible: { nested: true } } }],
		['provider_update', { provider_id: 'one', patch: { note: null } }],
		['provider_import', { ids: ['future-template'], locale: 'fallback-language' }],
	] as const) assert.equal(toolRoutes[name].input.safeParse(args).success, true, name);
	const patch = toolRoutes.provider_update.input.parse({ provider_id: 'one', patch: { note: null } }) as { patch: object };
	assert.deepEqual(patch.patch, { note: null });
});

test('argument corrections use only schema fields and rules, never supplied keys or values', async (t) => {
	const f = fixture(t);
	const cases = [
		['provider_update', { provider_id: 'one', patch: {} }, /patch.*at least one/],
		['provider_import', { ids: [] }, /ids.*at least 1/],
		['provider_import', { ids: Array(51).fill('sensitive-value') }, /ids.*at most 50/],
		['provider_update', { provider_id: 'one', patch: { endpoints: { Authorization: 'Bearer sensitive-value', unsafe: '[REDACTED]' } } }, /patch.*unsupported fields/],
		['model_list', { 'secret-unknown-field': 'sensitive-value' }, /unsupported fields/],
		['provider_update', { provider_id: 'one', patch: { status: 'sensitive-value' } }, /patch.status.*allowed values/],
	] as const;
	for (const [name, args, hint] of cases) {
		const response = await callTool(name, args, f.context());
		assert.equal(response.structuredContent.error?.code, 'MCP_INVALID_ARGUMENTS');
		assert.match(response.structuredContent.error!.message, hint);
		assert.doesNotMatch(JSON.stringify(response), /secret-unknown-field|sensitive-value|Bearer/);
		assert.equal(response.isError, true);
		assert.equal(resultSchema(toolRoutes[name].output).safeParse(response.structuredContent).success, true);
	}
});

test('invalid read output is rejected while empty, failure and partial outputs keep their semantics', async (t) => {
	const f = fixture(t);
	assert.equal((await f.call('model_list')).ok, true);
	assert.equal((await f.call('model_get', { id: 'missing' })).meta.http_status, 404);
	t.mock.method(getAdminApp(), 'fetch', async () => Response.json({ success: true, data: [{ id: 'incomplete' }], count: 1 }));
	const result = await f.call('model_list');
	assert.equal(result.error?.code, 'MCP_INVALID_OUTPUT');
	assert.equal(result.ok, false);
	assert.equal(result.outcome, 'failed');
	assert.equal(result.meta.http_status, 200);
	assert.deepEqual(result.data, {});
});

test('write output failure retains the observed business outcome, never retries, and fits published schemas', async (t) => {
	const f = fixture(t, 'postgres'); f.seedModel();
	const app = getAdminApp(), original = app.fetch;
	let calls = 0;
	t.mock.method(app, 'fetch', async (...args: Parameters<typeof app.fetch>) => {
		calls++;
		await original(...args);
		return Response.json({ success: true, data: { fabricated: true } });
	});
	const response = await callTool('model_update', { id: 'one', patch: { note: 'written' } }, f.context());
	assert.equal(calls, 1);
	assert.equal(f.db.prepare('SELECT note FROM models WHERE id=?').get('one').note, 'written');
	assert.equal(response.structuredContent.error?.code, 'MCP_INVALID_OUTPUT');
	assert.equal(response.structuredContent.outcome, 'success');
	assert.equal(response.isError, true);
	assert.equal(resultSchema(toolRoutes.model_update.output).safeParse(response.structuredContent).success, true);
});

test('invalid or missing REST results become bounded errors without replaying a write', async (t) => {
	const f = fixture(t);
	// A broken output definition must still produce the fixed error/empty-data
	// branch, without masking it as a successful generic REST envelope.
	t.mock.method(toolRoutes.model_list.output, 'safeParse', () => ({ success: false, error: new z.ZodError([]) }));
	const response = await callTool('model_list', {}, f.context());
	assert.equal(response.isError, true);
	assert.deepEqual(response.structuredContent.data, {});
	const dispatch = t.mock.method(getAdminApp(), 'fetch', async () => new Response('invalid JSON'));
	const result = await callTool('model_update', { id: 'one', patch: { note: 'attempted' } }, f.context());
	assert.equal(dispatch.mock.callCount(), 1);
	assert.equal(result.structuredContent.outcome, 'unknown');
	assert.equal(resultSchema(toolRoutes.model_update.output).safeParse(result.structuredContent).success, true);
	assert.match(result.structuredContent.error!.message, /unknown.*Verify.*not automatically retry/i);
});

test('expired reads report failure even when Hono returned HTTP 200', async (t) => {
	const f = fixture(t);
	const ctx = f.context();
	t.mock.method(getAdminApp(), 'fetch', async () => {
		ctx.deadline = Date.now() - 1;
		return Response.json({ success: true, count: 0, data: [] });
	});
	const result = await f.call('model_list', {}, ctx);
	assert.equal(result.ok, false);
	assert.equal(result.outcome, 'failed');
	assert.equal(result.meta.http_status, 200);
	assert.equal(result.error?.code, 'MCP_DEADLINE_EXCEEDED');
});

test('output limit accounts for multibyte text and both MCP result representations', async (t) => {
	const f = fixture(t); f.seedModel();
	for (const [characters, ok] of [[85_000, true], [88_000, false]] as const) {
		f.db.prepare('UPDATE models SET note=? WHERE id=?').run('界'.repeat(characters), 'one');
		const result = await callTool('model_get', { id: 'one' }, f.context());
		assert.equal(result.isError, !ok);
		assert.equal(result.structuredContent.meta.http_status, 200);
		assert.equal(result.structuredContent.outcome, ok ? 'success' : 'failed');
		if (!ok) assert.equal(result.structuredContent.error?.code, 'MCP_OUTPUT_TOO_LARGE');
	}
});
