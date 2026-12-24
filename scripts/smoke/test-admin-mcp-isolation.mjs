import assert from 'node:assert/strict';

// Checks against a built Admin container. No upstream inference or business
// writes; login creates a session and protocol calls can create log rows.
const enabled = process.argv.includes('--enabled');
const expectLogFailure = process.argv.includes('--expect-log-failure');
assert.ok(enabled || process.argv.includes('--disabled'), 'Pass --enabled or --disabled');
const base = (process.env.GATEWAY_MASTER_URL || 'http://127.0.0.1:8789').replace(/\/$/, '');
const key = process.env.GATEWAY_MASTER_KEY;
assert.ok(key, 'GATEWAY_MASTER_KEY is required');
const username = process.env.GATEWAY_ADMIN_USERNAME;
const password = process.env.GATEWAY_ADMIN_PASSWORD;
assert.ok(username && password, 'GATEWAY_ADMIN_USERNAME and GATEWAY_ADMIN_PASSWORD are required');
const auth = { Authorization: `Bearer ${key}` };
const headers = { ...auth, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
let id = 0;
let cookie;

async function request(path, init) {
	return fetch(`${base}${path}`, { ...init, signal: AbortSignal.timeout(15_000), redirect: 'manual' });
}

async function rpc(method, params) {
	const response = await request('/api/admin/mcp', {
		method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, ...(params === undefined ? {} : { params }) }),
	});
	assert.equal(response.status, 200, `${method} HTTP status`);
	return response.json();
}

async function legacyChecks() {
	const authCheck = await request('/api/auth/check');
	assert.equal(authCheck.status, 200);
	assert.equal((await authCheck.json()).authenticated, false);
	const browserAuth = await request('/api/auth/check', { headers: { Cookie: cookie } });
	assert.equal(browserAuth.status, 200);
	assert.equal((await browserAuth.json()).authenticated, true);
	const permissions = await request('/api/admin/me/permissions', { headers: { Cookie: cookie } });
	assert.equal(permissions.status, 200);
	assert.equal((await permissions.json()).success, true);
	const bearerPermissions = await request('/api/admin/me/permissions', { headers: auth });
	assert.equal(bearerPermissions.status, 403, 'Browser permissions still require a session');
	for (const path of ['/dashboard', '/gateway/models']) {
		const response = await request(path);
		assert.equal(response.status, 200, path);
		const html = await response.text();
		const scripts = [...html.matchAll(/<script[^>]*\bsrc="([^"?#]+\.js)(?:\?[^"#]*)?"/g)].map((match) => match[1]);
		assert.ok(scripts.length, `${path} serves browser scripts`);
		for (const src of new Set(scripts)) {
			assert.ok(src.startsWith('/_next/static/'), 'Browser scripts stay on the Admin origin');
			const asset = await request(src);
			assert.equal(asset.status, 200, 'Browser asset status');
			assert.doesNotMatch(await asset.text(), /\/_next\/webpack-hmr/, 'Production must not ship the dev reload client');
		}
	}
	for (const path of ['/api/admin/models', '/api/admin/providers', '/api/admin/routes', '/api/admin/config']) {
		const response = await request(path, { headers: auth });
		assert.equal(response.status, 200, path);
		assert.equal((await response.json()).success, true, `${path} business response`);
	}
}

const login = await request('/api/auth/login', {
	method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ username, password }),
});
assert.equal(login.status, 200, 'Console login');
assert.equal((await login.json()).success, true);
cookie = login.headers.getSetCookie().find((value) => value.startsWith('admin_session='))?.split(';')[0];
assert.ok(cookie, 'Console session cookie');
try {
	await legacyChecks();
	if (enabled) {
		const initialized = await rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'admin-isolation-smoke', version: '1' } });
		assert.equal(initialized.result.serverInfo.name, 'octafuse-admin');
		assert.ok((await rpc('tools/list')).result.tools.some((tool) => tool.name === 'model_list'));
		const listed = (await rpc('tools/call', { name: 'model_list', arguments: {} })).result;
		assert.equal(listed.isError, false);
		assert.equal(listed.structuredContent.ok, true);
		assert.ok(Array.isArray(listed.structuredContent.data.data));
		assert.equal(listed.structuredContent.meta.contract_version, '2');
		assert.equal(listed.structuredContent.meta.http_status, 200);
		assert.equal(listed.structuredContent.meta.logging_status, expectLogFailure ? 'failed' : 'recorded');
		const invalid = await rpc('tools/call', { name: '__isolation_unknown_tool__', arguments: {} });
		assert.equal(invalid.error.code, -32602);
		const [unauthenticated, legacyDuringFailures] = await Promise.all([
			Promise.all(Array.from({ length: 12 }, () => request('/api/admin/mcp', {
				method: 'POST', headers: { ...headers, Authorization: 'Bearer invalid-isolation-token' }, body: '{}',
			}))),
			Promise.all(['/api/admin/models', '/api/admin/providers', '/api/admin/routes'].map((path) => request(path, { headers: auth }))),
		]);
		assert.ok(unauthenticated.every((response) => [401, 429].includes(response.status)));
		assert.ok(legacyDuringFailures.every((response) => response.status === 200), 'Legacy APIs remain available during concurrent MCP failures');
		await Promise.all([...unauthenticated, ...legacyDuringFailures].map((response) => response.arrayBuffer()));
		const malformed = await request('/api/admin/mcp', { method: 'POST', headers, body: '{' });
		assert.equal(malformed.status, 400);
		await malformed.arrayBuffer();
	} else {
		const response = await request('/api/admin/mcp', { method: 'POST', headers, body: '{}' });
		assert.equal(response.status, 404, 'MCP is off by default');
	}
	await legacyChecks();
	console.log(`[admin-mcp-isolation] PASS: production pages/assets and legacy APIs before/after MCP ${enabled ? 'calls and failures' : 'disabled request'}${expectLogFailure ? ' (operation log unavailable)' : ''}`);
} finally {
	const logout = await request('/api/auth/logout', { method: 'POST', headers: { Cookie: cookie, Origin: base } });
	assert.equal(logout.status, 200, 'Console logout');
}
