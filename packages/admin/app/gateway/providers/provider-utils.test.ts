import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseProviderEndpoints } from '@octafuse/core/provider-endpoints';
import { testProviderCatalog } from '@/lib/catalog/test-catalog-fixtures';
import {
	filterProviderImportCatalogRows,
	providerApiKeyPreview,
	findInvalidCustomParamsBodyProtocol,
	formDataToCustomParamsMap,
	protocolCustomParamsHasValues,
	formDataToEndpointsMap,
	getProviderKeyStatus,
	providerCustomParamsToFormData,
	providerMatchesCategoryFilter,
	providerMatchesListFilter,
	providerMatchesPlanFilter,
	providerToFormData,
	tryCollapseGeminiLegacyEndpoints,
} from './provider-utils';
import {
	EMPTY_PROVIDER_FORM,
	parseProviderCategoryFilterParam,
	parseProviderListFilters,
	parseProviderPlanOnlyParam,
	type ProviderImportCatalogRow,
} from './types';
import type { GatewayProvider } from '@/lib/types';

function providerWithEndpoints(endpoints: unknown, extras: Partial<GatewayProvider> = {}): GatewayProvider {
	return {
		id: 'p1',
		name: 'P1',
		status: 'active',
		endpoints: JSON.stringify(endpoints),
		note: null,
		created_at: '',
		...extras,
	} as GatewayProvider;
}

describe('getProviderKeyStatus / providerMatchesListFilter', () => {
	it('classifies the key only, including when the provider is disabled', () => {
		assert.equal(
			getProviderKeyStatus(providerWithEndpoints({}, { has_pending_key: true, api_key: '(empty)' })),
			'pending'
		);
		assert.equal(
			getProviderKeyStatus(providerWithEndpoints({}, { status: 'disabled', api_key: 'sk-****' })),
			'key_set'
		);
		assert.equal(
			getProviderKeyStatus(providerWithEndpoints({}, { status: 'disabled', api_key: '(empty)' })),
			'no_key'
		);
		assert.equal(
			getProviderKeyStatus(providerWithEndpoints({}, { api_key: '(empty)' })),
			'no_key'
		);
		assert.equal(
			getProviderKeyStatus(providerWithEndpoints({}, { api_key: 'sk-****' })),
			'key_set'
		);
	});

	it('matches protocol and status filters', () => {
		const openai = providerWithEndpoints({
			openai: { base: 'https://api.openai.com/v1' },
		}, { api_key: 'sk-****' });
		assert.equal(providerMatchesListFilter(openai, 'openai'), true);
		assert.equal(providerMatchesListFilter(openai, 'anthropic'), false);
		assert.equal(providerMatchesListFilter(openai, 'active'), true);
		assert.equal(providerMatchesListFilter(openai, 'pending'), false);
	});
});

describe('tryCollapseGeminiLegacyEndpoints', () => {
	it('collapses URLs that differ only by trailing action', () => {
		assert.equal(
			tryCollapseGeminiLegacyEndpoints(
				'https://x.example/models/{model}:generateContent',
				'https://x.example/models/{model}:streamGenerateContent'
			),
			'https://x.example/models/{model}:{action}'
		);
	});

	it('returns null when hosts differ', () => {
		assert.equal(
			tryCollapseGeminiLegacyEndpoints(
				'https://a.example/models/{model}:generateContent',
				'https://b.example/models/{model}:streamGenerateContent'
			),
			null
		);
	});
});

describe('provider gemini form fold / round-trip', () => {
	it('folds compatible legacy keys into modelsGenerate', () => {
		const form = providerToFormData(
			providerWithEndpoints({
				gemini: {
					endpoints: {
						generateContent: 'https://x.example/models/{model}:generateContent',
						streamGenerateContent: 'https://x.example/models/{model}:streamGenerateContent',
					},
				},
			})
		);
		assert.equal(form.gemini.modelsGenerate, 'https://x.example/models/{model}:{action}');
		assert.equal(form.gemini.legacyPerAction, null);
		const map = formDataToEndpointsMap({ ...EMPTY_PROVIDER_FORM, ...form, id: 'p1', name: 'P1', note: '' });
		assert.equal(map.gemini?.endpoints?.['models.generate'], 'https://x.example/models/{model}:{action}');
		assert.equal(map.gemini?.endpoints?.generateContent, undefined);
	});

	it('preserves incompatible legacy per-action URLs on save', () => {
		const form = providerToFormData(
			providerWithEndpoints({
				gemini: {
					endpoints: {
						generateContent: 'https://a.example/models/{model}:generateContent',
						streamGenerateContent: 'https://b.example/models/{model}:streamGenerateContent',
					},
				},
			})
		);
		assert.ok(form.gemini.legacyPerAction);
		const map = formDataToEndpointsMap({ ...EMPTY_PROVIDER_FORM, ...form, id: 'p1', name: 'P1', note: '' });
		assert.equal(map.gemini?.endpoints?.generateContent, 'https://a.example/models/{model}:generateContent');
		assert.equal(
			map.gemini?.endpoints?.streamGenerateContent,
			'https://b.example/models/{model}:streamGenerateContent'
		);
		assert.equal(map.gemini?.endpoints?.['models.generate'], undefined);
	});

	it('round-trips gemini.auth and omits auto', () => {
		const form = providerToFormData(
			providerWithEndpoints({
				gemini: {
					base: 'https://zenmux.ai/api/vertex-ai/v1/publishers/google/models',
					auth: 'bearer',
				},
			})
		);
		assert.equal(form.gemini.auth, 'bearer');
		const map = formDataToEndpointsMap({
			...EMPTY_PROVIDER_FORM,
			...form,
			id: 'p1',
			name: 'P1',
			note: '',
		});
		assert.equal(map.gemini?.auth, 'bearer');
		const autoForm = {
			...form,
			gemini: { ...form.gemini, auth: 'auto' as const },
		};
		const autoMap = formDataToEndpointsMap({
			...EMPTY_PROVIDER_FORM,
			...autoForm,
			id: 'p1',
			name: 'P1',
			note: '',
		});
		assert.equal(autoMap.gemini?.auth, undefined);
	});
});

describe('Provider import preset endpoint parsing', () => {
	it('preserves Gemini Vertex prefix with bearer auth from catalog presets', () => {
		const rows = testProviderCatalog.listStaticProviderImportCatalogForAdmin();
		const qiniu = rows.find((row) => row.vendor_key === 'qiniu');
		const vertex = rows.find((row) => row.name === 'Google Vertex AI');
		assert.ok(qiniu);
		assert.ok(vertex);
		const qiniuMap = parseProviderEndpoints({ endpoints: qiniu.endpoints });
		const vertexMap = parseProviderEndpoints({ endpoints: vertex.endpoints });
		assert.equal(qiniuMap.gemini?.base, 'https://api.qnaigc.com/bypass/vertex/v1/models');
		assert.equal(qiniuMap.gemini?.auth, 'bearer');
		assert.equal(
			vertexMap.gemini?.base,
			'https://aiplatform.googleapis.com/v1/projects/YOUR_PROJECT_ID/locations/global/publishers/google/models'
		);
		assert.equal(vertexMap.gemini?.auth, 'bearer');
	});
});


describe('providerApiKeyPreview', () => {
	it('shows only the first three and last four characters with a fixed middle mask', () => {
		assert.equal(providerApiKeyPreview('sk-1234567890abcdef'), 'sk-••••••••••••cdef');
		assert.equal(providerApiKeyPreview('  tok-1234567890  '), 'tok••••••••••••7890');
	});

	it('does not reveal any part of short credentials', () => {
		for (const key of ['a', 'abcd', '12345678']) assert.equal(providerApiKeyPreview(key), '••••••••••••');
	});

	it('keeps an empty field empty instead of showing a fake credential', () => {
		assert.equal(providerApiKeyPreview(''), '');
		assert.equal(providerApiKeyPreview('   '), '');
	});

	it('shows the service-account identity without exposing its private key', () => {
		const credential = JSON.stringify({ type: 'service_account', client_email: 'test@example.com', private_key: '-----BEGIN PRIVATE KEY-----\nprivate-test-material\n-----END PRIVATE KEY-----' });
		assert.equal(providerApiKeyPreview(credential), 'sa:test@example.com');
		assert.equal(providerApiKeyPreview(credential).includes('private-test-material'), false);
	});
});


describe('provider status and protocol filters', () => {
 it('preserves legacy protocol links and ignores unknown values', () => {
  assert.deepEqual(parseProviderListFilters('anthropic', null), { status: 'all', protocol: 'anthropic' });
  assert.deepEqual(parseProviderListFilters('unknown', 'invalid'), { status: 'all', protocol: 'all' });
 });
 it('retains independent status and protocol selections', () => {
  assert.deepEqual(parseProviderListFilters('disabled', 'openai'), { status: 'disabled', protocol: 'openai' });
  const selected = parseProviderListFilters('disabled', 'openai');
  const providers = [
   providerWithEndpoints({ openai: { base: 'https://example.com/v1' } }, { id: 'active', status: 'active' }),
   providerWithEndpoints({ openai: { base: 'https://example.com/v1' } }, { id: 'disabled', status: 'disabled' }),
   providerWithEndpoints({ anthropic: { base: 'https://example.com' } }, { id: 'other', status: 'disabled' }),
  ];
  assert.deepEqual(providers.filter(p => providerMatchesListFilter(p, selected.status) && providerMatchesListFilter(p, selected.protocol)).map(p => p.id), ['disabled']);
 });
});

describe('provider custom_params form conversion', () => {
	it('treats a missing or malformed custom_params column as unconfigured', () => {
		assert.deepEqual(providerCustomParamsToFormData(providerWithEndpoints({}, { custom_params: null })), {});
		assert.deepEqual(
			providerCustomParamsToFormData(providerWithEndpoints({}, { custom_params: '{not json' })),
			{}
		);
	});

	it('round-trips a configured protocol through form state and back to the API shape', () => {
		const provider = providerWithEndpoints({}, {
			custom_params: JSON.stringify({
				openai: { headers: { 'X-Title': 'App' }, body: { max_tokens: 4096 } },
			}),
		});
		const form = providerCustomParamsToFormData(provider);
		assert.deepEqual(form.openai, {
			headers: [{ name: 'X-Title', value: 'App' }],
			bodyText: JSON.stringify({ max_tokens: 4096 }, null, 2),
		});
		const roundTripped = formDataToCustomParamsMap({ ...EMPTY_PROVIDER_FORM, customParams: form });
		assert.deepEqual(roundTripped, {
			openai: { headers: { 'X-Title': 'App' }, body: { max_tokens: 4096 } },
		});
	});

	it('drops blank header names and an empty body on write-out', () => {
		const map = formDataToCustomParamsMap({
			...EMPTY_PROVIDER_FORM,
			customParams: {
				openai: { headers: [{ name: '  ', value: 'ignored' }], bodyText: '  ' },
			},
		});
		assert.deepEqual(map, {});
	});

	it('flags the first protocol whose body text is not valid JSON', () => {
		assert.equal(
			findInvalidCustomParamsBodyProtocol({
				...EMPTY_PROVIDER_FORM,
				customParams: { openai: { headers: [], bodyText: '{not json' } },
			}),
			'openai'
		);
		assert.equal(
			findInvalidCustomParamsBodyProtocol({
				...EMPTY_PROVIDER_FORM,
				customParams: { openai: { headers: [], bodyText: '{"max_tokens": 4096}' } },
			}),
			null
		);
		assert.equal(findInvalidCustomParamsBodyProtocol(EMPTY_PROVIDER_FORM), null);
	});

	it('ignores blank header rows when checking whether protocol custom params have values', () => {
		assert.equal(protocolCustomParamsHasValues(undefined), false);
		assert.equal(
			protocolCustomParamsHasValues({ headers: [{ name: '  ', value: '' }], bodyText: '  ' }),
			false
		);
		assert.equal(
			protocolCustomParamsHasValues({ headers: [{ name: 'X-Title', value: '' }], bodyText: '' }),
			true
		);
		assert.equal(
			protocolCustomParamsHasValues({ headers: [], bodyText: '{"max_tokens": 4096}' }),
			true
		);
	});
});

describe('filterProviderImportCatalogRows', () => {
	const rows: ProviderImportCatalogRow[] = [
		{
			id: 'DeepSeek',
			name: 'DeepSeek',
			vendor_key: 'deepseek',
			vendor_label: 'DeepSeek',
			icon_key: 'deepseek',
			category: 'model_vendor',
			plan: false,
			protocols: ['openai', 'anthropic'],
			endpoints: null,
			description: 'DeepSeek official API',
			labels: {
				en: { name: 'DeepSeek', description: 'DeepSeek official API' },
				zh: { name: '深度求索', description: 'DeepSeek 官方接口' },
				ja: { name: 'DeepSeek', description: 'DeepSeek 公式 API' },
				ko: { name: 'DeepSeek', description: 'DeepSeek 공식 API' },
			},
		},
		{
			id: 'Google Gemini',
			name: 'Google Gemini',
			vendor_key: 'google',
			vendor_label: 'Google',
			icon_key: 'google',
			category: 'model_vendor',
			plan: false,
			protocols: ['gemini', 'openai'],
			endpoints: null,
			description: 'Gemini Developer API',
			labels: {
				en: { name: 'Google Gemini', description: 'Gemini Developer API' },
				zh: { name: 'Google Gemini', description: 'Gemini 开发者接口' },
				ja: { name: 'Google Gemini', description: 'Gemini Developer API' },
				ko: { name: 'Google Gemini', description: 'Gemini Developer API' },
			},
		},
		{
			id: 'Alibaba Bailian Coding Plan',
			name: 'Alibaba Bailian Coding Plan',
			vendor_key: 'aliyun',
			vendor_label: 'Alibaba Cloud',
			icon_key: 'bailian',
			category: 'cloud',
			plan: true,
			protocols: ['openai', 'anthropic'],
			endpoints: null,
			description: 'Bailian Coding Plan',
			labels: {
				en: { name: 'Alibaba Bailian Coding Plan', description: 'Bailian Coding Plan' },
				zh: { name: '阿里云百炼 Coding Plan', description: '百炼 Coding Plan 套餐' },
				ja: { name: 'Alibaba Bailian Coding Plan', description: 'Bailian Coding Plan' },
				ko: { name: 'Alibaba Bailian Coding Plan', description: 'Bailian Coding Plan' },
			},
		},
		{
			id: 'OpenRouter',
			name: 'OpenRouter',
			vendor_key: 'openrouter',
			vendor_label: 'OpenRouter',
			icon_key: 'openrouter',
			category: 'aggregator',
			plan: false,
			protocols: ['openai'],
			endpoints: null,
			description: 'Multi-provider router',
			labels: {
				en: { name: 'OpenRouter', description: 'Multi-provider router' },
				zh: { name: 'OpenRouter', description: '多模型聚合路由' },
				ja: { name: 'OpenRouter', description: 'Multi-provider router' },
				ko: { name: 'OpenRouter', description: 'Multi-provider router' },
			},
		},
	];

	it('filters by protocol, keyword, category, planOnly, and their combinations', () => {
		assert.deepEqual(
			filterProviderImportCatalogRows(rows, '', 'all').map((row) => row.id),
			['DeepSeek', 'Google Gemini', 'Alibaba Bailian Coding Plan', 'OpenRouter']
		);
		assert.deepEqual(
			filterProviderImportCatalogRows(rows, '', 'anthropic').map((row) => row.id),
			['DeepSeek', 'Alibaba Bailian Coding Plan']
		);
		assert.deepEqual(
			filterProviderImportCatalogRows(rows, '  深度求索 ', 'all').map((row) => row.id),
			['DeepSeek']
		);
		assert.deepEqual(
			filterProviderImportCatalogRows(rows, 'gemini', 'anthropic').map((row) => row.id),
			[]
		);
		assert.deepEqual(
			filterProviderImportCatalogRows(rows, 'gemini', 'openai').map((row) => row.id),
			['Google Gemini']
		);
		assert.deepEqual(
			filterProviderImportCatalogRows(rows, '', 'all', 'cloud').map((row) => row.id),
			['Alibaba Bailian Coding Plan']
		);
		assert.deepEqual(
			filterProviderImportCatalogRows(rows, '', 'all', 'aggregator').map((row) => row.id),
			['OpenRouter']
		);
		assert.deepEqual(
			filterProviderImportCatalogRows(rows, '', 'all', 'all', true).map((row) => row.id),
			['Alibaba Bailian Coding Plan']
		);
		assert.deepEqual(
			filterProviderImportCatalogRows(rows, '', 'all', 'model_vendor', true).map((row) => row.id),
			[]
		);
	});
});

describe('provider category and plan sidebar filters', () => {
	it('parses URL filter params with safe defaults', () => {
		assert.equal(parseProviderCategoryFilterParam(null), 'all');
		assert.equal(parseProviderCategoryFilterParam('invalid'), 'all');
		assert.equal(parseProviderCategoryFilterParam('cloud'), 'cloud');
		assert.equal(parseProviderCategoryFilterParam('other'), 'other');
		assert.equal(parseProviderPlanOnlyParam(null), false);
		assert.equal(parseProviderPlanOnlyParam('0'), false);
		assert.equal(parseProviderPlanOnlyParam('1'), true);
		assert.equal(parseProviderPlanOnlyParam('true'), true);
	});

	it('matches category and plan filters', () => {
		const providers = [
			providerWithEndpoints({}, { id: 'p-other', vendor_key: 'other', category: undefined, is_plan: false }),
			providerWithEndpoints({}, { id: 'p-cloud-plan', vendor_key: 'aliyun', category: 'cloud', is_plan: true }),
			providerWithEndpoints({}, { id: 'p-vendor', vendor_key: 'deepseek', category: 'model_vendor', is_plan: false }),
		];

		assert.deepEqual(
			providers.filter((p) => providerMatchesCategoryFilter(p, 'other')).map((p) => p.id),
			['p-other']
		);
		assert.deepEqual(
			providers.filter((p) => providerMatchesCategoryFilter(p, 'cloud')).map((p) => p.id),
			['p-cloud-plan']
		);
		assert.deepEqual(
			providers.filter((p) => providerMatchesPlanFilter(p, true)).map((p) => p.id),
			['p-cloud-plan']
		);
	});
});
