import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixture, endpoints } from './test-fixture';
import { projectRestEnvelope, redact } from './projection';
import { readMcpConfig } from './config';

test('provider list/detail use real REST, preserve JSON strings, omit api_key and redact nested secrets', async (t) => {
	const f = fixture(t); f.seedProvider('account-one?#%');
	f.db.prepare('UPDATE providers SET custom_params=?').run(JSON.stringify({ openai: { headers: { Authorization: 'sensitive', 'X-Extra': 'visible' } } }));
	for (const [name, input, path] of [
		['provider_list', {}, '/admin/providers'],
		['provider_get', { provider_id: 'account-one?#%' }, '/admin/providers/' + encodeURIComponent('account-one?#%')],
	] as const) {
		const result = await f.call(name, input);
		assert.equal(result.ok, true, JSON.stringify(result));
		assert.deepEqual(result.data, projectRestEnvelope(name, (await f.rest(path)).body));
		assert.doesNotMatch(JSON.stringify(result), /private-test-value|sensitive/);
		const rows = Array.isArray(result.data.data) ? result.data.data : [result.data.data];
		for (const row of rows as Record<string, unknown>[]) {
			assert.equal('api_key' in row, false);
			assert.equal(typeof row.endpoints, 'string');
			assert.equal(JSON.parse(row.custom_params as string).openai.headers.Authorization, '[REDACTED]');
		}
	}
});

test('provider create and update use REST defaults and validation without MCP activation rules', async (t) => {
	const f = fixture(t);
	const result = await f.call('provider_create', { id: 'created', name: 'created', kind: '__custom__', credential_ref: 'account' });
	assert.equal(result.ok, true, JSON.stringify(result));
	assert.equal(f.db.prepare('SELECT status FROM providers WHERE id=?').get('created').status, 'active');
	assert.equal(f.db.prepare('SELECT api_key FROM providers WHERE id=?').get('created').api_key, 'resolved-test-credential');
	for (const status of ['disabled', 'active']) assert.equal((await f.call('provider_update', { provider_id: 'created', patch: { status } })).ok, true);
	assert.equal((await f.call('provider_update', { provider_id: 'created', patch: { endpoints: null } })).ok, true);
	assert.doesNotMatch(JSON.stringify(result), /resolved-test-credential/);
	const unknown = await f.call('provider_create', { name: 'bad', kind: '__custom__', credential_ref: 'not-allowed' });
	assert.equal(unknown.error?.code, 'PROVIDER_CREDENTIAL_UNAVAILABLE');
	assert.equal(unknown.meta.http_status, undefined);
	assert.equal(f.db.prepare('SELECT COUNT(*) n FROM providers').get().n, 1);
	assert.equal((await f.call('provider_update', { provider_id: 'created', patch: { endpoints: '{"openai":{"base":"[REDACTED]"}}' } })).error?.code, 'MCP_INVALID_ARGUMENTS');
	const invalid = await f.call('provider_update', { provider_id: 'created', patch: { kind: 'not-a-template' } });
	assert.equal(invalid.meta.http_status, 400);
	assert.equal(invalid.data.success, false);
});

test('provider import keeps real IDs/naming/active pending-key behavior and reports only original counts', async (t) => {
	const f = fixture(t);
	const catalog = await f.call('provider_import_catalog');
	const id = (catalog.data.data as { id: string }[])[0].id;
	for (let i=0; i<2; i++) {
		const result = await f.call('provider_import', { ids: [id] });
		assert.equal(result.ok, true, JSON.stringify(result));
		assert.deepEqual(Object.keys(result.data.data as object).sort(), ['created','failed','skipped_existing','updated']);
		assert.equal((result.data.data as { created: number }).created, 1);
	}
	const rows = f.db.prepare('SELECT * FROM providers').all();
	assert.equal(rows.length, 2);
	assert.equal(new Set(rows.map((r: { id: string }) => r.id)).size, 2);
	assert.equal(new Set(rows.map((r: { name: string }) => r.name)).size, 2);
	assert.ok(rows.every((r: { status: string }) => r.status === 'active'));
	assert.equal((await f.call('provider_get', { provider_id: rows[0].id })).data.success, true);
});

test('provider diff and synchronization return unchanged REST results without catalog revisions or private CAS', async (t) => {
	const f = fixture(t); f.seedProvider();
	f.db.prepare('UPDATE providers SET endpoints=?').run(JSON.stringify({ openai: { base: 'https://old.example/v1' } }));
	const diff = await f.call('provider_sync_diff');
	assert.deepEqual(diff.data, projectRestEnvelope('provider_sync_diff', (await f.rest('/admin/providers/sync/diff')).body));
	const result = await f.call('provider_sync_apply', { items: [{ provider_id: 'one', fields: ['endpoints.openai'] }, { provider_id: 'missing', fields: ['endpoints.openai'] }] });
	assert.equal(result.outcome, 'partial');
	assert.equal(result.ok, false);
	assert.equal(result.meta.http_status, 200);
	assert.equal((result.data.data as { updated: number }).updated, 1);
	assert.deepEqual(JSON.parse(f.db.prepare('SELECT endpoints FROM providers WHERE id=?').get('one').endpoints), endpoints);
	assert.equal('business_commit' in result.meta, false);
	assert.equal('catalog' in result.meta, false);
});

test('unknown quota uses the actual existing quota response; no MCP-owned adapter promises', async (t) => {
	const f = fixture(t); f.seedProvider();
	const rest = await f.rest('/admin/providers/one/quota');
	const result = await f.call('provider_quota', { provider_id: 'one' });
	assert.equal(result.meta.http_status, rest.status);
	// checkedAt is generated by the original handler.
	const body = JSON.parse(JSON.stringify(result.data)), expected = projectRestEnvelope('provider_quota', rest.body);
	if (body.data && typeof body.data === 'object') delete body.data.checkedAt;
	if (expected.data && typeof expected.data === 'object') delete (expected.data as Record<string, unknown>).checkedAt;
	assert.deepEqual(body, expected);
});

test('serialized JSON and credential URLs are sanitized without changing harmless strings', () => {
	const value = redact({ config: JSON.stringify({ api_key: 'plain-value', endpoint: 'https://u:p@host.test/v1?token=plain&region=us', safe: 'ok' }) }) as { config: string };
	assert.doesNotMatch(JSON.stringify(value), /plain-value|u:p@|token=plain/);
	assert.equal(JSON.parse(value.config).safe, 'ok');
});

test('credential references only resolve explicitly allowlisted deployment bindings', (t) => {
	const previous = { refs: process.env.MCP_ADMIN_CREDENTIAL_REFS, value: process.env.TEST_MCP_CREDENTIAL };
	t.after(() => {
		if (previous.refs === undefined) delete process.env.MCP_ADMIN_CREDENTIAL_REFS; else process.env.MCP_ADMIN_CREDENTIAL_REFS = previous.refs;
		if (previous.value === undefined) delete process.env.TEST_MCP_CREDENTIAL; else process.env.TEST_MCP_CREDENTIAL = previous.value;
	});
	process.env.MCP_ADMIN_CREDENTIAL_REFS = '{"account":"TEST_MCP_CREDENTIAL"}';
	process.env.TEST_MCP_CREDENTIAL = 'private-fixture';
	const config = readMcpConfig();
	assert.equal(config.resolveProviderCredential('account'), 'private-fixture');
	assert.equal(config.resolveProviderCredential('TEST_MCP_CREDENTIAL'), undefined);
	assert.equal(config.resolveProviderCredential('__proto__'), undefined);
});
