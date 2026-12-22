import { workerApp } from './runtime/workers';
import { handleBusinessHealth, withUpdateBusiness } from '@octafuse/core/lib/update-business';
import type { UpdateRuntimeBindings } from '@octafuse/core/lib/update-control';
import { proxyAppVersion } from './app-version';
import type { Env } from './app';

export type { Env } from './app';

export default {
	async fetch(request: Request, env: Env['Bindings'] & UpdateRuntimeBindings, ctx: ExecutionContext) {
		const path = new URL(request.url).pathname;
		if (path === '/internal/update-business') return handleBusinessHealth(request, env, 'proxy', proxyAppVersion);
		if (path === '/internal/update-health') return workerApp.fetch(request, env, ctx);
		return withUpdateBusiness(request, env, ctx, 'proxy', async (execution) => workerApp.fetch(request, env, execution));
	},
};
