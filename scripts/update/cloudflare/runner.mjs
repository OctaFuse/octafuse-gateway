/** Fixed Actions controller. Source code is checked out separately at an official immutable commit. */
import { spawn } from 'node:child_process';
import { mkdir,readFile,writeFile,appendFile } from 'node:fs/promises';
import path from 'node:path';
import { signUpdateRequest } from '../../../packages/core/src/lib/update-control.ts';
import { validateDeployment,validateReleaseManifest,migrationFiles,buildD1Plan,activeDeployment,findUploadedVersion,hash } from './protocol.mjs';

const workspace=process.env.GITHUB_WORKSPACE || process.cwd();
const stateDir=path.join(workspace,'.octafuse-update');
const target=path.join(workspace,'target');
const config=validateDeployment(JSON.parse(process.env.OCTAFUSE_DEPLOYMENT_CONFIG || 'null'));
const mode=process.env.UPDATE_MODE,id=process.env.UPDATE_ID;
if(!['prepare','install'].includes(mode)||!/^[a-f0-9-]{36}$/i.test(id)||config.instance!==process.env.UPDATE_INSTANCE)throw Error('Invalid fixed workflow input');
if(process.env.CLOUDFLARE_ACCOUNT_ID!==config.accountId)throw Error('Account configuration mismatch');
const secret=process.env.OCTAFUSE_UPDATE_CONTROL_SECRET;
if((secret?.length??0)<32||(process.env.OCTAFUSE_UPDATE_PROBE_SECRET?.length??0)<32)throw Error('Update signing secrets missing');
const file=name=>path.join(stateDir,name);
await mkdir(stateDir,{recursive:true});
const json=async name=>JSON.parse(await readFile(file(name),'utf8'));
const save=async(name,data)=>writeFile(file(name),JSON.stringify(data,null,2),{mode:0o600});
let task;
try{task=await json('task.json')}catch{}
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function retry(action,ms=120000){const end=Date.now()+ms;let error;do{try{return await action()}catch(e){error=e}await pause(2000)}while(Date.now()<end);throw error}
async function callback(action,extra={}){
	const body=JSON.stringify({updateId:id,mode,runId:process.env.GITHUB_RUN_ID,runAttempt:process.env.GITHUB_RUN_ATTEMPT,...(task?.run?{epoch:task.run.epoch,revision:task.revision}:{}),messageId:crypto.randomUUID(),...extra});
	const pathname=`/api/internal/updates/${action}`;
	const result=await retry(async()=>{
		const response=await fetch(config.adminUrl+pathname,{method:'POST',headers:{'Content-Type':'application/json',...await signUpdateRequest(secret,'POST',pathname,config.instance,body)},body,redirect:'error',signal:AbortSignal.timeout(10000)});
		const data=await response.json();if(!response.ok||!data.success)throw Error(`Update control ${action} rejected (${response.status})`);return data.data;
	},30000);
	task=result;await save('task.json',task);return task;
}
async function checkpoint(step){console.log(`update: ${step}`);return callback('checkpoint',{step})}
async function cf(route,options={}){
	const r=await fetch(`https://api.cloudflare.com/client/v4/accounts/${config.accountId}${route}`,{...options,redirect:'error',signal:AbortSignal.timeout(30000),headers:{Authorization:`Bearer ${process.env.CLOUDFLARE_API_TOKEN}`,'Content-Type':'application/json',...options.headers}});
	const data=await r.json();if(!r.ok||data.success!==true)throw Error('Cloudflare operation failed; inspect platform evidence');return data.result;
}
const worker=(name,suffix)=>`/workers/scripts/${encodeURIComponent(name)}${suffix}`;
async function deployment(name){return activeDeployment(await cf(worker(name,'/deployments')))}
async function sourceCheck(){
	const r=await fetch(`https://api.github.com/repos/OctaFuse/octafuse-gateway/commits/${task.record.targetVersion}`,{headers:{Accept:'application/vnd.github+json','User-Agent':'Octafuse-Update'},redirect:'error',signal:AbortSignal.timeout(10000)});
	if(!r.ok||(await r.json()).sha!==task.sourceCommit)throw Error('Official tag changed or cannot be verified');
	for(const name of ['admin','proxy','core'])if(JSON.parse(await readFile(path.join(target,`packages/${name}/package.json`),'utf8')).version!==task.record.targetVersion.slice(1))throw Error('Release versions differ');
	validateReleaseManifest(JSON.parse(await readFile(path.join(target,'release/cloudflare-update.json'),'utf8')));
	if(config.revision!==process.env.OCTAFUSE_UPDATE_CONFIG_REVISION)throw Error('Fixed instance configuration revision mismatch');
}
async function run(command,args,cwd=target){
	return new Promise((resolve,reject)=>{
		const child=spawn(command,args,{cwd,stdio:['ignore','pipe','pipe'],env:{...process.env,CI:'true',OCTAFUSE_BUILD_COMMIT:task.sourceCommit,
			D1_DATABASE_ID:config.d1Id,D1_DATABASE_NAME:config.d1Name,PROXY_WORKER_NAME:config.proxyWorker,ADMIN_WORKER_NAME:config.adminWorker}});
		// Do not stream configuration expansion/SQL or secrets from third party command errors into Actions logs.
		let text='';const timer=setTimeout(()=>child.kill('SIGKILL'),12*60000);
		child.stdout.on('data',chunk=>{text+=chunk;if(text.length>8000000)child.kill('SIGKILL')});child.stderr.resume();
		child.on('error',reject);child.on('close',code=>{clearTimeout(timer);code?reject(Error(`${command} ${args[0]} failed; update phase retained`)):resolve(text)});
	});
}
async function d1query(sql){
	const rows=await cf(`/d1/database/${config.d1Id}/query`,{method:'POST',body:JSON.stringify({sql})});
	if(!rows?.[0]?.success)throw Error('D1 verification query failed');return rows[0].results;
}
async function plan(){
	const files=await migrationFiles(path.join(target,'packages/core/migrations-d1'));
	const history=await d1query('SELECT name FROM d1_migrations ORDER BY id');
	return buildD1Plan(files,history.map(row=>row.name));
}
async function probe(kind){
	const pathname=kind==='admin'?'/api/internal/update-health':'/internal/update-health';
	const body=JSON.stringify({updateId:id});const key=kind==='admin'?secret:process.env.OCTAFUSE_UPDATE_PROBE_SECRET;
	const r=await fetch(config[`${kind}Url`]+pathname,{method:'POST',body,headers:{'Content-Type':'application/json',...await signUpdateRequest(key,'POST',pathname,config.instance,body)},redirect:'error',signal:AbortSignal.timeout(10000)});
	if(!r.ok)throw Error(`${kind} own-database probe failed`);const data=await r.json();
	if(data.instance!==config.instance||data.challenge!==task.challenge||data.protocol!==1)throw Error('Application uses the wrong database or instance');return data;
}
async function generateConfig(){
	await run('node',['scripts/deploy/gen-wrangler.mjs','--remote']);
	for(const kind of ['proxy','admin']){
		const generated=path.join(target,`packages/${kind}/wrangler.jsonc`);const base=JSON.parse(await readFile(generated,'utf8'));const override=config[`${kind}Config`];
		const existing=await cf(worker(config[`${kind}Worker`],'/settings'));
		const supported=new Set(['d1','plain_text','secret_text','assets','version_metadata']);
		if((existing.bindings||[]).some(binding=>!supported.has(binding.type)))throw Error('This deployment has additional bindings and requires manual update');
		const databaseBindings=(existing.bindings||[]).filter(binding=>binding.type==='d1');
		if(databaseBindings.length!==1||databaseBindings[0].name!=='DB'||databaseBindings[0].id!==config.d1Id)throw Error('Current application database binding mismatch');
		const vars=Object.fromEntries((existing.bindings||[]).filter(binding=>binding.type==='plain_text').map(binding=>[binding.name,binding.text]));
		const result={...base,...override,name:config[`${kind}Worker`],keep_vars:true,vars:{...base.vars,...vars,...override.vars,OCTAFUSE_BUILD_COMMIT:task.sourceCommit,OCTAFUSE_UPDATE_INSTANCE:config.instance},
			d1_databases:[{binding:'DB',database_name:config.d1Name,database_id:config.d1Id}],version_metadata:{binding:'VERSION_METADATA'}};
		if(kind==='admin'){
			result.main='worker.ts';result.assets={directory:'.open-next/assets',binding:'ASSETS'};
			Object.assign(result.vars,{OCTAFUSE_UPDATE_PROVIDER:'cloudflare',OCTAFUSE_UPDATE_ENABLED:'true',OCTAFUSE_UPDATE_REPOSITORY:process.env.GITHUB_REPOSITORY,
				OCTAFUSE_UPDATE_WORKFLOW_REF:process.env.GITHUB_REF_NAME,OCTAFUSE_UPDATE_WORKFLOW_SHA:task.controllerSha,OCTAFUSE_UPDATE_CONFIG_REVISION:config.revision});
		}
		await writeFile(generated,JSON.stringify(result,null,2));
	}
	await writeFile(path.join(target,'packages/core/wrangler.d1.jsonc'),JSON.stringify({name:'octafuse-update-migrations',compatibility_date:'2025-04-01',d1_databases:[{binding:'DB',database_name:config.d1Name,database_id:config.d1Id,migrations_dir:'migrations-d1'}]}));
}
async function settingsSnapshot(){
	const result={};for(const kind of ['proxy','admin']){
		const current=await deployment(config[`${kind}Worker`]);
		const value=await cf(worker(config[`${kind}Worker`],`/versions/${current.versionId}`));
		result[kind]=hash(JSON.stringify(value));
	}return result;
}
async function upload(kind){
	const marker=`octafuse:${id}:${kind}`;const cwd=path.join(target,`packages/${kind}`);
	if(kind==='admin')await run('npx',['--no-install','opennextjs-cloudflare','upload','--message',marker],cwd);
	else await run('npx',['--no-install','wrangler','versions','upload','--message',marker],cwd);
	return findUploadedVersion(await cf(worker(config[`${kind}Worker`],'/versions')),marker);
}
async function prepare(){
	await checkpoint('checking_source');await sourceCheck();
	const original={proxy:await deployment(config.proxyWorker),admin:await deployment(config.adminWorker)};
	const apps={proxy:await probe('proxy'),admin:await probe('admin')};
	if(Object.values(apps).some(app=>app.version!==task.record.previousVersion)||apps.proxy.versionId!==original.proxy.versionId||apps.admin.versionId!==original.admin.versionId)throw Error('Current application versions differ');
	const settings=await settingsSnapshot();
	await checkpoint('building');await run('npm',['ci']);await generateConfig();
	if((await readFile(path.join(target,'packages/admin/open-next.config.ts'),'utf8')).match(/^[ \t]*incrementalCache\s*:/m))throw Error('Custom OpenNext remote caches require manual update');
	await run('npm',['run','build','-w','@octafuse/core']);await run('npm',['run','build:cf','-w','@octafuse/admin']);
	await checkpoint('planning');const migrationPlan=await plan();
	await checkpoint('uploading');const versions={proxy:await upload('proxy'),admin:await upload('admin')};
	for(const kind of ['proxy','admin'])if(JSON.stringify(await deployment(config[`${kind}Worker`]))!==JSON.stringify(original[kind]))throw Error('Production deployment changed during preparation');
	const configHash=hash(JSON.stringify(config));
	await save('bundle.json',{protocol:1,id,sourceCommit:task.sourceCommit,original,settings,configHash,versions,migrationPlan});
	console.log('Versions uploaded without activation. Waiting for artifact persistence.');
}
async function ready(){
	const bundle=await json('bundle.json');const preparedAt=new Date().toISOString();
	const artifactId=process.env.UPDATE_ARTIFACT_ID,artifactDigest=(process.env.UPDATE_ARTIFACT_DIGEST||'').replace(/^sha256:/,'');
	await callback('complete',{outcome:'ready',prepared:{controlProtocol:1,sourceCommit:task.sourceCommit,configFingerprint:task.configFingerprint,
		proxyVersionId:bundle.versions.proxy,adminVersionId:bundle.versions.admin,proxyDeploymentId:bundle.original.proxy.deploymentId,adminDeploymentId:bundle.original.admin.deploymentId,
		planFingerprint:bundle.migrationPlan.planFingerprint,artifactId,artifactDigest,preparedAt,expiresAt:new Date(Date.parse(preparedAt)+86400000).toISOString()}});
}
async function downloadBundle(){
	const artifact=task.prepared;
	if(!artifact||Date.parse(artifact.expiresAt)<=Date.now())throw Error('Prepared versions expired');
	const origin=`https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}/actions/artifacts/${artifact.artifactId}`;
	const headers={Authorization:`Bearer ${process.env.GITHUB_TOKEN}`,Accept:'application/vnd.github+json','User-Agent':'Octafuse-Update'};
	const info=await fetch(origin,{headers,redirect:'error',signal:AbortSignal.timeout(10000)});if(!info.ok)throw Error('Prepared artifact unavailable');
	const metadata=await info.json();if(metadata.expired||metadata.digest!==`sha256:${artifact.artifactDigest}`)throw Error('Artifact metadata changed');
	const archive=await fetch(origin+'/zip',{headers,redirect:'manual',signal:AbortSignal.timeout(10000)});
	const location=new URL(archive.headers.get('location')||'https://invalid.invalid');
	if(![302,307].includes(archive.status)||location.protocol!=='https:'||!/(^|\.)blob\.core\.windows\.net$|(^|\.)githubusercontent\.com$|(^|\.)github\.com$/.test(location.hostname))throw Error('Untrusted artifact redirect');
	const r=await fetch(location,{redirect:'error',signal:AbortSignal.timeout(30000)});if(!r.ok)throw Error('Artifact download failed');const bytes=new Uint8Array(await r.arrayBuffer());
	if(bytes.length>1000000||hash(bytes)!==artifact.artifactDigest)throw Error('Artifact digest mismatch');await writeFile(file('bundle.zip'),bytes);
	await run('unzip',['-p',file('bundle.zip'),'bundle.json'],workspace).then(text=>writeFile(file('bundle.json'),text));
	return json('bundle.json');
}
async function verifyResources(expected,maintenance){
	for(const kind of ['proxy','admin']){
		const current=await deployment(config[`${kind}Worker`]);if(current.versionId!==expected.versions[kind])throw Error('Active version mismatch');
		const app=await probe(kind);if(app.version!==task.record.targetVersion.slice(1)||app.commit!==task.sourceCommit||app.versionId!==expected.versions[kind]||app.maintenance!==maintenance)throw Error('Version or own-database recovery mismatch');
		if(expected.migrationPlan.files.some(file=>!app.migrations.includes(file.name)))throw Error('Application cannot read migrated history');
	}
	const inference=await fetch(config.proxyUrl+'/v1/chat/completions',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}',redirect:'error',signal:AbortSignal.timeout(10000)});
	if(maintenance ? inference.status!==503||!inference.headers.has('X-OctaFuse-Maintenance') : inference.status!==401||inference.headers.has('X-OctaFuse-Maintenance'))throw Error('Proxy request admission has not recovered to the expected state');
	const page=await fetch(config.adminUrl+'/gateway/config',{redirect:'error',signal:AbortSignal.timeout(10000)});if(!page.ok)throw Error('Admin page unavailable');const html=await page.text();
	const assets=[...html.matchAll(/(?:src|href)="([^" ]*\/_next\/static\/[^" ]+\.(?:js|css)(?:\?[^" ]*)?)"/g)].map(match=>match[1]);
	if(!assets.length)throw Error('Admin build assets missing');
	for(const asset of assets.slice(0,6)){
		const url=new URL(asset,config.adminUrl);if(url.origin!==new URL(config.adminUrl).origin)throw Error('Unexpected application asset origin');
		const response=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(10000)});const type=response.headers.get('content-type')||'';
		if(!response.ok||!/(javascript|text\/css)/.test(type))throw Error('Admin static asset unavailable');
	}
}
async function assertPreparedDeployment(bundle){
	for(const kind of ['proxy','admin']){
		if(JSON.stringify(await deployment(config[`${kind}Worker`]))!==JSON.stringify(bundle.original[kind]))throw Error('Production deployment drifted');
	}
	if(JSON.stringify(await settingsSnapshot())!==JSON.stringify(bundle.settings))throw Error('Worker settings or secrets changed');
	if((await plan()).planFingerprint!==bundle.migrationPlan.planFingerprint)throw Error('D1 history or target SQL changed');
}
async function install(){
	await checkpoint('install_prechecking');await sourceCheck();const bundle=await downloadBundle();
	if(bundle.id!==id||bundle.sourceCommit!==task.sourceCommit||bundle.configHash!==hash(JSON.stringify(config))||bundle.migrationPlan.planFingerprint!==task.prepared.planFingerprint||bundle.versions.proxy!==task.prepared.proxyVersionId||bundle.versions.admin!==task.prepared.adminVersionId)throw Error('Prepared evidence changed');
	await assertPreparedDeployment(bundle);
	for(const kind of ['proxy','admin']){
		const versions=await cf(worker(config[`${kind}Worker`],'/versions'));if(!versions.items?.some(version=>version.id===bundle.versions[kind]))throw Error('Prepared version no longer deployable');
	}
	// Tools/dependencies and config ready before maintenance. Installation never rebuilds or uploads applications.
	await run('npm',['ci']);await generateConfig();
	await assertPreparedDeployment(bundle);
	await checkpoint('enabling_maintenance');await callback('maintenance',{enabled:true});
	await retry(async()=>{for(const kind of ['proxy','admin'])if(!(await probe(kind)).maintenance)throw Error('Maintenance not confirmed')});
	await pause(5500); // Cache propagation only, not a claim of global drain.
	await retry(async()=>{const response=await fetch(config.proxyUrl+'/v1/chat/completions',{method:'POST',body:'{}',headers:{'Content-Type':'application/json'},redirect:'error',signal:AbortSignal.timeout(5000)});if(response.status!==503||!response.headers.has('X-OctaFuse-Maintenance'))throw Error('Proxy maintenance propagation not confirmed')},30000);
	if((await plan()).planFingerprint!==bundle.migrationPlan.planFingerprint)throw Error('Migration plan changed before execution');
	await checkpoint('migrating');await run('node',['scripts/deploy/wrangler-d1-cli.mjs','migrations','apply','--remote']);
	const after=await plan();if(after.pendingFiles.length)throw Error('Migrations incomplete');
	await checkpoint('activating');
	for(const kind of ['proxy','admin'])await run('npx',['--no-install','wrangler','versions','deploy',`${bundle.versions[kind]}@100%`,'--yes'],path.join(target,`packages/${kind}`));
	await checkpoint('verifying');await retry(()=>verifyResources(bundle,true),180000);
	await checkpoint('disabling_maintenance');await callback('maintenance',{enabled:false});
	await checkpoint('confirming_recovery');await retry(()=>verifyResources(bundle,false),120000);
	await callback('complete',{outcome:'succeeded'});
}
try{
	if(process.argv[2]==='claim'){
		await callback('claim');
		if(process.env.GITHUB_OUTPUT)await appendFile(process.env.GITHUB_OUTPUT,`sourceCommit=${task.sourceCommit}\n`);
	}else if(process.argv[2]==='prepare')await prepare();
	else if(process.argv[2]==='ready')await ready();
	else if(process.argv[2]==='install')await install();
	else if(process.argv[2]==='failed'){if(task?.run)await callback('complete',{outcome:'failed'})}
	else throw Error('Explicit runner phase required');
}catch(error){
	console.error(error instanceof Error?error.message:'Cloudflare update failed');
	// Unknown platform operations may still be running. Never close maintenance or clear occupancy in a catch/finally.
	if(task?.run)try{await callback('complete',{outcome:'failed'})}catch{}
	process.exitCode=1;
}
