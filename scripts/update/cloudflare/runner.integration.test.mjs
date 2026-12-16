import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
const runner=fileURLToPath(new URL('./runner.mjs',import.meta.url));
const preload=new URL('./runner-fixture.mjs',import.meta.url).href;
for(const fault of ['', 'plan-drift', 'settings-drift', 'install-tools-drift', 'migration-failure', 'activation-failure'])test(`Cloudflare actual controller orchestration with mocked platform/commands: ${fault||'success'}`,async t=>{
	const root=await mkdtemp(path.join(os.tmpdir(),'octafuse-cf-runner-'));t.after(()=>rm(root,{recursive:true,force:true}));
	const id=crypto.randomUUID(),config={instance:'test',revision:'1',accountId:'a'.repeat(32),d1Id:crypto.randomUUID(),d1Name:'test',proxyWorker:'test-proxy',adminWorker:'test-admin',proxyUrl:'https://proxy.example.com',adminUrl:'https://admin.example.com',proxyConfig:{},adminConfig:{}};
	for(const kind of ['admin','proxy','core']){
		const folder=path.join(root,`target/packages/${kind}`);await mkdir(folder,{recursive:true});await writeFile(path.join(folder,'package.json'),'{"version":"2.22.1"}');
		await writeFile(path.join(folder,kind==='core'?'wrangler.d1.jsonc':'wrangler.jsonc'),JSON.stringify({vars:{},compatibility_date:'2025-11-25'}));
	}
	await writeFile(path.join(root,'target/packages/admin/open-next.config.ts'),'export default {};');
	await mkdir(path.join(root,'target/packages/core/migrations-d1'));await writeFile(path.join(root,'target/packages/core/migrations-d1/0001_initial.sql'),'SELECT 1;');await writeFile(path.join(root,'target/packages/core/migrations-d1/0002_new.sql'),'SELECT 2;');
	await mkdir(path.join(root,'target/release'));await writeFile(path.join(root,'target/release/cloudflare-update.json'),JSON.stringify({controlProtocol:1,minimumControlProtocol:1,automaticUpdate:'allowed',d1Compatibility:'additive'}));
	const old={proxy:{deploymentId:crypto.randomUUID(),versionId:crypto.randomUUID()},admin:{deploymentId:crypto.randomUUID(),versionId:crypto.randomUUID()}};
	await writeFile(path.join(root,'fixture.json'),JSON.stringify({config,fault,active:old,current:{proxy:'2.22.0',admin:'2.22.0'},newIds:{proxy:crypto.randomUUID(),admin:crypto.randomUUID()},uploaded:{},maintenance:false,history:['0001_initial.sql'],commands:[],messages:[],task:{sourceCommit:'b'.repeat(40),controllerSha:'a'.repeat(40),configFingerprint:'c'.repeat(64),revision:0,challenge:'original-challenge',record:{updateId:id,targetVersion:'v2.22.1',previousVersion:'2.22.0',mode:'prepare',state:'running',step:'queued'}}}));
	const env={...process.env,OCTAFUSE_RUNNER_FIXTURE:'1',GITHUB_WORKSPACE:root,UPDATE_INSTANCE:'test',UPDATE_ID:id,OCTAFUSE_DEPLOYMENT_CONFIG:JSON.stringify(config),CLOUDFLARE_ACCOUNT_ID:config.accountId,OCTAFUSE_UPDATE_CONFIG_REVISION:'1',OCTAFUSE_UPDATE_CONTROL_SECRET:'fixture-only-'.repeat(4),OCTAFUSE_UPDATE_PROBE_SECRET:'fixture-only-'.repeat(4),GITHUB_REPOSITORY:'example-org/deploy',GITHUB_REF_NAME:'main',GITHUB_RUN_ID:'1',GITHUB_RUN_ATTEMPT:'1'};
	async function execute(phase,mode='prepare',extra={}){
		return new Promise((resolve,reject)=>{let output='';const child=spawn(process.execPath,['--import',preload,runner,phase],{env:{...env,UPDATE_MODE:mode,...extra},stdio:['ignore','pipe','pipe']});child.stdout.on('data',b=>output+=b);child.stderr.on('data',b=>output+=b);const timeout=setTimeout(()=>{child.kill();reject(Error('controller fixture timed out'))},15000);child.on('error',reject);child.on('close',code=>{clearTimeout(timeout);resolve({code,output})})});
	}
	for(const phase of ['claim','prepare']){const result=await execute(phase);assert.equal(result.code,0,result.output)}
	let state=JSON.parse(await readFile(path.join(root,'fixture.json'),'utf8'));assert.deepEqual(state.active,old);assert.equal(state.maintenance,false);assert.deepEqual(state.history,['0001_initial.sql']);
	const digest=createHash('sha256').update(await readFile(path.join(root,'.octafuse-update/bundle.json'))).digest('hex');
	const ready=await execute('ready','prepare',{UPDATE_ARTIFACT_ID:'123',UPDATE_ARTIFACT_DIGEST:digest});assert.equal(ready.code,0,ready.output);
	assert.equal(JSON.parse(await readFile(path.join(root,'fixture.json'),'utf8')).task.record.state,'ready');
	assert.equal((await execute('claim','install')).code,0);
	const installed=await execute('install','install');state=JSON.parse(await readFile(path.join(root,'fixture.json'),'utf8'));
	if(['plan-drift','settings-drift','install-tools-drift'].includes(fault)){
		assert.equal(installed.code,1);assert.equal(state.maintenance,false);assert.deepEqual(state.active,old);
		assert.ok(!state.commands.some(c=>c.mode==='install'&&(c.args.includes('deploy')||c.args.includes('migrations'))));
		assert.equal(state.commands.some(c=>c.mode==='install'&&c.command==='npm'&&c.args.includes('ci')),fault==='install-tools-drift','drift is checked both before and after tool preparation');
	}
	else if(fault){
		assert.equal(installed.code,1);assert.equal(state.maintenance,true);assert.equal(state.task.record.state,'failed');
		assert.equal(state.messages.filter(m=>m.action==='maintenance'&&!m.enabled).length,0,'failed install never closes maintenance');
		if(fault==='activation-failure'){assert.equal(state.current.proxy,'2.22.1');assert.equal(state.current.admin,'2.22.0');}
		else assert.ok(!state.commands.some(c=>c.mode==='install'&&c.args.includes('deploy')));
	}
	else{
		assert.equal(installed.code,0,installed.output);assert.equal(state.task.record.state,'succeeded');assert.equal(state.maintenance,false);assert.equal(state.current.admin,'2.22.1');assert.equal(state.current.proxy,'2.22.1');assert.deepEqual(state.history,['0001_initial.sql','0002_new.sql']);
		assert.ok(!state.commands.some(c=>c.mode==='install'&&(c.args.includes('upload')||c.args.includes('build:cf'))));
		assert.equal(state.messages.filter(m=>m.action==='maintenance'&&m.enabled).length,1);assert.equal(state.messages.filter(m=>m.action==='maintenance'&&!m.enabled).length,1);
	}
});
