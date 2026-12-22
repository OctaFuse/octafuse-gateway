import type { AdminBindings } from '../admin-env';
import { adminAppVersion } from '../app-version';
import { BUSINESS_PROTOCOL, UPDATE_BUSINESS_KEY, UpdateBusinessStore, type BusinessState } from '@octafuse/core/lib/update-business';
import { CloudflareUpdateStore, type BusinessTransition } from './cloudflare-update-store';
import { COMPONENTS, type CloudflareTask } from './cloudflare-gradual-types';
import { UPDATE_UUID, UpdateError } from './types';

const denied = (message: string): never => { throw new UpdateError(409, 'UPDATE_BUSINESS_GUARD_REQUIRED', message); };
export async function initializeBusiness(env: AdminBindings, store: CloudflareUpdateStore, body: Record<string, unknown>) {
	if (env.OCTAFUSE_UPDATE_BUSINESS_PROTOCOL !== BUSINESS_PROTOCOL || body.firstDeploymentConfirmed !== true)
		denied('Only an explicitly confirmed first deployment with the business protocol can initialize a baseline.');
	const versions = body.versions as Record<string, string>;
	if (!versions || !COMPONENTS.every((k) => UPDATE_UUID.test(versions[k])) || versions.proxy === versions.admin ||
		versions.admin !== env.VERSION_METADATA?.id || !/^[a-f0-9]{40}$/.test(env.OCTAFUSE_BUILD_COMMIT ?? ''))
		denied('Exact first-deployment Worker identities and source evidence required.');
	const row = await store.db.prepare('SELECT value FROM system_config WHERE key=?').bind(UPDATE_BUSINESS_KEY).first<{ value: string }>();
	if (row) {
		const state = (await new UpdateBusinessStore(env.DB!, env.OCTAFUSE_UPDATE_INSTANCE!).load()).value;
		if (state.phase === 'open' && state.updateId === null && Object.keys(state.versions).length === 2 &&
			COMPONENTS.every((k) => state.versions[versions[k]]?.component === k)) return state;
		denied('A business baseline already exists; it cannot be reset or zeroed.');
	}
	const state: BusinessState = { protocol: 1, instance: env.OCTAFUSE_UPDATE_INSTANCE!, phase: 'open',
		updateId: null, configFrozen: false, versions: Object.fromEntries(COMPONENTS.map((component) =>
			[versions[component], { component, active: 0, configActive: 0 }])) };
	await store.mutate((c) => {
		if (c.active || Object.keys(c.tasks).length || c.live.length) denied('Initialize only a new deployment; existing evidence requires manual enrollment.');
		c.live = COMPONENTS.map((component) => ({ component, versionId: versions[component], contract: adminAppVersion, retireNotBefore: null }));
	}, undefined, undefined, { from: null, owner: null, patch: state });
	return state;
}

export async function taskBusinessTransition(env: AdminBindings, task: CloudflareTask,
	action: string, body: Record<string, unknown>): Promise<BusinessTransition | undefined> {
	if (action !== 'business-phase' && !(action === 'complete' && body.outcome !== 'ready')) return;
	if (task.prepared?.businessProtocol !== BUSINESS_PROTOCOL) {
		if (action === 'business-phase' || task.record.installationMode === 'offline') denied('A verified counter baseline is required.');
		return;
	}
	if (env.OCTAFUSE_UPDATE_BUSINESS_PROTOCOL !== BUSINESS_PROTOCOL) denied('Business protocol changed.');
	const s = (await new UpdateBusinessStore(env.DB!, env.OCTAFUSE_UPDATE_INSTANCE!).load()).value;
	const id = task.record.updateId, offline = task.record.installationMode === 'offline';
	if (Object.values(s.versions).some((v) => !Number.isSafeInteger(v.active))) denied('Unknown active work.');
	const candidates = Object.fromEntries(COMPONENTS.map((component) =>
		[task.prepared!.versions[component], { component, active: 0, configActive: 0 }]));
	if (action === 'complete') {
		if (s.updateId !== id) {
			// Safe finalization of an install stopped before it took business ownership.
			if (!offline && s.phase === 'open' && s.updateId === null && task.recoveryAction === 'finalize') return;
			denied('The task does not own business protection.');
		}
		if (offline && (s.phase !== 'verifying' || body.outcome !== 'succeeded' ||
			task.businessPhase !== 'verifying' || Object.values(s.versions).some((v) => v.active)))
			denied('Verify the exact candidate deployments under protection and finish all probes first.');
		return { from: s.phase, owner: id, idle: offline ? 'all' : s.configFrozen ? 'config' : undefined,
			patch: { phase: 'open', updateId: null, configFrozen: false } };
	}
	if (task.record.mode !== 'install' || !task.canAdvance || task.operations.some((o) => o.state !== 'confirmed'))
		denied('Business transitions require an authorized install without uncertain operations.');
	if (body.phase === 'begin') {
		if (s.phase !== 'open' || s.updateId !== null || Object.keys(s.versions).length + 2 > 64 ||
			!COMPONENTS.every((k) => s.versions[task.prepared!.original[k].versions[0].versionId]?.component === k))
			denied('The actual baseline is not enrolled or business evidence is full.');
		return { from: 'open', owner: null, patch: { phase: offline ? 'draining' : 'open', updateId: id,
			configFrozen: offline || task.prepared.profile === 'S1-bounded-d1', versions: candidates } };
	}
	if (s.updateId !== id) denied('Business protection belongs to another task.');
	if (body.phase === 'migrating') {
		if (offline ? s.phase !== 'draining' : s.phase !== 'open' || !s.configFrozen)
			denied('Close the required admission before migration.');
		const field = offline ? 'active' : 'configActive';
		if (Object.values(s.versions).some((v) => v[field])) denied('Old work has not finished.');
		return { from: s.phase, owner: id, idle: offline ? 'all' : 'config',
			patch: { phase: offline ? 'migrating' : 'open' } };
	}
	if (body.phase === 'verifying' && offline && s.phase === 'migrating' &&
		COMPONENTS.every((k) => task.deployments?.[k]?.versions.length === 1 &&
			task.deployments[k].versions[0].versionId === task.prepared!.versions[k] &&
			task.deployments[k].versions[0].percentage === 100))
		return { from: 'migrating', owner: id, idle: 'all', replaceVersions: true,
			patch: { phase: 'verifying', versions: candidates } };
	denied('Invalid business phase transition.');
}
