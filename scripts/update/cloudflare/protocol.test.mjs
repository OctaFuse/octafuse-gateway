import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, readdir } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {
	buildD1Plan,
	deploymentEvidence,
	validateReleaseManifest,
	hash,
} from './protocol.mjs';
import { applyMigrationFiles } from './migrations.mjs';
const a = '12345678-1234-4123-8123-123456789abc',
	b = '22345678-1234-4123-8123-123456789abc';
test('deployment percentages are finite, unique and sum to 100; dual version 0% is explicit', () => {
	const make = (v) => ({ deployments: [{ id: a, versions: v }] });
	assert.equal(
		deploymentEvidence(
			make([
				{ version_id: a, percentage: 100 },
				{ version_id: b, percentage: 0 },
			])
		).versions.length,
		2
	);
	for (const v of [
		[{ version_id: a, percentage: 99 }],
		[
			{ version_id: a, percentage: 100 },
			{ version_id: a, percentage: 0 },
		],
		[{ version_id: a, percentage: NaN }],
	])
		assert.throws(() => deploymentEvidence(make(v)));
});
test('code-only manifest must preserve contracts and cover every still potentially active version', () => {
	const m = {
		controlProtocol: 2,
		automaticUpdate: 'allowed',
		updateProfile: 'S0-code-only',
		targetVersion: 'v2.0.0',
		releaseSchema: 1,
		releases: [{ from: 'v1.0.0', to: 'v2.0.0', mode: 'online' }],
		order: ['proxy', 'admin'],
		rollbackCompatibility: 'backward-compatible',
		dataCompatibility: [a, b],
		noDataContractChange: true,
		unchangedRuntimeContracts: true,
	};
	const args = {
		previousVersion: '1.0.0',
		targetVersion: 'v2.0.0',
		live: [{ versionId: a }, { versionId: b }],
		pending: [],
	};
	validateReleaseManifest(m, args);
	assert.throws(() => validateReleaseManifest({ ...m, dataCompatibility: [b] }, args));
	assert.throws(() => validateReleaseManifest(m, { ...args, pending: ['0002.sql'] }));
	assert.throws(() => validateReleaseManifest({ ...m, automaticUpdate: 'manual' }, args));
	const legacy = { ...m, releaseSchema: undefined, releases: undefined, fromVersions: ['1.0.0'] };
	assert.throws(() => validateReleaseManifest(legacy, args));
	assert.doesNotThrow(() => validateReleaseManifest(legacy, { ...args, legacyTask: true }));
});
test('D1 history must be a target prefix and is bound to file contents', () => {
	const f = [
		{ name: '0001_one.sql', sha256: 'a' },
		{ name: '0002_two.sql', sha256: 'b' },
	];
	const p = buildD1Plan(f, ['0001_one.sql']);
	assert.deepEqual(p.pendingFiles, ['0002_two.sql']);
	assert.throws(() => buildD1Plan(f, ['0002_two.sql']));
	assert.throws(() => buildD1Plan(f, ['unknown']));
	assert.notEqual(
		p.planFingerprint,
		buildD1Plan([{ ...f[0] }, { ...f[1], sha256: 'changed' }], ['0001_one.sql']).planFingerprint
	);
});

test('offline manifest requires exact cumulative mode, enrolled evidence and manual-only recovery', () => {
	const manifest = { controlProtocol: 2, releaseSchema: 1, automaticUpdate: 'allowed', updateProfile: 'S2-offline-d1',
		businessProtocol: 'counter-v1', targetVersion: 'v2.0.0', order: ['proxy', 'admin'], rollbackCompatibility: 'manual-only',
		releases: [{ from: 'v1.0.0', to: 'v2.0.0', mode: 'offline' }] };
	const args = { previousVersion: '1.0.0', targetVersion: 'v2.0.0', installationMode: 'offline',
		live: [{ versionId: a, contract: '1.0.0' }], pending: ['0002.sql'] };
	validateReleaseManifest(manifest, args);
	assert.throws(() => validateReleaseManifest(manifest, { ...args, installationMode: 'online' }));
	assert.throws(() => validateReleaseManifest({ ...manifest, businessProtocol: undefined }, args));
	assert.throws(() => validateReleaseManifest({ ...manifest, rollbackCompatibility: 'automatic' }, args));
	assert.equal(validateReleaseManifest({ ...manifest, updateProfile: 'S1-bounded-d1', offlineUpdateAllowed: true }, args).updateProfile, 'S2-offline-d1');
	assert.throws(() => validateReleaseManifest(manifest, { ...args, live: [{ contract: 'unknown-legacy' }] }));
	assert.throws(() => validateReleaseManifest(manifest, { ...args, pending: new Array(49).fill('sql') }));
});
async function migrationFixture(t) {
	const root = await mkdtemp(path.join(os.tmpdir(), 'cf-one-file-'));
	t.after(() => rm(root, { recursive: true, force: true }));
	const source = path.join(root, 'source');
	await mkdir(source);
	const names = ['0001_one.sql', '0002_two.sql'];
	for (const n of names) await writeFile(path.join(source, n), 'CREATE TABLE ' + n.slice(0, 4) + ';');
	const files = await Promise.all(
		names.map(async (name) => ({ name, sha256: hash(await readFile(path.join(source, name))) }))
	);
	return { root, source, plan: buildD1Plan(files, []) };
}
test('one migration subprocess can see exactly one file and external checks run between files', async (t) => {
	const f = await migrationFixture(t);
	let applied = [];
	const seen = [];
	await applyMigrationFiles({
		plan: f.plan,
		source: f.source,
		home: f.root,
		config: { accountId: 'a', d1Id: a, d1Name: 'test' },
		check: async ({ name }) => seen.push('check:' + name),
		apply: async ({ name, file }) => {
			assert.deepEqual(await readdir(path.join(path.dirname(file), 'sql')), [name]);
			seen.push('apply:' + name);
			applied.push(name);
		},
		history: async () => applied,
		verify: async () => {},
	});
	assert.deepEqual(seen, [
		'check:0001_one.sql',
		'apply:0001_one.sql',
		'check:0002_two.sql',
		'apply:0002_two.sql',
	]);
});
test('ownership lost after first confirmed file never submits second file', async (t) => {
	const f = await migrationFixture(t);
	let count = 0;
	const applied = [];
	await assert.rejects(
		applyMigrationFiles({
			plan: f.plan,
			source: f.source,
			home: f.root,
			config: {},
			check: async () => {
				if (count) throw Error('ownership changed');
			},
			apply: async ({ name }) => {
				count++;
				applied.push(name);
			},
			history: async () => applied,
			verify: async () => {},
		}),
		/ownership/
	);
	assert.equal(count, 1);
});
test('lost migration response does not inspect absence as permission to rerun', async (t) => {
	const f = await migrationFixture(t);
	let count = 0;
	await assert.rejects(
		applyMigrationFiles({
			plan: f.plan,
			source: f.source,
			home: f.root,
			config: {},
			check: async () => {},
			apply: async () => {
				count++;
				throw Error('response lost');
			},
			history: async () => [],
			verify: async () => {},
		}),
		/response lost/
	);
	assert.equal(count, 1);
});
