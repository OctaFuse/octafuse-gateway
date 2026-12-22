import { createD1StorageContext, resolveWorkerDatabaseConfig, type StorageContext } from '@octafuse/core';
import type { Context } from 'hono';
import { createProxyApp, type Env } from '../app';
import { handleUpdateHealth } from '@octafuse/core/lib/update-health';
import type { UpdateRuntimeBindings } from '@octafuse/core/lib/update-control';
import { proxyAppVersion } from '../app-version';

async function resolveWorkersStorage(context: Context<Env>): Promise<StorageContext> {
	const config = resolveWorkerDatabaseConfig(context.env);
	return createD1StorageContext(config.db);
}

export const workerApp = createProxyApp(resolveWorkersStorage, {
	beforeAll: (c, next) => {
		resolveWorkerDatabaseConfig(c.env);
		const updateEnv = c.env as typeof c.env & UpdateRuntimeBindings;
		if (updateEnv.OCTAFUSE_UPDATE_STRATEGY === 'workers-gradual' && updateEnv.VERSION_METADATA?.id) {
			c.header('X-OctaFuse-Worker-Version', updateEnv.VERSION_METADATA.id);
		}
		if (c.req.path === '/internal/update-health') {
			const env = c.env as typeof c.env & UpdateRuntimeBindings;
			return handleUpdateHealth(c.req.raw, { db: env.DB, instance: env.OCTAFUSE_UPDATE_INSTANCE, secret: env.OCTAFUSE_UPDATE_PROBE_SECRET,
				version: proxyAppVersion, commit: env.OCTAFUSE_BUILD_COMMIT, versionId: env.VERSION_METADATA?.id });
		}
		return next();
	},
});
