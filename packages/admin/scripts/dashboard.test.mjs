import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright-core';

const { origin } = new URL(process.env.ADMIN_TEST_ORIGIN ?? 'http://localhost:8789');
const now = new Date('2026-12-17T10:00:00Z');
let browser;
before(async () => { browser = await chromium.launch({ channel: 'chrome' }); });
after(async () => { await browser?.close(); });

function log(secondsAgo, status = 'success') {
	return {
		id: `req-${secondsAgo}`, created_at: new Date(now.getTime() - secondsAgo * 1000).toISOString(),
		model_id: 'gpt-5.4', provider_name: 'OpenAI', status, latency_ms: 1250,
		...(status === 'error' ? { error_message: '429 Too Many Requests' } : { input_tokens: 1800, output_tokens: 300, total_tokens: 2100 }),
	};
}

// The latest failed request also appears in the unfiltered feed.
const recentErrors = [90, 180, 300, 600, 1200, 2400, 3600, 7200].map(age => log(age, 'error'));
const recentLogs = [log(10), log(30), log(70), recentErrors[0], log(100), log(120), log(130), log(150)];

const daily = [
	{ bucket: '2026-11-29', request_count: 6486, input_tokens: 20_700_000, output_tokens: 11_680_000, charged_cost: 71.5404 },
	{ bucket: '2026-12-05', request_count: 1500, input_tokens: 6_000_000, output_tokens: 1_500_000, charged_cost: 22 },
	{ bucket: '2026-12-16', request_count: 1200, input_tokens: 5_000_000, output_tokens: 1_200_000, charged_cost: 17.14 },
	{ bucket: '2026-12-17', request_count: 800, input_tokens: 3_000_000, output_tokens: 800_000, charged_cost: 14 },
];

function snapshot(range, withLogs) {
	const week = range === '7d';
	const current = week
		? { requests: 2000, success: 1988, errors: 9, cancelled: 2, incomplete: 1, charged: 31.14, metered: 24, standard: 40 }
		: { requests: 9986, success: 9914, errors: 39, cancelled: 31, incomplete: 2, charged: 124.6804, metered: 101.0342, standard: 160 };
	const inputTokens = week ? 8_000_000 : 34_700_000;
	const outputTokens = week ? 2_000_000 : 15_180_000;
	const totalTokens = inputTokens + outputTokens;
	return {
		kpi: {
			totalRequests: current.requests, successRate: current.success / current.requests * 100,
			errorRate: current.errors / current.requests * 100, totalCost: current.charged, activeUsers: 2,
			inputTokens, outputTokens, totalTokens, cacheReadTokens: 600_000, rpm: 2, tpm: 4200,
		},
		operations: {
			window: week
				? { previousStart: '2026-12-03 09:59:59', previousEnd: '2026-12-10 10:00:00' }
				: { previousStart: '2026-10-18 09:59:59', previousEnd: '2026-11-17 10:00:00' },
			current: { ...current, latencySamples: current.success, latencyP50: 1250, latencyP95: 4800, ttftSamples: 0 },
			previous: { requests: 1500, success: 1371, charged: 22, metered: 16 },
			providers: [], errorCategories: [{ category: 'rate_limit', count: current.errors }],
		},
		granularity: 'day', timeseries: week ? daily.slice(-2) : daily,
		modelDistribution: [{ model_id: 'gpt-5.4', request_count: current.requests, total_tokens: totalTokens, charged_cost: current.charged }],
		topUsers: [], recentLogs: withLogs ? recentLogs : [], recentErrors: withLogs ? recentErrors : [],
	};
}

async function openDashboard(t, { dashboardOnly = false, width = 1440 } = {}) {
	const page = await browser.newPage({
		viewport: { width, height: 950 }, serviceWorkers: 'block', reducedMotion: 'reduce', locale: 'zh-CN',
	});
	t.after(() => page.close());
	await page.clock.setFixedTime(now);
	await page.context().addCookies([{ url: origin, name: 'NEXT_LOCALE', value: 'zh' }]);
	const permissions = dashboardOnly ? ['dashboard.read'] : ['dashboard.read', 'analytics.models.read', 'logs.read'];
	const responses = {
		'/api/admin/me/permissions': { type: 'employee', permissions },
		'/api/admin/me/ui-context': { business_timezone: 'Asia/Shanghai', billing_currency: 'USD' },
		'/api/admin/maintenance': { config: { enabled: false, messages: {} } },
	};
	await page.route('**/*', route => {
		const request = route.request();
		const url = new URL(request.url());
		if (url.origin !== origin || request.method() !== 'GET') return route.abort();
		if (!url.pathname.startsWith('/api/')) return route.continue();
		if (url.pathname === '/api/auth/check') return route.fulfill({ json: { authenticated: true } });
		const data = url.pathname === (dashboardOnly ? '/api/admin/dashboard' : '/api/admin/stats')
			? snapshot(url.searchParams.get('range'), !dashboardOnly) : responses[url.pathname];
		if (!data) return route.abort();
		return route.fulfill({ json: { success: true, data } });
	});
	const query = new URLSearchParams({ range: '30d', start_date: '2026-11-17 10:00:00', end_date: '2026-12-17 10:00:00' });
	await page.goto(`${origin}/dashboard?${query}`, { waitUntil: 'domcontentloaded' });
	await page.getByRole('button', { name: '对比前 30 天' }).waitFor();
	await page.evaluate(() => document.fonts.ready);
	return page;
}

test('monthly charges and upstream costs fit on one line in six-column and mobile layouts', async t => {
	for (const width of [1536, 390, 375, 320]) {
		const page = await openDashboard(t, { width });
		const metrics = page.getByRole('region', { name: '核心指标' });
		for (const amount of ['$124.6804', '$101.0342']) {
			const value = metrics.getByText(amount, { exact: true }).and(page.locator('[aria-hidden="true"]'));
			const fits = await value.evaluate(node => {
				const line = node.closest('p');
				return node.getClientRects().length === 1 && line.scrollWidth <= line.clientWidth;
			});
			assert.ok(fits, `${amount} must be fully visible at ${width}px`);
		}
	}
});

test('changing from 30 to 7 days updates the comparison and token total independently of last-minute traffic', async t => {
	const page = await openDashboard(t);
	const tokens = page.getByRole('region', { name: 'Token 汇总' });
	const traffic = page.locator('header dl[aria-label="吞吐（近 60 秒）"]');
	const trend = page.getByRole('group', { name: '趋势分析' }).getByRole('button', { name: 'Token' });
	await trend.click();
	assert.equal(await trend.getAttribute('aria-pressed'), 'true');
	assert.match(await tokens.innerText(), /49\.88M/);
	assert.deepEqual(await traffic.locator('dd [aria-hidden]').allTextContents(), ['2', '4.2K']);
	await page.getByRole('button', { name: '时间范围：最近 30 天' }).click();
	const dialog = page.getByRole('dialog');
	await dialog.getByRole('button', { name: '最近 7 天', exact: true }).click();
	await dialog.getByRole('button', { name: '应用' }).click();
	await page.getByRole('button', { name: '对比前 7 天' }).click();
	await dialog.getByText(/2026[/-]12[/-]03 17:59:59/).waitFor();
	await page.keyboard.press('Escape');
	await dialog.waitFor({ state: 'hidden' });
	assert.equal(await trend.getAttribute('aria-pressed'), 'true');
	assert.match(await tokens.innerText(), /10M/);
	await tokens.getByRole('button', { name: 'Token 汇总' }).click();
	await dialog.getByText('所选时段 · 最近 7 天').waitFor();
	assert.deepEqual(await traffic.locator('dd [aria-hidden]').allTextContents(), ['2', '4.2K']);
});

test('success rate explains cancellations and interruptions separately from the failed log link', async t => {
	const page = await openDashboard(t);
	const metrics = page.getByRole('region', { name: '核心指标' });
	assert.match(await metrics.innerText(), /99\.3%/);
	const change = metrics.getByRole('button', { name: '+7.9pp', exact: true });
	await change.hover();
	const explanation = page.getByRole('dialog', { name: '+7.9pp' });
	await explanation.getByText(/pp 表示百分点.*99\.3%.*91\.4%/).waitFor();
	await page.keyboard.press('Escape');
	await explanation.waitFor({ state: 'hidden' });
	await metrics.getByRole('button', { name: '成功率' }).focus();
	const hint = page.getByRole('dialog', { name: '成功率' });
	await hint.getByText('成功 9,914 次，失败 39 次，取消 31 次，中断 2 次。').waitFor();
	await page.keyboard.press('Escape');
	const href = await metrics.getByRole('link', { name: '失败 39 次' }).getAttribute('href');
	assert.equal(new URL(href, origin).searchParams.get('status'), 'error');
});

test('both recent activity tabs show the newest seven entries from eight returned logs', async t => {
	const page = await openDashboard(t);
	for (const [name, rows] of [['近期请求', recentLogs], ['近期错误', recentErrors]]) {
		await page.getByRole('button', { name, exact: true }).click();
		const links = page.getByRole('region', { name, exact: true }).getByRole('link');
		const ids = await links.evaluateAll(nodes => nodes.map(node => new URL(node.href).searchParams.get('id')));
		assert.deepEqual(ids, rows.slice(0, 7).map(row => row.id));
	}
});

test('dashboard-only employees see aggregate metrics and empty activity tabs', async t => {
	const page = await openDashboard(t, { dashboardOnly: true });
	assert.match(await page.getByRole('region', { name: '核心指标' }).innerText(), /9,986/);
	await page.getByText('暂无近期请求', { exact: true }).waitFor();
	await page.getByRole('button', { name: '近期错误', exact: true }).click();
	await page.getByText('最近没有错误请求', { exact: true }).waitFor();
});
