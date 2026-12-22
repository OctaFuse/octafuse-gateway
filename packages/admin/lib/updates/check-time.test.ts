import assert from 'node:assert/strict';
import test from 'node:test';
import { formatUpdateCheckTime } from './check-time';

test('version check time follows Chinese, Japanese and Korean UI language instead of server/business UTC', () => {
	const instant = '2026-12-15T15:34:39.000Z';
	assert.match(formatUpdateCheckTime(instant, 'zh'), /23:34:39/);
	assert.match(formatUpdateCheckTime(instant, 'zh-CN'), /23:34:39/);
	for (const locale of ['ja', 'ko']) {
		const formatted = formatUpdateCheckTime(instant, locale);
		assert.match(formatted, /00(?::|시 )34(?::|분 )39/);
		assert.match(formatted, /12[/.]\s*16/); // The +09:00 timezone has crossed midnight.
	}
});

test('switching languages converts the same check instant without timezone suffixes or browser timezone dependence', () => {
	const instant = '2026-12-15T15:39:25Z';
	for (const browserZone of ['Asia/Shanghai', 'America/New_York']) {
		const previous = process.env.TZ;
		try {
			process.env.TZ = browserZone;
			for (const locale of ['zh', 'en', 'ja', 'ko', 'zh']) {
				const formatted = formatUpdateCheckTime(instant, locale);
				assert.doesNotMatch(formatted, /GMT|UTC|JST|KST/);
				assert.match(formatted, locale === 'zh' ? /23:39:25/ : locale === 'en' ? /15:39:25/ : /00(?::|시 )39(?::|분 )25/);
			}
		} finally {
			if (previous === undefined) delete process.env.TZ;
			else process.env.TZ = previous;
		}
	}
	assert.equal(formatUpdateCheckTime('invalid', 'zh'), '—');
});
