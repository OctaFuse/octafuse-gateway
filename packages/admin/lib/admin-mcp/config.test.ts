import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixture } from './test-fixture';
import { listVisibleTools } from './router';

test('legacy MCP flags do not affect tool discovery; permissions still apply', async (t) => {
	const names = ['MCP_ADMIN_ENABLED', 'MCP_ADMIN_ENABLED_MODULES'];
	const previous = names.map((name) => process.env[name]);
	t.after(() => names.forEach((name, i) => {
		if (previous[i] === undefined) delete process.env[name]; else process.env[name] = previous[i];
	}));
	process.env.MCP_ADMIN_ENABLED = 'false';
	process.env.MCP_ADMIN_ENABLED_MODULES = '';
	const f = fixture(t);
	assert.equal((await listVisibleTools(f.context())).tools.length, 36);
	assert.equal((await listVisibleTools(f.context([]))).tools.length, 0);
	assert.deepEqual((await listVisibleTools(f.context(['models.read']))).tools.map(({ name }) => name),
		['model_get', 'model_import_catalog', 'model_list', 'model_sync_diff']);
});
