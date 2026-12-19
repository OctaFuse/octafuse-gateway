import type { CloudflareControl, CloudflareTask } from './cloudflare-gradual-types';
import { UpdateError } from './types';

// 16 SQL files + 8 rollout stages need fewer than 80 receipts. The remainder
// covers reconciliation, two rollback deployments, observations and finalization.
export const UPDATE_CAPACITY = {
	tasks: 16,
	live: 64,
	liveBytes: 32768,
	taskBytes: 65536,
	envelopeBytes: 196608,
	receipts: 192,
	operations: 64,
	recoveryReceipts: 32,
	recoveryOperations: 4,
	recoveryBytes: 16384,
} as const;
export const stateBytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

function full(message: string): never {
	throw new UpdateError(409, 'UPDATE_STATE_FULL', message);
}
export function isSafeSuccess(t: CloudflareTask) {
	return (
		t.record.state === 'succeeded' &&
		t.record.terminalOutcome === 'installed' &&
		t.record.rolloutState === 'complete' &&
		!t.record.executionUncertain &&
		!t.record.manualReviewRequired &&
		t.operations.every((o) => o.state === 'confirmed')
	);
}
/** Keep the final receipt for an identical lost-response retry; no execution can restart. */
export function compactSuccess(t: CloudflareTask) {
	if (!isSafeSuccess(t)) return;
	const final = t.receipts.at(-1);
	for (const key of Object.keys(t) as Array<keyof CloudflareTask>) {
		if (!['record', 'sourceCommit', 'configFingerprint', 'challenge', 'phaseRevision',
			'observationGeneration', 'receipts', 'operations'].includes(key)) Reflect.deleteProperty(t, key);
	}
	t.challenge = '';
	t.operations = [];
	t.receipts = final ? [final] : [];
}

/** Never retire live-version evidence or discard failed/uncertain/prepared work. */
export function cleanSafeHistory(c: CloudflareControl) {
	const successes = Object.entries(c.tasks).filter(([id, t]) => id !== c.active?.id && isSafeSuccess(t));
	for (const [, t] of successes) compactSuccess(t);
	const latestSuccess = successes.sort((a, b) =>
		(b[1].record.finishedAt ?? '').localeCompare(a[1].record.finishedAt ?? '')
	)[0]?.[0];
	const pressured = () => Object.keys(c.tasks).length > UPDATE_CAPACITY.tasks ||
		stateBytes({ ...c, live: [] }) + (c.active
			? UPDATE_CAPACITY.taskBytes - stateBytes(c.tasks[c.active.id]) : 0) > UPDATE_CAPACITY.envelopeBytes;
	for (const [id] of successes.reverse()) {
		if (!pressured()) break;
		if (id !== latestSuccess && id !== c.latest) delete c.tasks[id];
	}
}

/** Reserve both components before accepting installation, never halfway through rollout. */
export function reserveLiveVersions(c: CloudflareControl, versions: CloudflareControl['live']) {
	const union = [...c.live];
	for (const v of versions)
		if (!union.some((x) => x.component === v.component && x.versionId === v.versionId)) union.push(v);
	if (union.length > UPDATE_CAPACITY.live || stateBytes(union) > UPDATE_CAPACITY.liveBytes)
		full('Insufficient compatibility evidence capacity for both Workers; review retained versions first.');
}

export function reserveControlAction(t: CloudflareTask, action: string) {
	const recovering = t.recoveryAction === 'rollback';
	const startsWork = action === 'intent' && !recovering;
	const grows = ['claim', 'checkpoint', 'observe', 'intent', 'business-phase'].includes(action);
	const beginsRollback = action === 'recover' && t.recovery?.action === 'rollback';
	// A rollback authorization must fit recover + two intent/confirm/observe triples
	// + completion and a stop receipt. Each later intent still reserves its own tail.
	const reserve = beginsRollback ? 8 : startsWork || (grows && !recovering)
		? UPDATE_CAPACITY.recoveryReceipts : action === 'intent' ? 4
			: action === 'pause' || action === 'complete' ? 0 : 2;
	const receipts = UPDATE_CAPACITY.receipts - reserve;
	if (t.receipts.length >= receipts) full('Control receipt reserve exhausted; no new platform operation accepted.');
	if (beginsRollback && (t.operations.length > UPDATE_CAPACITY.operations - 2 ||
		stateBytes(t) > UPDATE_CAPACITY.taskBytes - 4096))
		full('Insufficient reserve for both rollback deployments and finalization.');
	if (action === 'intent' && t.operations.length >= UPDATE_CAPACITY.operations - (recovering ? 0 : UPDATE_CAPACITY.recoveryOperations))
		full('Platform operation reserve exhausted.');
	if (startsWork && stateBytes(t) > UPDATE_CAPACITY.taskBytes - UPDATE_CAPACITY.recoveryBytes)
		full('Task byte reserve exhausted before platform mutation.');
}
