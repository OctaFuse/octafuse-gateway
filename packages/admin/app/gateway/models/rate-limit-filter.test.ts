import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	DEFAULT_RATE_LIMIT_FILTER,
	parseRateLimitFilterParam,
} from './types';

describe('rate limit catalog filter', () => {
	it('defaults to all for missing or unknown values', () => {
		assert.equal(parseRateLimitFilterParam(null), DEFAULT_RATE_LIMIT_FILTER);
		assert.equal(parseRateLimitFilterParam(''), 'all');
		assert.equal(parseRateLimitFilterParam('nonsense'), 'all');
		assert.equal(parseRateLimitFilterParam('all'), 'all');
	});

	it('recognizes the limited view case-insensitively with surrounding space', () => {
		assert.equal(parseRateLimitFilterParam('limited'), 'limited');
		assert.equal(parseRateLimitFilterParam('  LIMITED  '), 'limited');
	});
});
