// Give the admin shell a clean request URL, including when it needs to sign in first.
export function GET(request: Request) {
	const params = new URLSearchParams();
	new URL(request.url).searchParams.forEach((value, key) => {
		if (['state', 'code', 'iss', 'error'].includes(key)) params.append(key, value);
	});
	return new Response(null, {
		status: 303,
		headers: {
			Location: `/gateway/mcp/oauth/finish#${params.toString()}`,
			'Cache-Control': 'no-store',
			'Referrer-Policy': 'no-referrer',
		},
	});
}
