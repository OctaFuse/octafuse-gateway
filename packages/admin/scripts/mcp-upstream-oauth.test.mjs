import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright-core';

const { origin } = new URL(process.env.ADMIN_TEST_ORIGIN ?? 'http://localhost:8789');
let browser;
before(async () => { browser = await chromium.launch({ channel: 'chrome' }); });
after(async () => { await browser?.close(); });

function service(status, overrides = {}) {
	return {
		id: 'test-mcp', slug: 'demo', name: 'Demo', status: 'active', urlMasked: 'https://example.com/mcp',
		upstreamOAuth: { status, scopes: [], expiresAt: null, refreshable: false },
		pricing: { v: 2, unit: 'request', config: {}, standard: 0, chargedFactor: 0, meteredFactor: 1 },
		authHeaderNames: [], timeoutMs: 30000, maxResponseBytes: 1048576,
		lastSyncedAt: null, lastSyncError: null, ...overrides,
	};
}

const api = '/api/admin/mcp-servers';
const detectPath = api + '/test-mcp/oauth/detect';

function toolItem(id, enabled = false) {
	return {
		id, kind: 'tool', upstreamKey: id, exposedName: 'demo__' + id,
		definition: { name: id }, pendingDefinition: null, pricing: null,
		reviewState: enabled ? 'none' : 'new', status: enabled ? 'enabled' : 'disabled',
	};
}

async function openServices(t, server, { detection = 'required', canWrite = true, firstServer, search = '', items = [], config, listFailed = false } = {}) {
	const page = await browser.newPage({ serviceWorkers: 'block', reducedMotion: 'reduce' });
	t.after(() => page.close());
	await page.context().addCookies([{ url: origin, name: 'NEXT_LOCALE', value: 'zh' }]);
	const writes = [];
	const reads = [];
	const permissions = canWrite ? ['mcp.read', 'mcp.write', 'mcp.secrets.read'] : ['mcp.read'];
	if (config !== undefined) {
		permissions.push('config.read', 'user_keys.read');
		if (canWrite) permissions.push('config.write');
	}
	await page.route('**/*', route => {
		const request = route.request();
		const url = new URL(request.url());
		if (request.method() !== 'GET') writes.push(url.pathname);
		if (url.origin !== origin) return route.abort();
		const ok = data => route.fulfill({ json: { success: true, data } });
		if (request.method() !== 'GET') {
			if (request.method() === 'DELETE' && server && url.pathname === api + '/' + server.id) {
				server = null;
				return ok({ revoked: false });
			}
			if (request.method() !== 'POST') return route.abort();
			if (url.pathname === api) {
				const { name, slug, authHeaders } = request.postDataJSON();
				server = service('disconnected', { name, slug, authHeaderNames: Object.keys(authHeaders) });
				return ok({ id: server.id, slug: server.slug });
			}
			if (server && url.pathname === detectPath) {
				if (detection === 'required') server.upstreamOAuth.status = 'required';
				return ok({ status: detection });
			}
			if (server && url.pathname === api + '/' + server.id + '/sync') {
				const added = items.length ? [] : [toolItem('search'), toolItem('list')];
				items.push(...added);
				server.lastSyncedAt = new Date().toISOString();
				server.lastSyncError = null;
				return ok({ added, changed: [], removed: [] });
			}
			if (server && url.pathname === api + '/' + server.id + '/items/status') {
				const { ids, status } = request.postDataJSON();
				for (const item of items) if (ids.includes(item.id)) Object.assign(item, { status, reviewState: 'none' });
				return ok({});
			}
			return route.abort();
		}
		if (!url.pathname.startsWith('/api/')) return route.continue();
		reads.push(url.pathname);
		if (url.pathname === '/api/auth/check') return route.fulfill({ json: { authenticated: true } });
		if (url.pathname === '/api/admin/me/permissions') return ok({ type: 'employee', permissions });
		if (url.pathname === '/api/admin/config' && config !== undefined) return ok(config);
		if (url.pathname === '/api/admin/oauth/apps') return ok({ apps: [], unattributed: [], unattributed_client_count: 0 });
		if (url.pathname === '/api/admin/oauth-access-tokens') return ok({ items: [], total: 0 });
		if (url.pathname === '/api/admin/me/ui-context') return ok({ business_timezone: 'Asia/Shanghai', billing_currency: 'USD' });
		if (url.pathname === '/api/admin/maintenance') return ok({ config: { enabled: false, messages: {} } });
		if (url.pathname === api + '/import/catalog') return ok([]);
		if (url.pathname === api) {
			if (listFailed) return route.fulfill({ status: 503, json: { success: false } });
			// Only the list endpoint supplies aggregate counts.
			const list = firstServer ? [{ ...firstServer, enabledCount: 0, pendingCount: 0 }] : [];
			if (server) list.push({
				...server, enabledCount: items.filter(i => i.status === 'enabled').length,
				pendingCount: items.filter(i => i.reviewState === 'new').length,
			});
			return ok(list);
		}
		const selected = [server, firstServer].find(s => s && url.pathname === api + '/' + s.id);
		if (selected) return ok({ server: selected, items: selected === server ? items : [] });
		return route.abort();
	});
	await page.goto(origin + '/gateway/mcp' + search, { waitUntil: 'domcontentloaded' });
	const panel = page.locator('#mcp-panel-services');
	const header = panel.locator('header');
	const catalog = panel.getByRole('region', { name: '目录与计费', exact: true });
	const oauth = page.getByRole('dialog', { name: /上游 OAuth 2\.0/ });
	const authorize = panel.getByRole('button', { name: 'OAuth 授权', exact: true });
	const sync = catalog.getByRole('button', { name: '同步目录', exact: true });
	const retry = catalog.getByRole('button', { name: '重试同步', exact: true });
	const more = header.getByRole('button', { name: '更多', exact: true });
	return { page, writes, reads, header, catalog, oauth, authorize, sync, retry, more };
}

async function createService(page, authorization = false) {
	await page.getByRole('button', { name: '添加服务' }).click();
	const catalogDialog = page.getByRole('dialog', { name: 'MCP 服务目录' });
	await catalogDialog.waitFor();
	await catalogDialog.getByRole('button', { name: '手动添加' }).click();
	const form = page.getByRole('dialog', { name: '添加服务' });
	const name = form.getByLabel(/^名称/);
	const slug = form.getByLabel(/^标识/);
	await name.fill('Demo Server');
	assert.equal(await slug.inputValue(), 'demo-server');
	await slug.fill('demo');
	await name.fill('Renamed');
	assert.equal(await slug.inputValue(), 'demo');
	await form.getByLabel(/^上游地址/).fill('https://example.com/mcp');
	assert.equal(await form.getByRole('radio', { name: 'OAuth 2.0' }).count(), 0);
	if (authorization) {
		await form.getByRole('button', { name: /静态认证头/ }).click();
		await form.getByLabel('头名称', { exact: true }).fill('authorization');
		await form.getByLabel('头内容', { exact: true }).fill('Bearer fixture');
	}
	const created = page.waitForRequest(request => request.url() === origin + api && request.method() === 'POST');
	await form.getByRole('button', { name: '创建服务' }).click();
	const body = (await created).postDataJSON();
	assert.equal(body.slug, 'demo');
	assert.ok(!('upstreamAuth' in body));
	assert.deepEqual(body.authHeaders, authorization ? { authorization: 'Bearer fixture' } : {});
}

test('detecting OAuth after creation opens consent setup and keeps authorization ahead of sync across reloads', async t => {
	const { page, writes, oauth, authorize } = await openServices(t);
	await createService(page);
	await oauth.waitFor();
	await oauth.getByRole('button', { name: '取消' }).click();
	await authorize.waitFor();
	await page.reload({ waitUntil: 'domcontentloaded' });
	await authorize.waitFor();
	assert.equal(await page.getByRole('button', { name: '同步目录', exact: true }).and(page.locator(':enabled')).count(), 0);
	await authorize.click();
	await oauth.waitFor();
	assert.deepEqual(writes, [api, detectPath], 'No automatic consent, sync or repeated detection');
});

for (const detection of ['direct', 'unknown']) {
	test(detection + ' detection leaves sync and authorization to the administrator', async t => {
		const { page, writes, oauth, sync } = await openServices(t, undefined, { detection });
		await createService(page);
		await sync.and(page.locator(':enabled')).waitFor();
		assert.equal(await oauth.count(), 0);
		assert.deepEqual(writes, [api, detectPath]);
	});
}

test('a direct connection can recover from a sync error with OAuth', async t => {
	const direct = await openServices(t, service('disconnected', { lastSyncError: 'MCP initialize failed' }));
	await direct.retry.waitFor();
	assert.ok(await direct.retry.isEnabled());
	await direct.authorize.click();
	await direct.oauth.waitFor();
});

test('an OAuth connection without stored headers offers catalog sync but no empty secrets', async t => {
	const { sync, header } = await openServices(t, service('connected'));
	await sync.waitFor();
	assert.ok(await sync.isEnabled());
	assert.match(await header.innerText(), /OAuth 已连接/);
	assert.doesNotMatch(await header.innerText(), /认证头|查看明文/);
	assert.equal(await header.getByRole('button', { name: '同步目录', exact: true }).count(), 0);
	await header.getByRole('button', { name: 'OAuth 已连接' }).click();
	await header.getByRole('button', { name: '断开 OAuth 连接' }).waitFor();
	assert.ok(await header.getByRole('button', { name: '重新授权' }).isEnabled());
});

test('OAuth keeps custom request headers in advanced settings and respects read-only access', async t => {
	const server = service('connected', { authHeaderNames: ['X-Workspace'] });
	const { header, catalog } = await openServices(t, server, { canWrite: false });
	await header.getByRole('button', { name: 'OAuth 已连接' }).waitFor();
	assert.doesNotMatch(await header.innerText(), /认证头|X-Workspace/);
	await header.locator('summary').filter({ hasText: '高级设置' }).click();
	await header.getByText('X-Workspace', { exact: true }).waitFor();
	assert.equal(await header.getByRole('button', { name: /查看明文|测试连接/ }).count(), 0);
	assert.equal(await catalog.getByRole('button', { name: /同步目录/ }).count(), 0);
});

test('editing an OAuth service offers optional headers without suggesting a static Authorization value', async t => {
	const { page, header, writes } = await openServices(t, service('connected'));
	await header.getByRole('button', { name: '编辑', exact: true }).click();
	const form = page.getByRole('dialog', { name: /编辑服务配置/ });
	const extra = form.getByRole('button', { name: /额外请求头/ });
	await extra.waitFor();
	assert.equal(await extra.getAttribute('aria-expanded'), 'false');
	assert.doesNotMatch(await form.innerText(), /静态认证头/);
	await extra.click();
	assert.equal(await form.getByLabel('头名称', { exact: true }).getAttribute('placeholder'), 'X-Workspace');
	assert.match(await form.innerText(), /自动填写 Authorization/);
	assert.deepEqual(writes, []);
});

test('a URL with query parameters can be revealed but cannot start OAuth', async t => {
	const server = service('disconnected', { urlMasked: 'https://example.com/mcp?key=***' });
	const { header, page, authorize } = await openServices(t, server);
	await page.route('**/test-mcp/reveal', route => route.fulfill({
		json: { success: true, data: { url: 'https://example.com/mcp?key=fixture', authHeaders: {} } },
	}));
	await header.getByRole('button', { name: '查看明文' }).click();
	await header.getByText('https://example.com/mcp?key=fixture', { exact: true }).waitFor();
	await header.getByRole('button', { name: '隐藏明文' }).click();
	assert.doesNotMatch(await header.innerText(), /fixture|认证头/);
	await header.locator('summary').filter({ hasText: '高级设置' }).click();
	assert.equal(await authorize.count(), 0);
	assert.match(await header.innerText(), /查询参数/);
});

test('a healthy direct service without an OAuth challenge hides OAuth authorization under advanced settings', async t => {
	const { header, authorize } = await openServices(t, service('disconnected'));
	await header.locator('summary').filter({ hasText: '高级设置' }).click();
	assert.equal(await authorize.count(), 0);
});

test('a connection test reports separately from a persisted sync failure without raw error toasts', async t => {
	const server = service('disconnected', { authHeaderNames: ['Authorization'] });
	const { page, header, catalog, sync, retry } = await openServices(t, server);
	const syncError = 'MCP upstream request failed';
	const testError = 'MCP upstream timed out';
	const fail = (route, message) => route.fulfill({ status: 400, json: { success: false, message } });
	await page.route('**/test-mcp/sync', route => {
		server.lastSyncError = syncError;
		server.lastSyncedAt = new Date().toISOString();
		return fail(route, syncError);
	}, { times: 1 });
	await page.route('**/test-mcp/test', route => fail(route, testError), { times: 1 });
	await sync.click();
	await retry.waitFor();
	assert.doesNotMatch(await page.locator('body').innerText(), /MCP upstream request failed/);
	assert.doesNotMatch(await catalog.innerText(), /上次同步 ·/);
	const testButton = header.getByRole('button', { name: '测试连接' });
	await testButton.click();
	await header.getByText('上游连接测试失败').waitFor();
	await testButton.waitFor();
	assert.doesNotMatch(await page.locator('body').innerText(), /MCP upstream timed out/);
	await header.locator('summary').filter({ hasText: '错误详情' }).click();
	await header.getByText(testError, { exact: true }).waitFor();
	await catalog.locator('summary').filter({ hasText: '错误详情' }).click();
	await catalog.getByText(syncError, { exact: true }).waitFor();
	await page.route('**/test-mcp/test', route => route.fulfill({
		json: { success: true, data: { counts: { tools: 1, prompts: 0, resources: 0 } } },
	}), { times: 1 });
	await testButton.click();
	await catalog.getByText(/连接测试已通过/).waitFor();
	assert.ok(await retry.isVisible());
	assert.doesNotMatch(await header.innerText(), /测试失败/);
	await retry.click();
	await sync.waitFor();
	assert.equal(await catalog.getByText(syncError, { exact: true }).count(), 0);
});

async function expandClientAccess(catalog) {
	const summary = catalog.locator('summary').filter({ hasText: '客户端接入' });
	await summary.waitFor();
	assert.equal(await summary.evaluate(node => node.closest('details').open), false);
	await summary.click();
}

test('a failed static sync leaves published tools available and keeps retry and diagnostics in the catalog', async t => {
	const lastSyncError = 'MCP initialize failed';
	const server = service('disconnected', {
		authHeaderNames: ['Authorization'], lastSyncError, lastSyncedAt: new Date().toISOString(),
	});
	const { page, header, catalog, sync, retry, writes } = await openServices(t, server, { items: [toolItem('search', true)] });
	await retry.waitFor();
	assert.match(await header.innerText(), /Authorization/);
	assert.doesNotMatch(await header.innerText(), /OAuth|重试同步|错误详情|MCP initialize failed/);
	assert.equal(await page.locator('#mcp-panel-services').getByRole('button', { name: /OAuth/ }).count(), 0);
	const error = catalog.getByText(lastSyncError, { exact: true });
	assert.equal(await error.isVisible(), false);
	await catalog.locator('summary').filter({ hasText: '错误详情' }).click();
	await error.waitFor();
	await expandClientAccess(catalog);
	assert.ok(await catalog.getByRole('button', { name: '仅接入此服务', exact: true }).isEnabled());
	const tool = catalog.getByRole('switch', { name: /demo__search/ });
	assert.equal(await tool.getAttribute('aria-checked'), 'true');
	await retry.click();
	await sync.waitFor();
	assert.equal(await error.count(), 0);
	assert.equal(await tool.getAttribute('aria-checked'), 'true');
	assert.deepEqual(writes, [api + '/test-mcp/sync']);
});

test('static Authorization skips detection, keeps direct sync and hides the OAuth shortcut', async t => {
	const { page, sync, authorize, oauth, writes } = await openServices(t);
	await createService(page, true);
	await sync.and(page.locator(':enabled')).waitFor();
	assert.equal(await authorize.count(), 0);
	assert.equal(await oauth.count(), 0);
	assert.deepEqual(writes, [api]);
});

test('pending consent blocks sync only when there is no usable connection', async t => {
	const server = service('pending');
	server.upstreamOAuth.needsAuthorization = true;
	const { page, authorize, sync } = await openServices(t, server);
	await authorize.waitFor();
	assert.equal(await page.getByRole('button', { name: '同步目录', exact: true }).count(), 0);
	delete server.upstreamOAuth.needsAuthorization;
	await page.reload({ waitUntil: 'domcontentloaded' });
	await sync.waitFor();
	assert.ok(await sync.isEnabled());
});

async function checkServiceCards(page) {
	const panel = page.locator('#mcp-panel-services');
	const name = /^(连接设置|目录与计费)$/;
	assert.deepEqual(await panel.getByRole('heading', { name }).allInnerTexts(), ['连接设置', '目录与计费']);
	assert.equal(await panel.getByRole('button', { name }).count(), 0);
}

test('legacy connection links select the requested service and show both cards without switching views', async t => {
	const firstServer = service('required', { id: 'other', slug: 'other', name: 'Other' });
	const { page, writes } = await openServices(t, service('connected'), {
		firstServer, search: '?server=demo&view=connection',
	});
	await page.getByRole('heading', { name: 'Demo', exact: true }).waitFor();
	await page.waitForURL(url => url.searchParams.get('server') === 'demo' && !url.searchParams.has('view'));
	await checkServiceCards(page);
	assert.deepEqual(writes, []);
});

test('sync and publish one tool, then configure a single service or the aggregate on mobile', async t => {
	const firstServer = service('required', { id: 'other', slug: 'other', name: 'Other' });
	const { page, catalog, sync, writes } = await openServices(t, service('connected'), { firstServer });
	await page.setViewportSize({ width: 390, height: 844 });
	await page.getByRole('heading', { name: firstServer.name, exact: true }).waitFor();
	const picker = page.getByRole('combobox', { name: '选择 MCP 服务' });
	await picker.selectOption('test-mcp');
	await sync.waitFor();
	await checkServiceCards(page);
	await sync.click();
	const reviewDialog = page.getByRole('dialog', { name: '审核目录变更' });
	await reviewDialog.waitFor();
	await reviewDialog.getByRole('button', { name: '启用全部新增（2）' }).waitFor();
	assert.equal(await catalog.getByRole('button', { name: /启用全部新增/ }).count(), 0);
	await reviewDialog.getByRole('button', { name: '启用', exact: true }).click();
	await reviewDialog.getByRole('button', { name: '关闭' }).click();
	await reviewDialog.waitFor({ state: 'hidden' });
	const tool = name => page.getByRole('switch', { name: 'demo__' + name });
	await tool('search').waitFor();
	await checkServiceCards(page);
	await catalog.locator('summary').filter({ hasText: '查看全部条目与价格设置' }).waitFor({ state: 'detached' });
	await expandClientAccess(catalog);
	const only = page.getByRole('button', { name: '仅接入此服务', exact: true });
	await only.waitFor();
	assert.equal(await tool('search').getAttribute('aria-checked'), 'true');
	assert.equal(await tool('list').getAttribute('aria-checked'), 'false');
	const addresses = catalog.locator('code');
	const single = await addresses.filter({ hasText: /\/mcp\/demo$/ }).innerText();
	const aggregate = await addresses.filter({ hasText: /\/mcp$/ }).innerText();
	await only.click();
	const guide = page.locator('#mcp-client-documentation');
	const scope = guide.getByRole('combobox', { name: '服务范围' });
	assert.equal(await scope.inputValue(), 'demo');
	await guide.getByRole('tab', { name: 'Codex' }).click();
	const snippet = guide.locator('pre[aria-label="Codex"]');
	assert.ok((await snippet.innerText()).includes(`url = "${single}"`));
	assert.match(await snippet.innerText(), /bearer_token_env_var = "OCTAFUSE_API_KEY"/);
	await page.locator('#mcp-tab-services').click();
	assert.equal(await picker.inputValue(), 'test-mcp');
	await page.getByRole('button', { name: '接入全部服务', exact: true }).click();
	assert.equal(await scope.inputValue(), '');
	assert.ok((await snippet.innerText()).includes(`url = "${aggregate}"`));
	await guide.getByRole('button', { name: '对外目录测试' }).click();
	const dialog = page.getByRole('dialog', { name: '对外目录测试' });
	assert.equal(await dialog.getByRole('combobox', { name: '服务范围' }).inputValue(), '');
	assert.equal(await dialog.getByText('选择已有用户 Key').count(), 0);
	const key = dialog.getByLabel('用户 API Key', { exact: true });
	assert.equal(await key.inputValue(), '');
	await key.fill('example-only');
	await key.press('Enter');
	assert.deepEqual(writes, [api + '/test-mcp/sync', api + '/test-mcp/items/status']);
});

const enabledOAuth = [{ key: 'MCP_OAUTH_ISSUER', value: 'https://gateway.example.com' }];

test('OAuth management stays reachable if the service list fails, with read-only config for viewers', async t => {
	const { page, writes } = await openServices(t, service('connected'), {
		search: '#mcp-panel-clients', config: enabledOAuth, canWrite: false, listFailed: true,
	});
	await page.getByRole('link', { name: '管理客户端授权' }).click();
	const issuer = page.locator('#mcp-oauth-issuer');
	await issuer.waitFor();
	assert.ok(await issuer.isDisabled());
	assert.equal(await page.locator('#mcp-oauth input:enabled').count(), 0);
	assert.equal(await page.locator('#mcp-client-documentation pre').count(), 0);
	assert.deepEqual(writes, []);
});

async function openClients(t, config, search = '#mcp-panel-clients') {
	const { page, writes, reads } = await openServices(t, service('connected'), {
		items: [toolItem('search', true)], search, config,
	});
	const guide = page.locator('#mcp-client-documentation');
	return {
		page, writes, reads, guide,
		keyTab: page.locator('#mcp-auth-key'),
		oauthTab: page.locator('#mcp-auth-oauth'),
		scope: guide.getByRole('combobox', { name: '服务范围' }),
		settings: page.locator('#mcp-oauth'),
		tokens: page.locator('#oauth-access-tokens'),
	};
}

test('switching client authentication keeps the selected service, Codex and unsaved OAuth settings', async t => {
	const { page, guide, scope, keyTab, oauthTab, settings, tokens, writes, reads } = await openClients(t, enabledOAuth);
	await scope.selectOption('demo');
	await guide.getByRole('tab', { name: 'Codex', exact: true }).click();
	const snippet = guide.locator('pre[aria-label="Codex"]');
	const keyConfig = await snippet.innerText();
	assert.match(keyConfig, /\/mcp\/demo"/);
	assert.match(keyConfig, /bearer_token_env_var = "OCTAFUSE_API_KEY"/);
	assert.doesNotMatch(keyConfig, /codex mcp login/);

	await oauthTab.click();
	const manage = page.getByRole('button', { name: /管理客户端授权/ });
	await manage.waitFor();
	await snippet.waitFor();
	assert.ok(!reads.includes('/api/admin/oauth-access-tokens'));
	assert.equal(await scope.inputValue(), 'demo');
	const oauthConfig = await snippet.innerText();
	assert.match(oauthConfig, /\/mcp\/demo"/);
	assert.match(oauthConfig, /codex mcp login octafuse-demo/);
	assert.doesNotMatch(oauthConfig, /bearer_token_env_var|API_KEY|Authorization/);
	assert.equal(await settings.isVisible(), false);
	assert.equal(await tokens.isVisible(), false);
	await manage.click();
	await settings.waitFor();
	await tokens.waitFor();
	const issuer = page.locator('#mcp-oauth-issuer');
	const draft = 'https://draft.example.com';
	await issuer.fill(draft);
	await keyTab.click();
	await snippet.waitFor();
	assert.equal(await scope.inputValue(), 'demo');
	assert.equal(await snippet.innerText(), keyConfig);
	assert.equal(await settings.isVisible(), false);
	await oauthTab.click();
	await snippet.waitFor();
	assert.equal(await snippet.innerText(), oauthConfig);
	if (!(await settings.isVisible())) await manage.click();
	assert.equal(await issuer.inputValue(), draft);
	assert.deepEqual(writes, []);
});

test('an access token bookmark opens client OAuth management directly', async t => {
	const { tokens, oauthTab, settings } = await openClients(t, enabledOAuth, '#oauth-access-tokens');
	await tokens.waitFor();
	assert.ok(await settings.isVisible());
	assert.equal(await oauthTab.getAttribute('aria-selected'), 'true');
});

test('disabled client OAuth opens settings without a template and keeps the API Key guide available', async t => {
	const { settings, tokens, keyTab, guide, scope } = await openClients(t, [], '?auth=oauth#mcp-panel-clients');
	await settings.locator('input[name="mcp-oauth-mode"][value="off"]:enabled:checked').waitFor();
	assert.equal(await guide.locator('pre').count(), 0);
	assert.equal(await guide.getByRole('button', { name: '复制配置' }).count(), 0);
	assert.ok(await scope.isVisible());
	assert.equal(await tokens.isVisible(), false);
	await keyTab.click();
	await scope.waitFor();
	assert.equal(await settings.isVisible(), false);
});

test('without config.read the client OAuth tab neither loads config nor offers a template', async t => {
	const { page, scope, oauthTab, keyTab, guide, tokens, reads } = await openClients(t);
	await scope.waitFor();
	await oauthTab.click();
	await page.locator('#mcp-auth-oauth[aria-selected="true"]').waitFor();
	assert.equal(await guide.locator('pre').count(), 0);
	assert.equal(await guide.getByRole('button', { name: '复制配置' }).count(), 0);
	assert.ok(await scope.isVisible());
	assert.equal(await page.locator('#mcp-oauth-configuration').isVisible(), false);
	assert.equal(await tokens.isVisible(), false);
	await keyTab.click();
	await scope.waitFor();
	assert.ok(!reads.includes('/api/admin/config'));
});

test('an unavailable scoped service never falls back to an aggregate client template', async t => {
	const { guide, scope } = await openClients(t, undefined, '?scope=removed#mcp-panel-clients');
	assert.equal(await scope.inputValue(), 'removed');
	await guide.getByRole('tab', { name: 'Codex', exact: true }).click();
	assert.equal(await guide.locator('pre').count(), 0);
	assert.equal(await guide.getByRole('button', { name: '复制配置' }).count(), 0);
	await scope.selectOption('');
	assert.match(await guide.locator('pre[aria-label="Codex"]').innerText(), /url = "[^"]+\/mcp"/);
});

test('More confirms the selected service before deletion and reports unconfirmed revocation', async t => {
	const server = service('connected', { id: 'demo-42' });
	const { page, writes, more } = await openServices(t, server);
	await more.waitFor();
	const names = await page
		.locator('#mcp-panel-services header')
		.getByRole('button')
		.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label') || node.textContent?.trim() || ''));
	assert.equal(names[names.indexOf('更多') - 1], '编辑');
	assert.equal(await page.locator('#mcp-panel-services header').getByRole('button', { name: '测试连接', exact: true }).count(), 0);
	await page.setViewportSize({ width: 375, height: 812 });
	const remove = page.getByRole('menuitem', { name: '删除服务' });
	const confirm = page.getByRole('alertdialog', { name: '删除 MCP 服务' });
	await more.click();
	await page.getByRole('menuitem', { name: '测试连接' }).waitFor();
	await remove.waitFor();
	const box = await remove.boundingBox();
	assert.ok(box.x >= 0 && box.x + box.width <= page.viewportSize().width);
	await page.keyboard.press('Escape');
	await remove.waitFor({ state: 'hidden' });
	assert.ok(await more.evaluate(button => button === document.activeElement));
	await more.click();
	await remove.click();
	const message = await confirm.innerText();
	assert.ok(message.includes(server.name));
	assert.match(message, /尝试撤销.*OAuth/);
	await confirm.getByRole('button', { name: '取消' }).click();
	assert.deepEqual(writes, []);
	await more.click();
	await remove.click();
	await confirm.getByRole('button', { name: '删除', exact: true }).click();
	await page.getByText(/在上游账号中检查已连接的应用/).waitFor();
	await more.waitFor({ state: 'hidden' });
	assert.deepEqual(writes, [api + '/' + server.id]);
});

test('read-only administrators cannot open the deletion menu', async t => {
	const { page, more } = await openServices(t, service('connected'), { canWrite: false });
	await page.getByRole('heading', { name: 'Demo' }).waitFor();
	await checkServiceCards(page);
	assert.equal(await more.count(), 0);
});
