import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { run, TOOL_ROOT } from './process.mjs';
import { applyMigrationFiles } from './migrations.mjs';
import { migrationFiles, buildD1Plan } from './protocol.mjs';

const cli = path.join(TOOL_ROOT, 'node_modules/wrangler/bin/wrangler.js');
async function setup(t, second) {
	const cache = path.join(TOOL_ROOT, 'node_modules/.cache');
	await mkdir(cache, { recursive: true });
	const home = await mkdtemp(path.join(cache, 'issue300-d1-migration-'));
	t.after(() => rm(home, { recursive: true, force: true }));
	const source = path.join(home, 'source'),
		state = path.join(home, 'state');
	await mkdir(source);
	await writeFile(
		path.join(source, '0001_create.sql'),
		"CREATE TABLE acceptance_rows(id TEXT PRIMARY KEY); INSERT INTO acceptance_rows VALUES ('kept');"
	);
	await writeFile(path.join(source, '0002_change.sql'), second);
	const config = {
		accountId: 'a'.repeat(32),
		d1Id: '12345678-1234-4123-8123-123456789abc',
		d1Name: 'acceptance-local',
	};
	const queryConfig = path.join(home, 'query.json');
	await writeFile(
		queryConfig,
		JSON.stringify({
			name: 'acceptance-local',
			compatibility_date: '2025-04-01',
			d1_databases: [{ binding: 'DB', database_id: config.d1Id, database_name: config.d1Name }],
		})
	);
	const execute = async (sql) => {
		const result = await run(
			process.execPath,
			[
				cli,
				'd1',
				'execute',
				config.d1Name,
				'--local',
				'--persist-to',
				state,
				'--config',
				queryConfig,
				'--command',
				sql,
				'--json',
			],
			{ cwd: TOOL_ROOT, timeout: 60000 }
		);
		const data = JSON.parse(result);
		assert.equal(data[0].success, true);
		return data[0].results;
	};
	const history = async () =>
		(await execute('SELECT name FROM d1_migrations ORDER BY id')).map((r) => r.name);
	const plan = buildD1Plan(await migrationFiles(source), []),
		events = [];
	const apply = async ({ name, file }) => {
		events.push('apply:' + name);
		await run(
			process.execPath,
			[cli, 'd1', 'migrations', 'apply', config.d1Name, '--local', '--persist-to', state, '--config', file],
			{ cwd: TOOL_ROOT, timeout: 60000 }
		);
	};
	return { home, source, config, plan, events, execute, history, apply };
}

test('local Wrangler/D1 acceptance: separate one-file invocations preserve original SQL names, rows and history', async (t) => {
	const f = await setup(
		t,
		"ALTER TABLE acceptance_rows ADD COLUMN description TEXT; UPDATE acceptance_rows SET description='expanded';"
	);
	await applyMigrationFiles({
		...f,
		check: async ({ name }) => f.events.push('check:' + name),
		verify: async () => {},
		confirmed: async (_, proof) => f.events.push('confirmed:' + proof.name),
	});
	assert.deepEqual(await f.history(), ['0001_create.sql', '0002_change.sql']);
	assert.deepEqual(await f.execute('SELECT * FROM acceptance_rows'), [
		{ id: 'kept', description: 'expanded' },
	]);
	assert.deepEqual(f.events, [
		'check:0001_create.sql',
		'apply:0001_create.sql',
		'confirmed:0001_create.sql',
		'check:0002_change.sql',
		'apply:0002_change.sql',
		'confirmed:0002_change.sql',
	]);
});
test('local Wrangler/D1 acceptance: a failed file leaves neither its partial schema nor its history entry', async (t) => {
	const f = await setup(
		t,
		"CREATE TABLE should_rollback(id TEXT); INSERT INTO missing_table VALUES ('fail');"
	);
	await assert.rejects(applyMigrationFiles({ ...f, check: async () => {}, verify: async () => {} }));
	assert.deepEqual(await f.history(), ['0001_create.sql']);
	assert.deepEqual(await f.execute("SELECT name FROM sqlite_master WHERE name='should_rollback'"), []);
	assert.deepEqual(await f.execute('SELECT * FROM acceptance_rows'), [{ id: 'kept' }]);
	assert.equal(f.events.filter((v) => v === 'apply:0002_change.sql').length, 1);
});
