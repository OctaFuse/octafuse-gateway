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
	// OpenAI Responses：input 是 item 数组，兼容两种形态：
	//  1) message item：图片块位于 item.content —— {role:'user', content:[{type:'input_image'}]}
	//  2) 平铺图片块：item 本身就是图片块 —— {type:'input_image', ...}
	// 判定口径必须与 extractImageBlocks 完全一致，否则会出现「此处判定有图、但
	// extractImageBlocks 提取不到块」导致 two_stage 抛 "No image blocks found in request body"。
	if (
		Array.isArray(root.input) &&
		root.input.some(
			(item) =>
				item != null &&
				typeof item === 'object' &&
				(blockHasImage(item) || contentHasImage((item as { content?: unknown }).content))
		)
	) {
		return true;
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

	// OpenAI Responses：兼容 message item（item.content 含图片块）与平铺图片块（item 本身即块）两种形态。
	if (Array.isArray(root.input)) {
		for (const item of root.input) {
			if (!item || typeof item !== 'object') continue;
			// 平铺形态：item 自身就是图片块。
			if (blockHasImage(item)) {
				blocks.push(item as ImageBlock);
				continue;
			}
			// message item 形态：图片块位于 item.content。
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

/** 视觉阶段输出描述所需的安全上限：足够描述图片，又不会触发小窗口模型 max_new_tokens 超限。 */
const VISION_STAGE_MAX_TOKENS = 1024;

/**
 * 从一条消息的内容里抽出纯文本（兼容 string 与块数组中的 text 块），用于保留用户"问图片什么"的意图。
 */
function extractTextFromContent(content: unknown): string {
	if (typeof content === 'string') return content;
	if (Array.isArray(content)) {
		return content
			.filter((b): b is { type?: string; text?: string } => !!b && typeof b === 'object' && (b as { type?: string }).type === 'text')
			.map((b) => (b as { text?: string }).text ?? '')
			.filter(Boolean)
			.join('\n');
	}
	return '';
}

/**
 * 构造两段式"视觉阶段"专用的精简请求体。
 *
 * 背景：客户端（Claude Code / Codex 等 agent）的带图请求往往携带上百个工具定义、
 * 长对话历史和超大 max_completion_tokens。视觉阶段只需要"看图并描述"，把这些重字段
 * 原样透传给小上下文窗口的视觉模型（如 glm-4v-flash 16384）会导致
 * `inputs tokens + max_new_tokens must be <= 16384` 这类 400。
 *
 * 策略：只保留模型名、图片块、最后一条用户意图、分析指令与一个安全的小 max_tokens；
 * 剥离 tools/tool_choice、下划线元数据（_tool_names 等）、所有历史消息、store/stream_options、
 * 以及客户端带进来的超大 max_tokens/max_completion_tokens。文本阶段仍用完整原 body，
 * 因此工具调用与多轮上下文不受影响。
 */
export function buildVisionStageBody(
	body: Record<string, unknown>,
	imageBlocks: ImageBlock[],
	analysisPrompt: string
): Record<string, unknown> {
	const systemContent =
		'You are an image analysis assistant. Describe the given image(s) faithfully and concisely ' +
		'according to the instructions. Output only the description, do not answer other questions.';

	// 取最后一条用户消息的文本意图（不含图片块）
	let userIntent = '';
	const messages = Array.isArray(body.messages) ? (body.messages as Array<Record<string, unknown>>) : [];
	for (let i = messages.length - 1; i >= 0; i--) {
		const m = messages[i];
		if (m?.role !== 'user') continue;
		const text = extractTextFromContent(m.content);
		if (text) {
			userIntent = text;
			break;
		}
	}
	// Responses API 形态：从 input 里取最后一条 user 的文本
	if (!userIntent && Array.isArray(body.input)) {
		const items = body.input as Array<Record<string, unknown>>;
		for (let i = items.length - 1; i >= 0; i--) {
			const it = items[i];
			if (it?.role !== 'user') continue;
			const text = extractTextFromContent(it.content);
			if (text) {
				userIntent = text;
				break;
			}
		}
	}

	const instruction = [analysisPrompt, userIntent ? `User intent: ${userIntent}` : '']
		.filter(Boolean)
		.join('\n');

	const userContent: Array<Record<string, unknown>> = [
		...imageBlocks.map((block) => ({ ...block })),
		{ type: 'text', text: instruction },
	];

	// 基础骨架：只留协议必需的最小字段，强制非流式 + 小输出上限。
	const result: Record<string, unknown> = {
		stream: false,
		max_tokens: VISION_STAGE_MAX_TOKENS,
	};
	if (body.model !== undefined) result.model = body.model;

	// 按入站形态选择 messages / input，避免破坏所选上游协议的解析器。
	if (Array.isArray(body.input) && !Array.isArray(body.messages)) {
		result.input = [
			{ role: 'system', content: [{ type: 'input_text', text: systemContent }] },
			{ role: 'user', content: userContent.map((b) => (b.type === 'text' ? { type: 'input_text', text: (b as { text: string }).text } : b)) },
		];
	} else {
		result.messages = [
			{ role: 'system', content: systemContent },
			{ role: 'user', content: userContent },
		];
	}

	return result;
}

/**
 * 构造 route_filter（单段视觉路由）模式发给视觉模型的精简请求体。
 *
 * 背景：route_filter 把带图请求原样转发给视觉路由（如 glm-4v-flash，16384 窗口）。
 * Claude Code 类 agent 请求常携带上百个工具定义、长历史和超大 max_completion_tokens，
 * 原样转发会触发 `inputs + max_new_tokens <= 16384` 的 400（code 1210）。
 *
 * 与 buildVisionStageBody（两段式，只发图片+指令）不同：单段模式视觉模型要**完整回答**
 * 用户问题，所以保留全部 messages（图片 + 多轮历史）与采样参数，只剥离超长主因：
 * - tools / tool_choice：182 个工具定义约 8k-12k tokens，是超长的绝对主因；
 * - 下划线私有元数据（_tool_names / _tools_count / _messages_shape 等）：agent 注入，非协议字段；
 * - store / 超大 max_tokens / max_completion_tokens：收敛到一个安全小值。
 *
 * 取舍：剥离 tools 后该请求不再具备工具调用能力——但能被 route_filter 选中的是
 * 视觉模型（glm-4v-flash / 多模态 gemma），本就不是 agent 工具调用的目标，且这是让
 * 带图请求在小窗口视觉模型上跑通的必要代价。多轮对话文本与图片均完整保留。
 */
export function buildRouteFilterVisionBody(
	body: Record<string, unknown>
): Record<string, unknown> {
	const result: Record<string, unknown> = { ...body };

	// 1. 剥离工具定义与其选择策略（超长主因）
	delete result.tools;
	delete result.tool_choice;
	delete result.functions; // 旧式 function calling
	delete result.function_call;

	// 2. 剥离下划线私有元数据（agent 注入，非 OpenAI/Responses 协议字段）
	for (const key of Object.keys(result)) {
		if (key.startsWith('_')) delete result[key];
	}

	// 3. 剥离非必要存储控制字段
	delete result.store;
	delete result.metadata;

	// 4. 收敛输出上限：视觉小窗口模型用安全值，移除超大 max_completion_tokens
	delete result.max_completion_tokens;
	result.max_tokens = VISION_STAGE_MAX_TOKENS;

	return result;
}

/** 单个图片块估算的视觉 token（保守值，覆盖小图到中等分辨率图）。 */
const IMAGE_BLOCK_TOKEN_ESTIMATE = 1500;

/**
 * 估算一次请求的实际输入 token 数，用于按上下文长度对视觉路由加权。
 *
 * 只做粗略估算（4 字符 ≈ 1 token，中英混合保守取值），目的是把请求分成
 * "短上下文" / "长上下文" 两档，而不是精确计数：
 * - 短上下文可安全落在小窗口快模型（如 glm-4v-flash，16384）；
 * - 长上下文必须切到大窗口 VLM，否则触发 inputs + max_new_tokens > 16384 的 400。
 *
 * 应在精简请求体（buildRouteFilterVisionBody，已剥离 tools 等超长字段）之后
 * 调用，这样估算的就是真正会发给上游的内容。
 */
export function estimateVisionInputTokens(body: Record<string, unknown>): number {
	let chars = 0;
	let cjkChars = 0;
	let imageCount = 0;

	// CJK 字符约 1 token/字，其余约 4 字符/token；混合文本按两者加权更贴近真实计数。
	const countText = (text: string): void => {
		const cjk = (text.match(/[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/g) ?? []).length;
		cjkChars += cjk;
		chars += text.length - cjk;
	};

	const walkContent = (content: unknown): void => {
		if (typeof content === 'string') {
			countText(content);
			return;
		}
		if (!Array.isArray(content)) return;
		for (const raw of content) {
			if (!raw || typeof raw !== 'object') continue;
			const block = raw as Record<string, unknown>;
			const t = typeof block.type === 'string' ? block.type.toLowerCase() : '';
			if (t === 'text' || t === 'input_text' || t === 'output_text') {
				if (typeof block.text === 'string') countText(block.text);
			} else if (blockHasImage(block)) {
				imageCount += 1;
			} else if (block.content !== undefined) {
				walkContent(block.content);
			}
		}
	};

	const messages = Array.isArray(body.messages) ? body.messages : [];
	for (const raw of messages) {
		if (!raw || typeof raw !== 'object') continue;
		walkContent((raw as Record<string, unknown>).content);
	}

	const input = Array.isArray(body.input) ? body.input : [];
	for (const raw of input) {
		if (!raw || typeof raw !== 'object') continue;
		const item = raw as Record<string, unknown>;
		if (blockHasImage(item)) {
			imageCount += 1;
			continue;
		}
		walkContent(item.content);
	}

	if (typeof body.system === 'string') countText(body.system);
	else if (Array.isArray(body.system)) walkContent(body.system);

	return cjkChars + Math.ceil(chars / 4) + imageCount * IMAGE_BLOCK_TOKEN_ESTIMATE;
}
