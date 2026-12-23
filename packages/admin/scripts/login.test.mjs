import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright-core';

const { origin } = new URL(process.env.ADMIN_TEST_ORIGIN ?? 'http://localhost:8789');
let browser;
before(async () => { browser = await chromium.launch({ channel: 'chrome' }); });
after(async () => { await browser?.close(); });

async function openLogin(t, locale, width) {
	const page = await browser.newPage({ viewport: { width, height: 720 }, serviceWorkers: 'block', reducedMotion: 'no-preference' });
	t.after(() => page.close());
	await page.context().addCookies([{ url: origin, name: 'NEXT_LOCALE', value: locale }]);
	await page.route('**/*', route => {
		const url = new URL(route.request().url());
		if (url.origin !== origin || route.request().method() !== 'GET') return route.abort();
		if (url.pathname === '/api/auth/check') return route.fulfill({ json: { authenticated: false } });
		return url.pathname.startsWith('/api/') ? route.abort() : route.continue();
	});
	await page.goto(origin + '/dashboard', { waitUntil: 'domcontentloaded' });
	await page.locator('#username').waitFor();
	return page;
}

test('gateway animation can be paused, resumed and disabled by reduced motion', async t => {
	const page = await openLogin(t, 'zh', 1440);
	const showcase = page.getByRole('complementary');
	const states = () => showcase.evaluate(node => node.getAnimations({ subtree: true })
		.filter(a => a instanceof CSSAnimation).map(a => a.playState));
	await showcase.getByRole('button', { name: '暂停动画' }).click();
	assert.deepEqual(new Set(await states()), new Set(['paused']));
	await showcase.getByRole('button', { name: '播放动画' }).click();
	assert.deepEqual(new Set(await states()), new Set(['running']));
	await page.emulateMedia({ reducedMotion: 'reduce' });
	assert.deepEqual(await states(), []);
	assert.equal(await showcase.getByRole('button').count(), 0);
	for (const label of ['AI 模型', '工具', '搜索', 'MCP', '三账本计费', 'AI Agent', '编程', '对话', '业务系统', 'CRM', 'ERP', 'U-1024', 'U-2048']) {
		assert.ok(await showcase.getByText(label, { exact: true }).isVisible());
	}
});

test('model and tool calls update different usage units and post once to each ledger', async t => {
	const page = await openLogin(t, 'zh', 1440);
	const panel = page.getByRole('complementary');
	await panel.getByText('演示数据').waitFor();
	const read = () => panel.locator('strong').evaluateAll(totals => {
		const units = text => Number(text.replace(/[^0-9]/g, ''));
		return Object.fromEntries(totals.map(node => [
			node.previousElementSibling.textContent,
			{ total: units(node.getAttribute('aria-label')), delta: units(node.nextElementSibling?.textContent ?? '') },
		]));
	});
	let last = await read();
	const accounts = { CRM: 'U-1024', ERP: 'U-2048' };
	const requests = system => panel.getByText(system, { exact: true })
		.evaluate(label => parseInt(label.nextElementSibling.textContent, 10));
	const counts = { CRM: await requests('CRM'), ERP: await requests('ERP') };
	const usage = new Set();
	for (let i = 0; i < 3; i++) {
		const charge = panel.getByText('用户扣费', { exact: true }).locator('..').locator('strong');
		const current = await charge.getAttribute('aria-label');
		await panel.locator('strong[aria-label="' + current + '"]').waitFor({ state: 'detached', timeout: 5000 });
		const next = await read();
		for (const label of ['累计 Token', '工具调用', '目录价', '供应成本', '用户扣费']) {
			assert.equal(next[label].total, last[label].total + next[label].delta, label);
		}
		for (const label of ['目录价', '供应成本', '用户扣费']) assert.ok(next[label].delta > 0);
		const lastCall = await panel.getByText(/^上一笔 · /).textContent();
		const [caller, source] = lastCall.slice('上一笔 · '.length).split(' → ');
		for (const [system, user] of Object.entries(accounts)) {
			if (caller === system + ' / ' + user) counts[system]++;
			assert.equal(await requests(system), counts[system], caller);
		}
		const isTool = source === '搜索' || source === 'MCP';
		assert.equal(next['工具调用'].delta, isTool ? 1 : 0);
		assert.equal(next['累计 Token'].delta > 0, !isTool);
		usage.add(isTool ? 'tool' : 'model');
		last = next;
	}
	assert.deepEqual(usage, new Set(['model', 'tool']));
	await panel.getByRole('button', { name: '暂停动画' }).click();
	await page.waitForTimeout(2600);
	assert.deepEqual(await read(), last);
});

test('localized forms fit narrow screens and keep the showcase on desktop', async t => {
	for (const locale of ['zh', 'en', 'ja', 'ko']) {
		const page = await openLogin(t, locale, 1024);
		assert.equal(await page.locator('html').getAttribute('lang'), locale);
		for (const width of [1366, 1024, 320]) {
			await page.setViewportSize({ width, height: width === 1366 ? 768 : 720 });
			assert.equal(await page.locator('aside').isVisible(), width >= 1024);
			assert.ok(await page.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight), locale + ' at ' + width);
			assert.ok(await page.locator('button[type=submit]').evaluate(el => el.getBoundingClientRect().bottom <= innerHeight));
		}
	}
});

test('mobile password visibility, failed login and lockout work with the same credentials', async t => {
	const page = await openLogin(t, 'zh', 375);
	const password = page.getByLabel('密码', { exact: true });
	const submit = page.getByRole('button', { name: '登录', exact: true });
	const attempts = [];
	await page.route(origin + '/api/auth/login', route => {
		attempts.push(route.request().postDataJSON());
		return attempts.length === 1
			? route.fulfill({ status: 401, json: { success: false, code: 'ADMIN_LOGIN_INVALID_CREDENTIALS' } })
			: route.fulfill({ status: 429, json: { success: false, code: 'ADMIN_LOGIN_LOCKED', retryAfterSeconds: 60 } });
	});
	const credentials = { username: 'test-user', password: 'test-password' };
	await page.getByLabel('用户名').fill(credentials.username);
	await password.fill(credentials.password);
	await page.getByRole('button', { name: '显示密码' }).click();
	assert.equal(await password.getAttribute('type'), 'text');
	await page.getByRole('button', { name: '隐藏密码' }).click();
	assert.equal(await password.getAttribute('type'), 'password');
	await password.press('Enter');
	assert.match(await page.locator('form').getByRole('alert').innerText(), /账号或密码错误/);
	await page.clock.install();
	await submit.click();
	await page.getByRole('dialog', { name: '尝试次数过多' }).waitFor();
	await page.getByRole('button', { name: '知道了' }).click();
	assert.ok(await submit.isDisabled());
	await page.clock.fastForward(61_000);
	await page.locator('button[type=submit]:enabled').waitFor();
	assert.deepEqual(attempts, [credentials, credentials]);
});
