export function GET() {
	return new Response(null, { status: 307, headers: { Location: '/gateway/config#config-panel-maintenance' } });
}
