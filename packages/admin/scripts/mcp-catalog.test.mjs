import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright-core';

const { origin } = new URL(process.env.ADMIN_TEST_ORIGIN ?? 'http://localhost:8789');
let browser;
before(async () => { browser = await chromium.launch({ channel: 'chrome' }); });
after(async () => { await browser?.close(); });

const CATALOG_PRESETS = [
	{
		id: 'deepwiki',
		slug: 'deepwiki',
		category: 'docs',
		url: 'https://mcp.deepwiki.com/mcp',
		auth: { type: 'none' },
		i18n: {
			en: { name: 'DeepWiki', description: 'Public repository docs.', setup_hint: 'Save and sync directly.' },
			zh: { name: 'DeepWiki', description: '公开仓库文档检索。', setup_hint: '公开免鉴权，保存后直接同步目录。' },
		},
		links: { homepage: 'https://deepwiki.com' },
	},
	{
		id: 'opendesign',
		slug: 'opendesign',
		category: 'design',
		url: 'https://apps.open-design.ai/mcp',
		auth: { type: 'oauth', oauth: { recommended_scopes: ['mcp:tools', 'media:generate', 'assets:read'] } },
		defaults: { timeout_ms: 60000 },
		i18n: {
			en: { name: 'Open Design', description: 'Design media MCP.', setup_hint: 'Authorize OAuth after saving.' },
			zh: { name: 'Open Design', description: '远程设计媒体 MCP。', setup_hint: '保存后将预填推荐 OAuth 权限范围。' },
		},
		links: { homepage: 'https://apps.open-design.ai', docs: 'https://apps.open-design.ai/install.md' },
	},
	{
		id: 'tavily',
		slug: 'tavily',
		category: 'search',
		url: 'https://mcp.tavily.com/mcp/?tavilyApiKey={{TAVILY_API_KEY}}',
		url_is_template: true,
		auth: { type: 'query' },
		i18n: {
			en: { name: 'Tavily', description: 'Web search MCP.', setup_hint: 'Replace {{TAVILY_API_KEY}} before saving.' },
			zh: { name: 'Tavily', description: '实时网页搜索 MCP。', setup_hint: '保存前请替换地址中的 {{TAVILY_API_KEY}}。' },
		},
		links: { api_keys: 'https://app.tavily.com/home' },
	},
	{
		id: 'tencent-yuanbao-search',
		slug: 'tencent-yuanbao-search',
		category: 'search',
		url: 'https://api.wsa.cloud.tencent.com/Mcp',
		auth: { type: 'headers', headers: [{ key: 'Authorization', value_prefix: 'Bearer ', required: true }] },
		i18n: {
			en: { name: 'Tencent Yuanbao Search', description: 'Web search MCP.' },
			zh: { name: '腾讯元宝搜索', description: '腾讯云搜索 MCP。', setup_hint: '在 Bearer 后补充真实 API Key。' },
		},
	},
];

function serverRow(overrides = {}) {
	return {
		id: 'srv-1',
		slug: 'deepwiki',
		name: 'DeepWiki',
		description: '公开仓库文档检索。',
		status: 'active',
		urlMasked: 'https://mcp.deepwiki.com/mcp',
		upstreamOAuth: { status: 'disconnected', scopes: [], expiresAt: null, refreshable: false },
		pricing: { v: 2, unit: 'request', config: {}, standard: 0, chargedFactor: 0, meteredFactor: 1 },
		authHeaderNames: [],
		timeoutMs: 30000,
		maxResponseBytes: 1048576,
		lastSyncedAt: null,
		lastSyncError: null,
		enabledCount: 0,
		pendingCount: 0,
		...overrides,
	};
}

async function openMcpPage(t, { initialServers = [], catalogStatus = 200, detection = 'required' } = {}) {
	const page = await browser.newPage({ serviceWorkers: 'block', reducedMotion: 'reduce' });
	t.after(() => page.close());
	await page.context().addCookies([{ url: origin, name: 'NEXT_LOCALE', value: 'zh' }]);

	const servers = [...initialServers];
	const catalogRequests = [];
	const createdPayloads = [];
	let seq = servers.length + 1;

	await page.route('**/*', (route) => {
		const request = route.request();
		const url = new URL(request.url());
		if (url.origin !== origin) return route.abort();
		if (!url.pathname.startsWith('/api/')) return route.continue();

		const ok = (data, extra = {}) => route.fulfill({ json: { success: true, data, ...extra } });
		if (url.pathname === '/api/auth/check') return route.fulfill({ json: { authenticated: true } });
		if (url.pathname === '/api/admin/me/permissions') {
			return ok({ type: 'employee', permissions: ['mcp.read', 'mcp.write'] });
		}
		if (url.pathname === '/api/admin/me/ui-context') {
			return ok({ business_timezone: 'Asia/Shanghai', billing_currency: 'USD' });
		}
		if (url.pathname === '/api/admin/maintenance') return ok({ config: { enabled: false, messages: {} } });

		if (request.method() === 'GET' && url.pathname === '/api/admin/mcp-servers/import/catalog') {
			catalogRequests.push(url.pathname);
			if (catalogStatus !== 200) {
				return route.fulfill({
					status: catalogStatus,
					json: { success: false, message: 'Catalog service is unavailable. Please try again later.' },
				});
			}
			return ok(CATALOG_PRESETS, { count: CATALOG_PRESETS.length });
		}

		if (request.method() === 'GET' && url.pathname === '/api/admin/mcp-servers') {
			return ok(servers);
		}
		if (request.method() === 'POST' && url.pathname === '/api/admin/mcp-servers') {
			const payload = request.postDataJSON();
			createdPayloads.push(payload);
			const created = serverRow({
				id: `srv-${seq++}`,
				slug: payload.slug,
				name: payload.name,
				description: payload.description ?? null,
				urlMasked: payload.url.replace(/tavilyApiKey=[^&]+/, 'tavilyApiKey=***'),
				authHeaderNames: Object.keys(payload.authHeaders ?? {}),
				timeoutMs: payload.timeoutMs ?? 30000,
			});
			servers.push(created);
			return ok({ id: created.id, slug: created.slug });
		}
		const detectMatch = /^\/api\/admin\/mcp-servers\/([^/]+)\/oauth\/detect$/.exec(url.pathname);
		if (request.method() === 'POST' && detectMatch) {
			const target = servers.find((s) => s.id === detectMatch[1]);
			if (target && detection === 'required') {
				target.upstreamOAuth = { status: 'required', scopes: ['mcp:tools'], expiresAt: null, refreshable: false };
			}
			return ok({ status: detection });
		}
		const detailMatch = /^\/api\/admin\/mcp-servers\/([^/]+)$/.exec(url.pathname);
		if (request.method() === 'GET' && detailMatch) {
			const target = servers.find((s) => s.id === detailMatch[1]);
			if (!target) return route.fulfill({ status: 404, json: { success: false, message: 'Not found' } });
			return ok({ server: target, items: [] });
		}
		return route.abort();
	});

	await page.goto(origin + '/gateway/mcp', { waitUntil: 'domcontentloaded' });
	return { page, catalogRequests, createdPayloads };
}

test('MCP catalog loads lazily from the directory add card, marks configured items, deduplicates slug, and prefills OAuth recommended scopes', async (t) => {
	const { page, catalogRequests, createdPayloads } = await openMcpPage(t, {
		initialServers: [serverRow({ id: 'srv-existing', slug: 'opendesign', name: 'Existing Open Design', urlMasked: 'https://apps.open-design.ai/mcp' })],
	});

	const addCard = page.getByLabel('服务目录').getByRole('button', { name: /添加服务/ });
	await addCard.waitFor();
	assert.equal(await page.getByRole('button', { name: '从目录添加' }).count(), 0);
	assert.equal(catalogRequests.length, 0);

	await addCard.click();
	const catalogDialog = page.getByRole('dialog', { name: 'MCP 服务目录' });
	await catalogDialog.waitFor();
	assert.equal(catalogRequests.length, 1);

	const openDesignCard = catalogDialog.locator('li', { hasText: 'Open Design' });
	await openDesignCard.getByText('已添加').waitFor();
	await openDesignCard.getByRole('button', { name: '再添一个' }).click();

	const formDialog = page.getByRole('dialog', { name: '添加服务' });
	await formDialog.waitFor();
	assert.equal(await formDialog.getByLabel(/^上游地址/).inputValue(), 'https://apps.open-design.ai/mcp');
	assert.equal(await formDialog.getByLabel(/^标识/).inputValue(), 'opendesign-2');
	await formDialog.getByText('模板 · Open Design').waitFor();

	await formDialog.getByRole('button', { name: '创建服务' }).click();
	const oauthDialog = page.getByRole('dialog', { name: /上游 OAuth 2\.0/ });
	await oauthDialog.waitFor();
	assert.equal(await oauthDialog.getByLabel('权限范围').inputValue(), 'mcp:tools media:generate assets:read');
	assert.equal(createdPayloads.length, 1);
	assert.equal(createdPayloads[0].timeoutMs, 60000);
});

test('MCP catalog template guards prevent submitting unreplaced URL placeholders and bare header prefixes', async (t) => {
	const { page, createdPayloads } = await openMcpPage(t);

	await page.getByRole('button', { name: '添加服务' }).click();
	const catalogDialog = page.getByRole('dialog', { name: 'MCP 服务目录' });
	await catalogDialog.getByLabel('按鉴权方式筛选').selectOption('query');
	await catalogDialog.locator('li', { hasText: 'Tavily' }).getByRole('button', { name: '使用模板' }).click();

	const formDialog = page.getByRole('dialog', { name: '添加服务' });
	await formDialog.getByRole('button', { name: '创建服务' }).click();
	await formDialog.getByRole('alert').filter({ hasText: '{{...}}' }).waitFor();
	assert.equal(createdPayloads.length, 0);

	await formDialog.getByLabel(/^上游地址/).fill('https://mcp.tavily.com/mcp/?tavilyApiKey=tvly-live-key');
	await formDialog.getByRole('button', { name: '创建服务' }).click();
	await formDialog.waitFor({ state: 'hidden' });
	assert.equal(createdPayloads.length, 1);

	await page.getByLabel('服务目录').getByRole('button', { name: /添加服务/ }).click();
	await catalogDialog.locator('li', { hasText: '腾讯元宝搜索' }).getByRole('button', { name: '使用模板' }).click();
	await formDialog.waitFor();
	assert.equal(await formDialog.getByLabel('头名称').first().inputValue(), 'Authorization');
	assert.equal(await formDialog.getByLabel('头内容').first().inputValue(), 'Bearer ');
	await formDialog.getByRole('button', { name: '创建服务' }).click();
	await formDialog.getByRole('alert').filter({ hasText: '预设请求头前缀' }).waitFor();
	assert.equal(createdPayloads.length, 1);
});

test('MCP catalog surfaces 503 unavailability cleanly and allows manual fallback', async (t) => {
	const { page } = await openMcpPage(t, { catalogStatus: 503 });

	await page.getByRole('button', { name: '添加服务' }).click();
	const catalogDialog = page.getByRole('dialog', { name: 'MCP 服务目录' });
	await catalogDialog.getByRole('alert').filter({ hasText: 'Catalog service is unavailable' }).waitFor();

	await catalogDialog.getByRole('alert').getByRole('button', { name: '手动添加' }).click();
	await page.getByRole('dialog', { name: '添加服务' }).waitFor();
});
