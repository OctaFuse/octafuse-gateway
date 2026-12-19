import type { D1Database } from '@cloudflare/workers-types';
import { UPDATE_CACHE_KEY } from '@octafuse/core/lib/update-control';
import { selectStableRelease, compareVersions } from './release-source';
import { adminAppVersion } from '../app-version';
import { officialUpgradeMode, resolveOfficialRelease } from './cloudflare-release-source';
import type { StableRelease } from './types';
interface Cache { release: StableRelease | null; checkedAt: string | null; lastAttemptAt: string | null; error: string | null; etag?: string; next: number; lease: number; failures: number; baselineVersion?: string }
const empty = (): Cache => ({ release: null, checkedAt: null, lastAttemptAt: null, error: null, next: 0, lease: 0, failures: 0 });
export async function cloudflareReleaseStatus(database: D1Database) {
	const db = database.withSession ? database.withSession('first-primary') : database;
	const row = await db.prepare('SELECT value FROM system_config WHERE key=?').bind(UPDATE_CACHE_KEY).first<{ value: string }>();
	let cache: Cache;
	try { cache = row ? JSON.parse(row.value) : empty(); if (!Number.isFinite(cache.next) || !Number.isFinite(cache.lease)) throw new Error(); } catch { cache = empty(); }
	if (cache.baselineVersion !== adminAppVersion) cache = { ...cache, next: 0, error: null,
		release: cache.release ? { ...cache.release, installationMode: undefined } : null };
	const response = (value: Cache) => ({ availableRelease: value.release, checkedAt: value.checkedAt, lastAttemptAt: value.lastAttemptAt,
		checkError: value.error || (!value.checkedAt ? 'Version check is pending. Retry shortly.' : null), retryAfterSeconds: Math.max(0, Math.ceil((value.next - Date.now()) / 1000)) });
	if (cache.next > Date.now() || cache.lease > Date.now()) return response(cache);
	const claimed: Cache = { ...cache, lease: Date.now() + 45_000, lastAttemptAt: new Date().toISOString(), baselineVersion: adminAppVersion };
	const raw = JSON.stringify(claimed);
	const result = await (row ? db.prepare('UPDATE system_config SET value=? WHERE key=? AND value=?').bind(raw, UPDATE_CACHE_KEY, row.value)
		: db.prepare('INSERT INTO system_config(key,value) VALUES (?,?) ON CONFLICT(key) DO NOTHING').bind(UPDATE_CACHE_KEY, raw)).run();
	if (!result.meta.changes) return response(cache);
	try {
		const upstream = await fetch('https://api.github.com/repos/OctaFuse/octafuse-gateway/releases?per_page=100', { redirect: 'manual', signal: AbortSignal.timeout(5000),
			headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Octafuse-Update', ...(cache.etag ? { 'If-None-Match': cache.etag } : {}) } });
		if (upstream.status !== 304 || !cache.release) {
			if (!upstream.ok) { if ([403, 429].includes(upstream.status)) claimed.next = Math.max(Date.now() + 60_000, Number(upstream.headers.get('X-RateLimit-Reset')) * 1000 || 0, Date.now() + (Number(upstream.headers.get('Retry-After')) || 60) * 1000); throw new Error(); }
			claimed.release = selectStableRelease(await upstream.json());
			if (!claimed.release) throw new Error();
			claimed.etag = upstream.headers.get('ETag') ?? undefined;
		}
		if (claimed.release && compareVersions(claimed.release.version, adminAppVersion) > 0) {
			const commit = await resolveOfficialRelease(claimed.release.version);
			claimed.release = { ...claimed.release, installationMode: await officialUpgradeMode(commit, adminAppVersion, claimed.release.version) };
		}
		claimed.checkedAt = new Date().toISOString(); claimed.error = null; claimed.next = Date.now() + 600_000; claimed.failures = 0;
	} catch { claimed.error = 'Unable to check official stable releases.'; claimed.next = Math.max(claimed.next, Date.now() + Math.min(600_000, 60_000 * 2 ** Math.min(claimed.failures++, 4))); }
	claimed.lease = 0;
	await db.prepare('UPDATE system_config SET value=? WHERE key=? AND value=?').bind(JSON.stringify(claimed), UPDATE_CACHE_KEY, raw).run();
	return response(claimed);
}
