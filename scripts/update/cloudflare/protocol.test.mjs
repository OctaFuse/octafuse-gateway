import test from 'node:test';
import assert from 'node:assert/strict';
import {buildD1Plan,activeDeployment,findUploadedVersion,validateReleaseManifest,validateDeployment} from './protocol.mjs';
test('D1 plans bind contents and history; unknown and out-of-order history never becomes no migrations',()=>{
	const files=[{name:'0001.sql',sha256:'a'},{name:'0002.sql',sha256:'b'}];
	const plan=buildD1Plan(files,['0001.sql']);assert.deepEqual(plan.pendingFiles,['0002.sql']);
	assert.notEqual(plan.planFingerprint,buildD1Plan([{...files[0]}, {...files[1],sha256:'changed'}],['0001.sql']).planFingerprint);
	assert.throws(()=>buildD1Plan(files,['9999.sql']));assert.throws(()=>buildD1Plan(files,['0002.sql']));
});
test('production evidence requires a single 100% deployment and unique uploaded marker',()=>{
	assert.throws(()=>activeDeployment({deployments:[{id:'a',versions:[{version_id:'a',percentage:50},{version_id:'b',percentage:50}]}]}));
	const id='12345678-1234-4123-8123-123456789abc';assert.equal(findUploadedVersion({items:[{id,annotations:{'workers/message':'task'}}]},'task'),id);
	assert.throws(()=>findUploadedVersion({items:[]},'task'));assert.throws(()=>findUploadedVersion({items:[{id,annotations:{'workers/message':'task'}},{id,annotations:{'workers/message':'task'}}]},'task'));
});
test('unreviewed releases fail closed instead of executing arbitrary migration chains',()=>{
	assert.throws(()=>validateReleaseManifest({automaticUpdate:'manual'}));
	validateReleaseManifest({controlProtocol:1,minimumControlProtocol:1,automaticUpdate:'allowed',d1Compatibility:'additive'});
});
test('fixed deployment rejects alternate accounts, arbitrary commands and Secrets in vars',()=>{
	const cfg={instance:'test',revision:'1',accountId:'a'.repeat(32),d1Id:'12345678-1234-4123-8123-123456789abc',d1Name:'test',proxyWorker:'test-proxy',adminWorker:'test-admin',proxyUrl:'https://proxy.example.com',adminUrl:'https://admin.example.com',proxyConfig:{},adminConfig:{}};
	validateDeployment(cfg);
	assert.throws(()=>validateDeployment({...cfg,adminConfig:{account_id:'other'}}));
	assert.throws(()=>validateDeployment({...cfg,proxyConfig:{build:{command:'arbitrary'}}}));
	assert.throws(()=>validateDeployment({...cfg,adminConfig:{vars:{ADMIN_PASSWORD:'secret'}}}));
});
