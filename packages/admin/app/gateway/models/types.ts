import { MODEL_KINDS, type ModelKind } from '@octafuse/core/db/model-kind';
import { parseModelLifecycleFilter, type ModelLifecycleFilter } from '@/lib/model-lifecycle';
import type { GatewayModel } from '@/lib/types';
import { normalizeLegacyKindParam } from '@/lib/invoke-kind';

/** API returns models with tags parsed as string[] */
export type ModelListItem = Omit<GatewayModel, 'tags'> & {
	tags: string[];
	routes_count: number;
	active_routes_count: number;
	/** 与官方目录存在差异的字段数；仅在管理员手动「检查官方更新」后由前端合并，不来自列表接口。 */
	official_update_count?: number;
};

/** `GET /admin/models/import/catalog` */
export type PresetCatalogRow = {
	id: string;
	display_name: string | null;
	vendor: string;
	/** `llm` | `image` | `asr` | `tts` | `embedding` — same Kind as Models list filter */
	kind: ModelKind;
	context_window: number | null;
	max_tokens: number | null;
	description: string | null;
	i18n: {
		en: string;
		zh: string;
		ja: string;
		ko: string;
	} | null;
	/** Tier count for the billing-currency catalog branch. */
	tier_count: number;
	/** Short cell label (USD/CNY branch per `BILLING_CURRENCY`). */
	pricing_label: string | null;
	/** False when neither the target currency branch nor a valid converted branch is available. */
	pricing_available: boolean;
	/** True when converted from the other currency via `USD_TO_CNY_RATE`. */
	pricing_converted?: boolean;
	pricing_preview: string | null;
	/** Model release date `YYYY-MM-DD`. */
	released: string | null;
	/** Vendor retirement date `YYYY-MM-DD`; null = still offered. */
	retired: string | null;
};

export type ModelFormData = {
	id: string;
	display_name: string;
	vendor: string;
	context_window: string;
	max_tokens: string;
	input_modalities: string[];
	output_modalities: string[];
	released_at: string;
	tags: string[];
	note: string;
	metadata: string;
};

export type MetadataSummary =
	| { kind: 'empty' }
	| { kind: 'object'; keyCount: number; keyPreview: string[]; formatted: string }
	| { kind: 'raw'; formatted: string; label: string };

export type MetadataPreviewState = {
	model: ModelListItem;
	summary: Exclude<MetadataSummary, { kind: 'empty' }>;
};

export type ModelImportResult = {
	billing_currency_used: string;
	created: number;
	skipped_existing: string[];
	failed: Array<{ id: string; message: string }>;
};

/** Sidebar filter: show models from every vendor (`?vendor=all`). */
export const ALL_VENDORS_KEY = 'all';

/**
 * 模型目录 Kind 视图（`?kind=all|llm|image|asr|tts|embedding`，旧的 `audio` 落到 asr）。
 * 模型目录允许跨类型浏览；调试台继续使用 `@/lib/invoke-kind` 中不含 All 的模型类型。
 */
export const MODEL_LIST_KIND_FILTERS = ['all', ...MODEL_KINDS] as const;
export type ModelListKindFilter = (typeof MODEL_LIST_KIND_FILTERS)[number];
export const DEFAULT_MODEL_LIST_KIND_FILTER: ModelListKindFilter = 'all';

export function parseModelListKindFilterParam(value: string | null): ModelListKindFilter {
	if (value == null || value.trim() === '') return DEFAULT_MODEL_LIST_KIND_FILTER;
	const normalized = normalizeLegacyKindParam(value.trim().toLowerCase());
	return (MODEL_LIST_KIND_FILTERS as readonly string[]).includes(normalized)
		? (normalized as ModelListKindFilter)
		: DEFAULT_MODEL_LIST_KIND_FILTER;
}

/**
 * 多模态筛选（`?modality=all|multimodal|text`）：
 * - `multimodal`：LLM 且输入含 image/audio/video/file 等非文本模态
 * - `text`：LLM 且仅文本输入
 * 仅对 LLM Kind 有意义；其他 Kind 在两种筛选下都不显示。
 */
export const MODEL_MODALITY_FILTERS = ['all', 'multimodal', 'text'] as const;
export type ModelModalityFilter = (typeof MODEL_MODALITY_FILTERS)[number];
export const DEFAULT_MODEL_MODALITY_FILTER: ModelModalityFilter = 'all';

export function parseModelModalityFilterParam(value: string | null): ModelModalityFilter {
	if (value == null || value.trim() === '') return DEFAULT_MODEL_MODALITY_FILTER;
	const normalized = value.trim().toLowerCase();
	return (MODEL_MODALITY_FILTERS as readonly string[]).includes(normalized)
		? (normalized as ModelModalityFilter)
		: DEFAULT_MODEL_MODALITY_FILTER;
}

/** 模型目录现役/退役视图（`?lifecycle=all|active|retired`）。 */
export type { ModelLifecycleFilter };
export const DEFAULT_MODEL_LIFECYCLE_FILTER: ModelLifecycleFilter = 'all';
/** 导入弹窗默认只看现役，避免误导入厂商已下线的模型。 */
export const DEFAULT_IMPORT_LIFECYCLE_FILTER: ModelLifecycleFilter = 'active';

export function parseModelLifecycleFilterParam(value: string | null): ModelLifecycleFilter {
	return parseModelLifecycleFilter(value?.trim().toLowerCase());
}

/** 调试台 / 旧模型类型联合，保持不含 All 的既有语义。 */
export {
	DEFAULT_KIND_FILTER,
	type ModelKindFilter,
	parseKindFilterParam,
} from '@/lib/invoke-kind';

export const EMPTY_MODEL_FORM: ModelFormData = {
	id: '',
	display_name: '',
	vendor: 'other',
	context_window: '',
	max_tokens: '8192',
	input_modalities: ['text'],
	output_modalities: ['text'],
	released_at: '',
	tags: [],
	note: '',
	metadata: '',
};

/** 手工新建 Image 模型时的模态默认值（对齐 gpt-image-2：text+image → image）。 */
export const EMPTY_IMAGE_MODEL_FORM: ModelFormData = {
	...EMPTY_MODEL_FORM,
	max_tokens: '',
	input_modalities: ['text', 'image'],
	output_modalities: ['image'],
};

/** 手工新建 ASR（语音识别）模型时的模态默认值（对齐 whisper-1：audio → text）。 */
export const EMPTY_ASR_MODEL_FORM: ModelFormData = {
	...EMPTY_MODEL_FORM,
	max_tokens: '',
	context_window: '',
	input_modalities: ['audio'],
	output_modalities: ['text'],
};

/** 手工新建 TTS（语音合成）模型时的模态默认值（对齐 tts-1：text → audio）。 */
export const EMPTY_TTS_MODEL_FORM: ModelFormData = {
	...EMPTY_MODEL_FORM,
	max_tokens: '',
	context_window: '',
	input_modalities: ['text'],
	output_modalities: ['audio'],
};

/** 手工新建 Embedding 模型：text → embedding；无 max output tokens。 */
export const EMPTY_EMBEDDING_MODEL_FORM: ModelFormData = {
	...EMPTY_MODEL_FORM,
	max_tokens: '',
	input_modalities: ['text'],
	output_modalities: ['embedding'],
};

export type ModelFormKind = ModelKind;
