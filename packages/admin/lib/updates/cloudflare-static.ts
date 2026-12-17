import type { R2Bucket } from '@cloudflare/workers-types';
const PREFIX = '/_next/static/';
/** No cookie/version override and no arbitrary origin proxy. All deployed versions read the same immutable path. */
export async function archivedStatic(
	request: Request,
	bucket: R2Bucket | undefined
): Promise<Response | null> {
	const url = new URL(request.url);
	if (!url.pathname.startsWith(PREFIX) || !bucket) return null;
	if (!['GET', 'HEAD'].includes(request.method))
		return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
	let key: string;
	try {
		key = decodeURIComponent(url.pathname).slice(1);
	} catch {
		return new Response(null, { status: 400 });
	}
	if (
		!key.startsWith('_next/static/') ||
		key.split('/').some((p) => !p || p === '.' || p === '..') ||
		key.includes('\\') ||
		key.includes('\0')
	)
		return new Response(null, { status: 400 });
	let object;
	try {
		object = await bucket.get(key);
	} catch {
		return new Response('Static archive unavailable', {
			status: 503,
			headers: { 'Cache-Control': 'no-store' },
		});
	}
	// Missing archive content must fail visibly, never route an old chunk to a new HTML fallback.
	if (!object)
		return new Response('Static resource unavailable', {
			status: 404,
			headers: { 'Cache-Control': 'no-store' },
		});
	const headers = new Headers();
	for (const [key, value] of Object.entries(object.httpMetadata ?? {})) {
		const name = (
			{
				contentType: 'Content-Type',
				contentLanguage: 'Content-Language',
				contentDisposition: 'Content-Disposition',
				contentEncoding: 'Content-Encoding',
			} as Record<string, string>
		)[key];
		if (name && typeof value === 'string') headers.set(name, value);
	}
	headers.set('ETag', object.httpEtag);
	headers.set('X-Content-Type-Options', 'nosniff');
	headers.set('Cache-Control', 'public, max-age=31536000, immutable');
	if (request.headers.get('If-None-Match') === object.httpEtag)
		return new Response(null, { status: 304, headers });
	return new Response(request.method === 'HEAD' ? null : (object.body as unknown as BodyInit), { headers });
}
