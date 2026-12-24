import assert from 'node:assert/strict';
import { it } from 'node:test';
import { consumeSse, type SseState } from './sse-data';

it('parses a multiline event at any chunk boundary and preserves fields when rewriting', () => {
	const body = 'event: usage\r\ndata:{"a":{"n":1}\r\n: keep-alive\r\nid: 9\r\ndata:,"b":2}\r\n\r\n';
	for (let cut = 0; cut <= body.length; cut++) {
		const state: SseState = { lineBuffer: '' };
		const events: unknown[] = [];
		let output = '';
		for (const part of [body.slice(0, cut), '', body.slice(cut)]) {
			state.lineBuffer += part;
			output += consumeSse(state, (_, parsed) => {
				events.push(parsed);
				return 'data: {"changed":true}';
			});
		}
		assert.deepEqual(events, [{ a: { n: 1 }, b: 2 }]);
		assert.equal(output, 'event: usage\ndata: {"changed":true}\n: keep-alive\nid: 9\n\n');
	}
});

it('forwards malformed data unchanged and processes complete consecutive snapshots without waiting for EOF', () => {
	const body = 'data: {bad\n\n: ping\ndata:{"a":1}\ndata: {"a":2}\ndata:[DONE]\n';
	const events: unknown[] = [];
	const output = consumeSse({ lineBuffer: body }, (_, parsed) => { events.push(parsed); });
	assert.equal(output, body);
	assert.deepEqual(events, [{ a: 1 }, { a: 2 }, '[DONE]']);
});

it('flushes a final multiline object without a trailing newline only once', () => {
	const state = { lineBuffer: 'data: {"usage":\ndata: {"input_tokens":62}}' };
	const events: unknown[] = [];
	const onData = (_: string, parsed: unknown) => { events.push(parsed); };
	consumeSse(state, onData);
	assert.deepEqual(events, []);
	consumeSse(state, onData, true);
	consumeSse(state, onData, true);
	assert.deepEqual(events, [{ usage: { input_tokens: 62 } }]);
});
