import { STABLE_VERSION, type StableRelease } from './types';

export function compareVersions(a: string, b: string): number {
	const left = a.replace(/^v/, '').split('.').map(BigInt);
	const right = b.replace(/^v/, '').split('.').map(BigInt);
	for (let i = 0; i < 3; i++) { if (left[i] !== right[i]) return left[i] > right[i] ? 1 : -1; }
	return 0;
}
export function selectStableRelease(rows: unknown): StableRelease | null {
	if (!Array.isArray(rows)) throw new Error('Invalid release response');
	const versions = rows.filter((r) => r && r.draft === false && r.prerelease === false && typeof r.tag_name === 'string' && STABLE_VERSION.test(r.tag_name))
		.map((r) => r.tag_name as string).sort((a, b) => compareVersions(b, a));
	const row = rows.find((r) => r?.tag_name === versions[0] && !r.draft && !r.prerelease);
	return versions[0] ? { version: versions[0], url: `https://github.com/OctaFuse/octafuse-gateway/releases/tag/${versions[0]}`, ...(typeof row?.published_at === 'string' ? { publishedAt: row.published_at } : {}) } : null;
}
let cached: StableRelease | null = null;
let checkedAt: string | null = null;
let checkError: string | null = null;
let expires = 0;
let pending: Promise<void> | null = null;
let retryAt = 0;
let failures = 0;
let etag: string | null = null;
let lastAttemptAt: string | null = null;
export async function releaseStatus(check = false) {
	if (check && Date.now() >= expires && Date.now() >= retryAt) {
		pending ??= (async () => {
			lastAttemptAt = new Date(Date.now()).toISOString();
			try {
				const response = await fetch('https://api.github.com/repos/OctaFuse/octafuse-gateway/releases?per_page=100', {
					headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'OctaFuse-Gateway-Update', ...(etag ? { 'If-None-Match': etag } : {}) }, signal: AbortSignal.timeout(5000), redirect: 'error',
				});
				if (response.status !== 304 || !cached) {
					if (!response.ok) {
						const seconds = Number(response.headers.get('Retry-After'));
						const reset = Number(response.headers.get('X-RateLimit-Reset')) * 1000;
						if (response.status === 429 || response.status === 403) retryAt = Math.max(Date.now() + 60_000, Number.isFinite(seconds) ? Date.now() + seconds * 1000 : 0, Number.isFinite(reset) ? reset : 0);
						throw new Error('Release check failed');
					}
					const release = selectStableRelease(await response.json());
					if (!release) throw new Error('No official stable release found');
					cached = release; etag = response.headers.get('ETag');
				}
				checkedAt = new Date(Date.now()).toISOString();
				checkError = null;
				expires = Date.now() + 600_000;
				failures = 0; retryAt = 0;
			} catch { checkError = 'Unable to check official stable releases.'; retryAt = Math.max(retryAt, Date.now() + Math.min(600_000, 60_000 * 2 ** Math.min(failures++, 4))); }
		})();
		try { await pending; } finally { pending = null; }
	}
	return { availableRelease: cached, checkedAt, checkError, lastAttemptAt, retryAfterSeconds: Math.max(0, Math.ceil((retryAt - Date.now()) / 1000)) };
}
