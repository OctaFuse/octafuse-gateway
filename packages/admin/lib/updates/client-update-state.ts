import type { UpdateRecord, UpdateStatus } from './types';

/** Release discovery deliberately omits execution state. Never erase a live operation with it. */
export function mergeReleaseDiscovery(current: UpdateStatus | null, discovered: UpdateStatus): UpdateStatus {
	if (!current) return discovered;
	return { ...current, ...discovered, update: current.update, locked: current.locked, activeUpdateId: current.activeUpdateId };
}

/** A different admin replica may have an empty/older process-local release cache. */
export function mergeExecutionStatus(current: UpdateStatus | null, polled: UpdateStatus): UpdateStatus {
	if (!current || polled.strategy !== 'workers-gradual') return polled;
	const time = (value?: string | null) => Date.parse(value || '') || 0;
	const currentTime = Math.max(time(current.checkedAt), time(current.lastAttemptAt));
	const polledTime = Math.max(time(polled.checkedAt), time(polled.lastAttemptAt));
	if (polledTime >= currentTime) return polled;
	return { ...polled, availableRelease: current.availableRelease, checkedAt: current.checkedAt, checkError: current.checkError,
		lastAttemptAt: current.lastAttemptAt, retryAfterSeconds: current.retryAfterSeconds };
}

export function isPreparedUpdate(update: UpdateRecord | null | undefined, now = Date.now()): boolean {
	return update?.state === 'ready' && update.step === 'awaiting_confirmation'
		&& /^[a-f0-9]{64}$/.test(update.preparedFingerprint ?? '')
		&& Date.parse(update.expiresAt ?? '') > now;
}

/** Kept separate from downloading: an available release can never constitute installation consent. */
export function canConfirmInstallation(update: UpdateRecord | null | undefined, consent: {
	backup: boolean; gradual: boolean; downtime?: boolean; manualHandling?: boolean;
}, now = Date.now()): boolean {
	return isPreparedUpdate(update, now) && consent.backup && (update?.installationMode === 'offline'
		? consent.downtime === true && consent.manualHandling === true : consent.gradual);
}
