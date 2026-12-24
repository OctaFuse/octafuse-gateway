import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { it } from 'node:test';
import { applyMigration, d1, migrations } from '../../../test-support/sqlite-d1';
import { createD1DatabaseClient } from '../../storage/database-client';
import { createD1ProvidersRepository } from './providers.impl';

it('updateProviderByPatch checks the original provider configuration before applying a sync', async (t) => {
	const sqlite = new DatabaseSync(':memory:');
	t.after(() => sqlite.close());
	for (const name of migrations) applyMigration(sqlite, name);
	const providers = createD1ProvidersRepository(createD1DatabaseClient(d1(sqlite)));
	const id = 'provider';
	const initial = { kind: 'OpenCode', endpoints: null, custom_params: null };
	await providers.insertProvider({ id, name: 'Test', kind: initial.kind, endpoints: null, note: null });

	const config = {
		endpoints: '{"openai":{"base":"https://example.org/API"}}',
		custom_params: '{"openai":{"headers":{"X-Test":"Value"}}}',
	};
	assert.equal(await providers.updateProviderByPatch(id, config, initial), 1);
	const current = { ...initial, ...config };
	const patch = { custom_params: null };
	for (const stale of [
		{ kind: current.kind.toLowerCase() },
		{ endpoints: null },
		{ endpoints: current.endpoints.toLowerCase() },
		{ custom_params: null },
		{ custom_params: current.custom_params.toLowerCase() },
	]) {
		assert.equal(await providers.updateProviderByPatch(id, patch, { ...current, ...stale }), 0);
	}
	assert.equal((await providers.getProviderById(id))?.custom_params, config.custom_params);
	assert.equal(await providers.updateProviderByPatch(id, patch, current), 1);
	assert.equal((await providers.getProviderById(id))?.custom_params, null);
	assert.equal(await providers.updateProviderByPatch(id, config), 1);
});
