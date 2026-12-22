export type SseState = {
	lineBuffer: string;
	skipLF?: boolean;
	pending?: string[];
};

export type SsePayload = Record<string, unknown> | '[DONE]';

function isDataField(line: string): boolean {
	return line === 'data' || line.startsWith('data:');
}

export function parseDataLine(line: string): SsePayload | undefined {
	if (!line.startsWith('data:')) return;
	const data = line.slice(5).trim();
	if (data === '[DONE]') return data;
	if (!data.startsWith('{') || !data.endsWith('}')) return;
	try {
		return JSON.parse(data);
	} catch {
		// 行末可能只关闭了内层对象，外层字段还在后面的 data 行里。
		return;
	}
}

/**
 * 部分渠道省略事件间的空行。完整的单行 JSON 立即处理，避免断流时丢失已上报的用量。
 * 多行对象在空行或 EOF 处拼接。只有回调改写数据时才替换原来的 data 行。
 */
export function consumeSse(
	state: SseState,
	onData: (line: string, parsed: SsePayload) => string | void,
	eof = false,
): string {
	let forward = '';
	function flushPending() {
		const lines = state.pending;
		if (!lines) return;
		state.pending = undefined;
		const fields = lines.filter(isDataField);
		const joined = 'data: ' + fields.map(line => line.slice(5).replace(/^ /, '')).join('\n');
		const parsed = parseDataLine(joined);
		const replacement = parsed && onData(joined, parsed);
		if (replacement && replacement !== joined) {
			// 保留夹在 data 行间的注释、事件名、id 和 retry。
			forward += replacement + '\n';
			for (const line of lines) if (!isDataField(line)) forward += line + '\n';
		} else {
			forward += lines.join('\n') + '\n';
		}
	}

	function consumeLine(line: string) {
		if (line === '') flushPending();
		if (state.pending) {
			state.pending.push(line);
			return;
		}
		const parsed = parseDataLine(line);
		if (parsed) {
			forward += (onData(line, parsed) ?? line) + '\n';
		} else if (/^data:\s*\{/.test(line)) {
			state.pending = [line];
		} else {
			forward += line + '\n';
		}
	}

	// CR 可以独立结束一行，CRLF 的 LF 也可能落在下一块。
	const text = state.lineBuffer;
	let start = state.skipLF && text.startsWith('\n') ? 1 : 0;
	if (text) state.skipLF = text.endsWith('\r');
	const breaks = /\r\n?|\n/g;
	breaks.lastIndex = start;
	let match;
	while ((match = breaks.exec(text))) {
		consumeLine(text.slice(start, match.index));
		start = breaks.lastIndex;
	}
	state.lineBuffer = text.slice(start);
	if (eof) {
		if (state.lineBuffer) consumeLine(state.lineBuffer);
		state.lineBuffer = '';
		flushPending();
	}
	return forward;
}
