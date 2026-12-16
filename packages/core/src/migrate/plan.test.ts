import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMigrationPlan } from './plan.js';

test('migration plan reports only pending files and binds history and target SQL', () => {
	const files = [{ name: '0001.sql', sha256: 'a' }, { name: '0002.sql', sha256: 'b' }];
	const plan = buildMigrationPlan('postgres', files, ['0001.sql']);
	assert.deepEqual(plan.pendingFiles, ['0002.sql']);
	assert.deepEqual(buildMigrationPlan('mysql', files, files.map((f) => f.name)).pendingFiles, []);
	assert.notEqual(plan.planFingerprint, buildMigrationPlan('postgres', files, []).planFingerprint);
	assert.notEqual(plan.planFingerprint, buildMigrationPlan('postgres', [{ ...files[0], sha256: 'changed' }, files[1]], ['0001.sql']).planFingerprint);
});
test('migration plan refuses an ahead or non-prefix migration history', () => {
	const files = [{ name: '0001.sql', sha256: 'a' }, { name: '0002.sql', sha256: 'b' }];
	assert.throws(() => buildMigrationPlan('mysql', files, ['0003.sql']));
	assert.throws(() => buildMigrationPlan('postgres', files, ['0002.sql']));
});
