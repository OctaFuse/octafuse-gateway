/**
 * 两段式视觉路由：usage 合并与响应解析单元测试
 */
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mergeUsages, extractVisionAnalysisText, buildTwoStageUserContent, isResponsesShapedBody, reportVisionStageFailure } from './two-stage-dispatch';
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