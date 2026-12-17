import { UpdateError, STABLE_VERSION } from './types';
/** Version discovery only: never dispatches or queries a CI execution. */
async function officialJson<T>(path: string): Promise<T> {
	const response = await fetch(`https://api.github.com/repos/OctaFuse/octafuse-gateway/${path}`, {
		headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Octafuse-Update' },
		redirect: 'error',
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
