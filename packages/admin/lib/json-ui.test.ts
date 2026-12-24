import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	formatJsonForDisplay,
	inspectJsonText,
	JSON_HIGHLIGHT_MAX_CHARS,
	JSON_HIGHLIGHT_MAX_LINES,
	shouldHighlightJson,
} from './json-ui';

describe('inspectJsonText', () => {
	it('treats blank text as empty', () => {
		assert.deepEqual(inspectJsonText(''), { status: 'empty' });
		assert.deepEqual(inspectJsonText('  \n\t  '), { status: 'empty' });
	});

	it('formats compact JSON objects and detects already formatted text', () => {
		const compact = inspectJsonText('{"temperature":0.7,"nested":{"a":1}}');
		assert.deepEqual(compact, {
			status: 'valid',
			formatted: '{\n  "temperature": 0.7,\n  "nested": {\n    "a": 1\n  }\n}',
			alreadyFormatted: false,
		});

		const pretty = inspectJsonText(compact.status === 'valid' ? compact.formatted : '');
		assert.deepEqual(pretty, {
			status: 'valid',
			formatted: compact.status === 'valid' ? compact.formatted : '',
			alreadyFormatted: true,
		});
	});

	it('rejects non-object JSON when expect is object, but accepts them when expect is any', () => {
		for (const sample of ['[1, 2]', '"hello"', '42', 'true', 'null']) {
			assert.deepEqual(inspectJsonText(sample, 'object'), { status: 'not_object' });
			const asAny = inspectJsonText(sample, 'any');
			assert.equal(asAny.status, 'valid');
		}
	});

	it('reports syntax errors with non-empty parser detail', () => {
		const res = inspectJsonText('{"a": 1,}');
		assert.equal(res.status, 'invalid');
		assert.ok(res.status === 'invalid' && res.detail.length > 0);
	});
});

describe('formatJsonForDisplay', () => {
	it('pretty-prints JSON strings and objects, and preserves raw text for non-JSON', () => {
		assert.deepEqual(formatJsonForDisplay(null, { emptyText: '—' }), {
			text: '—',
			isJson: false,
		});
		assert.deepEqual(formatJsonForDisplay('{"a":1}'), {
			text: '{\n  "a": 1\n}',
			isJson: true,
		});
		assert.deepEqual(formatJsonForDisplay('{"a":1}', { pretty: false }), {
			text: '{"a":1}',
			isJson: true,
		});
		assert.deepEqual(formatJsonForDisplay({ ok: true }), {
			text: '{\n  "ok": true\n}',
			isJson: true,
		});
		assert.deepEqual(formatJsonForDisplay('data: {"delta":"hi"}\n\ndata: [DONE]'), {
			text: 'data: {"delta":"hi"}\n\ndata: [DONE]',
			isJson: false,
		});
	});
});

describe('shouldHighlightJson', () => {
	it('skips empty text and oversized payloads beyond char or line thresholds', () => {
		assert.equal(shouldHighlightJson(''), false);
		assert.equal(shouldHighlightJson('{"a":1}'), true);
		assert.equal(shouldHighlightJson('a'.repeat(JSON_HIGHLIGHT_MAX_CHARS + 1)), false);
		assert.equal(shouldHighlightJson('1\n'.repeat(JSON_HIGHLIGHT_MAX_LINES)), false);
	});
});
