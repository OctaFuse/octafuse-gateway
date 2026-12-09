/**
 * 请求体图片检测：判断一次 LLM 请求是否携带图片内容块。
 *
 * 覆盖三种上游协议的消息形态：
 * - OpenAI Chat Completions：`messages[].content[]` 中 `type === 'image_url'`
 * - Anthropic Messages：`messages[].content[]` 中 `type === 'image'`
 * - OpenAI Responses：`input[]` 中 `type === 'input_image'` 或 `image_url`
 *
 * 纯函数，不触碰网络与存储；供路由过滤（带图请求只走视觉路由）使用。
 */

/** 内容块是否携带图片（兼容 OpenAI / Anthropic / Responses 三种 type）。 */
function blockHasImage(block: unknown): boolean {
	if (!block || typeof block !== 'object') return false;
	const type = (block as { type?: unknown }).type;
	if (typeof type !== 'string') return false;
	const t = type.toLowerCase();
	return t === 'image_url' || t === 'input_image' || t === 'image';
}

/** content 字段（string | 块数组）是否含图片。字符串内容不含图片。 */
function contentHasImage(content: unknown): boolean {
	if (!Array.isArray(content)) return false;
	return content.some(blockHasImage);
}

/** OpenAI Chat / Anthropic：messages 数组里任一条 content 含图片块。 */
function messagesHaveImage(messages: unknown): boolean {
	if (!Array.isArray(messages)) return false;
	return messages.some((message) => {
		if (!message || typeof message !== 'object') return false;
		return contentHasImage((message as { content?: unknown }).content);
	});
}

/**
 * 检测请求体是否携带图片。
 *
 * @param body 上游请求体（已解析的 JSON 对象）
 * @returns 含图片返回 true；纯文本 / 无法解析返回 false
 */
export function requestHasImage(body: unknown): boolean {
	if (!body || typeof body !== 'object') return false;
	const root = body as Record<string, unknown>;
	// OpenAI Chat Completions / Anthropic Messages：messages
	if (messagesHaveImage(root.messages)) return true;
	// OpenAI Responses：input（数组形态；字符串形态不含图片块）
	if (Array.isArray(root.input) && root.input.some((item) => contentHasImage(item))) return true;
	// Responses 单条 item 直接是消息块的情形（input 为对象数组时上面已覆盖；此处兜底 input 本身含 content）
	if (root.input && typeof root.input === 'object' && !Array.isArray(root.input)) {
		const input = root.input as Record<string, unknown>;
		if (contentHasImage(input.content)) return true;
	}
	return false;
}
