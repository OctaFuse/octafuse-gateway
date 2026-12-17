/**
 * Cloudflare Worker 外层入口：实时调试 WS 必须绕过 OpenNext Server Function，
 * 其余请求继续交给 OpenNext 生成的 Next Worker。
 */
import { archivedStatic } from './lib/updates/cloudflare-static';
import nextWorker from './.open-next/worker.js';
import { handleAdminRealtimeUpgrade } from './lib/admin-realtime-worker';
import { PLAYGROUND_REALTIME_PATH } from './lib/playground-realtime-path';

export default {
	async fetch(request: Request, env: CloudflareEnv, ctx: ExecutionContext): Promise<Response> {
		const url = new URL(request.url);
		const archived = await archivedStatic(request, env.UPDATE_STATIC_ARCHIVE);
		if (archived) return archived;
		if (
			request.method === 'GET' &&
			url.pathname === PLAYGROUND_REALTIME_PATH &&
			request.headers.get('Upgrade')?.toLowerCase() === 'websocket'
		) {
			return handleAdminRealtimeUpgrade(request, env, ctx);
		}
		const response=await nextWorker.fetch(request, env, ctx);
		if(env.OCTAFUSE_UPDATE_STRATEGY!=='workers-gradual'||!env.VERSION_METADATA?.id||response.status===101)return response;
		const headers=new Headers(response.headers);headers.set('X-OctaFuse-Worker-Version',env.VERSION_METADATA.id);
		return new Response(response.body,{status:response.status,statusText:response.statusText,headers});
	},
};
