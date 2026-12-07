import type { CatalogEnv } from '@/lib/catalog/catalog-config';
import type { D1Database } from '@cloudflare/workers-types';
import type { GatewayRepositories, StorageContext } from '@octafuse/core';
import type { RealtimeAuthorization } from '@/lib/admin-realtime-auth';
import type { AdminIdentity } from '@/lib/auth';
import type { AdminPrincipal } from '@/lib/admin-principal';
import type { PlaygroundRealtimeNodeDispatch } from '@/lib/services/admin/playground-realtime-service';

/** Admin Hono 应用：Cloudflare 绑定与请求级变量。 */
export type AdminBindings = CatalogEnv & {
	DB?: D1Database;
	ASSETS?: unknown;
	/** Node / 自托管 Postgres：与 `@octafuse/proxy` 一致，使用 `DATABASE_URL`。 */
	DATABASE_URL?: string;
	/** 与 `DATABASE_URL` 命名对齐；Node 下省略视为 `postgres`（见 `@octafuse/core`）。 */
	DATABASE_DRIVER?: string;
	STORAGE_CONTEXT?: StorageContext;
	ADMIN_IDENTITY?: AdminIdentity;
	ADMIN_USERNAME?: string;
	ADMIN_RBAC_PRESETS_JSON?: string;
	/**
	 * Console 写 `/admin/access-keys` 的 CSRF：在 rewrite 前对原始浏览器 Request 判定。
	 * Hono 不得只用 rewrite 后的 Origin / `c.req.url.origin`（可能被剥掉或变成内部 host）。
	 */
	ADMIN_CSRF_SAME_ORIGIN?: boolean;
	/** Comma-separated exact provider kind names for disabling model-list refresh. */
	PROVIDER_MODEL_DISCOVERY_DISABLED_KINDS?: string;
	/** Node 自定义 HTTP 入口注入：调试台实时 WS 用 `ws` 桥上游。 */
	PLAYGROUND_REALTIME_AUTHORIZATION?: RealtimeAuthorization;
	NODE_PLAYGROUND_REALTIME_DISPATCH?: PlaygroundRealtimeNodeDispatch;
};

export type AdminEnv = {
	Bindings: AdminBindings;
	Variables: {
		repositories: GatewayRepositories;
		principal: AdminPrincipal;
	};
};
