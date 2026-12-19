/**
 * Cloudflare Worker 外层入口：实时调试 WS 必须绕过 OpenNext Server Function，
 * 其余请求继续交给 OpenNext 生成的 Next Worker。
 */
import { archivedStatic } from './lib/updates/cloudflare-static';
import nextWorker from './.open-next/worker.js';
import { handleAdminRealtimeUpgrade } from './lib/admin-realtime-worker';
import { PLAYGROUND_REALTIME_PATH } from './lib/playground-realtime-path';
import { handleBusinessHealth, withUpdateBusiness } from '@octafuse/core/lib/update-business';
import { adminAppVersion } from './lib/app-version';

export default {
	async fetch(request: Request, env: CloudflareEnv, ctx: ExecutionContext): Promise<Response> {
		const url = new URL(request.url);
		if (url.pathname === '/api/internal/update-business') return handleBusinessHealth(request, env, 'admin', adminAppVersion);
		const archived = await archivedStatic(request, env.UPDATE_STATIC_ARCHIVE);
		if (archived) return archived;
		const handle = async (execution: ExecutionContext): Promise<Response> => {
			if (
				request.method === 'GET' &&
				url.pathname === PLAYGROUND_REALTIME_PATH &&
				request.headers.get('Upgrade')?.toLowerCase() === 'websocket'
			) return handleAdminRealtimeUpgrade(request, env, execution);
			const response = await nextWorker.fetch(request, env, execution);
			if (env.OCTAFUSE_UPDATE_STRATEGY !== 'workers-gradual' || !env.VERSION_METADATA?.id || response.status === 101) return response;
			const headers = new Headers(response.headers);
			headers.set('X-OctaFuse-Worker-Version', env.VERSION_METADATA.id);
			return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
		};
		if (/^\/api\/internal\/(updates\/[a-z-]+|update-health|update-assets)$/.test(url.pathname) ||
			/^\/api\/admin\/updates(?:\/|$)/.test(url.pathname) || url.pathname.startsWith('/_next/static/')) return handle(ctx);
		return withUpdateBusiness(request, env, ctx, 'admin', handle);
	},
};
