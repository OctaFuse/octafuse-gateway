import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { createElement, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import type { ProviderPresetParams } from '@/lib/provider-catalog-pure';
import { ProviderPresetHeaders } from './provider-preset-headers';

const messages = JSON.parse(readFileSync(new URL('../../../../messages/en.json', import.meta.url), 'utf8'));

function render(custom_params?: ProviderPresetParams) {
	const props = { locale: 'en', timeZone: 'UTC', messages } as ComponentProps<typeof NextIntlClientProvider>;
	const preview = createElement(ProviderPresetHeaders, {
		row: { protocols: ['openai', 'anthropic'], custom_params },
	});
	return renderToStaticMarkup(createElement(NextIntlClientProvider, props, preview));
}

it('shows a shared preset header once and leaves its session placeholder intact', () => {
	const headers = { 'x-opencode-session': '{{session_id}}' };
	const html = render({ openai: { headers }, anthropic: { headers } });
	assert.ok(html.includes(messages.providers.import.presetHeader));
	assert.equal(html.split('x-opencode-session: {{session_id}}').length - 1, 1);
});

it('labels protocol-specific header values and omits a preview when no headers are preset', () => {
	const html = render({
		openai: { headers: { 'X-Client': 'app', 'X-Only': 'one' } },
		anthropic: { headers: { 'X-Client': 'cli' } },
	});
	assert.match(html, /OpenAI <code[^>]*>X-Client: app</);
	assert.match(html, /OpenAI <code[^>]*>X-Only: one</);
	assert.match(html, /Anthropic <code[^>]*>X-Client: cli</);
	assert.equal(render(), '');
});
