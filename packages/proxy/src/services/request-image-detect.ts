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

/** 图片块（OpenAI image_url / Anthropic image / Responses input_image）。 */
export type ImageBlock = {
	type: string;
	image_url?: { url?: string };
	source?: { type?: string; media_type?: string; data?: string };
	url?: string;
	[id: string]: unknown;
};

/**
 * 提取请求体中的所有图片块。
 *
 * @param body 上游请求体
 * @returns 图片块数组；无图片返回空数组
 */
export function extractImageBlocks(body: unknown): ImageBlock[] {
	if (!body || typeof body !== 'object') return [];
	const root = body as Record<string, unknown>;
	const blocks: ImageBlock[] = [];

	// OpenAI Chat / Anthropic Messages
	if (Array.isArray(root.messages)) {
		for (const message of root.messages) {
			if (!message || typeof message !== 'object') continue;
			const content = (message as { content?: unknown }).content;
			if (Array.isArray(content)) {
				for (const block of content) {
					if (blockHasImage(block)) {
						blocks.push(block as ImageBlock);
					}
				}
			}
		}
	}

	// OpenAI Responses
	if (Array.isArray(root.input)) {
		for (const item of root.input) {
			if (!item || typeof item !== 'object') continue;
			const content = (item as { content?: unknown }).content;
			if (Array.isArray(content)) {
				for (const block of content) {
					if (blockHasImage(block)) {
						blocks.push(block as ImageBlock);
					}
				}
			}
		}
	}

	return blocks;
}

/**
 * 从请求体中移除所有图片块（保留文本内容）。
 *
 * @param body 上游请求体
 * @returns 移除图片块后的请求体（浅拷贝）
 */
export function removeImageBlocks(body: unknown): Record<string, unknown> {
	if (!body || typeof body !== 'object') return {};
	const root = body as Record<string, unknown>;
	const result = { ...root };

	// 处理 messages
	if (Array.isArray(root.messages)) {
		result.messages = root.messages.map((message) => {
			if (!message || typeof message !== 'object') return message;
			const msg = message as Record<string, unknown>;
			const content = msg.content;
			if (Array.isArray(content)) {
				// 过滤掉图片块，保留文本块
				const textBlocks = content.filter((block) => !blockHasImage(block));
				// 如果只剩一个文本块，简化为字符串
				if (textBlocks.length === 1 && typeof textBlocks[0] === 'object' && textBlocks[0]?.type === 'text') {
					return { ...msg, content: (textBlocks[0] as { text?: string }).text ?? '' };
				}
				return { ...msg, content: textBlocks };
			}
			return msg;
		});
	}

	// 处理 input（Responses API）
	if (Array.isArray(root.input)) {
		result.input = root.input.map((item) => {
			if (!item || typeof item !== 'object') return item;
			const it = item as Record<string, unknown>;
			const content = it.content;
			if (Array.isArray(content)) {
				const textBlocks = content.filter((block) => !blockHasImage(block));
				if (textBlocks.length === 1 && typeof textBlocks[0] === 'object' && textBlocks[0]?.type === 'text') {
					return { ...it, content: (textBlocks[0] as { text?: string }).text ?? '' };
				}
				return { ...it, content: textBlocks };
			}
			return it;
		});
	}

	return result;
}

/**
 * 构建视觉分析 prompt。
 *
 * @param imageBlocks 图片块数组
 * @param originalBody 原始请求体（用于提取上下文）
 * @returns 视觉分析 prompt 文本
 */
export function buildVisionAnalysisPrompt(imageBlocks: ImageBlock[], originalBody: unknown): string {
	const parts: string[] = [
		'Please analyze the following image(s) in detail. Describe:',
		'1. Main subjects and objects',
		'2. Actions or events depicted',
		'3. Text visible in the image (if any)',
		'4. Context or setting',
		'5. Any notable details relevant to the user\'s request',
		'',
	];

	// 提取原始请求中的文本上下文（帮助用户问题理解）
	if (originalBody && typeof originalBody === 'object') {
		const root = originalBody as Record<string, unknown>;
		if (Array.isArray(root.messages)) {
			const userMessages = root.messages.filter(
				(m: any) => m?.role === 'user' && typeof m.content === 'string'
			);
			if (userMessages.length > 0) {
				const lastUserMsg = userMessages[userMessages.length - 1];
				parts.push(`User's original request: "${(lastUserMsg as any).content}"`);
				parts.push('');
			}
		}
	}

	parts.push(`Number of images to analyze: ${imageBlocks.length}`);

	return parts.join('\n');
}
