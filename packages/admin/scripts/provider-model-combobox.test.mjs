import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright-core';

const { origin } = new URL(process.env.ADMIN_TEST_ORIGIN ?? 'http://localhost:8789');
const model = { id: 'gpt-5.4', display_name: 'GPT-5.4', vendor: 'OpenAI', input_modalities: '["text"]', output_modalities: '["text"]' };
// Keep enough chat models to exercise virtual scrolling, independent of live catalog updates.
const ids = [
	'gpt-5.4', 'gpt-5.4-mini', 'gpt-5.4-nano', 'gpt-5.5', 'gpt-5.6', 'gpt-5.6-sol', 'gpt-5.6-terra',
	'gpt-5.6-luna', 'gpt-5.5-pro', 'gpt-5.4-pro', 'gpt-6-sol', 'gpt-6-luna', 'gpt-5.2', 'gpt-5.2-pro',
];
const provider = {
	id: 'p1', name: 'OpenAI', kind: 'OpenAI', status: 'active', capabilities: { openai: ['chat'] },
	catalog_models: ids.map(id => ({ id, label: id, model_id: id, operations: ['chat'] })),
};
const responses = {
	'/api/admin/me/permissions': { type: 'console', permissions: ['routes.read', 'routes.write'] },
	'/api/admin/me/ui-context': { business_timezone: 'Asia/Shanghai', billing_currency: 'USD' },
	'/api/admin/maintenance': { config: { enabled: false, messages: {} } },
	'/api/admin/routes/options': { models: [model], providers: [provider] },
	'/api/admin/routes': [{
		id: 'r1', model_id: model.id, model_name: model.display_name, provider_id: provider.id, provider_name: provider.name,
		provider_model_name: model.id, upstream_protocol: 'openai', upstream_operation: 'chat', route_pool_id: 'pool1',
		route_group: 'default', priority: 1, weight: 1, status: 'active',
	}],
};

let browser;
before(async () => { browser = await chromium.launch({ channel: 'chrome' }); });
after(async () => { await browser?.close(); });

async function editRoute(t) {
	const page = await browser.newPage({ serviceWorkers: 'block', viewport: { width: 1440, height: 900 } });
	t.after(() => page.close());
	await page.context().addCookies([{ url: origin, name: 'NEXT_LOCALE', value: 'en' }]);
	await page.route('**/*', route => {
		const request = route.request();
		const url = new URL(request.url());
		if (url.origin !== origin || request.method() !== 'GET') return route.abort();
		if (!url.pathname.startsWith('/api/')) return route.continue();
		if (url.pathname === '/api/auth/check') return route.fulfill({ json: { authenticated: true } });
		const data = responses[url.pathname];
		if (!data) return route.abort();
		return route.fulfill({ json: { success: true, data, total: 1 } });
	});
	await page.goto(origin + '/gateway/routes', { waitUntil: 'domcontentloaded' });
	await page.getByRole('button', { name: 'Edit this route: ' + model.id, exact: true }).click();
	const input = page.locator('#route-field-providerModelName');
	const group = page.locator('#route-field-group');
	await group.fill('backup');
	await input.click();
	return { page, group, input, list: page.locator('#route-field-providerModelName-options') };
}

test('Escape from the scrollable list preserves the route draft and returns focus before the dialog can close', async t => {
	const { page, input, group, list } = await editRoute(t);
	await page.keyboard.press('Tab');
	await page.keyboard.press('Tab');
	assert.ok(await list.evaluate(node => node === document.activeElement));
	await page.keyboard.press('Escape');
	await list.waitFor({ state: 'hidden' });
	assert.ok(await group.isVisible());
	assert.equal(await group.inputValue(), 'backup');
	assert.ok(await input.evaluate(node => node === document.activeElement));
	await page.keyboard.press('Escape');
	await page.getByRole('dialog').waitFor({ state: 'hidden' });
});

test('ArrowUp reopens at a visible last option and Enter selects that same model', async t => {
	const { page, input, list } = await editRoute(t);
	await page.keyboard.press('Enter');
	await list.waitFor({ state: 'hidden' });
	await page.keyboard.press('ArrowUp');
	await list.waitFor();
	const active = await input.getAttribute('aria-activedescendant');
	assert.ok(active, 'the highlighted option should be mounted');
	const option = list.locator('#' + active);
	assert.equal(await option.textContent(), ids.at(-1));
	assert.ok(await option.evaluate(node => {
		const row = node.getBoundingClientRect();
		const bounds = node.closest('[role=listbox]').getBoundingClientRect();
		return row.top >= bounds.top && row.bottom <= bounds.bottom;
	}));
	await page.keyboard.press('Enter');
	assert.equal(await input.inputValue(), ids.at(-1));
});

test('Escape cancels the search and ArrowUp navigates the full catalog again', async t => {
	const { page, input, list } = await editRoute(t);
	await page.keyboard.press('Tab');
	await page.keyboard.type('nano');
	assert.equal(await list.getByRole('option').count(), 1);
	await page.keyboard.press('Escape');
	await list.waitFor({ state: 'hidden' });
	assert.equal(await input.inputValue(), model.id);
	await page.keyboard.press('ArrowUp');
	await page.keyboard.press('Enter');
	assert.equal(await input.inputValue(), ids.at(-1));
});
