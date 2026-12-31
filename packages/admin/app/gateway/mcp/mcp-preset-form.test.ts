import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TEST_MCP_SERVER_PRESETS } from '@/lib/catalog/test-catalog-fixtures';
import { buildServerFormFromPreset, findPresetFormValidationError } from './mcp-preset-form';

test('buildServerFormFromPreset prefills localized fields, deduplicates slug, and carries OAuth scopes', () => {
	const oauthPreset = TEST_MCP_SERVER_PRESETS[1]!;
	const { form, meta } = buildServerFormFromPreset(oauthPreset, 'zh', ['test-oauth']);
	assert.equal(form.slug, 'test-oauth-2');
	assert.equal(form.name, '测试设计');
	assert.equal(form.description, 'OAuth 上游设计服务。');
	assert.equal(form.url, 'https://apps.design.example/mcp');
	assert.equal(form.timeoutMs, '60000');
	assert.deepEqual(meta.recommendedScopes, ['mcp:tools', 'media:generate']);
	assert.equal(meta.setupHint, '保存后按提示完成 OAuth 授权。');
});

test('buildServerFormFromPreset prefills header prefixes and validates incomplete credentials or placeholders', () => {
	const queryPreset = TEST_MCP_SERVER_PRESETS[2]!;
	const queryBuilt = buildServerFormFromPreset(queryPreset, 'en', []);
	assert.equal(findPresetFormValidationError(queryBuilt.form, queryBuilt.meta), 'replacePlaceholderUrl');
	assert.equal(
		findPresetFormValidationError(
			{ ...queryBuilt.form, url: 'https://mcp.search.example/mcp/?apiKey=real-key' },
			queryBuilt.meta,
		),
		null,
	);

	const headerPreset = TEST_MCP_SERVER_PRESETS[3]!;
	const headerBuilt = buildServerFormFromPreset(headerPreset, 'en', []);
	assert.deepEqual(headerBuilt.form.headers, [{ key: 'Authorization', value: 'Bearer ' }]);
	assert.equal(findPresetFormValidationError(headerBuilt.form, headerBuilt.meta), 'fillHeaderCredential');
	assert.equal(
		findPresetFormValidationError(
			{ ...headerBuilt.form, headers: [{ key: 'Authorization', value: 'Bearer {{SECRET}}' }] },
			headerBuilt.meta,
		),
		'replacePlaceholderHeader',
	);
	assert.equal(
		findPresetFormValidationError(
			{ ...headerBuilt.form, headers: [{ key: 'Authorization', value: 'Bearer live-token' }] },
			headerBuilt.meta,
		),
		null,
	);
});
