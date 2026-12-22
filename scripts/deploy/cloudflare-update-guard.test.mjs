import test from 'node:test';
import assert from 'node:assert/strict';
import { assertNoActiveCloudflareUpdate, checkCloudflareUpdateOccupancy } from './cloudflare-update-guard.mjs';
test('manual redeploy refuses active or corrupt in-app occupancy and accepts unconfigured/ready instances',()=>{
	assert.doesNotThrow(()=>assertNoActiveCloudflareUpdate([{success:true,results:[]}]));
	assert.doesNotThrow(()=>assertNoActiveCloudflareUpdate([{success:true,results:[{value:JSON.stringify({protocol:1,active:null})}]}]));
	assert.throws(()=>assertNoActiveCloudflareUpdate([{success:true,results:[{value:JSON.stringify({protocol:1,active:{id:'task'}})}]}]));
	assert.throws(()=>assertNoActiveCloudflareUpdate([{success:true,results:[{value:'broken'}]}]));
	assert.throws(()=>assertNoActiveCloudflareUpdate([{success:false,results:[]}]));
});

test('empty D1 permits its first migration; existing schemas still check occupancy, including disabled integrations', () => {
	function run(results) {
		const queries = [];
		checkCloudflareUpdateOccupancy({ D1_DATABASE_NAME: 'fixture', OCTAFUSE_UPDATE_ENABLED: 'false' }, {
			runNpmWithEnv() {},
			runWrangler(args) {
				queries.push(args[args.indexOf('--command') + 1]);
				return { stdout: JSON.stringify([{ success: true, results: results.shift() }]) };
			},
		});
		return queries;
	}
	assert.equal(run([[]]).length, 1, 'sqlite_master absence is sufficient; never select a missing table');
	assert.equal(run([[{ name: 'system_config' }], []]).length, 2, 'legacy schema without control is deployable');
	assert.equal(run([[{ name: 'system_config' }], [{ value: JSON.stringify({ protocol: 1, active: null }) }]]).length, 2);
	assert.throws(() => run([[{ name: 'system_config' }], [{ value: JSON.stringify({ protocol: 1, active: { id: 'task' } }) }]]), /occupancy/);
});

test('schema query failures and malformed responses never bypass deployment protection', () => {
	for (const stdout of ['broken', '[]', JSON.stringify([{ success: false, results: [] }]), JSON.stringify([{ success: true, results: [{ name: 'unexpected' }] }])]) {
		assert.throws(() => checkCloudflareUpdateOccupancy({ D1_DATABASE_NAME: 'fixture' }, { runNpmWithEnv() {}, runWrangler: () => ({ stdout }) }));
	}
	assert.throws(() => checkCloudflareUpdateOccupancy({ D1_DATABASE_NAME: 'fixture' }, { runNpmWithEnv() {}, runWrangler: () => { throw Error('offline'); } }), /offline/);
});

test('counter-v1 blocks ordinary redeploy before any remote query or deployment', () => {
	let called = false;
	for (const enabled of ['true', 'false', undefined]) assert.throws(() => checkCloudflareUpdateOccupancy({
		D1_DATABASE_NAME: 'fixture',
		OCTAFUSE_UPDATE_ENABLED: enabled,
		OCTAFUSE_UPDATE_BUSINESS_PROTOCOL: 'counter-v1',
	}, {
		runNpmWithEnv() { called = true; },
		runWrangler() { called = true; return { stdout: '' }; },
	}), /Manual redeploy is disabled/);
	assert.equal(called, false);
});

test('persisted business enrollment blocks redeploy even when the env file omits the protocol', () => {
	let queries = 0;
	assert.throws(() => checkCloudflareUpdateOccupancy({ D1_DATABASE_NAME: 'fixture' }, {
		runNpmWithEnv() {},
		runWrangler(args) {
			queries++;
			if (queries === 1) return { stdout: JSON.stringify([{ success: true, results: [{ name: 'system_config' }] }]) };
			assert.match(args[args.indexOf('--command') + 1], /__OCTAFUSE_UPDATE_BUSINESS_V1/);
			return { stdout: JSON.stringify([{ success: true, results: [
				{ key: '__OCTAFUSE_UPDATE_CONTROL_V2', value: JSON.stringify({ protocol: 2, active: null }) },
				{ key: '__OCTAFUSE_UPDATE_BUSINESS_V1', value: JSON.stringify({ protocol: 1, phase: 'open' }) },
			] }]) };
		},
	}), /enrolled business baseline/);
	assert.equal(queries, 2);
});
