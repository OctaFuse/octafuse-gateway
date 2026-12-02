import type { CatalogEnv } from '@/lib/catalog/catalog-config';
import { getCloudflareContext } from '@opennextjs/cloudflare';
import type { StorageContext } from '@octafuse/core';
import type { AdminBindings } from '@/lib/admin-env';
import { getCloudflareEnv } from '@/lib/cloudflare';
import { resolveAdminStorageContext } from '@/lib/storage-context';

interface RequestWithCloudflare extends Request {
	ctx?: { cloudflare?: { env?: CloudflareEnv } };
	env?: CloudflareEnv;
}

export async function resolveAdminRequestRuntime(request?: Request): Promise<{
	bindings: AdminBindings;
	storage: StorageContext;
	ctx?: ExecutionContext;
}> {
	let env: CloudflareEnv | undefined;
	let ctx: ExecutionContext | undefined;
	let hasCloudflareContext = false;
	try {
		const cf = getCloudflareContext();
		env = cf.env as CloudflareEnv;
		ctx = cf.ctx;
		hasCloudflareContext = true;
	} catch {
		env = getCloudflareEnv(request);
	}

	const requestEnv = request as RequestWithCloudflare | undefined;
	const cloudflareRuntime = hasCloudflareContext || Boolean(
		env?.DB || env?.ASSETS || requestEnv?.ctx?.cloudflare?.env || requestEnv?.env?.DB || requestEnv?.env?.ASSETS
	);
	if (cloudflareRuntime && !env?.DB) {
		throw new Error('Cloudflare runtime requires D1 binding `DB`.');
	}

	const catalogEnv = cloudflareRuntime ? (env as CatalogEnv | undefined) : (process.env as CatalogEnv);
	const bindings: AdminBindings = {
		CATALOG_BASE_URL: catalogEnv?.CATALOG_BASE_URL,
		CATALOG_TIMEOUT_MS: catalogEnv?.CATALOG_TIMEOUT_MS,
		CATALOG_TTL_MS: catalogEnv?.CATALOG_TTL_MS,
		CATALOG_SOURCE: catalogEnv?.CATALOG_SOURCE,
		ADMIN_USERNAME: cloudflareRuntime ? env?.ADMIN_USERNAME : process.env.ADMIN_USERNAME,
		ADMIN_RBAC_PRESETS_JSON: cloudflareRuntime ? (env as { ADMIN_RBAC_PRESETS_JSON?: string })?.ADMIN_RBAC_PRESETS_JSON : process.env.ADMIN_RBAC_PRESETS_JSON,
		DB: env?.DB,
		ASSETS: env?.ASSETS,
		DATABASE_URL: cloudflareRuntime ? undefined : process.env.DATABASE_URL,
		DATABASE_DRIVER: cloudflareRuntime
			? (env as { DATABASE_DRIVER?: string } | undefined)?.DATABASE_DRIVER
			: process.env.DATABASE_DRIVER,
		PROVIDER_MODEL_DISCOVERY_DISABLED_KINDS: cloudflareRuntime
			? (env as { PROVIDER_MODEL_DISCOVERY_DISABLED_KINDS?: string } | undefined)?.PROVIDER_MODEL_DISCOVERY_DISABLED_KINDS
			: process.env.PROVIDER_MODEL_DISCOVERY_DISABLED_KINDS,
	};
	const storage = await resolveAdminStorageContext(bindings, cloudflareRuntime ? 'cloudflare' : 'node');
	return { bindings, storage, ctx };
}
