import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	allocateUniqueMcpSlug,
	hasUnreplacedMcpPlaceholder,
	isIncompletePrefixedHeaderValue,
	isMcpCatalogPresetConfigured,
	mcpCatalogCopy,
	mcpEndpointOriginPath,
	parseMcpServerCatalogRow,
} from './mcp-catalog';

const baseRow = {
	id: 'deepwiki',
	slug: 'deepwiki',
	category: 'docs',
	url: 'https://mcp.deepwiki.com/mcp',
	auth: { type: 'none' },
	i18n: {
		en: { name: 'DeepWiki', description: 'Search public repository documentation.' },
		zh: { name: 'DeepWiki', description: '检索公开仓库文档与代码结构。' },
	},
};

test('parseMcpServerCatalogRow accepts valid none, oauth, headers, and query presets', () => {
	assert.deepEqual(parseMcpServerCatalogRow(baseRow), baseRow);

	const oauthRow = {
		...baseRow,
		id: 'opendesign',
		slug: 'opendesign',
		category: 'design',
		url: 'https://apps.open-design.ai/mcp',
		auth: { type: 'oauth', oauth: { recommended_scopes: ['mcp:tools', 'media:generate'] } },
		defaults: { timeout_ms: 60000 },
		links: { homepage: 'https://apps.open-design.ai', docs: 'https://apps.open-design.ai/install.md' },
	};
	assert.deepEqual(parseMcpServerCatalogRow(oauthRow), oauthRow);

	const queryRow = {
		...baseRow,
		id: 'tavily',
		slug: 'tavily',
		category: 'search',
		url: 'https://mcp.tavily.com/mcp/?tavilyApiKey={{TAVILY_API_KEY}}',
		url_is_template: true,
		auth: { type: 'query' },
	};
	assert.deepEqual(parseMcpServerCatalogRow(queryRow), queryRow);

	const consoleHeadersRow = {
		...baseRow,
		id: 'aliyun-iqs',
		slug: 'aliyun-iqs',
		category: 'search',
		url: null,
		auth: { type: 'headers', headers: [{ key: 'X-API-Key', required: true }] },
	};
	assert.deepEqual(parseMcpServerCatalogRow(consoleHeadersRow), consoleHeadersRow);
});

test('parseMcpServerCatalogRow rejects insecure URLs, reserved slugs, bad headers, and invalid auth combinations', () => {
	const invalidRows: Record<string, unknown>[] = [
		{ ...baseRow, slug: 'builtin' },
		{ ...baseRow, id: 'Bad_Id' },
		{ ...baseRow, url: 'http://localhost:8080/mcp' },
		{ ...baseRow, url: 'http://mcp.example.com/mcp' },
		{ ...baseRow, url: 'https://user:pass@mcp.example.com/mcp' },
		{ ...baseRow, url: 'https://metadata.google.internal/mcp' },
		{ ...baseRow, url: 'https://{{HOST}}/mcp', url_is_template: true },
		{ ...baseRow, url: 'https://mcp.example.com/mcp', url_is_template: true },
		{ ...baseRow, url: 'https://mcp.example.com/mcp?key={{API_KEY}}', url_is_template: false },
		{ ...baseRow, url: null, url_is_template: true },
		{ ...baseRow, url: 'https://apps.example.com/mcp?foo=bar', auth: { type: 'oauth' } },
		{ ...baseRow, url: null, auth: { type: 'oauth' } },
		{ ...baseRow, auth: { type: 'oauth', headers: [{ key: 'Authorization' }] } },
		{ ...baseRow, auth: { type: 'oauth', oauth: { recommended_scopes: ['bad scope'] } } },
		{ ...baseRow, auth: { type: 'headers', headers: [] } },
		{ ...baseRow, auth: { type: 'headers', headers: [{ key: 'Host' }] } },
		{ ...baseRow, auth: { type: 'headers', headers: [{ key: 'X-Key' }, { key: 'x-key' }] } },
		{ ...baseRow, auth: { type: 'headers', headers: [{ key: 'Authorization', value_prefix: 'Bearer {{TOKEN}}' }] } },
		{ ...baseRow, auth: { type: 'query' } },
		{ ...baseRow, defaults: { timeout_ms: 500 } },
		{ ...baseRow, defaults: { max_response_bytes: 99_000_000 } },
		{ ...baseRow, links: { homepage: 'http://example.com' } },
		{ ...baseRow, links: { unknown: 'https://example.com' } },
		{ ...baseRow, i18n: { ja: { name: 'Only JA', description: 'desc' } } },
	];
	for (const row of invalidRows) {
		assert.equal(parseMcpServerCatalogRow(row), undefined, JSON.stringify(row));
	}
});

test('catalog presentation, placeholder checks, endpoint matching, and slug allocation work predictably', () => {
	assert.equal(mcpCatalogCopy(baseRow, 'zh-CN').description, '检索公开仓库文档与代码结构。');
	assert.equal(mcpCatalogCopy(baseRow, 'ja').description, 'Search public repository documentation.');

	assert.equal(hasUnreplacedMcpPlaceholder('https://mcp.tavily.com/mcp/?tavilyApiKey={{TAVILY_API_KEY}}'), true);
	assert.equal(hasUnreplacedMcpPlaceholder('https://mcp.tavily.com/mcp/?tavilyApiKey=tvly-123'), false);

	assert.equal(isIncompletePrefixedHeaderValue('Bearer ', 'Bearer '), true);
	assert.equal(isIncompletePrefixedHeaderValue('bearer', 'Bearer '), true);
	assert.equal(isIncompletePrefixedHeaderValue('Bearer secret-token', 'Bearer '), false);
	assert.equal(isIncompletePrefixedHeaderValue('raw-key', undefined), false);

	assert.equal(
		mcpEndpointOriginPath('https://mcp.tavily.com/mcp/?tavilyApiKey=***'),
		'https://mcp.tavily.com/mcp',
	);
	assert.equal(
		isMcpCatalogPresetConfigured(
			{ slug: 'tavily', url: 'https://mcp.tavily.com/mcp/?tavilyApiKey={{TAVILY_API_KEY}}' },
			[{ slug: 'my-search', urlMasked: 'https://mcp.tavily.com/mcp?tavilyApiKey=***' }],
		),
		true,
	);
	assert.equal(
		isMcpCatalogPresetConfigured(
			{ slug: 'aliyun-iqs', url: null },
			[{ slug: 'aliyun-iqs', urlMasked: 'https://iqs-mcp.aliyuncs.com/mcp' }],
		),
		true,
	);

	assert.equal(allocateUniqueMcpSlug('deepwiki', []), 'deepwiki');
	assert.equal(allocateUniqueMcpSlug('deepwiki', ['deepwiki']), 'deepwiki-2');
	assert.equal(allocateUniqueMcpSlug('deepwiki', ['deepwiki', 'deepwiki-2']), 'deepwiki-3');
	const longSlug = 'a'.repeat(40);
	assert.equal(allocateUniqueMcpSlug(longSlug, [longSlug]).length <= 40, true);
});
