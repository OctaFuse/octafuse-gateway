/**
 * Strict Mode immediately cleans up the first mount before replaying effects.
 * Only start the request if its effect still exists at the next microtask.
 */
export function deferQuery(load: () => void) {
	let cancelled = false;
	queueMicrotask(() => {
		if (!cancelled) load();
	});
	return () => {
		cancelled = true;
	};
}
