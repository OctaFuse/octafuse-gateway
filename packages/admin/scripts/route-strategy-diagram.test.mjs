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

test('tier strategy previews distinguish inheritance from an explicit override and only update this tier', async t => {
	const model = { id: 'gpt-5.4', display_name: 'GPT-5.4', vendor: 'OpenAI', input_modalities: '["text"]', output_modalities: '["text"]' };
	const providers = ['p1', 'p2'].map(id => ({
		id, name: 'OpenAI ' + id, kind: 'OpenAI', status: 'active', capabilities: { openai: ['chat'] },
	}));
	const routes = providers.map((provider, index) => ({
		id: 'r' + index, model_id: model.id, model_name: model.display_name, provider_id: provider.id, provider_name: provider.name,
		provider_model_name: model.id, upstream_protocol: 'openai', upstream_operation: 'chat', route_pool_id: 'pool1',
		route_group: 'default', priority: index === 0 ? 10 : 0, weight: 1, status: 'active',
		pool_tier_strategies: JSON.stringify({ 0: 'weight_priority' }),
	}));
	const { page, writes } = await mockAdminPage(t, 'zh', {
		width: 1440, permissions: ['routes.read', 'routes.write'],
		fixtures: {
			'/api/admin/routes/options': { models: [model], providers, globalRouteStrategy: 'hash_affinity' },
			'/api/admin/routes': routes,
		},
	});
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
	const counts = () => diagram.locator('[data-request-count]').allTextContents();
	await diagram.waitFor();
	assert.equal(await dialog.getByRole('radio').count(), 4);
	assert.equal(await button('继承').getAttribute('aria-pressed'), 'true');
	assert.match(await dialog.innerText(), /全局配置 · 哈希分配/);
	assert.ok(await hash.isChecked());
	assert.ok(await button('保存').isDisabled());
	assert.match(await diagram.getAttribute('aria-label'), /哈希分配/);
	assert.deepEqual(await counts(), ['1', '0']);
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
	await page.setViewportSize({ width: 320, height: 844 });
	await dialog.getByRole('radio', { name: /加权随机/ }).click();
	await assertColumnsFit(diagram, 'three providers in a narrow tier dialog');
	assert.deepEqual(await counts(), ['1', '0', '0']);
	await page.setViewportSize({ width: 1280, height: 720 });
	await dialog.getByRole('radio', { name: /加权轮询/ }).click();
	assert.match(await diagram.getAttribute('aria-label'), /加权轮询/);
	await page.clock.install();
	await button('播放演示').click();
	await page.clock.runFor(4400);
	assert.deepEqual(await counts(), ['3', '1']);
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
