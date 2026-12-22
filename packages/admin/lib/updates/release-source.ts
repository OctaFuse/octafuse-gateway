import { catalogFingerprint, fetchUpdateCatalog, releaseMode, type UpdatePlatform } from '@octafuse/core/lib/update-metadata';
import { adminAppVersion } from '../app-version';
import type { StableRelease } from './types';

export { compareReleaseVersions as compareVersions } from '@octafuse/core/lib/update-metadata';

type Result = { availableRelease: StableRelease | null; checkedAt: string | null; checkError: string | null; lastAttemptAt: string | null };
type Cache = { result: Result; next: number; pending?: Promise<void> };
const caches = new Map<string, Cache>();

export async function releaseStatus(check = false, platform: UpdatePlatform = 'docker') {
	const origin = process.env.OCTAFUSE_UPDATE_CATALOG_ORIGIN;
	const key = JSON.stringify([platform, origin]);
	let cache = caches.get(key);
	if (!cache) {
		cache = { next: 0, result: { availableRelease: null, checkedAt: null, checkError: null, lastAttemptAt: null } };
		caches.set(key, cache);
	}
	const entry = cache;
	if (check && Date.now() >= entry.next) {
		entry.pending ??= (async () => {
			entry.result.lastAttemptAt = new Date().toISOString();
			try {
				const catalog = await fetchUpdateCatalog(platform, { origin, current: adminAppVersion });
				entry.result.availableRelease = catalog.releases.length ? {
					version: catalog.latest, installationMode: releaseMode(catalog.releases),
					notes: catalog.releases, catalogFingerprint: await catalogFingerprint(catalog),
				} : null;
				entry.result.checkedAt = new Date().toISOString();
				entry.result.checkError = null;
				entry.next = Date.now() + 60_000;
			} catch {
				entry.result.checkError = 'Unable to check the update catalog.';
				entry.next = Date.now() + 15_000;
			}
		})();
		try { await entry.pending; } finally { delete entry.pending; }
	}
	return { ...entry.result, retryAfterSeconds: Math.max(0, Math.ceil((entry.next - Date.now()) / 1000)) };
}
