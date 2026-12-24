import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	CUSTOM_PROVIDER_KIND,
	UNCLASSIFIED_PROVIDER_KIND_FILTER,
	buildProviderKindFilterOptions,
	compareProvidersByKindThenName,
	formatProviderAccountLabel,
	formatProviderPickerLabel,
	liveProviderPickerLabel,
	pickProviderCatalogText,
	pickProviderKindLabel,
	providerAccountIdentity,
	providerCatalogLocale,
	providerKindDisplayLabel,
	providerKindFilterKey,
	providerKindSnapshotLabels,
	sortProvidersByKindThenName,
} from './provider-kind';

const ark = { en: 'Volcengine Ark', zh: '火山方舟' };
const studio = { en: 'Alibaba Cloud Model Studio', zh: '阿里云百炼' };

describe('provider catalog locale', () => {
	const labels = { en: 'Volcengine Ark', zh: '火山方舟', ja: '火山エンジン Ark', ko: '볼크엔진 Ark' };

	it('maps interface languages and falls back to English', () => {
		assert.equal(providerCatalogLocale('ja'), 'ja');
		assert.equal(providerCatalogLocale('ko-KR'), 'ko');
		assert.equal(providerCatalogLocale('zh-CN'), 'zh');
		assert.equal(providerCatalogLocale('fr'), 'en');
		assert.equal(pickProviderKindLabel(labels, 'ja'), '火山エンジン Ark');
		assert.equal(pickProviderKindLabel(labels, 'ko'), '볼크엔진 Ark');
		assert.equal(pickProviderKindLabel({ en: 'Volcengine Ark', zh: '火山方舟' }, 'ja'), 'Volcengine Ark');
		assert.equal(
			pickProviderCatalogText({ en: 'English', zh: '中文', ja: '日本語', ko: '한국어' }, 'ko'),
			'한국어',
		);
		assert.equal(
			providerKindDisplayLabel({ kind: 'Volcengine Ark', kind_labels: labels }, 'ja', 'Custom'),
			'火山エンジン Ark',
		);
	});
});

describe('formatProviderPickerLabel', () => {
	it('puts the type before the account alias', () => {
		assert.equal(formatProviderPickerLabel('1084', 'Volcengine Ark'), 'Volcengine Ark · 1084');
	});

	it('keeps the account-first label for already chosen accounts', () => {
		assert.equal(formatProviderAccountLabel('1084', 'Volcengine Ark'), '1084 · Volcengine Ark');
	});

	it('omits a missing type and a type that repeats the alias', () => {
		assert.equal(formatProviderPickerLabel('七牛云', null), '七牛云');
		assert.equal(formatProviderPickerLabel('Moonshot AI', 'moonshot ai'), 'Moonshot AI');
	});
});

describe('providerAccountIdentity', () => {
	it('keeps the alias and type on separate lines', () => {
		assert.deepEqual(
			providerAccountIdentity({ name: '1084', kind: 'ark', kind_labels: ark }, 'en', 'Custom'),
			{ name: '1084', kind: 'Volcengine Ark', title: '1084 · Volcengine Ark' },
		);
	});

	it('hides a type that repeats the alias and falls back when the account is missing', () => {
		assert.deepEqual(
			providerAccountIdentity(
				{ name: 'Moonshot AI', kind: 'x', kind_labels: { en: 'moonshot ai', zh: '月之暗面' } },
				'en',
				'Custom',
			),
			{ name: 'Moonshot AI', kind: null, title: 'Moonshot AI' },
		);
		assert.deepEqual(providerAccountIdentity(undefined, 'en', 'Custom', 'snapshot'), {
			name: 'snapshot',
			kind: null,
			title: 'snapshot',
		});
	});
});

describe('providerKindFilterKey', () => {
	it('uses a dedicated key for an empty kind', () => {
		assert.equal(providerKindFilterKey(''), UNCLASSIFIED_PROVIDER_KIND_FILTER);
		assert.equal(providerKindFilterKey('  '), UNCLASSIFIED_PROVIDER_KIND_FILTER);
		assert.equal(providerKindFilterKey('openai'), 'openai');
	});
});

describe('compareProvidersByKindThenName', () => {
	const providers = [
		{ id: 'b', name: '谷仓', kind: 'studio', kind_labels: studio },
		{ id: 'a', name: '七牛云', kind: '' },
		{ id: 'c', name: '1084', kind: 'ark', kind_labels: ark },
		{ id: 'd', name: '8612', kind: 'ark', kind_labels: ark },
		{ id: 'e', name: '自定义甲', kind: CUSTOM_PROVIDER_KIND },
	];

	it('groups the same localized type and leaves unclassified last', () => {
		const sorted = sortProvidersByKindThenName(providers, 'zh', '自定义').map((provider) => provider.name);
		assert.deepEqual(sorted, ['谷仓', '1084', '8612', '自定义甲', '七牛云']);
	});

	it('uses the localized type name for the current locale', () => {
		const left = { name: 'a', kind: 'z', kind_labels: { en: 'Zoom', zh: '阿尔法' } };
		const right = { name: 'b', kind: 'a', kind_labels: { en: 'Alpha', zh: '泽塔' } };
		assert.ok(compareProvidersByKindThenName(left, right, 'en', 'Custom') > 0);
		assert.ok(compareProvidersByKindThenName(left, right, 'zh', '自定义') < 0);
	});
});

describe('buildProviderKindFilterOptions', () => {
	it('counts routes per type and hides types with no provider', () => {
		const options = buildProviderKindFilterOptions({
			providers: [
				{ id: 'p1', name: '1084', kind: 'ark', kind_labels: ark },
				{ id: 'p2', name: '8612', kind: 'ark', kind_labels: ark },
				{ id: 'p3', name: '七牛云', kind: '' },
			],
			routeProviderIds: ['p1', 'p1', 'p2', 'missing'],
			locale: 'en',
			customLabel: 'Custom',
			unclassifiedLabel: 'Unclassified',
		});
		assert.deepEqual(options, [
			{ key: 'ark', label: 'Volcengine Ark', count: 3 },
			{ key: UNCLASSIFIED_PROVIDER_KIND_FILTER, label: 'Unclassified', count: 0 },
		]);
	});

	it('keeps a selected type that is no longer in the catalog', () => {
		const options = buildProviderKindFilterOptions({
			providers: [],
			routeProviderIds: [],
			locale: 'en',
			customLabel: 'Custom',
			unclassifiedLabel: 'Unclassified',
			selectedKey: 'gone',
		});
		assert.deepEqual(options, [{ key: 'gone', label: 'gone', count: 0 }]);
	});
});

describe('providerKindSnapshotLabels', () => {
	const kindLabelsByKind = {
		'Google Gemini (Generative Language API)': {
			en: 'Google Gemini',
			zh: 'Google Gemini',
		},
		'Baidu Cloud Model Service (Guangzhou)': {
			en: 'Baidu Cloud (Guangzhou)',
			zh: '百度云（广州）',
		},
	};

	it('resolves catalog labels for a deleted provider snapshot', () => {
		const labels = providerKindSnapshotLabels('  Baidu Cloud Model Service (Guangzhou)  ', kindLabelsByKind);
		assert.deepEqual(labels, { en: 'Baidu Cloud (Guangzhou)', zh: '百度云（广州）' });
		assert.equal(
			providerKindDisplayLabel({ kind: 'Baidu Cloud Model Service (Guangzhou)', kind_labels: labels }, 'zh', '自定义'),
			'百度云（广州）',
		);
		assert.equal(
			liveProviderPickerLabel(
				{ kind: 'Google Gemini (Generative Language API)', kind_labels: providerKindSnapshotLabels('Google Gemini (Generative Language API)', kindLabelsByKind), name: '主账号' },
				'zh',
				'自定义',
			),
			'Google Gemini · 主账号',
		);
	});

	it('returns null for empty, custom, unknown, or missing map', () => {
		assert.equal(providerKindSnapshotLabels('', kindLabelsByKind), null);
		assert.equal(providerKindSnapshotLabels(CUSTOM_PROVIDER_KIND, kindLabelsByKind), null);
		assert.equal(providerKindSnapshotLabels('Unknown Provider', kindLabelsByKind), null);
		assert.equal(providerKindSnapshotLabels('Baidu Cloud Model Service (Guangzhou)', undefined), null);
	});
});
