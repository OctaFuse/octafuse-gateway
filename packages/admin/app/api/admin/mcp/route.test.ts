import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

test('disabled and rejected MCP requests do not initialize the SDK or require a database', () => {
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
		assert.equal((await POST(request())).status, 404);
		process.env.MCP_ADMIN_ENABLED = 'true';
		assert.equal((await POST(request())).status, 415);
		assert.equal((await POST(request({ 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }))).status, 401);
	`], {
		cwd: fileURLToPath(new URL('../../../../', import.meta.url)),
		env: { ...process.env, MCP_ADMIN_ENABLED: 'false', ADMIN_USERNAME: 'sdk-isolation-test', DATABASE_URL: 'postgres://unavailable.invalid/unavailable' },
		encoding: 'utf8', timeout: 30_000, windowsHide: true,
	});
	assert.equal(result.error, undefined);
	assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
});
