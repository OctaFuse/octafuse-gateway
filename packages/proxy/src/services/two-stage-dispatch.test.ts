/**
 * 两段式视觉路由：usage 合并与响应解析单元测试
 */
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mergeUsages, extractVisionAnalysisText, buildTwoStageUserContent, isResponsesShapedBody, reportVisionStageFailure } from './two-stage-dispatch';
import { buildVisionStageBody, extractImageBlocks } from './request-image-detect';
import { filterVisionRoutes } from './route-selection';
import { EMPTY_USAGE, type UsageFromStream } from './proxy';
import {
  isProviderCircuitOpen,
  getProviderCircuitRemainingMs,
  resetProviderCircuitStateForTests,
} from './provider-circuit-breaker';

beforeEach(() => {
  resetProviderCircuitStateForTests();
});

describe('two-stage-dispatch: reportVisionStageFailure (P3-3 视觉路由健康度)', () => {
  it('429 does not mark circuit (handled as rate_limit by failoverDispatch)', () => {
    reportVisionStageFailure(429, 'prov-1');
    assert.equal(isProviderCircuitOpen('prov-1'), false);
  });

  it('persistent 400 from vision route opens circuit after 3 consecutive failures', () => {
    // classifyUpstreamHttpFailure(400) → fail_immediately, no failureKind;
    // reportVisionStageFailure backfills as 'server'.
    reportVisionStageFailure(400, 'prov-1');
    reportVisionStageFailure(400, 'prov-1');
    assert.equal(isProviderCircuitOpen('prov-1'), false, '2 failures below threshold');
    reportVisionStageFailure(400, 'prov-1');
    assert.equal(isProviderCircuitOpen('prov-1'), true, '3rd failure opens circuit');
    assert.ok(getProviderCircuitRemainingMs('prov-1') > 0);
  });

  it('5xx marks circuit via classifier server kind', () => {
    reportVisionStageFailure(500, 'prov-1');
    reportVisionStageFailure(502, 'prov-1');
    reportVisionStageFailure(503, 'prov-1');
    assert.equal(isProviderCircuitOpen('prov-1'), true);
  });

  it('empty-analysis (status 200) backfill opens circuit after 3 times', () => {
    reportVisionStageFailure(200, 'prov-1');
    reportVisionStageFailure(200, 'prov-1');
    reportVisionStageFailure(200, 'prov-1');
    assert.equal(isProviderCircuitOpen('prov-1'), true);
  });

  it('no providerId is a no-op', () => {
    reportVisionStageFailure(500, undefined);
    assert.equal(isProviderCircuitOpen('prov-1'), false);
  });

  it('401 auth failure opens circuit immediately (auth cooldown)', () => {
    reportVisionStageFailure(401, 'prov-1');
    assert.equal(isProviderCircuitOpen('prov-1'), true);
  });
});

describe('two-stage-dispatch: mergeUsages', () => {
  it('merges token fields from both stages', () => {
    const vision: UsageFromStream = {
      input_tokens: 100,
      output_tokens: 50,
      cache_read_tokens: 10,
      cache_write_tokens: 5,
      reasoning_tokens: 20,
      total_tokens: 150,
      raw_usage: JSON.stringify({ prompt_tokens: 100 }),
    };
    const text: UsageFromStream = {
      input_tokens: 200,
      output_tokens: 80,
      cache_read_tokens: 15,
      cache_write_tokens: 8,
      reasoning_tokens: 30,
      total_tokens: 280,
      raw_usage: JSON.stringify({ prompt_tokens: 200 }),
    };
    const merged = mergeUsages(vision, text);
    assert.equal(merged.input_tokens, 300);
    assert.equal(merged.output_tokens, 130);
    assert.equal(merged.cache_read_tokens, 25);
    assert.equal(merged.cache_write_tokens, 13);
    assert.equal(merged.reasoning_tokens, 50);
    assert.equal(merged.total_tokens, 430);
    assert.ok(merged.raw_usage?.includes('vision'));
    assert.ok(merged.raw_usage?.includes('text'));
  });

  it('handles empty usage gracefully', () => {
    const merged = mergeUsages(EMPTY_USAGE, EMPTY_USAGE);
    assert.equal(merged.input_tokens, 0);
    assert.equal(merged.output_tokens, 0);
    assert.equal(merged.total_tokens, 0);
    assert.equal(merged.raw_usage, null);
  });

  it('preserves cancelled and stream_error flags', () => {
    const vision: UsageFromStream = { ...EMPTY_USAGE, cancelled: true };
    const text: UsageFromStream = { ...EMPTY_USAGE, stream_error: 'timeout' };
    const merged = mergeUsages(vision, text);
    assert.equal(merged.cancelled, true);
    assert.equal(merged.stream_error, 'timeout');
  });

  it('sums audio tokens when present', () => {
    const vision: UsageFromStream = { ...EMPTY_USAGE, audio_characters: 100 };
    const text: UsageFromStream = { ...EMPTY_USAGE, audio_characters: 50 };
    const merged = mergeUsages(vision, text);
    assert.equal(merged.audio_characters, 150);
  });
});

describe('two-stage-dispatch: extractVisionAnalysisText', () => {
  it('extracts from OpenAI choices format', () => {
    const data = {
      choices: [{ message: { content: 'A cat sitting on a mat.' } }],
    };
    const text = extractVisionAnalysisText(data);
    assert.equal(text, 'A cat sitting on a mat.');
  });

  it('extracts from Anthropic content[] format', () => {
    const data = {
      content: [
        { type: 'text', text: 'A dog running.' },
        { type: 'text', text: 'In a park.' },
      ],
    };
    const text = extractVisionAnalysisText(data);
    assert.equal(text, 'A dog running.\nIn a park.');
  });

  it('handles empty or null data', () => {
    assert.equal(extractVisionAnalysisText(null), '');
    assert.equal(extractVisionAnalysisText({}), '');
    assert.equal(extractVisionAnalysisText({ choices: [] }), '');
  });

  it('handles content as block array in choices', () => {
    const data = {
      choices: [{ message: { content: [{ type: 'text', text: 'Block content' }] } }],
    };
    const text = extractVisionAnalysisText(data);
    assert.equal(text, 'Block content');
  });
});

describe('two-stage-dispatch: buildTwoStageUserContent', () => {
  it('formats analysis and original body', () => {
    const analysis = 'A cat on a mat';
    const body = { messages: [{ role: 'user', content: 'What is this?' }] };
    const result = buildTwoStageUserContent(analysis, body);
    assert.ok(result.includes('[Image Analysis]'));
    assert.ok(result.includes(analysis));
    assert.ok(result.includes('[User Request]'));
    assert.ok(result.includes('What is this?'));
  });

  it('handles null body', () => {
    const result = buildTwoStageUserContent('test', null);
    assert.ok(result.includes('[Image Analysis]'));
    assert.ok(result.includes('[User Request]'));
  });
});

describe('two-stage-dispatch: isResponsesShapedBody', () => {
  it('detects Responses API shape (input array, no messages)', () => {
    const body = { input: [{ role: 'user', content: 'test' }] };
    assert.equal(isResponsesShapedBody(body), true);
  });

  it('detects Chat Completions shape (messages array)', () => {
    const body = { messages: [{ role: 'user', content: 'test' }] };
    assert.equal(isResponsesShapedBody(body), false);
  });

  it('handles both present (prefer messages)', () => {
    const body = { input: [], messages: [] };
    assert.equal(isResponsesShapedBody(body), false);
  });
});

describe('buildVisionStageBody: 视觉阶段精简请求体（回归 1210 超长输入）', () => {
  const imageBlock = { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } };
  const heavyBody = {
    model: 'auto',
    stream: true,
    max_completion_tokens: 128000,
    tools: Array.from({ length: 182 }, (_, i) => ({ type: 'function', function: { name: `tool_${i}` } })),
    tool_choice: 'auto',
    _tool_names: Array.from({ length: 182 }, (_, i) => `tool_${i}`),
    _tools_count: 182,
    _messages_count: 10,
    store: false,
    stream_options: { include_usage: true },
    messages: [
      { role: 'system', content: 'x'.repeat(5000) },
      { role: 'user', content: 'old question ' + 'y'.repeat(5000) },
      { role: 'assistant', content: 'z'.repeat(5000) },
      { role: 'user', content: [
        { type: 'text', text: '这张图是什么颜色' },
        imageBlock,
      ] },
    ],
  };

  it('保留图片块与用户意图，剥离工具/历史/超大 max_tokens（chat 形态）', () => {
    const blocks = extractImageBlocks(heavyBody);
    const out = buildVisionStageBody(heavyBody, blocks, 'ANALYZE_PROMPT') as {
      messages: Array<{ role: string; content: unknown }>;
      tools?: unknown;
      stream: boolean;
      max_tokens: number;
      max_completion_tokens?: unknown;
    };
    assert.equal(out.stream, false);
    assert.equal(out.max_tokens, 1024);
    assert.equal(out.tools, undefined, 'tools 必须被剥离');
    assert.equal(out.max_completion_tokens, undefined, '超大 max_completion_tokens 必须被剥离');
    assert.equal((out as Record<string, unknown>)._tool_names, undefined, '下划线元数据必须被剥离');
    assert.equal((out as Record<string, unknown>).store, undefined);
    assert.equal((out as Record<string, unknown>).stream_options, undefined);
    assert.equal(out.messages.length, 2, '只保留 system + 最后一条 user');
    assert.equal(out.messages[0].role, 'system');
    assert.equal(out.messages[1].role, 'user');
    const userContent = out.messages[1].content as Array<Record<string, unknown>>;
    assert.ok(userContent.some((b) => b.type === 'image_url'), '图片块必须保留');
    const textBlock = userContent.find((b) => b.type === 'text') as { text: string };
    assert.ok(textBlock.text.includes('这张图是什么颜色'), '用户意图必须保留');
    assert.ok(textBlock.text.includes('ANALYZE_PROMPT'), '分析指令必须保留');
    assert.ok(!textBlock.text.includes('y'.repeat(100)), '历史消息文本不得带入');
  });

  it('Responses 形态用 input + input_text，不混入 messages', () => {
    const responsesBody = {
      model: 'auto',
      input: [
        { role: 'system', content: [{ type: 'input_text', text: 'q'.repeat(3000) }] },
        { role: 'user', content: [
          { type: 'input_text', text: '图里有什么' },
          { type: 'input_image', image_url: 'data:image/png;base64,BBBB' },
        ] },
      ],
      tools: [{ type: 'function' }],
    };
    const blocks = extractImageBlocks(responsesBody);
    const out = buildVisionStageBody(responsesBody, blocks, 'ANALYZE') as {
      input: Array<{ role: string; content: Array<{ type: string }> }>;
      messages?: unknown;
    };
    assert.equal(out.messages, undefined, 'responses 形态不应有 messages');
    assert.equal(out.input.length, 2);
    assert.ok(out.input[1].content.some((b) => b.type === 'input_image'), 'input_image 必须保留');
    assert.ok(out.input[1].content.some((b) => b.type === 'input_text'));
  });

  it('不修改原始 body', () => {
    const blocks = extractImageBlocks(heavyBody);
    buildVisionStageBody(heavyBody, blocks, 'P');
    assert.equal(heavyBody.tools?.length, 182, '原始 tools 不得被删除');
    assert.equal(heavyBody.max_completion_tokens, 128000);
  });
});

describe('filterVisionRoutes: 视觉能力必须按上游自身判定（回归）', () => {
  const entryDeclaresImage = { input_modalities: '["text","image"]' };
  const rows = [
    { providerModelName: 'glm-5.3' },        // 纯文本上游
    { providerModelName: 'gemma-4' },        // 视觉上游
    { providerModelName: 'nemotron-omni' },  // 视觉上游
  ];

  it('入口聚合模型声明 image 也不得把纯文本上游当成视觉路由', () => {
    const kept = filterVisionRoutes(rows, entryDeclaresImage);
    const names = kept.map((r) => r.providerModelName);
    assert.ok(!names.includes('glm-5.3'), '纯文本模型不能被判为视觉路由');
    assert.ok(names.includes('gemma-4'));
    assert.ok(names.includes('nemotron-omni'));
  });

  it('未声明模态时按上游模型名推断（二期行为）', () => {
    const kept = filterVisionRoutes(rows, null);
    assert.deepEqual(kept.map((r) => r.providerModelName), ['gemma-4', 'nemotron-omni']);
  });

  it('上游行自带模态声明时以自身声明为准', () => {
    const rowsWithOwnModalities = [
      { providerModelName: 'custom-model', input_modalities: '["image"]' },
      { providerModelName: 'gemma-4', input_modalities: '["text"]' }, // 自身声明无 image → 判否
    ];
    const kept = filterVisionRoutes(rowsWithOwnModalities, entryDeclaresImage);
    assert.deepEqual(kept.map((r) => r.providerModelName), ['custom-model']);
  });
});