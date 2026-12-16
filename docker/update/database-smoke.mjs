// Opt-in isolated Docker smoke: never uses the repository .env or a production database.
// Build proxy/migrate images first, then: node docker/update/database-smoke.mjs
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const proxyImage = process.env.UPDATE_SMOKE_PROXY_IMAGE || 'octafuse-proxy:issue-300-test';
const migrateImage = process.env.UPDATE_SMOKE_MIGRATE_IMAGE || 'octafuse-migrate:issue-300-test';
const adminImage = process.env.UPDATE_SMOKE_ADMIN_IMAGE || 'octafuse-admin:issue-300-test';
const version = JSON.parse(await readFile(new URL('../../packages/admin/package.json', import.meta.url), 'utf8')).version;
const prefix = `octafuse-update-smoke-${randomUUID().slice(0, 8)}`;
const network = `${prefix}-net`;
const containers = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function docker(args, { allowFailure = false, timeout = 120_000 } = {}) {
	return new Promise((resolve, reject) => {
		const child = spawn('docker', args, { stdio: ['ignore', 'pipe', 'pipe'] });
		let stdout = ''; let stderr = '';
		const timer = setTimeout(() => child.kill('SIGKILL'), timeout);
		child.stdout.on('data', (s) => { stdout += s; }); child.stderr.on('data', (s) => { stderr += s; });
		child.on('error', reject);
		child.on('close', (code) => { clearTimeout(timer); if (code !== 0 && !allowFailure) reject(new Error(`Isolated Docker smoke failed (${args[0]}): ${stderr.slice(0, 2500)}`)); else resolve({ code, stdout: stdout.trim() }); });
	});
}
async function ready(args) {
	for (let i = 0; i < 60; i++) {
		if ((await docker(args, { allowFailure: true, timeout: 5000 })).code === 0) return;
		await sleep(1000);
	}
	throw new Error('Isolated database readiness timeout');
}
try {
	await docker(['network', 'create', network]);
	for (const driver of (process.env.UPDATE_SMOKE_DRIVER ? [process.env.UPDATE_SMOKE_DRIVER] : ['postgres', 'mysql'])) {
		if (!['postgres', 'mysql'].includes(driver)) throw new Error('Unsupported smoke database');
		const db = `${prefix}-${driver}`;
		const proxy = `${db}-proxy`;
		const admin = `${db}-admin`;
		containers.push(db, proxy, admin);
		const environment = driver === 'postgres' ? ['-e', 'POSTGRES_USER=gateway', '-e', 'POSTGRES_PASSWORD=fixture-only', '-e', 'POSTGRES_DB=gateway']
			: ['-e', 'MYSQL_ROOT_PASSWORD=fixture-only', '-e', 'MYSQL_DATABASE=gateway', '-e', 'MYSQL_USER=gateway', '-e', 'MYSQL_PASSWORD=fixture-only'];
		await docker(['run', '--rm', '-d', '--name', db, '--network', network, '--tmpfs', driver === 'postgres' ? '/var/lib/postgresql/data' : '/var/lib/mysql', ...environment,
			driver === 'postgres' ? 'postgres:16-alpine' : 'mysql:8.4', ...(driver === 'mysql' ? ['--character-set-server=utf8mb4', '--collation-server=utf8mb4_unicode_ci'] : [])]);
		await ready(['exec', db, ...(driver === 'postgres' ? ['pg_isready', '-U', 'gateway', '-d', 'gateway'] : ['mysqladmin', '--host=127.0.0.1', '--protocol=TCP', '--user=gateway', '--password=fixture-only', 'ping'])]);
		const connection = driver === 'postgres' ? `postgres://gateway:fixture-only@${db}:5432/gateway` : `mysql://gateway:fixture-only@${db}:3306/gateway`;
		const env = ['-e', `DATABASE_DRIVER=${driver}`, '-e', `DATABASE_URL=${connection}`];
		const migrate = () => docker(['run', '--rm', '--network', network, ...env, migrateImage]);
		const plan = () => docker(['run', '--rm', '--network', network, ...env, '--entrypoint', 'node', migrateImage, '/app/packages/core/dist/migrate/cli.js', '--driver', driver, '--plan', '--format', 'json'], { allowFailure: true, timeout: 15_000 });
		assert.notEqual((await plan()).code, 0, 'Missing migration history must fail instead of being created by plan');
		await migrate();
		const planned = await plan();
		assert.equal(planned.code, 0); assert.deepEqual(JSON.parse(planned.stdout).pendingFiles, []);
		const sql = (query) => docker(['exec', db, ...(driver === 'postgres' ? ['psql', '-U', 'gateway', '-d', 'gateway', '-v', 'ON_ERROR_STOP=1', '-tAc', `SET search_path=octafuse_gateway,public; ${query}`]
			: ['mysql', '--user=root', '--password=fixture-only', '--database=gateway', '--batch', '--skip-column-names', '-e', query])]);
		const set = (key, value) => sql(driver === 'postgres' ? `INSERT INTO system_config (key,value) VALUES ('${key}','${value}') ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value;`
			: `INSERT INTO system_config (\`key\`,value) VALUES ('${key}','${value}') ON DUPLICATE KEY UPDATE value=VALUES(value);`);
		await set('UPDATE_SMOKE_SENTINEL', 'unchanged');
		await migrate();
		assert.match((await sql(driver === 'postgres' ? "SELECT value FROM system_config WHERE key='UPDATE_SMOKE_SENTINEL'" : "SELECT value FROM system_config WHERE `key`='UPDATE_SMOKE_SENTINEL'")).stdout, /unchanged/);
		await docker(['run', '--rm', '-d', '--name', admin, '--network', network, ...env, '-e', 'ADMIN_USERNAME=smoke', '-e', 'ADMIN_PASSWORD=fixture-only', adminImage]);
		await ready(['exec', admin, 'node', '-e', "fetch('http://127.0.0.1:8789/api/auth/check').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]);
		const apiResult = await docker(['exec', admin, 'node', '-e', `(async()=>{
			const origin='http://127.0.0.1:8789';
			const login=await fetch(origin+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json',Origin:origin},body:JSON.stringify({username:'smoke',password:'fixture-only'})});
			if(!login.ok)throw Error('test login failed');
			const cookie=login.headers.get('set-cookie')?.split(';')[0];
			const status=await fetch(origin+'/api/admin/updates/status',{headers:{Cookie:cookie}});
			const result=await status.json();
			if(!status.ok||!result.success||result.data.enabled!==false||result.data.adminVersion!==${JSON.stringify(version)}||status.headers.get('cache-control')!=='no-store')throw Error('standalone update API failed');
			const maintenance=await fetch(origin+'/api/admin/maintenance',{headers:{Cookie:cookie}});
			if(!maintenance.ok||(await maintenance.json()).success!==true)throw Error('standalone maintenance failed');
			console.log('admin:ok');
		})().catch(()=>{console.error('admin:failed');process.exit(1)})`]);
		assert.equal(apiResult.stdout, 'admin:ok');
		await set('MAINTENANCE_MODE', '{"enabled":true}');
		await docker(['run', '--rm', '-d', '--name', proxy, '--network', network, ...env, proxyImage]);
		const check = (allowFailure = false) => docker(['exec', proxy, 'node', '/app/docker/check-update-db.mjs'], { allowFailure, timeout: 15_000 });
		assert.equal((await check()).stdout, 'database:ok maintenance:true');
		const health = async () => JSON.parse((await docker(['exec', proxy, 'node', '-e', "fetch('http://127.0.0.1:8787/health').then(r=>r.json()).then(j=>console.log(JSON.stringify(j)))"])).stdout);
		assert.equal((await health()).maintenance, true);
		await set('MAINTENANCE_MODE', '{"enabled":false}');
		assert.equal((await check()).stdout, 'database:ok maintenance:false');
		for (let i = 0; i < 10 && (await health()).maintenance; i++) await sleep(1000);
		assert.notEqual((await health()).maintenance, true);
		await sql(driver === 'postgres' ? "DELETE FROM system_config WHERE key='MAINTENANCE_MODE'" : "DELETE FROM system_config WHERE `key`='MAINTENANCE_MODE'");
		assert.notEqual((await check(true)).code, 0, 'Missing config must not become disabled');
		await docker(['stop', db]);
		assert.notEqual((await check(true)).code, 0, 'Database failure must not become successful recovery');
		console.log(`${driver}: standalone admin API works; migrations repeat safely; actual proxy reads enabled/disabled; missing config and database failure reject`);
		await docker(['rm', '-f', proxy], { allowFailure: true });
	}
} finally {
	for (const name of containers) await docker(['rm', '-f', name], { allowFailure: true });
	await docker(['network', 'rm', network], { allowFailure: true });
}
