import { createHash } from 'node:crypto';

/** Offline website contract fixture for Cloudflare update regressions. */
export function catalogResponse(input, { platform = 'cloudflare', baseline = 'v2.22.0', entries, artifact, snapshot = '"catalog-fixture"' }) {
	const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
	const base = `/api/updates/v1/${platform}`;
	const latest = entries.at(-1).to;
	const raw = JSON.stringify({ ...artifact, version: latest, platform });
	const ref = `${url.origin}${base}/artifacts/${latest}.json`;
	if (url.href === ref) return new Response(raw);
	if (url.pathname !== base && url.pathname !== base + '/latest') throw Error('Unexpected catalog path');
	const current = url.searchParams.get('current');
	const known = new Set([baseline, ...entries.map(record => record.to)]);
	if (current && !known.has(current))
		return Response.json({ code: 'UNSUPPORTED_UPDATE_VERSION', message: 'Unknown version' }, { status: 409 });
	const releases = current ? entries.slice(entries.findIndex(record => record.to === current) + 1) : entries.slice(-1);
	const artifacts = Object.fromEntries(releases.map(({ to }) => [to, {
		url: `${url.origin}${base}/artifacts/${to}.json`,
		sha256: createHash('sha256').update(raw).digest('hex'),
	}]));
	return Response.json({ releases, artifacts }, { headers: {
		ETag: snapshot, 'X-Update-Latest': latest, 'X-Update-After': current ?? 'none', 'Cache-Control': 'no-store',
	} });
}
