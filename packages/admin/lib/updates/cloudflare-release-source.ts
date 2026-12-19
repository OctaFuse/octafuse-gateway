import { UpdateError, STABLE_VERSION } from './types';
import { cloudflareUpgradeMode } from '@octafuse/core/lib/cloudflare-release';
import { selectStableRelease } from './release-source';
/** Version discovery only: never dispatches or queries a CI execution. */
async function officialJson<T>(path: string): Promise<T> {
	const response = await fetch(`https://api.github.com/repos/OctaFuse/octafuse-gateway/${path}`, {
		headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Octafuse-Update' },
		redirect: 'manual',
		signal: AbortSignal.timeout(8000),
	});
	if (!response.ok)
		throw new UpdateError(503, 'UPDATE_SOURCE_UNAVAILABLE', 'Official release source unavailable.');
	return response.json() as Promise<T>;
}
export async function resolveOfficialRelease(version: string) {
	if (!STABLE_VERSION.test(version))
		throw new UpdateError(400, 'UPDATE_INVALID_REQUEST', 'Stable release required.');
	const release = await officialJson<{ draft: boolean; prerelease: boolean; tag_name: string }>(
		`releases/tags/${version}`
	);
	if (release.draft || release.prerelease || release.tag_name !== version)
		throw new UpdateError(400, 'UPDATE_INVALID_REQUEST', 'Official stable release required.');
	const commit = await officialJson<{ sha: string }>(`commits/${version}`);
	if (!/^[a-f0-9]{40}$/.test(commit.sha))
		throw new UpdateError(409, 'UPDATE_SOURCE_CHANGED', 'Release commit cannot be verified.');
	return commit.sha;
}

/** Deliberately uncached at admission: the UI discovery cache cannot authorize installation. */
export async function assertLatestOfficialRelease(version: string) {
	const latest = selectStableRelease(await officialJson<unknown>('releases?per_page=100'));
	if (!latest || latest.version !== version)
		throw new UpdateError(409, 'UPDATE_TARGET_SUPERSEDED', 'Prepare the latest official stable release again.');
}

export async function officialUpgradeMode(commit: string, current: string, target: string) {
	if (!/^[a-f0-9]{40}$/.test(commit))
		throw new UpdateError(409, 'UPDATE_SOURCE_CHANGED', 'Exact release commit required.');
	const r = await fetch(`https://raw.githubusercontent.com/OctaFuse/octafuse-gateway/${commit}/release/cloudflare-update.json`, {
		redirect: 'manual', signal: AbortSignal.timeout(8000),
	});
	if (!r.ok || !r.body)
		throw new UpdateError(503, 'UPDATE_SOURCE_UNAVAILABLE', 'Pinned release metadata unavailable.');
	const reader = r.body.getReader();
	let size = 0;
	const chunks: Uint8Array[] = [];
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			size += value.byteLength;
			if (size > 131072) throw Error('Release metadata exceeds 128 KiB');
			chunks.push(value);
		}
		const data = new Uint8Array(size);
		let offset = 0;
		for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.byteLength; }
		return cloudflareUpgradeMode(JSON.parse(new TextDecoder().decode(data)), `v${current.replace(/^v/, '')}`, target);
	} catch {
		throw new UpdateError(409, 'UPDATE_RELEASE_HISTORY_INVALID', 'Complete, unambiguous pinned release history required.');
	} finally {
		await reader.cancel().catch(() => undefined);
		reader.releaseLock();
	}
}
