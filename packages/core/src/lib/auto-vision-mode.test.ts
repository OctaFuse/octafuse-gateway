/**
 * 视觉模型路由模式单元测试
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
	isAutoVisionMode,
	DEFAULT_AUTO_VISION_MODE,
	AUTO_VISION_MODES,
} from './auto-vision-mode';

describe('auto-vision-mode', () => {
	it('isAutoVisionMode accepts valid modes', () => {
		assert.ok(isAutoVisionMode('route_filter'));
		assert.ok(isAutoVisionMode('two_stage'));
		assert.ok(isAutoVisionMode('off'));
	});

	it('isAutoVisionMode rejects invalid modes', () => {
		assert.ok(!isAutoVisionMode(''));
		assert.ok(!isAutoVisionMode('invalid'));
		assert.ok(!isAutoVisionMode(null));
		assert.ok(!isAutoVisionMode(undefined));
		assert.ok(!isAutoVisionMode(123));
	});

	it('DEFAULT_AUTO_VISION_MODE is route_filter', () => {
		assert.equal(DEFAULT_AUTO_VISION_MODE, 'route_filter');
	});

	it('AUTO_VISION_MODES contains all valid modes', () => {
		assert.deepEqual(AUTO_VISION_MODES, ['route_filter', 'two_stage', 'off']);
	});
});
