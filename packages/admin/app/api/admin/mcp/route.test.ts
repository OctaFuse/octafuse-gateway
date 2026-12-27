import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

test('obsolete enable flag is ignored and rejected requests do not initialize the SDK or require a database', () => {
	// A fresh process avoids the module cache hiding an eager SDK import.
	const result = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `
		import assert from 'node:assert/strict';
		import { registerHooks } from 'node:module';
		registerHooks({ resolve(specifier, context, nextResolve) {
			if (specifier.includes('@modelcontextprotocol/sdk')) throw new Error('Unexpected MCP SDK initialization');
			return nextResolve(specifier, context);
		} });
		const { POST } = await import('./app/api/admin/mcp/route.ts');
		const request = (headers = {}) => new Request('http://admin.test/api/admin/mcp', {
			method: 'POST', headers, body: '{}',
		});
		assert.equal((await POST(request())).status, 415);
		const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
		assert.equal((await POST(request(headers))).status, 401);
		const origin = 'https://admin.example.test';
		assert.equal((await POST(request({ ...headers, Origin: origin }))).status, 403);
		process.env.MCP_ADMIN_ALLOWED_ORIGINS = origin;
		assert.equal((await POST(request({ ...headers, Origin: origin }))).status, 401);
	`], {
		cwd: fileURLToPath(new URL('../../../../', import.meta.url)),
		env: { ...process.env, MCP_ADMIN_ENABLED: 'false', MCP_ADMIN_ALLOWED_ORIGINS: '', ADMIN_USERNAME: 'sdk-isolation-test', DATABASE_URL: 'postgres://unavailable.invalid/unavailable' },
		encoding: 'utf8', timeout: 30_000, windowsHide: true,
	});
	assert.equal(result.error, undefined);
	assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
});
