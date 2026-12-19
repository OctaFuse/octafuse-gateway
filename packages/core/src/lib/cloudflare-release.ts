/** Compact, append-only official release history. SQL stays in migrations-d1. */
export interface CloudflareReleaseEdge {
	from: string;
	to: string;
	mode: 'online' | 'offline';
}
const stable = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
function version(value: unknown): asserts value is string {
	if (typeof value !== 'string' || value.length > 64 || !stable.test(value))
		throw Error('Stable release history version required');
}
function compare(a: string, b: string) {
	const x = a.slice(1).split('.').map(BigInt), y = b.slice(1).split('.').map(BigInt);
	for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i] ? 1 : -1;
	return 0;
}
export function parseCloudflareReleaseHistory(manifest: unknown): CloudflareReleaseEdge[] {
	const m = manifest as { releaseSchema?: unknown; releases?: unknown } | null;
	if (m?.releaseSchema !== 1 || !Array.isArray(m.releases) || !m.releases.length || m.releases.length > 2048)
		throw Error('Complete cumulative release history required');
	const rows: CloudflareReleaseEdge[] = [];
	for (const value of m.releases) {
		if (!value || typeof value !== 'object' || Array.isArray(value) ||
			Object.keys(value).sort().join(',') !== 'from,mode,to') throw Error('Invalid release history entry');
		const { from, to, mode } = value;
		version(from); version(to);
		if (!['online', 'offline'].includes(mode) || compare(from, to) >= 0 ||
			(rows.length && rows.at(-1)!.to !== from)) throw Error('Missing or conflicting release history');
		rows.push({ from, to, mode });
	}
	return rows;
}
export function cloudflareUpgradeMode(manifest: unknown, current: string, target: string) {
	version(current); version(target);
	const rows = parseCloudflareReleaseHistory(manifest);
	if (rows.at(-1)!.to !== target || compare(current, target) >= 0)
		throw Error('History must end at the newer latest target');
	const start = rows.findIndex((r) => r.from === current);
	if (start < 0) throw Error('Current version is outside the supported release history');
	return rows.slice(start).some((r) => r.mode === 'offline') ? 'offline' : 'online';
}
export function assertCloudflareHistoryAppend(previous: unknown, next: unknown) {
	const before = parseCloudflareReleaseHistory(previous), after = parseCloudflareReleaseHistory(next);
	if (after.length <= before.length || JSON.stringify(after.slice(0, before.length)) !== JSON.stringify(before))
		throw Error('Published release history must be preserved unchanged');
}
