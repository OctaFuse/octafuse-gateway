export type JsonExpectation = 'object' | 'any';

export type JsonInspection =
	| { status: 'empty' }
	| { status: 'valid'; formatted: string; alreadyFormatted: boolean }
	| { status: 'not_object' }
	| { status: 'invalid'; detail: string };

export const JSON_HIGHLIGHT_MAX_CHARS = 64 * 1024;
export const JSON_HIGHLIGHT_MAX_LINES = 1500;

/** Inspect editable JSON text for live syntax/shape feedback and one-click formatting. */
export function inspectJsonText(raw: string, expect: JsonExpectation = 'object'): JsonInspection {
	const trimmed = raw.trim();
	if (!trimmed) return { status: 'empty' };
	try {
		const parsed = JSON.parse(trimmed) as unknown;
		if (expect === 'object' && (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))) {
			return { status: 'not_object' };
		}
		const formatted = JSON.stringify(parsed, null, 2);
		return { status: 'valid', formatted, alreadyFormatted: raw === formatted };
	} catch (error) {
		return {
			status: 'invalid',
			detail: error instanceof Error ? error.message : '',
		};
	}
}

/** Normalize a JSON value or string for read-only display, falling back safely to raw text. */
export function formatJsonForDisplay(
	value: unknown,
	options?: { emptyText?: string; pretty?: boolean },
): { text: string; isJson: boolean } {
	const emptyText = options?.emptyText ?? '';
	const pretty = options?.pretty ?? true;

	if (value == null) return { text: emptyText, isJson: false };
	if (typeof value === 'string') {
		const trimmed = value.trim();
		if (!trimmed) return { text: emptyText, isJson: false };
		try {
			const parsed = JSON.parse(trimmed) as unknown;
			return {
				text: pretty ? JSON.stringify(parsed, null, 2) : value,
				isJson: true,
			};
		} catch {
			return { text: value, isJson: false };
		}
	}
	try {
		const formatted = JSON.stringify(value, null, 2);
		if (formatted === undefined) return { text: emptyText, isJson: false };
		return { text: formatted, isJson: true };
	} catch {
		return { text: String(value), isJson: false };
	}
}

/** Skip async syntax tokenization on very large payloads to keep UI interactions responsive. */
export function shouldHighlightJson(text: string): boolean {
	if (!text || text.length > JSON_HIGHLIGHT_MAX_CHARS) return false;
	let lines = 1;
	for (let i = 0; i < text.length; i++) {
		if (text.charCodeAt(i) === 10) {
			lines += 1;
			if (lines > JSON_HIGHLIGHT_MAX_LINES) return false;
		}
	}
	return true;
}
