import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CUSTOM_PROVIDER_KIND, providerNameKindKey, suggestUniqueProviderImportName } from '@/lib/provider-kind';
import { resolveProviderCatalogOutbound } from '@/lib/provider-catalog-pure';
import { testProviderCatalog } from '@/lib/catalog/test-catalog-fixtures';

describe('provider catalog resolution and presentation', () => {
	it('infers vendor and prefers product icon_key over vendor_key', () => {
		assert.equal(
			testProviderCatalog.inferStaticProviderVendorKey({
				name: 'My OpenAI',
				endpoints: { openai: { base: 'https://api.openai.com/v1' } },
			}),
			'openai',
		);
		assert.equal(
			testProviderCatalog.inferStaticProviderIconKey({
				name: 'My Qwen Plan',
				endpoints: {
					anthropic: { base: 'https://token-plan.maas.qianwenaiapi.com/apps/anthropic' },
				},
			}),
			'qwen',
		);
		assert.equal(
			testProviderCatalog.inferStaticProviderIconKey({
				name: 'My Vertex',
				endpoints: {
					gemini: {
						base: 'https://aiplatform.googleapis.com/v1/projects/demo/locations/us-central1/publishers/google/models',
						auth: 'bearer',
					},
				},
			}),
			'vertexai',
		);
		assert.equal(
			testProviderCatalog.inferStaticProviderVendorKey({
				name: 'Custom xAI',
				endpoints: { openai: { base: 'https://api.grok.com/v1' } },
			}),
			'xai',
		);
		assert.equal(
			testProviderCatalog.inferStaticProviderVendorKey({
				name: 'Custom MiniMax CN',
				endpoints: { openai: { base: 'https://api.minimax.cn/v1' } },
			}),
			'minimax',
		);
		assert.equal(
			testProviderCatalog.inferStaticProviderVendorKey({
				name: 'Custom Tencent Intl',
				endpoints: { openai: { base: 'https://tokenhub-intl.tencentcloudmaas.com/v1' } },
			}),
			'tencent',
		);
		assert.equal(
			testProviderCatalog.inferStaticProviderIconKey({
				name: 'Custom Tencent Intl',
				endpoints: { openai: { base: 'https://tokenhub-intl.tencentcloudmaas.com/v1' } },
			}),
			'hunyuan',
		);
	});

	it('does not guess when configured endpoints point to conflicting vendors', () => {
		const mixed = {
			name: 'Mixed Gateway',
			endpoints: {
				openai: { base: 'https://api.openai.com/v1' },
				anthropic: { base: 'https://api.anthropic.com' },
			},
		};
		assert.equal(testProviderCatalog.inferStaticProviderVendorKey(mixed), 'other');
		assert.equal(testProviderCatalog.inferStaticProviderIconKey(mixed), 'other');
	});

	it('overlays catalog links by template name or endpoint and prefers referral', () => {
		const byName = testProviderCatalog.lookupStaticProviderCatalogLinks({
			name: 'Qwen AI Platform (Token Plan)',
			endpoints: null,
		});
		assert.equal(byName?.platform, 'https://bailian.console.aliyun.com');
		assert.equal(byName?.referral, 'https://www.aliyun.com/benefit?ref=octafuse');
		assert.deepEqual(resolveProviderCatalogOutbound(byName), {
			href: 'https://www.aliyun.com/benefit?ref=octafuse',
			kind: 'referral',
		});

		const byEndpoint = testProviderCatalog.lookupStaticProviderCatalogLinks({
			name: 'Custom Alias',
			endpoints: { openai: { base: 'https://api.openai.com/v1' } },
		});
		assert.equal(byEndpoint?.platform, 'https://platform.openai.com');
		assert.deepEqual(resolveProviderCatalogOutbound(byEndpoint), {
			href: 'https://platform.openai.com',
			kind: 'platform',
		});
	});

	it('uses stored kind for icon and links instead of endpoint URL, and falls back when kind is empty', () => {
		const withKind = testProviderCatalog.resolveStoredProviderPresentation({
			name: 'Proxy Alias',
			kind: 'Anthropic',
			endpoints: { openai: { base: 'https://api.openai.com/v1' } },
		});
		assert.equal(withKind.iconKey, 'anthropic');
		assert.equal(withKind.category, 'model_vendor');
		assert.equal(withKind.isPlan, false);
		assert.equal(withKind.catalogLinks?.platform, 'https://console.anthropic.com');

		const planKind = testProviderCatalog.resolveStoredProviderPresentation({
			name: 'My Plan',
			kind: 'Qwen AI Platform (Token Plan)',
			endpoints: null,
		});
		assert.equal(planKind.category, 'cloud');
		assert.equal(planKind.isPlan, true);

		const emptyKind = testProviderCatalog.resolveStoredProviderPresentation({
			name: 'Proxy Alias',
			kind: '',
			endpoints: { openai: { base: 'https://api.openai.com/v1' } },
		});
		assert.equal(emptyKind.iconKey, 'openai');
		assert.equal(emptyKind.category, 'model_vendor');
		assert.equal(emptyKind.isPlan, false);
		assert.equal(emptyKind.catalogLinks?.platform, 'https://platform.openai.com');

		const customKind = testProviderCatalog.resolveStoredProviderPresentation({
			name: 'OpenAI',
			kind: CUSTOM_PROVIDER_KIND,
			endpoints: { openai: { base: 'https://api.openai.com/v1' } },
		});
		assert.equal(customKind.iconKey, 'other');
		assert.equal(customKind.category, 'other');
		assert.equal(customKind.isPlan, false);
		assert.equal(customKind.catalogLinks, null);

		const unknownKind = testProviderCatalog.resolveStoredProviderPresentation({
			name: 'Legacy Removed',
			kind: 'Removed Template',
			endpoints: null,
		});
		assert.equal(unknownKind.category, 'other');
		assert.equal(unknownKind.isPlan, false);
	});

	it('projects localized catalog labels for admin import without mutating stored data', () => {
		const rows = testProviderCatalog.listStaticProviderImportCatalogForAdmin();
		const qwen = rows.find((r) => r.name === 'Qwen AI Platform (Token Plan)');
		assert.ok(qwen);
		assert.equal(qwen.labels?.zh?.name, '千问 AI 平台（Token Plan）');
		assert.equal(qwen.labels?.zh?.description, '千问套餐专用端点。');
		assert.equal(qwen.icon_key, 'qwen');
		assert.equal(qwen.category, 'cloud');
		assert.equal(qwen.plan, true);
		const openai = rows.find((r) => r.name === 'OpenAI');
		assert.ok(openai);
		assert.equal(openai.category, 'model_vendor');
		assert.equal(openai.plan, false);
	});

	it('suffixes import names only within the same kind', () => {
		const existing = new Set<string>([providerNameKindKey('OpenAI', 'OpenAI')]);
		assert.equal(suggestUniqueProviderImportName('OpenAI', 'OpenAI', existing), 'OpenAI (2)');
		assert.equal(suggestUniqueProviderImportName('OpenAI', 'Anthropic', existing), 'OpenAI');
	});
});
