/** 管理后台 `providers` CRUD：单键 `api_key` + `status`，`endpoints` JSON 校验与持久化。 */
import type { GatewayRepositories } from '@octafuse/core';
import {
	serializeProviderEndpoints,
	validateAndNormalizeProviderEndpoints,
	type ProviderEndpointsMap,
} from '@octafuse/core/provider-endpoints';
import { parseAndNormalizeProviderCustomParams } from '@octafuse/core/provider-custom-params';
import {
	isPendingProviderImportApiKey,
	maskProviderApiKeyForAdmin,
	PROVIDER_IMPORT_PENDING_API_KEY,
} from '@octafuse/core/db/provider-key-utils';
import { getProviderQuotaAdapter } from '@octafuse/core/provider-quota';
import { getProviderCatalog, type ProviderCatalog } from '@/lib/provider-catalog';
import { providerImportStoredFields } from '@/lib/provider-catalog-pure';
import { loadProviderCatalog, optionalCatalog, requireCurrentCatalog } from '@/lib/catalog/catalog-loader';
import type { CatalogEnv } from '@/lib/catalog/catalog-config';
import { CUSTOM_PROVIDER_KIND, providerNameKindKey, suggestUniqueProviderImportName, type ProviderKindLabels } from '@/lib/provider-kind';
import { badRequest, conflict, notFound } from './errors';
import type {
	AdminCreatedIdOutput,
	AdminProviderMutationInput,
	AdminProviderRow,
	AdminProvidersImportOutput,
} from './types';

function resolveEndpointsFromMutation(body: AdminProviderMutationInput): string | null {
	if (body.endpoints === undefined || body.endpoints === null) {
		return null;
	}
	let map: ProviderEndpointsMap;
	try {
		map = validateAndNormalizeProviderEndpoints(body.endpoints);
	} catch (e) {
		throw badRequest(e instanceof Error ? e.message : 'Invalid endpoints');
	}
	return serializeProviderEndpoints(map);
}

/**
 * 解析 + 校验 `custom_params`（按协议分组的默认 headers/body，无 `force_override`）。
 * `undefined`/`null`/空对象一律视为未配置，返回 `null`；非法头名、受保护头、非法协议 key、超长，统一转 400。
 */
function resolveCustomParamsFromMutation(body: AdminProviderMutationInput): string | null {
	if (body.custom_params === undefined || body.custom_params === null) {
		return null;
	}
	try {
		return parseAndNormalizeProviderCustomParams(body.custom_params);
	} catch (e) {
		throw badRequest(e instanceof Error ? e.message : 'Invalid custom_params');
	}
}

function normalizeProviderStatus(raw: unknown): 'active' | 'disabled' {
	if (raw === 'disabled') return 'disabled';
	if (raw === 'active' || raw === undefined || raw === null || raw === '') return 'active';
	throw badRequest('status must be active or disabled');
}

async function normalizeProviderKind(raw: unknown, required: boolean, env?: CatalogEnv, catalog?: ProviderCatalog): Promise<string> {
	if (raw === undefined || raw === null || String(raw).trim() === '') {
		if (required) throw badRequest('kind is required');
		return '';
	}
	const kind = String(raw).trim();
	if (kind === CUSTOM_PROVIDER_KIND) return kind;
	const current = catalog ?? getProviderCatalog(requireCurrentCatalog(await loadProviderCatalog(env)));
	if (!current.isKnownProviderKind(kind)) {
		throw badRequest('kind must be a known provider template name or __custom__');
	}
	return kind;
}

function isProviderNameKindConflict(error: unknown): boolean {
	const message = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
	return (
		message.includes('uk_providers_name_kind') ||
		message.includes('unique constraint failed: providers.name') ||
		(message.includes('duplicate') && message.includes('uk_providers_name_kind')) ||
		(message.includes('unique') && message.includes('providers') && message.includes('kind'))
	);
}

async function writeProvider(write: () => Promise<void>): Promise<void> {
	try {
		await write();
	} catch (error) {
		if (isProviderNameKindConflict(error)) {
			throw conflict('A provider with this name and type already exists');
		}
		throw error;
	}
}

/** 列表/详情脱敏：明文 `api_key` → masked；图标按已保存的 kind 解析。 */
function enrichProviderRow(provider: AdminProviderRow, catalog: ProviderCatalog | null): AdminProviderRow {
	const plaintext = typeof provider.api_key === 'string' ? provider.api_key : '';
	const presentation = catalog?.resolveStoredProviderPresentation(provider);
	return {
		...provider,
		kind: String(provider.kind ?? ''),
		kind_labels: presentation?.kindLabels ?? undefined,
		kind_descriptions: presentation?.kindDescriptions ?? undefined,
		vendor_key: presentation?.vendorKey ?? 'other',
		category: presentation?.category ?? 'other',
		is_plan: presentation?.isPlan ?? false,
		icon_key: presentation?.iconKey ?? 'other',
		catalog_links: presentation?.catalogLinks ?? undefined,
		api_key: maskProviderApiKeyForAdmin(plaintext),
		status: provider.status === 'disabled' ? 'disabled' : 'active',
		has_pending_key: isPendingProviderImportApiKey(plaintext),
		routes_count: Number(provider.routes_count ?? 0),
		active_routes_count: Number(provider.active_routes_count ?? 0),
		quota_supported: getProviderQuotaAdapter(provider.kind) != null,
	};
}

/** 供应商列表（脱敏 api_key）。 */
async function readProviderPresentationCatalog(env?: CatalogEnv): Promise<ProviderCatalog | null> {
	const snapshot = await loadProviderCatalog(env).catch(optionalCatalog);
	return snapshot ? getProviderCatalog(snapshot.rows) : null;
}

export async function listProvidersService(
	repos: GatewayRepositories,
	env?: CatalogEnv,
	options?: { includeKeyPresence: boolean },
): Promise<Array<AdminProviderRow & { has_api_key?: boolean }>> {
	const providers = (await repos.providers.listProviders()) as AdminProviderRow[];
	if (providers.length === 0) return [];
	const catalog = await readProviderPresentationCatalog(env);
	return providers.map((provider) => {
		const row = enrichProviderRow(provider, catalog);
		// Match the proxy's check on the stored value. Even an empty key has a nonempty mask.
		return options?.includeKeyPresence ? { ...row, has_api_key: Boolean(provider.api_key) } : row;
	});
}

export async function listProviderKindLabelsByKindService(env?: CatalogEnv): Promise<Record<string, ProviderKindLabels>> {
	const catalog = await readProviderPresentationCatalog(env);
	if (!catalog) return {};
	return Object.fromEntries(catalog.listProviderKindChoices().map((choice) => [choice.kind, choice.labels]));
}

/**
 * 创建供应商；可指定 `id`，冲突抛 `conflict`；`api_key` 必填；协议 endpoints 均可为空。
 */
export async function createProviderService(
	repos: GatewayRepositories,
	body: AdminProviderMutationInput,
	env?: CatalogEnv,
	catalog?: ProviderCatalog
): Promise<AdminCreatedIdOutput> {
	const customId = String(body.id ?? '').trim();
	const name = String(body.name ?? '');
	const apiKey = String(body.api_key ?? '').trim();
	if (!name) {
		throw badRequest('name is required');
	}
	if (!apiKey) {
		throw badRequest('api_key is required');
	}

	const endpointsJson = resolveEndpointsFromMutation(body);
	const customParamsJson = resolveCustomParamsFromMutation(body);
	const status = normalizeProviderStatus(body.status);
	const kind = await normalizeProviderKind(body.kind, true, env, catalog);

	const id = customId || crypto.randomUUID();
	if (customId && (await repos.providers.providerIdExists(id))) {
		throw conflict('Provider ID already exists');
	}

	await writeProvider(() =>
		repos.providers.insertProvider({
			id,
			name,
			kind,
			endpoints: endpointsJson,
			note: body.note,
			apiKey,
			status,
			customParams: customParamsJson,
		})
	);

	return { id };
}

/** 单条供应商（脱敏）；不存在抛 `notFound`。 */
export async function getProviderService(repos: GatewayRepositories, id: string, env?: CatalogEnv): Promise<AdminProviderRow> {
	const provider = await repos.providers.getProviderRowById(id);
	if (!provider) throw notFound('Provider not found');
	return enrichProviderRow(provider as AdminProviderRow, await readProviderPresentationCatalog(env));
}

/** 揭示供应商明文 API Key。 */
export async function revealProviderApiKeyService(
	repos: GatewayRepositories,
	providerId: string
): Promise<{ api_key: string }> {
	const provider = await repos.providers.getProviderRowById(providerId);
	if (!provider) throw notFound('Provider not found');
	const row = await repos.providers.getProviderApiKeyPlaintext(providerId);
	if (!row) throw notFound('Provider not found');
	return { api_key: row.api_key };
}

/**
 * PATCH 供应商；`api_key` 未传 = 不改，显式空串/null = 清空；写 `endpoints`（权威）。
 */
export async function updateProviderService(
	repos: GatewayRepositories,
	id: string,
	body: AdminProviderMutationInput,
	env?: CatalogEnv,
	expected?: Parameters<GatewayRepositories['providers']['updateProviderByPatch']>[2]
): Promise<void> {
	if (!expected && !(await repos.providers.getProviderRowById(id))) throw notFound('Provider not found');

	const patch: Record<string, unknown> = {};

	if (body.name !== undefined) {
		const name = String(body.name ?? '').trim();
		if (!name) throw badRequest('name cannot be empty');
		patch.name = name;
	}
	if (body.kind !== undefined) {
		patch.kind = await normalizeProviderKind(body.kind, false, env);
	}
	if (body.note !== undefined) {
		patch.note = body.note;
	}
	if ('endpoints' in body) {
		patch.endpoints = resolveEndpointsFromMutation(body);
	}
	if ('custom_params' in body) {
		patch.custom_params = resolveCustomParamsFromMutation(body);
	}
	if (body.status !== undefined) {
		patch.status = normalizeProviderStatus(body.status);
	}
	if (body.api_key !== undefined) {
		patch.api_key = String(body.api_key ?? '').trim();
	}

	if (Object.keys(patch).length === 0) return;

	await writeProvider(async () => {
		const updated = await repos.providers.updateProviderByPatch(id, patch, expected);
		if (updated === 0) {
			if (expected) throw conflict('Provider settings changed. Refresh the comparison and try again.');
			throw notFound('Provider not found');
		}
	});
}

/**
 * 删除供应商；不存在抛 `notFound`。
 * `model_routes.provider_id` 无 ON DELETE CASCADE，若仍有路由引用则抛 `conflict`（避免 D1/PG 外键失败变 500）。
 */
export async function deleteProviderService(repos: GatewayRepositories, id: string): Promise<void> {
	const referencingRoutes = await repos.routes.listModelRoutesWithJoins({ providerId: id });
	if (referencingRoutes.length > 0) {
		throw conflict(
			`Cannot delete provider: ${referencingRoutes.length} model route(s) still reference it. Delete or reassign those routes first.`
		);
	}

	const changes = await repos.providers.deleteProviderById(id);
	if (!changes) throw notFound('Provider not found');
}

/**
 * 从远端目录按 **catalog 键**导入 Provider：
 * 写入占位 `PROVIDER_IMPORT_PENDING_API_KEY`，须在 Admin 中替换为真实密钥。
 * `kind` 写成模板英文名；显示名按 `locale` 取目录文案（中文 / 英文）。同一类型下同名才追加 `(2)` 后缀。介绍不入库。
 */
export async function importProvidersFromStaticPresetsService(
	repos: GatewayRepositories,
	input: { ids: string[]; locale?: string | null },
	env?: CatalogEnv
): Promise<AdminProvidersImportOutput> {
	const uniqueIds = [...new Set((input.ids ?? []).map((x) => String(x).trim()).filter((x) => x.length > 0))];
	if (uniqueIds.length === 0) {
		throw badRequest('ids must be a non-empty array of preset catalog keys');
	}

	if (uniqueIds.some((key) => /^\d+$/.test(key))) {
		throw conflict('Provider catalog keys have changed. Refresh the catalog and try again.');
	}
	const catalog = getProviderCatalog(requireCurrentCatalog(await loadProviderCatalog(env)));
	const presetByKey = new Map(catalog.listStaticProviderImportPresets().map((p) => [p.catalog_key, p]));

	let created = 0;
	const failed: Array<{ id: string; message: string }> = [];

	const existingProviders = await repos.providers.listProviders();
	const existingNameKindKeys = new Set(
		existingProviders.map((provider) => providerNameKindKey(provider.name, String(provider.kind ?? '')))
	);

	for (const catalogKey of uniqueIds) {
		const preset = presetByKey.get(catalogKey);
		try {
			if (!preset) {
				throw badRequest(`Unknown static preset catalog key: ${catalogKey}`);
			}

			const stored = providerImportStoredFields(preset, input.locale);
			if (!stored.kind) {
				throw badRequest(`Static preset catalog key "${catalogKey}": missing name`);
			}

			let name: string;
			try {
				name = suggestUniqueProviderImportName(stored.name, stored.kind, existingNameKindKeys);
			} catch (error) {
				throw badRequest(error instanceof Error ? error.message : 'Unable to allocate unique provider name');
			}

			await createProviderService(repos, {
				name,
				kind: stored.kind,
				endpoints: preset.endpoints,
				custom_params: preset.custom_params,
				api_key: PROVIDER_IMPORT_PENDING_API_KEY,
				status: 'active',
			}, env, catalog);

			existingNameKindKeys.add(providerNameKindKey(name, stored.kind));
			created++;
		} catch (e) {
			const message = e instanceof Error ? e.message : String(e);
			failed.push({ id: catalogKey, message });
		}
	}

	return {
		created,
		updated: 0,
		skipped_existing: [],
		failed,
	};
}
