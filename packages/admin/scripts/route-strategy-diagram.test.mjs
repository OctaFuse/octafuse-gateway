import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright-core';

const { origin } = new URL(process.env.ADMIN_TEST_ORIGIN ?? 'http://localhost:8789');
let browser;
before(async () => { browser = await chromium.launch({ channel: 'chrome' }); });
after(async () => { await browser?.close(); });

async function mockAdminPage(t, locale, { width = 390, permissions = ['config.read', 'config.write'], fixtures } = {}) {
	const page = await browser.newPage({
		viewport: { width, height: 844 }, reducedMotion: 'reduce', serviceWorkers: 'block', locale,
	});
	t.after(() => page.close());
	await page.context().addCookies([{ url: origin, name: 'NEXT_LOCALE', value: locale }]);
	const responses = {
		'/api/admin/me/permissions': { type: 'employee', permissions },
		'/api/admin/me/ui-context': { business_timezone: 'Asia/Shanghai', billing_currency: 'USD' },
		'/api/admin/maintenance': { config: { enabled: false, messages: {} } },
		...fixtures,
	};
	const writes = [];
	await page.route('**/*', route => {
		const request = route.request();
		const url = new URL(request.url());
		if (url.origin !== origin) return route.abort();
		if (request.method() !== 'GET') {
			if (url.pathname.startsWith('/api/')) writes.push([request.method(), url.pathname]);
			return route.abort();
		}
		if (!url.pathname.startsWith('/api/')) return route.continue();
		if (url.pathname === '/api/auth/check') return route.fulfill({ json: { authenticated: true } });
		const data = responses[url.pathname];
		return data ? route.fulfill({ json: { success: true, data } }) : route.abort();
	});
	return { page, writes };
}

async function openRouting(t, locale) {
	const { page, writes } = await mockAdminPage(t, locale, {
		fixtures: { '/api/admin/config': [{ key: 'ROUTE_STRATEGY', value: 'hash_affinity' }] },
	});
	await page.goto(origin + '/gateway/config#config-panel-routing', { waitUntil: 'domcontentloaded' });
	const panel = page.locator('#config-routing');
	const diagram = panel.getByRole('img', { name: /.+/ });
	await diagram.waitFor();
	await page.evaluate(() => document.fonts.ready);
	return { page, panel, diagram, writes };
}

async function assertColumnsFit(diagram, label) {
	const fits = await diagram.evaluate(node => {
		const columns = ['users', 'strategy', 'providers'].map(name =>
			node.querySelector(`[data-column="${name}"]`).getBoundingClientRect()
		);
		const [users, strategy, providers] = columns;
		const counts = node.querySelectorAll('[data-request-count]');
		return node.scrollWidth <= node.clientWidth && columns.every(box => box.width > 0 && box.height > 0)
			&& users.right <= strategy.left && strategy.right <= providers.left
			&& [...counts].every(count => count.checkVisibility() && /^\d+$/.test(count.textContent));
	});
	assert.ok(fits, `${label} should fit the user, strategy and provider columns left to right`);
}

test('routing previews explain all four strategies on mobile without saving a draft', async t => {
	const { page, panel, diagram, writes } = await openRouting(t, 'zh');
	const play = panel.getByRole('button', { name: '播放演示' });
	const users = diagram.locator('[data-column="users"]');
	const strategy = diagram.locator('[data-column="strategy"]');
	const providers = diagram.locator('[data-column="providers"] [data-provider][data-status]');
	const counts = async () => (await providers.locator('[data-request-count]').allTextContents()).map(Number);
	const current = () => users.locator('[data-current="true"]').getAttribute('data-user');
	const statuses = () => providers.evaluateAll(nodes =>
		Object.fromEntries(nodes.map(node => [node.dataset.provider, node.dataset.status]))
	);
	await play.waitFor();
	assert.ok(await panel.getByRole('radio', { name: /哈希分配/ }).isChecked());
	for (const [name, details] of [
		['哈希分配', ['', '']],
		['加权轮询', ['', '']],
		['加权随机', ['60%', '30%', '10%']],
		['权重优先', ['权重60', '权重30', '权重10']],
	]) {
		await panel.getByRole('radio', { name: new RegExp(name) }).click();
		assert.match((await users.textContent()).replace(/\s/g, ''), /用户1.*用户2.*用户3/);
		assert.equal(await current(), '1');
		const algorithm = (await strategy.textContent()).replace(/\s/g, '');
		assert.ok(algorithm.includes(name), name);
		if (name === '加权轮询') assert.match(algorithm, /AAAB/);
		const labels = (await providers.allTextContents()).map(text => text.replace(/\s/g, ''));
		assert.equal(labels.length, details.length);
		for (const [index, detail] of details.entries()) {
			assert.ok(labels[index].includes('供应商' + 'ABC'[index]) && labels[index].includes(detail), labels[index]);
		}
		assert.equal((await statuses()).A, 'selected');
		assert.deepEqual(await counts(), details.map((_, index) => index === 0 ? 1 : 0), name);
		for (const width of [320, 390]) {
			await page.setViewportSize({ width, height: 844 });
			await assertColumnsFit(diagram, `${name} at ${width}px`);
		}
	}
	await page.clock.install();
	const initial = await statuses();
	await page.clock.runFor(3000);
	assert.equal(await current(), '1', 'reduced motion starts paused');
	assert.deepEqual(await statuses(), initial);
	await play.click();
	await page.clock.runFor(8 * 1400);
	assert.deepEqual(await counts(), [9, 0, 0]);
	assert.deepEqual(await statuses(), initial);
	for (const backupCount of [1, 2]) {
		await page.clock.runFor(1400);
		assert.deepEqual(await statuses(), { A: 'unavailable', B: 'selected', C: 'standby' });
		assert.deepEqual(await counts(), [9, backupCount, 0]);
	}
	await page.clock.runFor(1400);
	await panel.getByRole('button', { name: '暂停演示' }).click();
	const failover = { A: 'unavailable', B: 'unavailable', C: 'selected' };
	assert.equal(await current(), '3');
	assert.deepEqual(await statuses(), failover);
	assert.deepEqual(await counts(), [9, 2, 1]);
	await page.clock.runFor(3000);
	assert.equal(await current(), '3');
	assert.deepEqual(await statuses(), failover);
	assert.deepEqual(await counts(), [9, 2, 1], 'pausing preserves counts');
	await play.click();
	await page.clock.runFor(1400);
	await panel.getByRole('button', { name: '暂停演示' }).click();
	assert.deepEqual(await statuses(), initial);
	assert.deepEqual(await counts(), [10, 2, 1], 'request 13 returns to the recovered primary');
	for (const [name, expected] of [['哈希分配', 'AABA'], ['加权轮询', 'AAAB']]) {
		await panel.getByRole('radio', { name: new RegExp(name) }).click();
		await play.click();
		for (const [index, provider] of [...expected].entries()) {
			if (index) await page.clock.runFor(1400);
			assert.equal(await current(), String(index % 3 + 1));
			assert.equal((await statuses())[provider], 'selected', name);
		}
		assert.deepEqual(await counts(), [3, 1], name);
		if (name === '加权轮询') {
			await page.clock.runFor(12 * 1400);
			assert.deepEqual(await counts(), [12, 4], 'request 16 includes all four rounds');
		}
		await panel.getByRole('button', { name: '暂停演示' }).click();
	}
	await panel.getByRole('radio', { name: /加权随机/ }).click();
	const totals = { A: 1, B: 0, C: 0 };
	assert.deepEqual(await counts(), Object.values(totals), 'switching strategies resets counts');
	await play.click();
	for (let i = 0; i < 4; i++) {
		await page.clock.runFor(1400);
		const selected = await providers.and(page.locator('[data-status="selected"]')).getAttribute('data-provider');
		totals[selected]++;
		assert.deepEqual(await counts(), Object.values(totals), 'only the sampled provider increments');
	}
	await panel.getByRole('button', { name: '暂停演示' }).click();
	await panel.getByRole('button', { name: '撤销' }).click();
	assert.ok(await panel.getByRole('radio', { name: /哈希分配/ }).isChecked());
	assert.deepEqual(writes, []);
});

test('localized routing examples fit in the narrowest phone and desktop columns', async t => {
	for (const locale of ['en', 'ja', 'ko']) {
		const { page, panel, diagram } = await openRouting(t, locale);
		assert.equal(await page.locator('html').getAttribute('lang'), locale);
		for (const width of [320, 1024]) {
			await page.setViewportSize({ width, height: 844 });
			for (const option of await panel.getByRole('radio').all()) {
				await option.click();
				await assertColumnsFit(diagram, `${locale} ${await diagram.getAttribute('aria-label')} at ${width}px`);
			}
		}
	}
});

async function mockTierPage(t, targets) {
	const model = { id: 'gpt-5.4', display_name: 'GPT-5.4', vendor: 'OpenAI', input_modalities: '["text"]', output_modalities: '["text"]' };
	const providers = targets.map(({ id, name, kind = 'OpenAI', providerStatus = 'active', hasApiKey = true }) => ({
		id, name, kind, status: providerStatus, has_api_key: hasApiKey, capabilities: { openai: ['chat', 'responses'] },
	}));
	const routes = targets.map(({ id, name, priority, weight, status = 'active' }) => ({
		id: 'r-' + id, model_id: model.id, model_name: model.display_name, provider_id: id, provider_name: name,
		provider_model_name: model.id, upstream_protocol: 'openai', upstream_operation: 'chat', route_pool_id: 'pool1',
		surfaces: JSON.stringify([{ request_protocol: 'openai', request_operation: 'chat', status: 'active' }]),
		route_group: 'default', priority, weight, status,
		pool_tier_strategies: JSON.stringify({ 0: 'weight_priority' }),
	}));
	const { page, writes } = await mockAdminPage(t, 'zh', {
		width: 1440, permissions: ['routes.read', 'routes.write'],
		fixtures: {
			'/api/admin/routes/options': { models: [model], providers, globalRouteStrategy: 'hash_affinity' },
			'/api/admin/routes': routes,
		},
	});
	return { page, writes, routes, model };
}

test('tier previews use available providers and save overrides only for the selected tier', async t => {
	const { page, writes, routes } = await mockTierPage(t, [
		{ id: 'p1', name: '华东', priority: 10, weight: 2 },
		{ id: 'p2', name: '华南', priority: 10, weight: 1 },
		{ id: 'p3', name: '华北', priority: 10, weight: 8, providerStatus: 'disabled' },
		{ id: 'p4', name: '西南', priority: 0, weight: 5 },
		{ id: 'p5', name: '西北', priority: 10, weight: 4, hasApiKey: false },
	]);
	const patches = [];
	await page.route(origin + '/api/admin/routes/pools/pool1', route => {
		if (route.request().method() !== 'PATCH') return route.fallback();
		const patch = route.request().postDataJSON();
		patches.push(patch);
		for (const row of routes) row.pool_tier_strategies = JSON.stringify(patch.tier_strategies);
		return route.fulfill({ json: { success: true } });
	});
	await page.goto(origin + '/gateway/routes', { waitUntil: 'domcontentloaded' });
	await page.getByRole('button', { name: '哈希分配', exact: true }).click();
	const dialog = page.getByRole('dialog', { name: /本层策略/ });
	const button = name => dialog.getByRole('button', { name, exact: true });
	const hash = dialog.getByRole('radio', { name: /哈希分配/ });
	const diagram = dialog.getByRole('img', { name: /.+/ });
	const nodes = diagram.locator('[data-column="providers"] [data-provider][data-status]');
	const counts = () => nodes.evaluateAll(rows => Object.fromEntries(rows.map(row =>
		[row.dataset.provider, Number(row.querySelector('[data-request-count]').textContent)]
	)));
	async function assertFirstPick() {
		const totals = await counts();
		assert.deepEqual(Object.keys(totals).sort(), ['p1', 'p2']);
		assert.equal(totals.p1 + totals.p2, 1);
		for (const [id, name, weight] of [['p1', '华东', 2], ['p2', '华南', 1]]) {
			const row = nodes.and(page.locator(`[data-provider="${id}"]`));
			const text = (await row.textContent()).replace(/\s/g, '');
			assert.ok(text.includes(name) && text.includes('权重' + weight), text);
		}
		assert.doesNotMatch((await dialog.innerText()).replace(/\s/g, ''), /供应商[AB]|A和B|3[∶:：]1|60%/);
	}
	await diagram.waitFor();
	assert.equal(await dialog.getByRole('radio').count(), 4);
	assert.equal(await button('继承').getAttribute('aria-pressed'), 'true');
	assert.match(await dialog.innerText(), /全局配置 · 哈希分配/);
	assert.ok(await hash.isChecked());
	assert.ok(await button('保存').isDisabled());
	assert.match(await diagram.getAttribute('aria-label'), /哈希分配/);
	await assertFirstPick();
	await assertColumnsFit(diagram, 'inherited tier');

	await hash.click();
	assert.equal(await button('本层覆盖').getAttribute('aria-pressed'), 'true');
	assert.match(await dialog.innerText(), /未保存/);
	assert.ok(await button('保存').isEnabled());
	await hash.click();
	assert.equal(await button('本层覆盖').getAttribute('aria-pressed'), 'true');
	assert.ok(await button('保存').isEnabled());
	await button('继承').click();
	assert.equal(await button('继承').getAttribute('aria-pressed'), 'true');
	assert.ok(await button('保存').isDisabled());

	await button('本层覆盖').click();
	assert.equal(await button('本层覆盖').getAttribute('aria-pressed'), 'true');
	assert.ok(await hash.isChecked());
	assert.ok(await button('保存').isEnabled());
	await hash.click();
	assert.equal(await button('本层覆盖').getAttribute('aria-pressed'), 'true');
	assert.ok(await button('保存').isEnabled());
	await dialog.getByRole('radio', { name: /权重优先/ }).click();
	await assertFirstPick();
	assert.deepEqual(await counts(), { p1: 1, p2: 0 });
	await page.setViewportSize({ width: 320, height: 844 });
	await dialog.getByRole('radio', { name: /加权随机/ }).click();
	await assertColumnsFit(diagram, 'weighted providers in a narrow tier dialog');
	assert.match((await diagram.getAttribute('aria-label')).replace(/\s/g, ''), /华东.*权重2.*%.*华南.*权重1.*%/);
	await assertFirstPick();
	await page.setViewportSize({ width: 1280, height: 720 });
	await dialog.getByRole('radio', { name: /加权轮询/ }).click();
	assert.match(await diagram.getAttribute('aria-label'), /加权轮询/);
	await assertFirstPick();
	await page.clock.install();
	await button('播放演示').click();
	await page.clock.runFor(3000);
	assert.deepEqual(await counts(), { p1: 2, p2: 1 });
	assert.deepEqual(patches, []);
	await button('保存').click();
	await dialog.waitFor({ state: 'hidden' });
	assert.deepEqual(patches, [{ tier_strategies: { 0: 'weight_priority', 10: 'weighted_round_robin' } }]);

	await page.getByRole('button', { name: '加权轮询', exact: true }).click();
	assert.equal(await button('本层覆盖').getAttribute('aria-pressed'), 'true');
	await dialog.getByRole('radio', { name: /加权轮询/ }).click();
	assert.equal(await button('本层覆盖').getAttribute('aria-pressed'), 'true');
	assert.ok(await button('保存').isDisabled());
	await button('继承').click();
	assert.ok(await hash.isChecked());
	await button('本层覆盖').click();
	assert.ok(await dialog.getByRole('radio', { name: /加权轮询/ }).isChecked());
	assert.ok(await button('保存').isDisabled());
	await button('继承').click();
	await button('保存').click();
	await dialog.waitFor({ state: 'hidden' });
	assert.equal(patches.length, 2);
	assert.deepEqual(patches[1], { tier_strategies: { 0: 'weight_priority' } });
	assert.deepEqual(writes, [], 'no other API writes, including global config');
});

test('a tier with no active targets does not borrow another tier or demo providers', async t => {
	const { page, writes } = await mockTierPage(t, [
		{ id: 'p1', name: '华东', priority: 10, weight: 2, status: 'inactive' },
		{ id: 'p2', name: '华南', priority: 0, weight: 1 },
	]);
	await page.goto(origin + '/gateway/routes', { waitUntil: 'domcontentloaded' });
	const dialog = page.getByRole('dialog', { name: /本层策略/ });
	await page.getByRole('button', { name: '哈希分配', exact: true }).click();
	await dialog.getByText(/暂无可用供应商/).waitFor();
	assert.equal(await dialog.getByRole('img').count(), 0);
	await dialog.getByRole('button', { name: '取消' }).click();
	await page.getByRole('button', { name: '权重优先', exact: true }).click();
	const diagram = dialog.getByRole('img', { name: /.+/ });
	await diagram.waitFor();
	assert.deepEqual(await diagram.locator('[data-request-count]').allTextContents(), ['1']);
	assert.match(await diagram.textContent(), /华南/);
	assert.deepEqual(writes, []);
});

test('a pending route deactivation resets an open preview when the selected provider disappears', async t => {
	const { page, writes, routes } = await mockTierPage(t, [
		{ id: 'p1', name: '华东', priority: 0, weight: 1 },
		{ id: 'p2', name: '华南', priority: 0, weight: 2 },
	]);
	routes[1].provider_model_name = 'model-south';
	const release = Promise.withResolvers();
	await page.route(origin + '/api/admin/routes/r-p2', async route => {
		const request = route.request();
		if (request.method() !== 'PATCH' || request.postDataJSON().status !== 'inactive') return route.fallback();
		await release.promise;
		return route.fulfill({ json: { success: true } });
	});
	await page.goto(origin + '/gateway/routes', { waitUntil: 'domcontentloaded' });
	await page.getByRole('switch', { name: /model-south/ }).click();
	await page.getByRole('button', { name: '权重优先', exact: true }).click();
	const dialog = page.getByRole('dialog', { name: /本层策略/ });
	const diagram = dialog.getByRole('img', { name: /.+/ });
	assert.equal(await diagram.getAttribute('data-provider'), 'p2');
	release.resolve();
	await dialog.getByText(/只有一家可用供应商/).waitFor();
	assert.equal(await diagram.getAttribute('data-provider'), 'p1');
	assert.deepEqual(await diagram.locator('[data-request-count]').allTextContents(), ['1']);
	assert.deepEqual(writes, []);
});

test('finishing a long round includes enabled providers hidden by the catalog filter', async t => {
	const { page, writes } = await mockTierPage(t, [
		{ id: 'p1', name: '主账号', kind: 'OpenAI', priority: 10, weight: 100 },
		{ id: 'p2', name: '主账号', kind: 'Azure', priority: 10, weight: 50 },
		{ id: 'p3', name: '华北', priority: 10, weight: 20 },
		{ id: 'p4', name: '西南', priority: 10, weight: 10 },
	]);
	await page.goto(origin + '/gateway/routes?provider_ids=p1', { waitUntil: 'domcontentloaded' });
	await page.getByRole('button', { name: '哈希分配', exact: true }).click();
	const dialog = page.getByRole('dialog', { name: /本层策略/ });
	const diagram = dialog.getByRole('img', { name: /.+/ });
	await dialog.getByRole('radio', { name: /加权轮询/ }).click();
	assert.match(await diagram.textContent(), /主账号 · OpenAI/);
	assert.match(await diagram.textContent(), /主账号 · Azure/);
	const finish = dialog.getByRole('button', { name: '跑完本轮' });
	await dialog.getByRole('button', { name: '播放演示' }).click();
	await finish.click();
	assert.ok(await dialog.getByRole('button', { name: '播放演示' }).isVisible());
	const counts = diagram.locator('[data-request-count]');
	assert.deepEqual(await counts.allTextContents(), ['100', '50', '20', '10']);
	await dialog.getByRole('button', { name: '再跑一轮' }).click();
	assert.deepEqual(await counts.allTextContents(), ['200', '100', '40', '20']);
	await assertColumnsFit(diagram, 'all configured providers');
	assert.deepEqual(writes, []);
});

test('a wildcard tier previews one operation at a time without changing the saved strategy', async t => {
	const { page, routes, writes, model } = await mockTierPage(t, [
		{ id: 'p1', name: '华东', priority: 10, weight: 3 },
		{ id: 'p2', name: '华南', priority: 10, weight: 1 },
	]);
	for (const row of routes) {
		row.surfaces = JSON.stringify([{ request_protocol: 'openai', request_operation: '*', status: 'active' }]);
	}
	routes[1].upstream_operation = 'responses';
	model.route_policy = JSON.stringify({ rules: { 'openai.chat:default': { strategy: 'weight_priority' } } });
	await page.goto(origin + '/gateway/routes', { waitUntil: 'domcontentloaded' });
	await page.getByRole('button', { name: '按端点继承', exact: true }).click();
	const dialog = page.getByRole('dialog', { name: /本层策略/ });
	const operation = dialog.getByRole('combobox', { name: '演示端点' });
	const diagram = dialog.getByRole('img', { name: /.+/ });
	const counts = diagram.locator('[data-request-count]');
	assert.equal(await operation.inputValue(), 'chat');
	assert.ok(await dialog.getByRole('radio', { name: /权重优先/ }).isChecked());
	assert.equal(await diagram.getAttribute('data-provider'), 'p1');
	assert.deepEqual(await counts.allTextContents(), ['1']);
	await operation.selectOption('responses');
	assert.equal(await diagram.getAttribute('data-provider'), 'p2');
	assert.ok(await dialog.getByRole('radio', { name: /哈希分配/ }).isChecked());
	assert.deepEqual(await counts.allTextContents(), ['1']);
	assert.ok(await dialog.getByRole('button', { name: '保存' }).isDisabled());
	assert.equal(await dialog.getByRole('button', { name: '继承' }).getAttribute('aria-pressed'), 'true');
	await dialog.getByRole('radio', { name: /加权轮询/ }).click();
	await operation.selectOption('chat');
	assert.equal(await diagram.getAttribute('data-provider'), 'p1');
	assert.ok(await dialog.getByRole('radio', { name: /加权轮询/ }).isChecked());
	assert.deepEqual(writes, []);
});
