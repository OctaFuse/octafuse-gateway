import { access, copyFile, lstat, mkdir, readFile, rename, rm, statfs, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { UPDATE_UUID, UPDATE_STEPS, STABLE_VERSION, UpdateError, type UpdateRecord } from './types';

export interface UpdateConfig { home: string; project: string; network: string; helperImage: string }
export function updateConfig(): UpdateConfig {
	const { OCTAFUSE_UPDATE_ENABLED: enabled, OCTAFUSE_UPDATE_HOME: home, OCTAFUSE_UPDATE_PROJECT: project,
		OCTAFUSE_UPDATE_NETWORK: network, OCTAFUSE_UPDATE_HELPER_IMAGE: helperImage } = process.env;
	if (process.env.OCTAFUSE_RUNTIME !== 'swarm' || process.env.OCTAFUSE_UPDATE_STRATEGY !== 'swarm-start-first' || enabled !== 'true' || process.platform !== 'linux' || !home || !/^\/[a-zA-Z0-9_./-]+$/.test(home) || path.resolve(home) !== home || home === '/' ||
		!project || !/^[a-z0-9][a-z0-9_-]{0,39}$/.test(project) || !network || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]+$/.test(network) ||
		!helperImage || !/^ghcr\.io\/octafuse\/octafuse-gateway-update(?::[a-zA-Z0-9_.-]+|@sha256:[a-f0-9]{64})$/.test(helperImage) || helperImage.endsWith(':latest')) {
		throw new UpdateError(409, 'UPDATE_NOT_AVAILABLE', 'Docker update integration is not configured for this deployment.');
	}
	return { home, project, network, helperImage };
}
export function taskDir(config: UpdateConfig, id: string) {
	if (!UPDATE_UUID.test(id)) throw new UpdateError(400, 'UPDATE_INVALID_REQUEST', 'Invalid update UUID.');
	return path.join(config.home, 'updates', id);
}
export async function atomicJson(file: string, value: unknown) {
	const temp = `${file}.${randomUUID()}.tmp`;
	await writeFile(temp, JSON.stringify(value, null, 2), { mode: 0o600, flag: 'wx' });
	await rename(temp, file);
}
export async function readJson<T>(file: string): Promise<T | null> {
	try { return JSON.parse(await readFile(file, 'utf8')) as T; }
	catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw new UpdateError(409, 'UPDATE_RESULT_UNKNOWN', 'Update result cannot be confirmed. Inspect the host update directory.'); }
}
export async function activeLock(config: UpdateConfig): Promise<{ updateId: string | null } | null> {
	try { await lstat(path.join(config.home, 'updates/active.lock')); }
	catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
	const lock = await readJson<{ updateId: string; kind?: string }>(path.join(config.home, 'updates/active.lock/owner.json'));
	return { updateId: lock && lock.kind !== 'maintenance' && UPDATE_UUID.test(lock.updateId) ? lock.updateId : null };
}
export async function acquireLock(config: UpdateConfig, id: string, kind: 'update' | 'maintenance' = 'update') {
	await mkdir(path.join(config.home, 'updates'), { recursive: true, mode: 0o700 });
	try { await mkdir(path.join(config.home, 'updates/active.lock'), { mode: 0o700 }); }
	catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
		const lock = await activeLock(config);
		throw new UpdateError(409, 'UPDATE_IN_PROGRESS', 'An update or unresolved update lock already exists.', lock?.updateId ?? undefined);
	}
	await atomicJson(path.join(config.home, 'updates/active.lock/owner.json'), { updateId: id, epoch: randomUUID(), kind });
}

/** The guard and the actual DB write share the updater's cross-process mutex. */
export async function withMaintenanceLock<T>(config: UpdateConfig, write: () => Promise<T>): Promise<T> {
	const id = randomUUID();
	try { await acquireLock(config, id, 'maintenance'); }
	catch (error) {
		if (error instanceof UpdateError && error.code === 'UPDATE_IN_PROGRESS') throw new UpdateError(409, 'UPDATE_OWNS_MAINTENANCE', 'An update or maintenance operation owns this deployment.', error.updateId);
		throw error;
	}
	try { return await write(); }
	finally { await releaseLock(config, id); }
}
export async function releaseLock(config: UpdateConfig, id: string) {
	const owner = await readJson<{ updateId: string; epoch: string }>(path.join(config.home, 'updates/active.lock/owner.json'));
	if (owner?.updateId !== id) return;
	await rm(path.join(config.home, 'updates/active.lock'), { recursive: true });
}
export async function writeStatus(config: UpdateConfig, record: UpdateRecord) {
	if ((await activeLock(config))?.updateId !== record.updateId) throw new UpdateError(409, 'UPDATE_IN_PROGRESS', 'This deployment is owned by another or unresolved execution.');
	await atomicJson(path.join(taskDir(config, record.updateId), 'status.json'), record);
}
export async function latestUpdate(config: UpdateConfig) {
	return (await readJson<{ updateId: string }>(path.join(config.home, 'updates/latest.json')))?.updateId;
}
export async function readStatus(config: UpdateConfig, id: string): Promise<UpdateRecord> {
	const dir = taskDir(config, id);
	if (!await readJson(path.join(dir, 'request.json'))) throw new UpdateError(404, 'UPDATE_NOT_FOUND', 'Update not found.');
	const status = await readJson<UpdateRecord>(path.join(dir, 'status.json'));
	if (!status || status.updateId !== id || !['running', 'ready', 'failed', 'succeeded'].includes(status.state) ||
		!UPDATE_STEPS.includes(status.step) || !STABLE_VERSION.test(status.targetVersion) || typeof status.startedAt !== 'string' ||
		!['enabled', 'disabled', 'unknown'].includes(status.maintenanceState) || !['admin', 'helper'].includes(status.owner) ||
		(status.state === 'succeeded' && status.maintenanceState !== 'disabled') ||
		(status.state === 'ready' && (status.step !== 'awaiting_confirmation' || !status.preparedFingerprint || !status.expiresAt))) {
		throw new UpdateError(409, 'UPDATE_RESULT_UNKNOWN', 'Update result cannot be confirmed. Inspect the host update directory.');
	}
	return status;
}
export const deploymentFileNames = ['swarm.json', 'images.current.yml', 'secrets/database.env'];
export async function deploymentFingerprint(config: UpdateConfig) {
	const values = await Promise.all(deploymentFileNames.map(async (name) => [name, createHash('sha256').update(await readFile(path.join(/* turbopackIgnore: true */ config.home, name))).digest('hex')]));
	return createHash('sha256').update(JSON.stringify(values)).digest('hex');
}
export interface PreparedUpdate {
	protocol: 3; updateId: string; previousVersion: string; targetVersion: string; images: string[];
	configFingerprint: string; serviceFingerprint: string;
	plan: { driver: 'postgres' | 'mysql'; pendingFiles: string[]; planFingerprint: string };
	preparedAt: string; expiresAt: string; fingerprint: string;
}
export async function preparedUpdate(config: UpdateConfig, id: string): Promise<PreparedUpdate> {
	const result = await readJson<PreparedUpdate>(path.join(taskDir(config, id), 'prepared.json'));
	if (!result) throw new UpdateError(409, 'UPDATE_PREPARATION_REQUIRED', 'Download and prepare the update first.');
	const { fingerprint, ...data } = result;
	if (data.protocol !== 3 || data.updateId !== id || fingerprint !== createHash('sha256').update(JSON.stringify(data)).digest('hex')) throw new UpdateError(409, 'UPDATE_PREPARATION_REQUIRED', 'Prepared result cannot be verified. Prepare again.');
	return result;
}
export async function checkFiles(config: UpdateConfig) {
	for (const name of ['', 'secrets', 'updates']) {
		const stat = await lstat(path.join(/* turbopackIgnore: true */ config.home, name));
		if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o077)) throw new Error('Deployment and state directories must have mode 0700');
	}
	for (const name of [...deploymentFileNames, 'secrets/update-admin-key']) {
		// These are runtime host mounts, never build inputs for Next standalone.
		const file = path.join(/* turbopackIgnore: true */ config.home, name);
		const stat = await lstat(file);
		if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o077)) {
			throw new Error('Deployment files must be regular files; credentials must have mode 0600.');
		}
		await access(file, constants.R_OK);
	}
	await access(config.home, constants.W_OK);
	try {
		const file = path.join(config.home, 'secrets/registry-config.json');
		const stat = await lstat(file);
		if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o077)) throw new Error('Registry credentials must have mode 0600');
		const credentials = JSON.parse(await readFile(file, 'utf8'));
		if (credentials.credsStore || Object.keys(credentials.credHelpers || {}).length) throw new Error('External registry credential helpers are unsupported');
	} catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
	const space = await statfs(config.home);
	if (space.bavail * space.bsize < 100 * 1024 * 1024) throw new Error('Insufficient update directory space.');
}
export async function updateKey(config: UpdateConfig) { return (await readFile(path.join(config.home, 'secrets/update-admin-key'), 'utf8')).trim(); }
export async function snapshotFiles(config: UpdateConfig, id: string) {
	await copyFile(path.join(config.home, 'images.current.yml'), path.join(taskDir(config, id), 'images.previous.yml'));
}
export async function currentImages(config: UpdateConfig): Promise<Record<string, string>> {
	const raw = await readFile(path.join(config.home, 'images.current.yml'), 'utf8');
	let entries: Record<string, { image: string }>;
	try { entries = JSON.parse(raw).services; }
	catch {
		// Accept the documented minimal YAML format only, without interpolation or extra configuration.
		entries = {};
		let service = '';
		for (const line of raw.split(/\r?\n/).filter((s) => s.trim() && !s.trim().startsWith('#'))) {
			if (line === 'services:') continue;
			const name = /^  (gateway-proxy|gateway-admin|migrate):$/.exec(line);
			if (name) { service = name[1]; if (entries[service]) throw new Error('Duplicate image service'); entries[service] = { image: '' }; continue; }
			const image = /^    image: ['"]?([^\s'"$]+)['"]?\s*$/.exec(line);
			if (!image || !service || entries[service].image) throw new Error('Use the documented minimal images.current.yml format');
			entries[service].image = image[1];
		}
	}
	const result: Record<string, string> = {};
	for (const service of ['gateway-proxy', 'gateway-admin', 'migrate']) {
		const image = entries?.[service]?.image;
		const repo = `ghcr.io/octafuse/octafuse-gateway-${service.replace('gateway-', '')}`;
		if (typeof image !== 'string') throw new Error('Current component image missing');
		const tag = image.startsWith(`${repo}:v`) && STABLE_VERSION.test(image.slice(repo.length + 1));
		const digest = image.startsWith(`${repo}@sha256:`) && /^[a-f0-9]{64}$/.test(image.slice(repo.length + 8));
		if (!tag && !digest) throw new Error('Current images must use fixed official versions or digests');
		result[service] = image;
	}
	return result;
}
