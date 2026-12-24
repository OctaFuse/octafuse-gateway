export const SESSION_ID_VARIABLE = '{{session_id}}';
export const GATEWAY_SESSION_HEADER = 'X-OctaFuse-Session-Id';

const SESSION_HEADERS = [
	GATEWAY_SESSION_HEADER, 'x-session-id', 'session-id', 'session_id', 'x-claude-code-session-id',
	'x-opencode-session', 'commandcode-session-id', 'x-session-affinity', 'x-deepseek-harness-session-id',
	'agent-session-id', 'x-conversation-id',
];

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
	return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function hasSessionIdTemplate(params: JsonObject | null | undefined): boolean {
	return isObject(params?.headers) && Object.values(params.headers).includes(SESSION_ID_VARIABLE);
}

/** Only an explicit ID may cross from a JSON body to an HTTP header. */
export function validSessionId(value: unknown): string | undefined {
	if (typeof value !== 'string' || !/^[\x20-\x7e]{1,256}$/.test(value)) return;
	const id = value.trim();
	if (!id || id === SESSION_ID_VARIABLE || /^(null|undefined)$/i.test(id)) return;
	return id;
}

function suppliedSessionId(headers?: Headers, body?: JsonObject): string | undefined {
	for (const name of SESSION_HEADERS) {
		const id = validSessionId(headers?.get(name));
		if (id) return id;
	}
	if (!body) return;
	const metadata = isObject(body.metadata) ? body.metadata : undefined;
	const conversation = isObject(body.conversation) ? body.conversation.id : body.conversation;
	return validSessionId(body.session_id) ?? validSessionId(body.conversation_id) ?? validSessionId(conversation)
		?? validSessionId(metadata?.session_id) ?? validSessionId(metadata?.conversation_id);
}

function userText(part: unknown): string {
	const text = isObject(part) ? part.text : part;
	if (typeof text !== 'string') return '';
	// Some agents insert a separate user block for changing runtime reminders.
	const trimmed = text.trim();
	const end = '</system-reminder>';
	if (trimmed.startsWith('<system-reminder>') && trimmed.endsWith(end) &&
		trimmed.indexOf(end) === trimmed.length - end.length) return '';
	return trimmed;
}

/** Ignore mutable system instructions, later turns and tool results. */
function openingText(body: JsonObject): string | undefined {
	if (typeof body.input === 'string') return userText(body.input);
	const messages = body.messages ?? body.input ?? body.contents;
	if (!Array.isArray(messages)) return;
	for (const message of messages) {
		if (!isObject(message)) continue;
		const role = message.role || (messages === body.contents ? 'user' : undefined);
		if (role !== 'user') continue;
		const parts = message.content ?? message.parts;
		const text = Array.isArray(parts) ? parts.map(userText).filter(Boolean).join('\n') : userText(parts);
		if (text) return text;
	}
}

// A scoped, stateless UUIDv8. Identical openings are indistinguishable without a client ID.
async function openingId(scope: string, text: string): Promise<string> {
	const bytes = new TextEncoder().encode(JSON.stringify(['octafuse.session.v1', scope]) + text);
	const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes), 0, 16);
	digest[6] = (digest[6]! & 0x0f) | 0x80;
	digest[8] = (digest[8]! & 0x3f) | 0x80;
	const hex = [...digest].map((byte) => byte.toString(16).padStart(2, '0')).join('');
	return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

export async function resolveSessionId(input: {
	headers?: Headers;
	body?: JsonObject;
	scope?: string;
}): Promise<{ id: string; generated: boolean }> {
	const supplied = suppliedSessionId(input.headers, input.body);
	if (supplied) return { id: supplied, generated: false };
	const text = input.body && openingText(input.body);
	const id = text && input.scope ? await openingId(input.scope, text) : crypto.randomUUID();
	return { id, generated: true };
}
