// Explicit child-process test harness: all outbound calls and commands are replaced before runner import.
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { EventEmitter } from 'node:events';
import { readFileSync,writeFileSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
if(process.env.OCTAFUSE_RUNNER_FIXTURE!=='1')throw Error('Test fixture must be explicitly enabled');
const root=process.env.GITHUB_WORKSPACE;
const file=path.join(root,'fixture.json');
const load=()=>JSON.parse(readFileSync(file,'utf8'));
const save=value=>writeFileSync(file,JSON.stringify(value));
const digest=value=>createHash('sha256').update(value).digest('hex');
const timer=setTimeout;
globalThis.setTimeout=(fn,ms,...args)=>timer(fn,Math.min(ms,10),...args);
childProcess.spawn=(command,args,options)=>{
	const child=new EventEmitter();child.stdout=new EventEmitter();child.stderr=new EventEmitter();child.stderr.resume=()=>{};child.kill=()=>{};
	queueMicrotask(()=>{
		const state=load();state.commands.push({command,args,mode:process.env.UPDATE_MODE});let output='',exitCode=0;
		if(state.fault==='install-tools-drift'&&process.env.UPDATE_MODE==='install'&&command==='npm'&&args.includes('ci'))state.settingsChanged=true;
		if(command==='npx'&&args.includes('upload')){
			const kind=options.cwd.endsWith('/admin')||options.cwd.endsWith('\\admin')?'admin':'proxy';
			state.uploaded[kind]={id:state.newIds[kind],annotations:{'workers/message':`octafuse:${state.task.record.updateId}:${kind}`}};
		}
		if(command==='node'&&args.includes('migrations')){if(state.fault==='migration-failure')exitCode=1;else state.history.push('0002_new.sql');}
		if(command==='npx'&&args.includes('deploy')){
			const kind=options.cwd.endsWith('/admin')||options.cwd.endsWith('\\admin')?'admin':'proxy';
			if(state.fault==='activation-failure'&&kind==='admin')exitCode=1;
			else{state.active[kind]={deploymentId:crypto.randomUUID(),versionId:state.newIds[kind]};state.current[kind]='2.22.1';}
		}
		if(command==='unzip')output=readFileSync(path.join(root,'.octafuse-update/bundle.json'),'utf8');
		save(state);if(output)child.stdout.emit('data',Buffer.from(output));child.emit('close',exitCode);
	});return child;
};
syncBuiltinESMExports();
globalThis.fetch=async(input,options={})=>{
	const url=new URL(input);const state=load();
	if(url.hostname==='api.github.com'&&url.pathname.includes('/commits/'))return Response.json({sha:state.task.sourceCommit});
	if(url.pathname.startsWith('/api/internal/updates/')){
		const message=JSON.parse(options.body);const action=url.pathname.split('/').at(-1);state.messages.push({action,...message});const task=state.task;
		if(action==='claim'){
			if(process.env.UPDATE_MODE==='install'&&task.record.mode==='prepare'){
				task.record.mode='install';task.record.state='running';task.record.step='queued';task.challenge='install-challenge';task.run=undefined;
			}
			task.run={id:message.runId,attempt:message.runAttempt,epoch:crypto.randomUUID()};task.record.owner='runner';
		}else if(action==='checkpoint')task.record.step=message.step;
		else if(action==='maintenance'){state.maintenance=message.enabled;task.record.maintenanceState=message.enabled?'enabled':'disabled';}
		else if(action==='complete'){
			if(message.outcome==='ready'){task.prepared=message.prepared;task.record.state='ready';task.record.step='awaiting_confirmation'}
			else{task.record.state=message.outcome;task.record.step=message.outcome==='succeeded'?'done':task.record.step;}
		}
		task.revision++;save(state);return Response.json({success:true,data:task});
	}
	if(url.pathname.endsWith('/update-health')||url.pathname==='/internal/update-health'){
		const kind=url.hostname==='admin.example.com'?'admin':'proxy';
		return Response.json({protocol:1,instance:'test',version:state.current[kind],commit:state.current[kind]==='2.22.1'?state.task.sourceCommit:'a'.repeat(40),versionId:state.active[kind].versionId,challenge:state.task.challenge,maintenance:state.maintenance,migrations:state.history});
	}
	if(url.hostname==='api.cloudflare.com'){
		let result;
		if(url.pathname.includes('/d1/database/')){
			const history=state.fault==='plan-drift'&&process.env.UPDATE_MODE==='install'?[...state.history,'9999_unknown.sql']:state.history;
			result=[{success:true,results:history.map(name=>({name}))}];
		}else{
			const kind=url.pathname.includes('/test-admin/')?'admin':'proxy';
			if(url.pathname.endsWith('/deployments'))result={deployments:[{id:state.active[kind].deploymentId,versions:[{version_id:state.active[kind].versionId,percentage:100}]}]};
			else if(url.pathname.endsWith('/versions'))result={items:[state.uploaded[kind]].filter(Boolean)};
			else if(url.pathname.endsWith('/settings'))result={bindings:[{type:'d1',name:'DB',id:state.config.d1Id}]};
			else if(url.pathname.includes('/versions/'))result={id:state.active[kind].versionId,resources:{bindings:[{type:'d1',name:'DB',id:state.config.d1Id}]},
				...(state.settingsChanged||(state.fault==='settings-drift'&&process.env.UPDATE_MODE==='install')?{changed:true}:{})};
			else throw Error('Unexpected platform fixture path');
		}return Response.json({success:true,result});
	}
	if(url.hostname==='api.github.com'&&url.pathname.includes('/artifacts/')){
		const bytes=readFileSync(path.join(root,'.octafuse-update/bundle.json'));
		if(url.pathname.endsWith('/zip'))return new Response(null,{status:302,headers:{location:'https://fixture.blob.core.windows.net/archive'}});
		return Response.json({expired:false,digest:`sha256:${digest(bytes)}`});
	}
	if(url.hostname==='fixture.blob.core.windows.net')return new Response(readFileSync(path.join(root,'.octafuse-update/bundle.json')));
	if(url.pathname==='/v1/chat/completions')return new Response('{}',{status:state.maintenance?503:401,headers:state.maintenance?{'X-OctaFuse-Maintenance':'1'}:{}});
	if(url.pathname==='/gateway/config')return new Response('<script src="/_next/static/app.js"></script>',{headers:{'content-type':'text/html'}});
	if(url.pathname==='/_next/static/app.js')return new Response('test',{headers:{'content-type':'application/javascript'}});
	throw Error(`Unexpected fixture request: ${url.origin}${url.pathname}`);
};
