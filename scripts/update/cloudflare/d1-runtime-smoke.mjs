// Local workerd + D1 only. No Cloudflare account, upstream model or network deployment is used.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { signUpdateRequest } from '../../../packages/core/src/lib/update-control.ts';
const root=fileURLToPath(new URL('../../../',import.meta.url));
const store=path.join(root,'packages/admin/lib/updates/cloudflare-update-store.ts').replaceAll('\\','/');
const health=path.join(root,'packages/core/src/lib/update-health.ts').replaceAll('\\','/');
const source=`import {CloudflareUpdateStore} from ${JSON.stringify(store)};
import {handleUpdateHealth} from ${JSON.stringify(health)};
export default {async fetch(request,env){
 const url=new URL(request.url);const db=env.DB;
 if(url.pathname==='/setup'){await db.exec('CREATE TABLE system_config(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT); CREATE TABLE d1_migrations(id INTEGER PRIMARY KEY,name TEXT);');await db.prepare('INSERT INTO system_config(key,value) VALUES (?,?)').bind('MAINTENANCE_MODE','{"enabled":false}').run();return new Response('ok')}
 if(url.pathname==='/probe')return handleUpdateHealth(request,{db,instance:'local',secret:env.SECRET,version:'test'});
 const store=new CloudflareUpdateStore(db,'local');
 if(url.pathname==='/state')return Response.json((await store.load()).value);
 try{await store.mutate(c=>{if(c.active)throw Error('occupied');const id=url.searchParams.get('id');c.active={id,mode:'prepare'};c.latest=id;c.tasks[id]={challenge:'local-original-database',revision:0,record:{state:'running'}}});return new Response('claimed')}
 catch{return new Response('occupied',{status:409})}
}};`;
const output=await build({stdin:{contents:source,resolveDir:root,loader:'ts'},tsconfig:path.join(root,'packages/admin/tsconfig.json'),bundle:true,format:'esm',platform:'browser',write:false});
const secret='local-only-'.repeat(4);
const mf=new Miniflare({...convertV4MiniflareOptions({cf:false,workers:[{name:'local-update',modules:true,script:output.outputFiles[0].text,d1Databases:{DB:'local-update-test'},bindings:{SECRET:secret},compatibilityDate:'2025-11-25',compatibilityFlags:['nodejs_compat']}]}),enableDevRegistry:false});
try{
 assert.equal((await mf.dispatchFetch('http://local/setup')).status,200);
 const ids=['12345678-1234-4123-8123-123456789abc','12345678-1234-4123-8123-123456789abd'];
 const responses=await Promise.all(ids.map(id=>mf.dispatchFetch(`http://local/claim?id=${id}`,{method:'POST'})));
 assert.equal(responses.filter(r=>r.status===200).length,1);assert.equal(responses.filter(r=>r.status===409).length,1);
 const state=await(await mf.dispatchFetch('http://local/state')).json();
 const body=JSON.stringify({updateId:state.latest});const signed=await signUpdateRequest(secret,'POST','/probe','local',body);
 const response=await mf.dispatchFetch('http://local/probe',{method:'POST',headers:signed,body});assert.equal(response.status,200);
 assert.equal((await response.json()).challenge,'local-original-database');
 const db=await mf.getD1Database('DB');await db.prepare("DELETE FROM system_config WHERE key='MAINTENANCE_MODE'").run();
 assert.equal((await mf.dispatchFetch('http://local/probe',{method:'POST',headers:signed,body})).status,503);
 console.log('workerd/D1: concurrent claims are exclusive; signed own-binding probe works; unreadable maintenance fails closed');
}finally{await mf.dispose()}
