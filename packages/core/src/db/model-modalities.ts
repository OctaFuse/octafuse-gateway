/**
 * Model input/output modalities — aligned with OpenRouter-style capability labels.
 * Stored in `models.input_modalities` / `models.output_modalities` as JSON string arrays.
 *
 * Kind（LLM / image / ASR / TTS / embedding）由字段派生、不单独落库，判定规则见 `model-kind.ts` 与
 * `docs/developers/reference/model-kinds.md`。
 */

export const MODEL_INPUT_MODALITIES = ['text', 'image', 'audio', 'video', 'file'] as const;
export const MODEL_OUTPUT_MODALITIES = ['text', 'image', 'audio', 'embedding'] as const;

export type ModelInputModality = (typeof MODEL_INPUT_MODALITIES)[number];
export type ModelOutputModality = (typeof MODEL_OUTPUT_MODALITIES)[number];

export type ModelModalityFields = {
	/** Stored JSON text, or already-parsed modality list. */
	input_modalities?: string | readonly string[] | null;
	output_modalities?: string | readonly string[] | null;
};

export type ModelModalityFilter = {
	input?: readonly string[];
	output?: readonly string[];
};

const INPUT_SET = new Set<string>(MODEL_INPUT_MODALITIES);
const OUTPUT_SET = new Set<string>(MODEL_OUTPUT_MODALITIES);

const RELEASED_AT_RE = /^\d{4}-\d{2}-\d{2}$/;

function normalizeModalityList(
	raw: unknown,
	allowed: Set<string>,
	label: string
): string[] | null {
	if (raw == null) return null;
	if (!Array.isArray(raw)) {
		throw new Error(`${label} must be an array`);
	}
	const out: string[] = [];
	const seen = new Set<string>();
	for (const item of raw) {
		const v = String(item).trim().toLowerCase();
		if (!v) continue;
		if (!allowed.has(v)) {
			throw new Error(`${label}: invalid modality "${item}"`);
		}
		if (!seen.has(v)) {
			seen.add(v);
			out.push(v);
		}
	}
	return out.length > 0 ? out : null;
}

/** Parse stored JSON text to sorted modality array; invalid JSON returns null. */
export function parseModelModalitiesJson(raw: string | null | undefined): string[] | null {
	if (raw == null || raw.trim() === '') return null;
	try {
		const parsed = JSON.parse(raw) as unknown;
		if (!Array.isArray(parsed)) return null;
		const out: string[] = [];
		for (const item of parsed) {
			const v = String(item).trim().toLowerCase();
			if (v) out.push(v);
		}
		return out.length > 0 ? out.sort() : null;
	} catch {
		return null;
	}
}

/** Parse either stored JSON text or an already-parsed modality list to deduplicated lowercase values. */
export function parseModelModalitiesValue(raw: string | readonly string[] | null | undefined): string[] | null {
	if (raw == null) return null;
	const items = Array.isArray(raw) ? raw : parseModelModalitiesJson(raw as string);
	if (!items) return null;
	const seen = new Set<string>();
	const out: string[] = [];
	for (const item of items) {
		const v = String(item).trim().toLowerCase();
		if (v && !seen.has(v)) {
			seen.add(v);
			out.push(v);
		}
	}
	return out.length > 0 ? out.sort() : null;
}

/**
 * Parse `input_modality` / `output_modality` query parameter values.
 * Supports both comma-separated values (`text,image`) and repeated params (`['text', 'image']`).
 * Trims, lowercases, drops empty entries, and deduplicates while preserving non-empty tokens
 * so unknown API query values do not silently fall back to "unfiltered".
 */
export function parseModelModalityQuery(raw: string | readonly string[] | null | undefined): string[] {
	if (raw == null) return [];
	const inputs = Array.isArray(raw) ? raw : [raw];
	const seen = new Set<string>();
	const out: string[] = [];
	for (const entry of inputs) {
		if (typeof entry !== 'string') continue;
		for (const part of entry.split(',')) {
			const value = part.trim().toLowerCase();
			if (!value || seen.has(value)) continue;
			seen.add(value);
			out.push(value);
		}
	}
	return out;
}

/** Parse input modality filter values for UI / URL state, keeping only known input modalities in canonical order. */
export function parseModelInputModalitiesFilter(
	raw: string | readonly string[] | null | undefined
): ModelInputModality[] {
	const selected = new Set(parseModelModalityQuery(raw));
	return MODEL_INPUT_MODALITIES.filter((modality) => selected.has(modality));
}

/** Parse output modality filter values for UI / URL state, keeping only known output modalities in canonical order. */
export function parseModelOutputModalitiesFilter(
	raw: string | readonly string[] | null | undefined
): ModelOutputModality[] {
	const selected = new Set(parseModelModalityQuery(raw));
	return MODEL_OUTPUT_MODALITIES.filter((modality) => selected.has(modality));
}

/**
 * Check whether a model satisfies the requested input/output modality filters.
 * - Unselected dimensions do not restrict the result (even when modality metadata is missing).
 * - Selected dimensions match by containment: every requested modality must be present
 *   (e.g. output `['text', 'audio']` matches `output: ['text']`; `input: ['text', 'image']`
 *   requires both `text` and `image`).
 * - Models with missing / empty / invalid modality metadata do not match a non-empty filter for that dimension.
 */
export function modelMatchesModalityFilter(
	model: ModelModalityFields | null | undefined,
	filter: ModelModalityFilter
): boolean {
	const requiredInput = parseModelModalityQuery(filter.input);
	const requiredOutput = parseModelModalityQuery(filter.output);
	if (requiredInput.length === 0 && requiredOutput.length === 0) {
		return true;
	}
	if (requiredInput.length > 0) {
		const actualInput = parseModelModalitiesValue(model?.input_modalities);
		if (!actualInput || !requiredInput.every((modality) => actualInput.includes(modality))) {
			return false;
		}
	}
	if (requiredOutput.length > 0) {
		const actualOutput = parseModelModalitiesValue(model?.output_modalities);
		if (!actualOutput || !requiredOutput.every((modality) => actualOutput.includes(modality))) {
			return false;
		}
	}
	return true;
}

export function coerceModelInputModalitiesInput(raw: unknown): string | null {
	if (raw == null || raw === '') return null;
	const list = normalizeModalityList(raw, INPUT_SET, 'input_modalities');
	return list ? JSON.stringify(list) : null;
}

export function coerceModelOutputModalitiesInput(raw: unknown): string | null {
	if (raw == null || raw === '') return null;
	const list = normalizeModalityList(raw, OUTPUT_SET, 'output_modalities');
	return list ? JSON.stringify(list) : null;
}

/** Validate `YYYY-MM-DD` release date; empty clears. */
export function coerceModelReleasedAtInput(raw: unknown): string | null {
	if (raw == null || raw === '') return null;
	const v = String(raw).trim();
	if (!RELEASED_AT_RE.test(v)) {
		throw new Error('released_at must be YYYY-MM-DD');
	}
	const [y, m, d] = v.split('-').map((x) => Number(x));
	const dt = new Date(Date.UTC(y, m - 1, d));
	if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
		throw new Error('released_at is not a valid calendar date');
	}
	return v;
}

/** Compare two modality JSON strings (order-insensitive). */
export function modelModalitiesJsonEqual(a: string | null | undefined, b: string | null | undefined): boolean {
	const pa = parseModelModalitiesJson(a ?? null);
	const pb = parseModelModalitiesJson(b ?? null);
	if (pa == null && pb == null) return true;
	if (pa == null || pb == null) return false;
	if (pa.length !== pb.length) return false;
	for (let i = 0; i < pa.length; i++) {
		if (pa[i] !== pb[i]) return false;
	}
	return true;
}

// Kind 判定（LLM / image / ASR / TTS / embedding）的唯一真源在 model-kind.ts；此处再导出以保持原导入路径可用。
export {
	isAudioModel,
	isAudioSpeechModel,
	isAudioTranscriptionModel,
	isEmbeddingModel,
	isImageGenerationModel,
	isTextLlmModel,
} from './model-kind';
export type { ModelKindFields } from './model-kind';
