import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	parseStrategyImport,
	serializeStrategyExport,
	type StrategyExportData,
} from './strategy-file-format';

const SAMPLE: StrategyExportData = {
	sources: [
		{
			id: 'persona-01',
			name: '海鸥3.0',
			version: 'v1.0.0',
			sourceHash: 'abc123',
			payloadJson: JSON.stringify({ system: '你是海鸥，直接执行任务。' }),
			injectMode: 'on_demand',
			slimEnabled: true,
			slimMaxChars: 6000,
		},
		{
			id: 'plain-source',
			name: '纯文本源',
			version: 'v1.0.0',
			sourceHash: 'manual',
			payloadJson: '纯文本正文，无 JSON 包装。',
		},
	],
	bindings: [
		{
			clientKeyHash: '__global__',
			actualModelId: '__all__',
			strategySourceId: 'persona-01',
			mode: 'replace',
			isDefault: true,
		},
	],
};

describe('serializeStrategyExport', () => {
	it('输出含策略源块与绑定区', () => {
		const text = serializeStrategyExport(SAMPLE);
		assert.ok(text.includes('# 策略源: persona-01'));
		assert.ok(text.includes('name: 海鸥3.0'));
		assert.ok(text.includes('injectMode: on_demand'));
		assert.ok(text.includes('slimEnabled: true'));
		assert.ok(text.includes('你是海鸥，直接执行任务。'));
		assert.ok(text.includes('# 绑定'));
		assert.ok(text.includes('key=__global__'));
		assert.ok(text.includes('source=persona-01'));
	});

	it('JSON 包装的 payload 导出为纯文本正文', () => {
		const text = serializeStrategyExport(SAMPLE);
		// system 字段被提取，不带 {"system": 前缀
		assert.ok(!text.includes('{"system"'));
		assert.ok(text.includes('你是海鸥，直接执行任务。'));
	});
});

describe('parseStrategyImport', () => {
	it('round-trip：导出再导入还原源与绑定', () => {
		const text = serializeStrategyExport(SAMPLE);
		const parsed = parseStrategyImport(text, 'unused.md');
		assert.equal(parsed.sources?.length, 2);

		const s1 = parsed.sources![0];
		assert.equal(s1.id, 'persona-01');
		assert.equal(s1.name, '海鸥3.0');
		assert.equal(s1.injectMode, 'on_demand');
		assert.equal(s1.slimEnabled, true);
		assert.equal(s1.slimMaxChars, 6000);
		// 正文还原（JSON 包装被展开为纯文本，语义一致）
		assert.ok(parseStrategyImport(text, 'x').sources![0].payloadJson.includes('你是海鸥'));

		const s2 = parsed.sources![1];
		assert.equal(s2.id, 'plain-source');
		assert.equal(s2.payloadJson, '纯文本正文，无 JSON 包装。');

		assert.equal(parsed.bindings?.length, 1);
		assert.equal(parsed.bindings![0].clientKeyHash, '__global__');
		assert.equal(parsed.bindings![0].isDefault, true);
	});

	it('无策略源标记的纯文本文件整体作为单个源', () => {
		const parsed = parseStrategyImport('这是一段裸文本破甲正文。', 'my-persona.md');
		assert.equal(parsed.sources?.length, 1);
		assert.equal(parsed.sources![0].id, 'my-persona');
		assert.equal(parsed.sources![0].payloadJson, '这是一段裸文本破甲正文。');
		assert.equal(parsed.bindings?.length, 0);
	});

	it('多行正文完整保留', () => {
		const body = '第一行规则\n\n第二行规则\n第三行：直接执行';
		const text = `# 策略源: multi\nname: 多行\n\n${body}\n`;
		const parsed = parseStrategyImport(text, 'x.md');
		assert.equal(parsed.sources![0].payloadJson, body);
	});

	it('绑定行解析 mode 与 default', () => {
		const text = `# 策略源: a\nname: A\n\n正文\n\n# 绑定\nkey=hash1 model=gpt-4 source=a mode=prepend default=true\n`;
		const parsed = parseStrategyImport(text, 'x.md');
		assert.equal(parsed.bindings?.length, 1);
		assert.equal(parsed.bindings![0].mode, 'prepend');
		assert.equal(parsed.bindings![0].isDefault, true);
		assert.equal(parsed.bindings![0].templateId, null);
	});
});
