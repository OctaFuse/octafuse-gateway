/**
 * route-selection：按上下文长度对视觉路由加权测试
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { rankVisionRoutesByContext, isSmallWindowVisionRoute } from './route-selection';

type Row = { providerModelName: string };

const rows: Row[] = [
	{ providerModelName: 'glm-4v-flash' },
	{ providerModelName: 'gemini-3-flash-preview' },
	{ providerModelName: 'qwen/qwen3-vl-235b-a22b-instruct' },
	{ providerModelName: 'gemma-4-26b-a4b-it' },
];

describe('route-selection: isSmallWindowVisionRoute', () => {
	it('recognizes small-window vision models', () => {
		assert.equal(isSmallWindowVisionRoute({ providerModelName: 'glm-4v-flash' }), true);
		assert.equal(isSmallWindowVisionRoute({ provider_model_name: 'minicpm-v-4.7' } as any), true);
	});

	it('does not flag large-window models', () => {
		assert.equal(isSmallWindowVisionRoute({ providerModelName: 'gemini-3-flash-preview' }), false);
		assert.equal(isSmallWindowVisionRoute({ providerModelName: 'qwen-vl-235b' }), false);
	});
});

describe('route-selection: rankVisionRoutesByContext', () => {
	it('keeps all candidates for short context', () => {
		const out = rankVisionRoutesByContext(rows, 3000);
		assert.equal(out.length, rows.length, '短上下文不过滤');
		assert.ok(out.some((r) => r.providerModelName === 'glm-4v-flash'));
	});

	it('drops small-window models for long context', () => {
		const out = rankVisionRoutesByContext(rows, 20000);
		assert.equal(out.length, 3);
		assert.ok(!out.some((r) => r.providerModelName === 'glm-4v-flash'), '长上下文剔除 glm-4v-flash');
		assert.ok(out.some((r) => r.providerModelName.includes('gemini')));
	});

	it('falls back to all candidates if small-window removal empties the set', () => {
		const onlySmall: Row[] = [{ providerModelName: 'glm-4v-flash' }];
		const out = rankVisionRoutesByContext(onlySmall, 20000);
		assert.equal(out.length, 1, '剔除后为空时回退全部，避免无路由');
	});

	it('respects a custom smallWindowLimit', () => {
		const out = rankVisionRoutesByContext(rows, 9000, 8000);
		assert.ok(!out.some((r) => r.providerModelName === 'glm-4v-flash'));
	});
});
