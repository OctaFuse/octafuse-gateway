/**
 * 上游错误特征识别：内容风控、上下文超限、供应商额度耗尽、上游过载。
 * 采用「结构化错误码优先 + 精准文案兜底」，避免参数校验等常规报错误杀。
 */

function asObject(value: unknown): Record<string, unknown> | null {
	return value != null && typeof value === 'object' && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

export type ExtractedUpstreamErrorFields = {
	codes: string[];
	types: string[];
	statuses: string[];
	messageText: string;
};

function pushLower(out: string[], val: unknown): void {
	if (typeof val === 'string' && val.trim()) {
		out.push(val.trim().toLowerCase());
	} else if (typeof val === 'number' && Number.isFinite(val)) {
		out.push(String(val));
	}
}

/** 从原始错误文本（JSON 或纯文本）中提取结构化错误字段与合并文本。 */
export function extractUpstreamErrorFields(rawBody: string | null | undefined): ExtractedUpstreamErrorFields {
	const raw = (rawBody ?? '').trim();
	const codes: string[] = [];
	const types: string[] = [];
	const statuses: string[] = [];
	const messageParts: string[] = [];

	if (!raw) {
		return { codes, types, statuses, messageText: '' };
	}

	try {
		const parsed = JSON.parse(raw) as unknown;
		const root = asObject(parsed);
		if (root) {
			pushLower(codes, root.code);
			pushLower(types, root.type);
			pushLower(statuses, root.status);
			if (typeof root.message === 'string') messageParts.push(root.message);
			if (typeof root.detail === 'string') messageParts.push(root.detail);

			const errObj = asObject(root.error);
			if (errObj) {
				pushLower(codes, errObj.code);
				pushLower(types, errObj.type);
				pushLower(statuses, errObj.status);
				if (typeof errObj.message === 'string') messageParts.push(errObj.message);

				const inner = asObject(errObj.innererror);
				if (inner) {
					pushLower(codes, inner.code);
					const filterResult = asObject(inner.content_filter_result);
					if (filterResult) {
						codes.push('content_filter');
					}
				}
				const details = Array.isArray(errObj.details) ? errObj.details : [];
				for (const item of details) {
					const d = asObject(item);
					if (!d) continue;
					pushLower(codes, d.reason);
					pushLower(codes, d.code);
					if (typeof d.message === 'string') messageParts.push(d.message);
				}
			}

			const baseResp = asObject(root.base_resp);
			if (baseResp) {
				pushLower(codes, baseResp.status_code);
				if (typeof baseResp.status_msg === 'string') messageParts.push(baseResp.status_msg);
			}

			const detailObj = asObject(root.detail);
			if (detailObj) {
				pushLower(statuses, detailObj.status);
				pushLower(codes, detailObj.code);
				if (typeof detailObj.message === 'string') messageParts.push(detailObj.message);
			}
		}
	} catch {
		// 非 JSON 文本直接使用 raw 匹配
	}

	const messageText = (messageParts.length > 0 ? `${messageParts.join(' ')} ${raw}` : raw)
		.replace(/\s+/g, ' ')
		.trim()
		.toLowerCase();
	return { codes, types, statuses, messageText };
}

const SENSITIVE_STRUCTURED_CODES = new Set([
	'content_policy_violation',
	'content_filter',
	'moderation_blocked',
	'responsibleaipolicyviolation',
	'datainspectionfailed',
	'internalerror.algo.datainspectionfailed',
	'sensitivecontentdetected',
	'inputtextsensitivecontentdetected',
	'outputtextsensitivecontentdetected',
	'inputimagesensitivecontentdetected',
	'outputimagesensitivecontentdetected',
	'prohibited_content',
	'image_safety',
	'blocklist',
	'spii',
	'safety_violation',
	'1301',
	'1026',
	'1027',
]);

const SENSITIVE_TEXT_SUBSTRINGS = [
	'sensitive content',
	'unsafe or sensitive',
	'inappropriate content',
	'datainspectionfailed',
	'data inspection failed',
	'content policy',
	'content_policy_violation',
	'content filtering',
	'content_filter',
	'policy violation',
	'safety filter',
	'blocked by safety',
	'flagged by moderation',
	'moderation policy',
	'moderation_blocked',
	'responsibleaipolicyviolation',
	'prohibited_content',
	'harm_category_',
	'image_safety',
	'sensitivecontentdetected',
	'usage policy',
	'usage policies',
	'敏感内容',
	'不安全或敏感',
	'内容安全',
	'内容审核',
	'违规内容',
	'不适宜内容',
] as const;

/**
 * 基于错误摘要或原始 JSON 判断是否为上游敏感内容风控拦截。
 */
export function isSensitiveContentErrorMessage(errorMessage: string | null | undefined): boolean {
	const raw = (errorMessage ?? '').trim();
	if (!raw) return false;
	const { codes, types, statuses, messageText } = extractUpstreamErrorFields(raw);
	for (const token of [...codes, ...types, ...statuses]) {
		if (SENSITIVE_STRUCTURED_CODES.has(token)) {
			return true;
		}
	}
	return SENSITIVE_TEXT_SUBSTRINGS.some((needle) => messageText.includes(needle));
}

const CONTEXT_LENGTH_CODES = new Set([
	'context_length_exceeded',
	'string_above_max_length',
	'max_tokens_exceeded',
	'1261',
]);

const CONTEXT_LENGTH_SUBSTRINGS = [
	'context_length_exceeded',
	'maximum context length',
	'context window',
	'prompt is too long',
	'input is too long',
	'exceeds the maximum number of tokens',
	'exceed context limit',
	'range of input length',
	'string_above_max_length',
	'token limit exceeded',
	'tokens exceeds the limit',
] as const;

const CONTEXT_LENGTH_PATTERNS = [
	/\btoo\s+many\s+tokens?\b/i,
	/\bmax(?:imum)?\s+message\s+tokens\b/i,
	/\btokens?\s+of\s+.*\bexceed/i,
	/input\s+length\s+should\s+be\s*\[/i,
	/\btoo\s+long\s+for\s+requested\s+model\b/i,
	/\btokens?\s*>\s*\d+\s*(?:maximum|max)\b/i,
	/reduce\s+the\s+length\s+of\s+the\s+messages\s+or\s+completion/i,
	/requested\s+input\s+length\s+.*exceeds\s+.*maximum/i,
] as const;

const CONTEXT_LENGTH_RATE_LIMIT_VETO_PATTERNS = [
	/\brate[\s_-]?limit\b/i,
	/\bper[\s_-]?minute\b/i,
] as const;

export function isContextLengthExceededError(errorMessage: string | null | undefined): boolean {
	const raw = (errorMessage ?? '').trim();
	if (!raw) return false;
	const { codes, messageText } = extractUpstreamErrorFields(raw);
	for (const code of codes) {
		if (CONTEXT_LENGTH_CODES.has(code)) return true;
	}
	if (CONTEXT_LENGTH_RATE_LIMIT_VETO_PATTERNS.some((pattern) => pattern.test(messageText))) {
		return false;
	}
	if (CONTEXT_LENGTH_SUBSTRINGS.some((needle) => messageText.includes(needle))) {
		return true;
	}
	return CONTEXT_LENGTH_PATTERNS.some((pattern) => pattern.test(messageText));
}

const EXPLICIT_BILLING_EXHAUSTED_CODES = new Set([
	'insufficient_quota',
	'credit_balance_exhausted',
	'enforced_spend_limit_reached',
	'billing_hard_limit_reached',
	'insufficient_balance',
	'arrearage',
	'accountoverdueerror',
	'1008',
	'1113',
]);

const QUOTA_EXHAUSTED_CODES = new Set([
	...EXPLICIT_BILLING_EXHAUSTED_CODES,
	'quota_exceeded',
]);

/** 即使 HTTP 429 也明确属于账户余额/账单枯竭的特征（排除 Gemini RPM/TPM 限流文案）。 */
const STRICT_BILLING_EXHAUSTED_SUBSTRINGS = [
	'insufficient_quota',
	'credit_balance_exhausted',
	'enforced_spend_limit_reached',
	'billing_hard_limit_reached',
	'insufficient balance',
	'arrearage',
	'accountoverdueerror',
	'credit balance is too low',
	'余额不足',
	'欠费',
] as const;

/** 非 429 场景（如 400/403）才作为配额枯竭文本兜底，避免误伤 Gemini 429 RESOURCE_EXHAUSTED 限流。 */
const NON_429_QUOTA_SUBSTRINGS = [
	'insufficient quota',
	'exceeded your current quota',
	'quota_exceeded',
] as const;

export function isUpstreamQuotaExhaustedError(status: number, errorMessage: string | null | undefined): boolean {
	if (status === 402) return true;
	const raw = (errorMessage ?? '').trim();
	if (!raw) return false;
	const { codes, types, statuses, messageText } = extractUpstreamErrorFields(raw);
	const codeSet = status === 429 ? EXPLICIT_BILLING_EXHAUSTED_CODES : QUOTA_EXHAUSTED_CODES;
	for (const token of [...codes, ...types, ...statuses]) {
		if (codeSet.has(token)) return true;
	}
	if (STRICT_BILLING_EXHAUSTED_SUBSTRINGS.some((needle) => messageText.includes(needle))) {
		return true;
	}
	if (status !== 429 && NON_429_QUOTA_SUBSTRINGS.some((needle) => messageText.includes(needle))) {
		return true;
	}
	return false;
}

export function isUpstreamOverloadedError(status: number, errorMessage: string | null | undefined): boolean {
	if (status === 529) return true;
	const raw = (errorMessage ?? '').trim();
	if (!raw) return false;
	const { codes, types, statuses, messageText } = extractUpstreamErrorFields(raw);
	if (types.includes('overloaded_error') || codes.includes('overloaded_error') || statuses.includes('overloaded')) {
		return true;
	}
	if (status === 503 || status === 500) {
		return (
			messageText.includes('overloaded') ||
			messageText.includes('server is busy') ||
			messageText.includes('high demand') ||
			messageText.includes('capacity')
		);
	}
	return false;
}
