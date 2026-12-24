import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { createElement, type ComponentProps, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { JsonEditor } from './json-editor';
import { JsonViewer } from './json-viewer';

const enMessages = JSON.parse(
	readFileSync(new URL('../messages/en.json', import.meta.url), 'utf8'),
) as Record<string, unknown>;

function render(node: ReactNode): string {
	const providerProps = {
		locale: 'en',
		timeZone: 'UTC',
		messages: enMessages,
	} as ComponentProps<typeof NextIntlClientProvider>;
	return renderToStaticMarkup(createElement(NextIntlClientProvider, providerProps, node));
}

describe('JsonEditor component', () => {
	it('links invalid JSON to an inline alert and disables formatting', () => {
		const html = render(
			createElement(JsonEditor, {
				id: 'body-json',
				value: '{"a":1,}',
				onValueChange: () => {},
				showFormatButton: true,
				label: 'Request body',
			}),
		);
		assert.match(html, /aria-invalid="true"/);
		assert.match(html, /aria-describedby="[^"]+"/);
		assert.match(html, /role="alert"/);
		assert.match(html, /Invalid JSON:/);
		assert.match(html, /<button[^>]*disabled=""[^>]*>.*Format JSON/);
	});

	it('enables formatting for compact JSON objects and disables it once formatted', () => {
		const compactHtml = render(
			createElement(JsonEditor, {
				id: 'body-json',
				value: '{"temperature":0.7}',
				onValueChange: () => {},
				showFormatButton: true,
			}),
		);
		assert.doesNotMatch(compactHtml, /aria-invalid="true"/);
		assert.doesNotMatch(compactHtml, /role="alert"/);
		assert.doesNotMatch(compactHtml, /disabled=""/);
		assert.match(compactHtml, /Format JSON/);

		const prettyHtml = render(
			createElement(JsonEditor, {
				id: 'body-json',
				value: '{\n  "temperature": 0.7\n}',
				onValueChange: () => {},
				showFormatButton: true,
			}),
		);
		assert.match(prettyHtml, /<button[^>]*disabled=""[^>]*>.*Format JSON/);
	});

	it('omits an empty header bar when showFormatButton is set without onValueChange', () => {
		const html = render(
			createElement(JsonEditor, {
				id: 'readonly-json',
				value: '{"a":1}',
				showFormatButton: true,
			}),
		);
		assert.doesNotMatch(html, /Format JSON/);
		assert.doesNotMatch(html, /justify-between/);
	});
});

describe('JsonViewer component', () => {
	it('renders pretty-printed JSON with a copy button and preserves non-JSON text', () => {
		const jsonHtml = render(
			createElement(JsonViewer, {
				value: '{"ok":true}',
				label: 'Response',
				copyable: true,
			}),
		);
		assert.match(jsonHtml, /role="region"/);
		assert.match(jsonHtml, /aria-label="Response"/);
		assert.match(jsonHtml, /class="language-json"/);
		assert.match(jsonHtml, /Copy/);

		const plainHtml = render(
			createElement(JsonViewer, {
				value: 'plain error text',
				tone: 'error',
				copyable: true,
			}),
		);
		assert.doesNotMatch(plainHtml, /class="language-json"/);
		assert.match(plainHtml, /plain error text/);
		assert.match(plainHtml, /Copy/);
		assert.doesNotMatch(plainHtml, /disabled=""/);
	});
});
