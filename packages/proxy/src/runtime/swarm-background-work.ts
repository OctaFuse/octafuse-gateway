import { MAX_DRAIN_SECONDS } from '@octafuse/core/lib/client-abort-policy';

// A disconnected stream can keep collecting usage for the full configured
// cancellation window. Leave time for the final accounting write as well.
export const SWARM_ACCOUNTING_TIMEOUT_MS = MAX_DRAIN_SECONDS * 1000 + 15_000;

let tracking = false;
const pending = new Set<Promise<unknown>>();
export function enableSwarmBackgroundTracking() { tracking = true; }
export function trackSwarmBackgroundWork(task: Promise<unknown>) {
	if (!tracking) return;
	pending.add(task);
	void task.then(() => pending.delete(task), () => pending.delete(task));
}
export async function drainSwarmBackgroundWork(timeoutMs = SWARM_ACCOUNTING_TIMEOUT_MS) {
	const end = Date.now() + timeoutMs;
	while (pending.size && Date.now() < end) {
		await Promise.race([Promise.allSettled([...pending]), new Promise(r => setTimeout(r, Math.min(50, end - Date.now())))]);
	}
	if (pending.size) throw new Error('Background accounting did not finish before the shutdown deadline');
}
