export const UPDATE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const STABLE_VERSION = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
export function newUpdateId(): string {
	if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
	const bytes = crypto.getRandomValues(new Uint8Array(16));
	bytes[6] = (bytes[6] & 15) | 64; bytes[8] = (bytes[8] & 63) | 128;
	const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
export const UPDATE_STEPS = ['preparing', 'prechecking', 'pulling', 'planning', 'awaiting_confirmation', 'install_prechecking', 'enabling_maintenance', 'stopping', 'migrating', 'starting', 'verifying', 'disabling_maintenance', 'confirming_recovery', 'done', 'queued', 'checking_source', 'building', 'uploading', 'activating', 'rolling_proxy', 'rolling_admin', 'observing'] as const;
export type UpdateStep = typeof UPDATE_STEPS[number];
export interface UpdateRecord {
	strategy?: 'swarm-start-first';
	updateId: string;
	previousVersion: string;
	targetVersion: string;
	state: 'running' | 'ready' | 'succeeded' | 'failed';
	mode?: 'prepare' | 'install';
	phase?: 'preparation' | 'confirmation' | 'cutover' | 'recovery';
	step: UpdateStep;
	maintenanceState: 'enabled' | 'disabled' | 'unknown';
	owner: 'admin' | 'helper' | 'runner';
	startedAt: string;
	finishedAt?: string;
	error: { code: string; message: string } | null;
	helperContainerId?: string;
	migrationContainerId?: string;
	executionUncertain?: boolean;
	manualReviewRequired?: boolean;
	preparedFingerprint?: string;
	preparedAt?: string;
	expiresAt?: string;
	pendingFiles?: string[];
	installationConfirmedAt?: string;
	maintenanceEnableRequestedAt?: string;
	maintenanceEnabledAt?: string;
	maintenanceDisabledAt?: string;
	recoveryConfirmedAt?: string;
	deploymentMode?: 'docker' | 'cloudflare';
}
export interface PrepareRequest { updateId: string; targetVersion: string }
export interface InstallRequest { installationConfirmed: true; backupConfirmed: true; downtimeConfirmed: true; maintenanceTakeoverConfirmed: boolean; preparedFingerprint: string }
export function validateSwarmInstallRequest(body: unknown): { installationConfirmed: true; backupConfirmed: true; rollingConfirmed: true; preparedFingerprint: string } {
	const b = body as Record<string, unknown> | null;
	if (!b || Array.isArray(b) || b.strategy !== 'swarm-start-first' || b.installationConfirmed !== true || b.backupConfirmed !== true || b.rollingConfirmed !== true || typeof b.preparedFingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(b.preparedFingerprint)) throw new UpdateError(400, 'UPDATE_INVALID_REQUEST', 'Explicit installation, backup and rolling update confirmation are required.');
	return { installationConfirmed: true, backupConfirmed: true, rollingConfirmed: true, preparedFingerprint: b.preparedFingerprint };
}
export const UPDATE_MAINTENANCE_INPUT = { enabled: true, message: 'System update in progress', messages: { zh: '系统更新中', en: 'System update in progress', ja: 'システム更新中', ko: '시스템 업데이트 중' }, block_admin_writes: true } as const;
export interface StableRelease { version: string; url: string; publishedAt?: string }
export interface UpdateStatus {
	strategy?: 'swarm-start-first';
	deploymentMode?: 'docker' | 'cloudflare' | 'unknown';
	executionProvider?: 'docker-helper' | 'github-actions' | null;
	preparationLevel?: 'uploaded' | null;
	manualUpdateUrl?: string;
	capabilities?: { prepare: boolean; install: boolean; observeLock: boolean };
	enabled: boolean;
	adminVersion: string;
	availableRelease: StableRelease | null;
	checkedAt: string | null;
	checkError: string | null;
	update: UpdateRecord | null;
	locked: boolean;
	activeUpdateId: string | null;
	availabilityError?: string;
	lastAttemptAt?: string | null;
	retryAfterSeconds?: number;
}
export class UpdateError extends Error {
	constructor(public status: number, public code: string, message: string, public updateId?: string) { super(message); }
}
export function validatePrepareRequest(body: unknown): PrepareRequest {
	const b = body as Partial<PrepareRequest> | null;
	if (!b || typeof b !== 'object' || Array.isArray(b) || typeof b.updateId !== 'string' || !UPDATE_UUID.test(b.updateId) || typeof b.targetVersion !== 'string' || !STABLE_VERSION.test(b.targetVersion)) throw new UpdateError(400, 'UPDATE_INVALID_REQUEST', 'A stable version and UUID are required.');
	return { updateId: b.updateId, targetVersion: b.targetVersion };
}
export function validateInstallRequest(body: unknown): InstallRequest {
	const b = body as Partial<InstallRequest> | null;
	if (!b || typeof b !== 'object' || Array.isArray(b) || b.installationConfirmed !== true || b.backupConfirmed !== true || b.downtimeConfirmed !== true || typeof b.preparedFingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(b.preparedFingerprint) || (b.maintenanceTakeoverConfirmed !== undefined && typeof b.maintenanceTakeoverConfirmed !== 'boolean')) throw new UpdateError(400, 'UPDATE_INVALID_REQUEST', 'Explicit installation, backup and downtime confirmation and the prepared fingerprint are required.');
	return { installationConfirmed: true, backupConfirmed: true, downtimeConfirmed: true, maintenanceTakeoverConfirmed: b.maintenanceTakeoverConfirmed === true, preparedFingerprint: b.preparedFingerprint };
}
