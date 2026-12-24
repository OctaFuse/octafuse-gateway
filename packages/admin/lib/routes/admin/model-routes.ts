/**
 * 管理路由：`/admin/routes` — `model_routes` 行 CRUD，委托 `model-routes-service`。
 */
import { Hono } from 'hono';
import type { AdminEnv } from '@/lib/admin-env';
import { requireAdminPrincipal } from '@/lib/middleware/admin-auth';
import {
	createModelRouteService,
	deleteModelRouteService,
	forceClearStickyBindingService,
	getModelRouteService,
	getStickyBindingsSummaryService,
	listModelRoutesService,
	listStickyBindingsService,
	lookupStickyBindingService,
	resetStickyBindingsService,
	updateModelRouteService,
	updateRoutePoolPolicyService,
} from '@/lib/services/admin/model-routes-service';
import type { AdminModelRouteMutationInput } from '@/lib/services/admin/types';
import { handleAdminRouteError } from './error-response';
import { normalizeApiTimeFields } from '@octafuse/core/lib/time-format';
import { listConfiguredCapabilities, parseProviderEndpoints } from '@octafuse/core/provider-endpoints';
import { UPSTREAM_PROTOCOLS } from '@octafuse/core/upstream-protocol';
import { ROUTE_STRATEGY_KEY } from '@octafuse/core/lib/route-strategy-system-config';
import { isRouteStrategyName } from '@octafuse/core/db/model-route-policy';
import { hasAdminPermission } from '@/lib/admin-principal';
import { listProvidersService } from '@/lib/services/admin/providers-service';
import { loadProviderModelsCatalog, optionalCatalog } from '@/lib/catalog/catalog-loader';
import type { RouteModelOption, RouteProviderModelOption, RouteProviderOption } from '@/app/gateway/routes/types';
export const adminModelRoutes = new Hono<AdminEnv>();

adminModelRoutes.use('*', requireAdminPrincipal);

adminModelRoutes.get('/options', async (c) => {
	try {
		const repos = c.get('repositories');
		const canReadProviders = hasAdminPermission(c.get('principal'), 'providers.read');
		const [models, providers, globalStrategy, providerModelsSnapshot] = await Promise.all([
			repos.models.listModelsWithRouteCounts(),
			listProvidersService(repos, c.env, { includeKeyPresence: true }),
			repos.systemConfig.getConfig(ROUTE_STRATEGY_KEY),
			loadProviderModelsCatalog(c.env).catch(optionalCatalog),
		]);
		const providerModelsByKind = new Map(
			(providerModelsSnapshot?.rows ?? []).map((row) => [
				row.provider,
				row.models.map((entry): RouteProviderModelOption => ({
					id: entry.id,
					label: entry.label || entry.id,
					...(entry.model_id ? { model_id: entry.model_id } : {}),
					...(entry.operations?.length ? { operations: entry.operations } : {}),
				})),
			])
		);
		const strategy = globalStrategy?.trim().toLowerCase();
		return c.json({
			success: true,
			data: {
				models: models.map((model): RouteModelOption => ({
					id: model.id, display_name: model.display_name, vendor: model.vendor,
					context_window: model.context_window, max_tokens: model.max_tokens, tags: model.tags ?? '[]',
					input_modalities: model.input_modalities, output_modalities: model.output_modalities,
					pricing_profile: model.pricing_profile, route_policy: model.route_policy,
				})),
				providers: providers.map((provider): RouteProviderOption => {
					const { id, name, kind, kind_labels, vendor_key, icon_key, status, endpoints } = provider;
					const map = parseProviderEndpoints(provider);
					const capabilities = Object.fromEntries(UPSTREAM_PROTOCOLS.filter((protocol) => map[protocol])
						.map((protocol) => [protocol, listConfiguredCapabilities(map, protocol)]));
					const catalogModels = kind ? providerModelsByKind.get(kind) : undefined;
					return { id, name, kind, kind_labels, vendor_key, icon_key, status, capabilities,
						has_api_key: provider.has_api_key,
						...(catalogModels?.length ? { catalog_models: catalogModels } : {}),
						endpoints: canReadProviders ? endpoints : undefined };
				}),
				globalRouteStrategy: strategy && isRouteStrategyName(strategy) ? strategy : null,
			},
		}, 200, { 'Cache-Control': 'no-store' });
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to load route options');
	}
});

/** 查询：model_id、provider_id 可选过滤。 */
adminModelRoutes.get('/', async (c) => {
	try {
		const repos = c.get('repositories');
		const routes = await listModelRoutesService(repos, {
			model_id: c.req.query('model_id') ?? undefined,
			provider_id: c.req.query('provider_id') ?? undefined,
		});
		return c.json(normalizeApiTimeFields({ success: true, data: routes, count: routes.length }));
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to list model routes');
	}
});

/** 新建 model_routes 行。 */
adminModelRoutes.post('/', async (c) => {
	let body: AdminModelRouteMutationInput;
	try {
		body = await c.req.json();
	} catch {
		return c.json({ success: false, message: 'Invalid JSON body' }, 400);
	}
	try {
		const repos = c.get('repositories');
		const data = await createModelRouteService(repos, body);
		return c.json(normalizeApiTimeFields({ success: true, message: 'Route created successfully', data }));
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to create route');
	}
});

/** Pool-level strategy / per-tier overrides. Kept under `/routes` so existing Admin proxy/auth wiring is reused. */
adminModelRoutes.patch('/pools/:poolId', async (c) => {
	let body: { strategy?: unknown; tier_strategies?: unknown; sticky_routing?: unknown };
	try {
		body = await c.req.json();
	} catch {
		return c.json({ success: false, message: 'Invalid JSON body' }, 400);
	}
	try {
		const repos = c.get('repositories');
		await updateRoutePoolPolicyService(repos, c.req.param('poolId'), body);
		return c.json({ success: true, message: 'Route pool policy updated successfully' });
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to update route pool policy');
	}
});

/** Active sticky binding distribution for a pool. */
adminModelRoutes.get('/pools/:poolId/sticky/bindings/summary', async (c) => {
	try {
		const repos = c.get('repositories');
		const data = await getStickyBindingsSummaryService(repos, c.req.param('poolId'));
		return c.json(normalizeApiTimeFields({ success: true, data }));
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to get sticky bindings summary');
	}
});

/** Page of users currently stuck to a Provider in this pool. */
adminModelRoutes.get('/pools/:poolId/sticky/bindings', async (c) => {
	try {
		const repos = c.get('repositories');
		const data = await listStickyBindingsService(repos, c.req.param('poolId'), {
			page: c.req.query('page') ? Number(c.req.query('page')) : undefined,
			page_size: c.req.query('page_size') ? Number(c.req.query('page_size')) : undefined,
			route_target_id: c.req.query('route_target_id'),
		});
		return c.json(normalizeApiTimeFields({ success: true, data }));
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to list sticky bindings');
	}
});

/** Lookup sticky binding for one user (by user_id or email) on a pool. */
adminModelRoutes.get('/pools/:poolId/sticky/bindings/lookup', async (c) => {
	try {
		const repos = c.get('repositories');
		const data = await lookupStickyBindingService(repos, c.req.param('poolId'), {
			user_id: c.req.query('user_id'),
			email: c.req.query('email'),
			model_id: c.req.query('model_id'),
			route_group: c.req.query('route_group'),
			protocol: c.req.query('protocol'),
			request_operation: c.req.query('request_operation'),
		});
		return c.json(normalizeApiTimeFields({ success: true, data }));
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to lookup sticky binding');
	}
});

/** Force-clear one sticky binding by affinity hash (no token CAS). */
adminModelRoutes.delete('/pools/:poolId/sticky/bindings/:affinityHash', async (c) => {
	try {
		const repos = c.get('repositories');
		const data = await forceClearStickyBindingService(
			repos,
			c.req.param('poolId'),
			c.req.param('affinityHash')
		);
		return c.json({
			success: true,
			message: data.cleared ? 'Sticky binding cleared' : 'No sticky binding found',
			data,
		});
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to clear sticky binding');
	}
});

/** Bump sticky_epoch to invalidate all bindings for this pool. */
adminModelRoutes.post('/pools/:poolId/sticky/reset', async (c) => {
	try {
		const repos = c.get('repositories');
		const data = await resetStickyBindingsService(repos, c.req.param('poolId'));
		return c.json({
			success: true,
			message: 'Sticky bindings invalidated (epoch bumped)',
			data,
		});
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to reset sticky bindings');
	}
});

/** `:id` 为 model_routes 行 id。 */
adminModelRoutes.get('/:id', async (c) => {
	const id = c.req.param('id');
	try {
		const repos = c.get('repositories');
		const route = await getModelRouteService(repos, id);
		return c.json(normalizeApiTimeFields({ success: true, data: route }));
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to get route');
	}
});

/** 部分更新优先级、协议、计费因子等。 */
adminModelRoutes.patch('/:id', async (c) => {
	const id = c.req.param('id');
	let body: AdminModelRouteMutationInput;
	try {
		body = await c.req.json();
	} catch {
		return c.json({ success: false, message: 'Invalid JSON body' }, 400);
	}
	try {
		const repos = c.get('repositories');
		await updateModelRouteService(repos, id, body);
		return c.json({ success: true, message: 'Route updated successfully' });
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to update route');
	}
});

/** 删除路由行。 */
adminModelRoutes.delete('/:id', async (c) => {
	const id = c.req.param('id');
	try {
		const repos = c.get('repositories');
		await deleteModelRouteService(repos, id);
		return c.json({ success: true, message: 'Route deleted successfully' });
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to delete route');
	}
});
