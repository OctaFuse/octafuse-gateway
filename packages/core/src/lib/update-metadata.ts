export const UPDATE_METADATA_LIMIT = 1024 * 1024;
export const UPDATE_RECORD_LIMIT = 2048;
export const RELEASE_VERSION = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
export type UpdatePlatform = 'docker' | 'cloudflare';
export type ReleaseEntry = { to: string; mode: 'online' | 'offline'; description: string };
export type ArtifactReference = { url: string; sha256: string };
export type Catalog = { latest: string; snapshot: string; releases: ReleaseEntry[]; artifacts: Record<string, ArtifactReference> };

export function isReleaseVersion(value: unknown): value is string {
	return typeof value === 'string' && value.length <= 64 && RELEASE_VERSION.test(value);
}

export function compareReleaseVersions(a: string, b: string) {
	const parts = (value: string) => value.replace(/^v/, '').split('.').map(BigInt);
	const left = parts(a), right = parts(b);
	for (let i = 0; i < 3; i++) if (left[i] !== right[i]) return left[i] > right[i] ? 1 : -1;
	return 0;
}

export function parseReleaseEntries(value: unknown, after?: string): ReleaseEntry[] {
	if (!Array.isArray(value) || value.length > UPDATE_RECORD_LIMIT) throw Error('Invalid update records');
	let previous = after;
	return value.map((row) => {
		if (!row || typeof row !== 'object' || Object.keys(row).sort().join(',') !== 'description,mode,to' ||
			!isReleaseVersion(row.to) || (previous && compareReleaseVersions(previous, row.to) >= 0) ||
			(row.mode !== 'online' && row.mode !== 'offline') || typeof row.description !== 'string')
			throw Error('Invalid or unordered update record');
		const description = row.description.replace(/\r\n?/g, '\n').replace(/^(?:[^\S\n]*\n)+|(?:\n[^\S\n]*)+$/g, '');
		if (row.description.length > 4000 || new TextEncoder().encode(row.description).length > 16384)
			throw Error('Release description exceeds budget');
		previous = row.to;
		return { to: row.to, mode: row.mode, description };
	});
}

export function parseReleaseFile(value: unknown) {
	const file = value as { releaseSchema?: unknown; releases?: unknown } | null;
	if (!file || Object.keys(file).sort().join(',') !== 'releaseSchema,releases' || file.releaseSchema !== 1)
		throw Error('Invalid update metadata file');
	return parseReleaseEntries(file.releases);
}

export function releaseMode(entries: ReleaseEntry[]): ReleaseEntry['mode'] {
	if (!entries.length) throw Error('No upgrade interval');
	return entries.some((entry) => entry.mode === 'offline') ? 'offline' : 'online';
}

export function catalogOrigin(configured = 'https://octafuse.dev') {
	const url = new URL(configured);
	if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash)
		throw Error('Fixed HTTPS update catalog origin required');
	return url.origin;
}

export class CatalogError extends Error {
	readonly status: number;
	readonly code: string;
	constructor(status: number, code: string, message: string) {
		super(message);
		this.status = status;
		this.code = code;
	}
}

export async function readMetadata(response: Response) {
	if (!response.body) throw Error('Missing metadata response');
	const reader = response.body.getReader();
	const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
	let bytes = 0, body = '';
	try {
		for (;;) {
			const chunk = await reader.read();
			if (chunk.done) return body + decoder.decode();
			bytes += chunk.value.byteLength;
			if (bytes > UPDATE_METADATA_LIMIT) throw Error('Update metadata exceeds budget');
			body += decoder.decode(chunk.value, { stream: true });
		}
	} finally {
		await reader.cancel().catch(() => undefined);
		reader.releaseLock();
	}
}

function fetchMetadata(url: URL | string) {
	const options = { cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(8000) } as const;
	return fetch(url, options);
}

export async function fetchUpdateCatalog(platform: UpdatePlatform, options: { origin?: string; current?: string; fresh?: boolean } = {}): Promise<Catalog> {
	const origin = catalogOrigin(options.origin);
	const current = options.current === undefined ? undefined : `v${options.current.replace(/^v/, '')}`;
	if (current !== undefined && !isReleaseVersion(current)) throw Error('Invalid running version');
	const url = new URL(`/api/updates/v1/${platform}${current ? '' : '/latest'}`, origin);
	if (current) url.searchParams.set('current', current);
	if (options.fresh) url.searchParams.set('fresh', '1');
	const response = await fetchMetadata(url);
	const body = JSON.parse(await readMetadata(response));
	if (!response.ok) {
		const code = typeof body?.code === 'string' && /^[A-Z_]{1,64}$/.test(body.code) ? body.code : 'UPDATE_SOURCE_UNAVAILABLE';
		throw new CatalogError(response.status, code, 'Update catalog request failed');
	}
	const latest = response.headers.get('X-Update-Latest'), snapshot = response.headers.get('ETag');
	if (!isReleaseVersion(latest) || !snapshot || !/^"[^"\x00-\x20]{1,128}"$/.test(snapshot) ||
		response.headers.get('X-Update-After') !== (current ?? 'none') ||
		(options.fresh && !/\bno-store\b/i.test(response.headers.get('Cache-Control') ?? '')))
		throw Error('Update catalog snapshot is invalid');
	const releases = parseReleaseEntries(body?.releases, current);
	if ((releases.at(-1)?.to ?? current) !== latest || (!current && releases.length !== 1))
		throw Error('Incomplete update catalog interval');
	const refs = body?.artifacts;
	if (!refs || typeof refs !== 'object' || Array.isArray(refs) || Object.keys(refs).length !== releases.length)
		throw Error('Invalid artifact inventory');
	const artifacts: Catalog['artifacts'] = {};
	for (const { to } of releases) {
		const reference = refs[to];
		const fixedUrl = new URL(`/api/updates/v1/${platform}/artifacts/${to}.json`, origin).href;
		if (reference?.url !== fixedUrl || typeof reference.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(reference.sha256))
			throw Error('Invalid artifact reference');
		artifacts[to] = { url: fixedUrl, sha256: reference.sha256 };
	}
	return { latest, snapshot, releases, artifacts };
}

export async function metadataDigest(value: string) {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
	return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function catalogFingerprint(catalog: Catalog) {
	return metadataDigest(JSON.stringify(catalog));
}

export function parseArtifact(body: string, platform: UpdatePlatform, version: string) {
	const value = JSON.parse(body);
	if (value?.platform !== platform || value.version !== version || !/^[a-f0-9]{40}$/.test(value.sourceCommit ?? '') ||
		!['allowed', 'manual'].includes(value.automaticUpdate))
		throw Error('Artifact identity or installation policy is invalid');
	return value;
}

export async function fetchUpdateArtifact(platform: UpdatePlatform, catalog: Catalog) {
	const reference = catalog.artifacts[catalog.latest];
	if (!reference) throw Error('Target artifact is missing');
	const response = await fetchMetadata(reference.url);
	if (!response.ok) throw Error('Target artifact is unavailable');
	const body = await readMetadata(response);
	if (await metadataDigest(body) !== reference.sha256) throw Error('Target artifact digest differs');
	return parseArtifact(body, platform, catalog.latest);
}
