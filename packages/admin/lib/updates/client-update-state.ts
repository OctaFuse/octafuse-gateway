import type { UpdateRecord, UpdateStatus } from './types';

/** Release discovery deliberately omits execution state. Never erase a live operation with it. */
export function mergeReleaseDiscovery(current: UpdateStatus | null, discovered: UpdateStatus): UpdateStatus {
	if (!current) return discovered;
	return { ...current, ...discovered, update: current.update, locked: current.locked, activeUpdateId: current.activeUpdateId };
}

export function isPreparedUpdate(update: UpdateRecord | null | undefined, now = Date.now()): boolean {
	return update?.state === 'ready' && update.step === 'awaiting_confirmation'
		&& /^[a-f0-9]{64}$/.test(update.preparedFingerprint ?? '')
		&& Date.parse(update.expiresAt ?? '') > now;
}

/** Kept separate from downloading: an available release can never constitute installation consent. */
export function canConfirmInstallation(update: UpdateRecord | null | undefined, consent: {
	backup: boolean; downtime: boolean; takeoverRequired: boolean; takeover: boolean;
}, now = Date.now()): boolean {
	return isPreparedUpdate(update, now) && consent.backup && consent.downtime && (!consent.takeoverRequired || consent.takeover);
}
