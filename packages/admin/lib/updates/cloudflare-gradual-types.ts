import { UpdateError, UPDATE_UUID, type UpdateRecord } from './types';

export const HASH = /^[a-f0-9]{64}$/;
export const COMPONENTS = ['proxy', 'admin'] as const;
export type Component = (typeof COMPONENTS)[number];
export type RecoveryAction = 'observe' | 'resume' | 'rollback' | 'finalize';
export interface DeploymentEvidence {
	id: string;
	versions: Array<{ versionId: string; percentage: number }>;
}
export interface GradualPrepared {
	controlProtocol: 2;
	sourceCommit: string;
	configFingerprint: string;
	bundleDigest: string;
	profile: 'S0-code-only' | 'S1-bounded-d1' | 'S2-offline-d1';
	businessProtocol?: 'counter-v1';
	preparedAt: string;
	expiresAt: string;
	versions: Record<Component, string>;
	original: Record<Component, DeploymentEvidence>;
	planFingerprint: string;
	resourceDigest: string;
	liveFingerprint: string;
}
export interface Execution {
	executorId: string;
	executionId: string;
	epoch: string;
}
export interface Receipt {
	id: string;
	digest: string;
	revision: number;
	result: string;
}
export interface Operation {
	id: string;
	kind: 'upload' | 'migration' | 'deployment';
	digest: string;
	state: 'intent' | 'unknown' | 'confirmed';
	component?: Component;
	percentage?: number;
	evidenceDigest?: string;
}
export interface RecoveryAuthorization {
	id: string;
	action: RecoveryAction;
	recoveryMode: 'same-execution' | 'transfer';
	executionId: string;
	epoch: string;
	evidenceDigest: string;
	expiresAt: string;
	revision: number;
	sampleWaiver?: boolean;
}
export interface CloudflareTask {
	record: UpdateRecord;
	sourceCommit: string;
	configFingerprint: string;
	challenge: string;
	phaseRevision: number;
	observationGeneration: number;
	receipts: Receipt[];
	operations: Operation[];
	execution?: Execution;
	prepared?: GradualPrepared;
	confirmation?: { preparedFingerprint: string; confirmedAt: string };
	deployments?: Record<Component, DeploymentEvidence>;
	observationDigest?: string;
	recovery?: RecoveryAuthorization;
	recoveryAction?: RecoveryAction;
	canAdvance?: boolean;
	observations?: Partial<
		Record<Component, { digest: string; at: string; percentage: number; deploymentId: string }>
	>;
	sampleWaiverGeneration?: number;
	businessPhase?: 'draining' | 'migrating' | 'verifying' | 'frozen';
}
export interface LiveVersion {
	component: Component;
	versionId: string;
	contract: string;
	retireNotBefore: null | string;
}
export interface CloudflareControl {
	protocol: 2;
	instance: string;
	revision: number;
	latest: string | null;
	active: { id: string; mode: 'prepare' | 'install' } | null;
	tasks: Record<string, CloudflareTask>;
	live: LiveVersion[];
}
export function validateGradualInstall(body: unknown, mode: 'online' | 'offline' = 'online') {
	const b = body as Record<string, unknown> | null;
	if (
		!b ||
		Array.isArray(b) ||
		b.strategy !== 'workers-gradual' ||
		b.installationConfirmed !== true ||
		b.backupConfirmed !== true ||
		(mode === 'online' ? b.gradualConfirmed !== true : b.downtimeConfirmed !== true || b.manualHandlingConfirmed !== true) ||
		!HASH.test(String(b.preparedFingerprint))
	) {
		throw new UpdateError(
			400,
			'UPDATE_INVALID_REQUEST',
			'Explicit installation, backup and gradual release consent are required.'
		);
	}
	return { preparedFingerprint: String(b.preparedFingerprint), confirmedAt: new Date().toISOString() };
}
export function validateDeployment(value: DeploymentEvidence): void {
	if (
		!value ||
		!UPDATE_UUID.test(value.id) ||
		!Array.isArray(value.versions) ||
		value.versions.length < 1 ||
		value.versions.length > 2 ||
		new Set(value.versions.map((v) => v.versionId)).size !== value.versions.length ||
		value.versions.some(
			(v) =>
				!UPDATE_UUID.test(v.versionId) ||
				!Number.isFinite(v.percentage) ||
				v.percentage < 0 ||
				v.percentage > 100
		) ||
		Math.abs(value.versions.reduce((n, v) => n + v.percentage, 0) - 100) > 0.00001
	)
		throw new UpdateError(400, 'UPDATE_INVALID_EVIDENCE', 'Invalid deployment evidence.');
}
export function validatePrepared(value: GradualPrepared, task: CloudflareTask) {
	if (
		!value ||
		value.controlProtocol !== 2 ||
		(value.businessProtocol !== undefined && value.businessProtocol !== 'counter-v1') ||
		value.sourceCommit !== task.sourceCommit ||
		value.configFingerprint !== task.configFingerprint ||
		!['S0-code-only', 'S1-bounded-d1', 'S2-offline-d1'].includes(value.profile) ||
		(value.profile === 'S2-offline-d1' && (task.record.installationMode !== 'offline' || value.businessProtocol !== 'counter-v1')) ||
		(task.record.installationMode === 'offline' && value.profile !== 'S2-offline-d1') ||
		![value.bundleDigest, value.planFingerprint, value.resourceDigest, value.liveFingerprint].every((x) =>
			HASH.test(x)
		) ||
		!COMPONENTS.every((k) => UPDATE_UUID.test(value.versions?.[k])) ||
		Date.parse(value.preparedAt) > Date.now() + 120000 ||
		!Number.isFinite(Date.parse(value.preparedAt)) ||
		Date.parse(value.expiresAt) <= Date.now() ||
		Date.parse(value.expiresAt) - Date.parse(value.preparedAt) !== 86400000
	)
		throw new UpdateError(400, 'UPDATE_INVALID_EVIDENCE', 'Invalid prepared evidence.');
	for (const k of COMPONENTS) {
		validateDeployment(value.original[k]);
		if (value.original[k].versions.length !== 1 || value.original[k].versions[0].percentage !== 100)
			throw new UpdateError(409, 'UPDATE_BASELINE_SPLIT', 'Reconcile the existing deployment first.');
		if (value.versions[k] === value.original[k].versions[0].versionId)
			throw new UpdateError(409, 'UPDATE_INVALID_EVIDENCE', 'Prepared version must differ from the current version.');
	}
}
