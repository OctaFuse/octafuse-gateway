/**
 * Provider 与官方模板同步：生成差异报告、按选中的字段应用官方值。
 *
 * 只更新选中的协议端点和预设请求头。
 * 应用时服务端重新计算差异，不信任前端展示过的内容。
 */
import type { GatewayRepositories } from '@octafuse/core';
import { getProviderCatalog } from '@/lib/provider-catalog';
import { loadProviderCatalog, requireCurrentCatalog } from '@/lib/catalog/catalog-loader';
import type { CatalogEnv } from '@/lib/catalog/catalog-config';
import { CUSTOM_PROVIDER_KIND } from '@/lib/provider-kind';
import {
	buildProviderSyncPatch,
	diffProviderAgainstPreset,
	type ProviderSyncApplyBody,
	type ProviderSyncApplyOutput,
	type ProviderSyncKindGroup,
	type ProviderSyncOrphanEntry,
	type ProviderSyncReport,
} from '@/lib/provider-sync-diff';
import { badRequest } from './errors';
import { updateProviderService } from './providers-service';

/** 差异报告：按模板类型分组，另列出 kind 已失效的 provider。 */
export async function getProviderSyncReportService(repos: GatewayRepositories, env?: CatalogEnv): Promise<ProviderSyncReport> {
	const catalog = getProviderCatalog((await loadProviderCatalog(env)).rows);
	const providers = await repos.providers.listProviders();
	const groupsByKind = new Map<string, ProviderSyncKindGroup>();
	const orphans: ProviderSyncOrphanEntry[] = [];
	let providersWithDiff = 0;

	for (const provider of providers) {
		const kind = String(provider.kind ?? '').trim();
		if (!kind || kind === CUSTOM_PROVIDER_KIND) continue;

		const preset = catalog.getStaticProviderPresetByKind(kind);
		if (!preset) {
			orphans.push({
				provider_id: provider.id,
				provider_name: provider.name,
				kind,
				routes_count: Number(provider.routes_count ?? 0),
				suggested_kind: catalog.suggestStaticProviderKindByEndpoints(provider.endpoints),
			});
			continue;
		}

		const fields = diffProviderAgainstPreset(provider, preset);
		if (fields.length === 0) continue;
		providersWithDiff += 1;

		let group = groupsByKind.get(kind);
		if (!group) {
			const presentation = catalog.resolveStoredProviderPresentation({ kind });
			group = {
				kind,
				label_en: presentation.kindLabels?.en ?? kind,
				label_zh: presentation.kindLabels?.zh ?? kind,
				label_ja: presentation.kindLabels?.ja ?? presentation.kindLabels?.en ?? kind,
				label_ko: presentation.kindLabels?.ko ?? presentation.kindLabels?.en ?? kind,
				vendor_key: presentation.vendorKey,
				icon_key: presentation.iconKey,
				providers: [],
			};
			groupsByKind.set(kind, group);
		}
		group.providers.push({
			provider_id: provider.id,
			provider_name: provider.name,
			status: provider.status === 'disabled' ? 'disabled' : 'active',
			routes_count: Number(provider.routes_count ?? 0),
			active_routes_count: Number(provider.active_routes_count ?? 0),
			fields,
		});
	}

	const groups = [...groupsByKind.values()].sort((a, b) => a.label_en.localeCompare(b.label_en));
	for (const group of groups) {
		group.providers.sort((a, b) => a.provider_name.localeCompare(b.provider_name));
	}

	return {
		groups,
		orphans,
		kind_choices: catalog.listProviderKindChoices().map((choice) => ({
			kind: choice.kind,
			label_en: choice.labels.en,
			label_zh: choice.labels.zh,
			label_ja: choice.labels.ja ?? choice.labels.en,
			label_ko: choice.labels.ko ?? choice.labels.en,
			vendor_key: choice.vendorKey,
			icon_key: choice.iconKey,
		})),
		providers_with_diff: providersWithDiff,
	};
}

/** 把选中的官方值写入各 provider；单个失败不影响其余。 */
export async function applyProviderSyncService(
	repos: GatewayRepositories,
	body: ProviderSyncApplyBody,
	env?: CatalogEnv
): Promise<ProviderSyncApplyOutput> {
	const items = Array.isArray(body?.items) ? body.items : [];
	if (items.length === 0) {
		throw badRequest('items must be a non-empty array');
	}

	const catalog = getProviderCatalog(requireCurrentCatalog(await loadProviderCatalog(env)));
	let updated = 0;
	let skipped = 0;
	const failed: ProviderSyncApplyOutput['failed'] = [];
	const seen = new Set<string>();

	for (const item of items) {
		const providerId = String(item?.provider_id ?? '').trim();
		const fields = Array.isArray(item?.fields) ? item.fields.map((f) => String(f)) : [];
		if (!providerId || fields.length === 0 || seen.has(providerId)) {
			skipped += 1;
			continue;
		}
		seen.add(providerId);

		try {
			const row = await repos.providers.getProviderRowById(providerId);
			if (!row) {
				failed.push({ provider_id: providerId, message: 'Provider not found' });
				continue;
			}
			const preset = catalog.getStaticProviderPresetByKind(row.kind ?? '');
			if (!preset) {
				skipped += 1;
				continue;
			}
			const patch = buildProviderSyncPatch(row, preset, fields);
			if (Object.keys(patch).length === 0) {
				skipped += 1;
				continue;
			}
			await updateProviderService(repos, providerId, patch, env, {
				kind: row.kind ?? '',
				custom_params: row.custom_params ?? null,
				endpoints: row.endpoints ?? null,
			});
			updated += 1;
		} catch (error) {
			failed.push({
				provider_id: providerId,
				message: error instanceof Error ? error.message : String(error),
			});
		}
	}

	return { updated, skipped, failed };
}
