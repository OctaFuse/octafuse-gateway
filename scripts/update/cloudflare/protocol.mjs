import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
export const hash = value => createHash('sha256').update(value).digest('hex');
export function validateDeployment(value) {
	if (!value || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(value.instance) || !/^[a-f0-9]{32}$/.test(value.accountId) ||
		!/^[a-f0-9-]{36}$/i.test(value.d1Id) || !/^[\w-]{1,63}$/.test(value.d1Name) || !/^[\w-]{1,63}$/.test(value.proxyWorker) || !/^[\w-]{1,63}$/.test(value.adminWorker) || value.adminWorker === value.proxyWorker) throw Error('Invalid fixed deployment resources');
	for (const key of ['adminUrl', 'proxyUrl']) { const url = new URL(value[key]); if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw Error('Fixed HTTPS application origins required'); }
	const allowed=new Set(['compatibility_date','compatibility_flags','vars','routes','workers_dev','preview_urls','observability','limits','placement','logpush']);
	for (const config of [value.proxyConfig, value.adminConfig]) if (!config || Array.isArray(config) || Object.keys(config).some(key=>!allowed.has(key))) throw Error('Unsupported deployment configuration override');
	for(const kind of ['proxy','admin']){
		const cfg=value[`${kind}Config`];
		if(cfg.vars && (typeof cfg.vars!=='object'||Array.isArray(cfg.vars)||Object.entries(cfg.vars).some(([key,value])=>/SECRET|TOKEN|PASSWORD/i.test(key)||typeof value!=='string')))throw Error('Secrets cannot enter deployment vars');
	}
	if (!value.revision || !/^[\w.-]{1,80}$/.test(value.revision)) throw Error('Deployment revision required');
	return value;
}
export function validateReleaseManifest(value) {
	if (value?.controlProtocol !== 1 || value.automaticUpdate !== 'allowed' || value.d1Compatibility !== 'additive' || value.minimumControlProtocol !== 1) throw Error('This release requires manual deployment: no reviewed automatic D1 compatibility declaration');
}
export async function migrationFiles(directory) {
	const names = (await readdir(directory)).filter(name => /^\d+_[\w.-]+\.sql$/.test(name));
	if (!names.length) throw Error('Migration chain missing');
	// Current repository uses a flat numeric chain. Reject ambiguous/nested layouts rather than guess Wrangler rules.
	if ((await readdir(directory, { withFileTypes: true })).some(entry => entry.isDirectory() || (entry.name.endsWith('.sql') && !names.includes(entry.name)))) throw Error('Unsupported migration layout');
	names.sort((a,b) => parseInt(a,10)-parseInt(b,10) || a.localeCompare(b));
	if (new Set(names.map(name=>parseInt(name,10))).size !== names.length) throw Error('Ambiguous migration numbers');
	return Promise.all(names.map(async name => ({name,sha256:hash(await readFile(path.join(directory,name)))})));
}
export function buildD1Plan(files, history) {
	if (!Array.isArray(history) || history.some(name => typeof name !== 'string') || new Set(history).size !== history.length) throw Error('Invalid migration history');
	const known = files.map(file=>file.name); const applied = new Set(history);
	if (history.some(name=>!known.includes(name))) throw Error('Database is ahead of or incompatible with target');
	let pending=false;for(const name of known){if(!applied.has(name))pending=true;else if(pending)throw Error('Migration history is not a target prefix')}
	return {files,history:[...history].sort(),pendingFiles:known.filter(name=>!applied.has(name)),planFingerprint:hash(JSON.stringify({files,history:[...history].sort()}))};
}
export function activeDeployment(result) {
	const current=result.deployments?.[0];
	if (!current?.id || current.versions?.length!==1 || current.versions[0].percentage!==100) throw Error('A single 100% deployment is required');
	return {deploymentId:current.id,versionId:current.versions[0].version_id};
}
export function findUploadedVersion(versions, marker) {
	const found=versions.items?.filter(version=>version.annotations?.['workers/message']===marker);
	if(found?.length!==1 || !/^[a-f0-9-]{36}$/i.test(found[0].id))throw Error('Uploaded version cannot be uniquely identified');
	return found[0].id;
}
