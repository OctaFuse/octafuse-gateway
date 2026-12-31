/**
 * Adapter Registry：配置层稳定 ID + 多模态元数据的单一来源。
 * `adapter` 是 route target 上的配置 ID；运行时实现叫 driver，一个 driver 可服务多个 adapter。
 */
import type { UpstreamProtocol } from '../upstream-protocol';
import type { ModelKind } from '../db/model-kind';

export const PASSTHROUGH_ROUTE_ADAPTER = 'passthrough';

/**
 * 厂商原生透传路径 = `/{厂商}` + 官方端点去掉 scheme 与 host 后剩下的部分。
 * 官方 SDK 只需把 base_url 指到 `{gateway}/{厂商}/...`（与 ElevenLabs 的 `{gateway}/elevenlabs` 同理）。
 * 国际区 host 不同但路径相同，具体走哪个上游由路由配置决定。
 */

/** DashScope 多模态生成透传：`POST /dashscope/api/v1/services/aigc/multimodal-generation/generation`。 */
export const DASHSCOPE_MULTIMODAL_GENERATION_PATH =
	'/dashscope/api/v1/services/aigc/multimodal-generation/generation';

/** DashScope SpeechSynthesizer 透传：非流式与 SSE 共用这条路径，用 `X-DashScope-SSE` 区分。 */
export const DASHSCOPE_SPEECH_SYNTHESIZER_PATH =
	'/dashscope/api/v1/services/audio/tts/SpeechSynthesizer';

/** DashScope 异步文件转写提交。任务查询是 `GET /dashscope/api/v1/tasks/:taskId`。 */
export const DASHSCOPE_FILE_TRANSCRIPTION_PATH =
	'/dashscope/api/v1/services/audio/asr/transcription';

export const DASHSCOPE_TASKS_PATH = '/dashscope/api/v1/tasks';

/**
 * DashScope 实时 WebSocket（run-task 协议：Fun-ASR / Paraformer / CosyVoice）。
 * 与官方 `wss://dashscope.aliyuncs.com/api-ws/v1/inference` 一致；模型在 run-task 帧的 `payload.model` 里，
 * 网关升级后等第一帧 run-task 再选路由。
 */
export const DASHSCOPE_REALTIME_INFERENCE_PATH = '/dashscope/api-ws/v1/inference';

/**
 * DashScope 实时 WebSocket（session 协议：Qwen-ASR-Realtime / Qwen-TTS-Realtime）。
 * 与官方 `wss://dashscope.aliyuncs.com/api-ws/v1/realtime?model=` 一致，升级前用 `?model=` 选路由。
 */
export const DASHSCOPE_REALTIME_SESSION_PATH = '/dashscope/api-ws/v1/realtime';

/** MiniMax 原生文件转写透传：`POST /minimax/v1/speech_to_text`。 */
export const MINIMAX_SPEECH_TO_TEXT_PATH = '/minimax/v1/speech_to_text';

/** MiniMax 同步语音合成透传：`POST /minimax/v1/t2a_v2`。非流式与 SSE 共用这条路径。 */
export const MINIMAX_T2A_PATH = '/minimax/v1/t2a_v2';

/** MiniMax 新版文生图透传：`POST /minimax/v1/images/generations`。 */
export const MINIMAX_IMAGE_GENERATIONS_PATH = '/minimax/v1/images/generations';

/** MiniMax 新版图像编辑透传：`POST /minimax/v1/images/edits`。 */
export const MINIMAX_IMAGE_EDITS_PATH = '/minimax/v1/images/edits';

/** MiniMax 历史 `image-01` 文生图 / 图生图透传：`POST /minimax/v1/image_generation`。 */
export const MINIMAX_IMAGE_GENERATION_PATH = '/minimax/v1/image_generation';

/** 火山方舟 / BytePlus Seedream 生图透传：`POST /volcengine/api/v3/images/generations`。非流式与 SSE 共用。 */
export const VOLCENGINE_IMAGE_GENERATIONS_PATH = '/volcengine/api/v3/images/generations';

/*
 * 旧路径（`/v1/{厂商}/...`）。
 * TEMP(soloent)：只为兼容旧版 Agent 与已接入的外部调用方，不是公开 API。
 * 删除条件：使用旧实时路径的 Agent 版本退出流通，并且外部调用方已经迁移。
 * 删除时一并去掉 proxy `app.ts` 里的别名 route、`auth.ts` / `runtime/node.ts` 的旧路径匹配与相关测试。
 */
export const LEGACY_DASHSCOPE_MULTIMODAL_GENERATION_PATH =
	'/v1/dashscope/services/aigc/multimodal-generation/generation';
export const LEGACY_DASHSCOPE_SPEECH_SYNTHESIZER_PATH =
	'/v1/dashscope/services/audio/tts/SpeechSynthesizer';
export const LEGACY_DASHSCOPE_FILE_TRANSCRIPTION_PATH =
	'/v1/dashscope/services/audio/asr/transcription';
export const LEGACY_DASHSCOPE_TASKS_PATH = '/v1/dashscope/tasks';
/** 旧实时入口：`GET /v1/dashscope/realtime?model=&operation=`，升级前就要选路由。 */
export const LEGACY_DASHSCOPE_REALTIME_PATH = '/v1/dashscope/realtime';
export const LEGACY_MINIMAX_SPEECH_TO_TEXT_PATH = '/v1/minimax/speech_to_text';
export const LEGACY_MINIMAX_T2A_PATH = '/v1/minimax/t2a_v2';
export const LEGACY_MINIMAX_IMAGE_GENERATION_PATH = '/v1/minimax/image_generation';
export const LEGACY_VOLCENGINE_IMAGE_GENERATIONS_PATH = '/v1/volcengine/images/generations';

/**
 * ElevenLabs 原生文本转语音透传。官方 SDK 的 base_url 指到 `{gateway}/elevenlabs` 即可。
 * 同一 operation 覆盖四种变体：`/:voice_id`、`/stream`、`/with-timestamps`、`/stream/with-timestamps`。
 */
export const ELEVENLABS_TEXT_TO_SPEECH_PATH = '/elevenlabs/v1/text-to-speech/{voice_id}';

/** ElevenLabs 原生文件转写透传：`POST /elevenlabs/v1/speech-to-text`。 */
export const ELEVENLABS_SPEECH_TO_TEXT_PATH = '/elevenlabs/v1/speech-to-text';

/**
 * ElevenLabs 文本转语音 WebSocket（单路 stream-input）：
 * `GET /elevenlabs/v1/text-to-speech/{voice_id}/stream-input?model_id=`。
 * 模型在 query 的 `model_id` 里，升级前选路由。
 */
export const ELEVENLABS_TEXT_TO_SPEECH_REALTIME_PATH =
	'/elevenlabs/v1/text-to-speech/{voice_id}/stream-input';

/** ElevenLabs 实时转写 WebSocket（Scribe Realtime）：`GET /elevenlabs/v1/speech-to-text/realtime?model_id=`。 */
export const ELEVENLABS_SPEECH_TO_TEXT_REALTIME_PATH = '/elevenlabs/v1/speech-to-text/realtime';

export const SURFACE_PATH_MODEL_PLACEHOLDER = '{model}';

/** Gemini 原生向量入口 operation：`embedContent` 与 `batchEmbedContents` 共用。 */
export const GEMINI_EMBED_OPERATION = 'models.embed';

export type AdapterModality = 'text' | 'image' | 'audio' | 'video' | 'embedding';
/** 与 `ModelKind`（`db/model-kind.ts`）同一词表。 */
export type AdapterModelKind = ModelKind;
export type AdapterExchange = 'unary' | 'sse' | 'websocket' | 'job';
export type AdapterBilling = 'tokens' | 'per_image' | 'per_second' | 'per_second_or_tokens' | 'per_character' | 'per_call';
export type AdapterRequestPayload = 'json' | 'multipart';
export type AdapterResponsePayload = 'json' | 'sse' | 'binary' | 'websocket';
export type AdapterSurfaceRole = 'request' | 'upstream';

export type AdapterUpstreamModels = {
	include: readonly string[];
	exclude?: readonly string[];
};

/** Admin 下拉用：`match` 命中规则，`mismatch` 排除，`generic` 不按模型名过滤。 */
export type AdapterModelMatch = 'match' | 'mismatch' | 'generic';

export type AdapterPresetIntent =
	| 'dashscope-asr-flash-convert'
	| 'dashscope-asr-flash-passthrough'
	| 'dashscope-asr-filetrans'
	| 'dashscope-tts-nonrealtime'
	| 'dashscope-tts-realtime'
	| 'dashscope-image-qwen'
	| 'dashscope-image-wan';

export interface AdapterDescriptor {
	/** 写入 `model_routes.adapter` 的稳定 ID；语义变化时发新 ID，永不复用。 */
	id: string;
	/** Admin 选项唯一键。转换 adapter 等于 id；passthrough 变体为 `passthrough:{protocol}:{operation}`，同一 operation 的另一种模型系列再加后缀。 */
	optionKey: string;
	/**
	 * Admin 下拉名称的文案键。缺省用 `id`。
	 * 同一 `passthrough` id 按系列拆开时，用它区分显示名。
	 */
	labelKey?: string;
	request: { protocol: UpstreamProtocol; operation: string };
	upstream: { protocol: UpstreamProtocol; operations: readonly string[] };
	modality: AdapterModality;
	modelKind: AdapterModelKind;
	exchange: AdapterExchange;
	billing: AdapterBilling;
	requestPayload: AdapterRequestPayload;
	responsePayload: AdapterResponsePayload;
	requiredUpstreamCapabilities: readonly string[];
	/** 客户端调用路径模板，`{model}` / `{operation}` 可替换。 */
	publicPath: string;
	/** 参与 Admin 的 request / upstream operation 下拉推导。 */
	roles: readonly AdapterSurfaceRole[];
	presetIntent?: AdapterPresetIntent;
	/**
	 * 上游接口没有的能力。只登记模型官方文档确认不存在的项。
	 * OpenAI 字段未映射、但上游有别的字段可传的，写进 Admin 的 adapterGuides，不要放这里。
	 */
	lossyFeatures?: readonly string[];
	/**
	 * 合并客户端额外字段后必须恢复的上游路径。`model` 由网关统一恢复，不必写入。
	 * 这些路径影响计费或响应解析，不能交给客户端。
	 */
	protectedUpstreamPaths?: readonly string[];
	/** 路由编辑器展示的 `extra_body` 示例，按上游原生结构填写。 */
	extraBodyExample?: { readonly [key: string]: unknown };
	/** 路由编辑器额外说明。`dashscope_tts_input`：OpenAI `input` 是文本，写不进上游 `input.*`。 */
	extraBodyNote?: 'dashscope_tts_input';
	/**
	 * 适用的供应商模型名。大小写不敏感，`*` 通配。
	 * 不填表示通用，Admin 下拉不按模型名隐藏。
	 */
	upstreamModels?: AdapterUpstreamModels;
}

/**
 * 供应商模型名规则是 Admin 适配器下拉的唯一来源。
 * 新增模型家族时在这里补 pattern，不要在 Admin 里再写一份。
 */
const QWEN3_ASR_SYNC_MODELS = ['qwen3-asr-flash', 'qwen3-asr-flash-2*'] as const;
const QWEN_AUDIO_ASR_SYNC_MODELS = [
	'qwen-audio-3.0-asr-flash',
	'qwen-audio-3.0-asr-flash-2*',
	'qwen-audio-3.1-asr-flash',
	'qwen-audio-4-asr',
] as const;
const FUN_ASR_SYNC_MODELS = ['fun-asr-realtime*'] as const;
const QWEN3_FILETRANS_MODELS = ['qwen3-asr-flash-filetrans*'] as const;
const QWEN_AUDIO_FILETRANS_MODELS = ['qwen-audio-*-filetrans*'] as const;
const FUN_ASR_ASYNC_MODELS = ['fun-asr', 'fun-asr-2*'] as const;
const PARAFORMER_ASYNC_MODELS = ['paraformer-v*'] as const;
const DASHSCOPE_ASR_SESSION_MODELS = ['qwen3-asr-flash-realtime*'] as const;
const FUN_ASR_INFERENCE_MODELS = ['fun-asr-realtime*'] as const;
const PARAFORMER_INFERENCE_MODELS = ['paraformer-realtime*'] as const;
const QWEN_AUDIO_ASR_INFERENCE_MODELS = [
	'qwen-audio-3.0-asr-flash-streaming*',
	'qwen-audio-3.1-asr-flash-streaming*',
	'qwen-audio-3.1-asr-flash-message*',
	'qwen-audio-4-asr-streaming*',
] as const;
const COSYVOICE_TTS_MODELS = ['cosyvoice-*'] as const;
const QWEN_AUDIO_TTS_MODELS = [
	'qwen-audio-3.0-tts-*',
	'qwen-audio-3.1-tts-flash',
	'qwen-audio-3.1-tts-plus',
	'qwen-audio-3.1-tts-next',
	'qwen-audio-4-tts',
] as const;
const QWEN_TTS_HTTP_MODELS = {
	include: ['qwen3-tts-*', 'qwen-tts*'],
	exclude: ['*realtime*'],
} as const;
const MINIMAX_TTS_MODELS = ['minimax/speech-*'] as const;
const MINIMAX_NATIVE_TTS_MODELS = ['speech-*'] as const;
/** ElevenLabs TTS：`eleven_*`，排除语音转语音与音色设计家族。 */
const ELEVENLABS_TTS_MODELS = {
	include: ['eleven_*'],
	exclude: ['*_sts_*', '*_ttv_*', 'eleven_text_to_sound_*', 'eleven_music*'],
} as const;
/** ElevenLabs Scribe 文件转写；实时模型（`*_realtime` 与 Scribe v3 Live 的 `*_live`）不走 HTTP。 */
const ELEVENLABS_STT_MODELS = {
	include: ['scribe_*'],
	exclude: ['*realtime*', '*live*'],
} as const;
/** ElevenLabs Scribe 实时转写（WebSocket）：`scribe_*realtime*` 与 `scribe_*live*`。 */
const ELEVENLABS_STT_REALTIME_MODELS = { include: ['scribe_*realtime*', 'scribe_*live*'] } as const;
const MINIMAX_IMAGE_MODELS = ['image-01*'] as const;
const MINIMAX_MODERN_IMAGE_MODELS = {
	include: ['minimax-*image*'],
	exclude: ['image-01*'],
} as const;
const XAI_IMAGE_MODELS = ['grok-imagine-image*'] as const;
const VOLCENGINE_IMAGE_MODELS = ['doubao-seedream-*', 'dola-seedream-*', 'seedream-*'] as const;
const QWEN_TTS_REALTIME_SESSION_MODELS = ['qwen3-tts-*realtime*', 'qwen-tts-realtime*'] as const;
/** 实时增量合成按字符结算，只列上游返回 `usage.characters` 且按字符计费的型号。 */
const TTS_REALTIME_INFERENCE_MODELS = ['cosyvoice-*', 'qwen-audio-4-tts'] as const;
const QWEN_IMAGE_MODELS = ['qwen-image*'] as const;
const WAN_IMAGE_MODELS = ['wan*'] as const;
/** Gemini 原生 generateContent 生图。目录 ID 与供应商模型名同一套写法。 */
const GEMINI_IMAGE_MODELS = ['gemini-*image*', 'gemini-nano-banana*'] as const;

function matchesUpstreamModelPattern(pattern: string, modelName: string): boolean {
	const source = pattern.trim().toLowerCase();
	const escaped = source.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*');
	return new RegExp(`^${escaped}$`).test(modelName);
}

/** 供应商模型名是否适用该适配器。空名称、未声明规则或仅配置排除规则且未命中时视为通用。 */
export function matchAdapterUpstreamModel(
	descriptor: Pick<AdapterDescriptor, 'upstreamModels'>,
	providerModelName: string,
): AdapterModelMatch {
	const rule = descriptor.upstreamModels;
	if (!rule || (rule.include.length === 0 && !rule.exclude?.length)) return 'generic';
	const name = providerModelName.trim().toLowerCase();
	if (!name) return 'generic';
	if (rule.exclude?.some((pattern) => matchesUpstreamModelPattern(pattern, name))) return 'mismatch';
	if (rule.include.length === 0) return 'generic';
	if (rule.include.some((pattern) => matchesUpstreamModelPattern(pattern, name))) return 'match';
	return 'mismatch';
}

const CONVERSION_ADAPTERS = [
	{
		id: 'dashscope-asr-qwen-file',
		optionKey: 'dashscope-asr-qwen-file',
		upstreamModels: { include: QWEN3_ASR_SYNC_MODELS },
		request: { protocol: 'openai', operation: 'audio.transcriptions' },
		upstream: { protocol: 'dashscope', operations: ['audio.transcriptions.multimodal'] },
		modality: 'audio',
		modelKind: 'asr',
		exchange: 'unary',
		billing: 'per_second',
		requestPayload: 'multipart',
		responsePayload: 'json',
		requiredUpstreamCapabilities: ['audio.transcriptions.multimodal'],
		publicPath: '/v1/audio/transcriptions',
		roles: [],
		lossyFeatures: ['timestamp_granularities', 'diarization'],
		protectedUpstreamPaths: ['parameters.asr_options.language'],
	},
	{
		id: 'dashscope-asr-qwen-audio-file',
		optionKey: 'dashscope-asr-qwen-audio-file',
		upstreamModels: { include: QWEN_AUDIO_ASR_SYNC_MODELS },
		request: { protocol: 'openai', operation: 'audio.transcriptions' },
		upstream: { protocol: 'dashscope', operations: ['audio.transcriptions.multimodal'] },
		modality: 'audio',
		modelKind: 'asr',
		exchange: 'unary',
		billing: 'per_second_or_tokens',
		requestPayload: 'multipart',
		responsePayload: 'json',
		requiredUpstreamCapabilities: ['audio.transcriptions.multimodal'],
		publicPath: '/v1/audio/transcriptions',
		roles: [],
		presetIntent: 'dashscope-asr-flash-convert',
		lossyFeatures: ['timestamp_granularities', 'diarization'],
		protectedUpstreamPaths: ['parameters.format', 'parameters.language_hints'],
	},
	{
		id: 'dashscope-asr-fun-file',
		optionKey: 'dashscope-asr-fun-file',
		upstreamModels: { include: FUN_ASR_SYNC_MODELS },
		request: { protocol: 'openai', operation: 'audio.transcriptions' },
		upstream: { protocol: 'dashscope', operations: ['audio.transcriptions.multimodal'] },
		modality: 'audio',
		modelKind: 'asr',
		exchange: 'unary',
		billing: 'per_second',
		requestPayload: 'multipart',
		responsePayload: 'json',
		requiredUpstreamCapabilities: ['audio.transcriptions.multimodal'],
		publicPath: '/v1/audio/transcriptions',
		roles: [],
		lossyFeatures: ['timestamp_granularities'],
		protectedUpstreamPaths: ['parameters.format'],
	},
	{
		id: 'dashscope-asr-qwen-file-async',
		optionKey: 'dashscope-asr-qwen-file-async',
		upstreamModels: { include: QWEN3_FILETRANS_MODELS },
		request: { protocol: 'openai', operation: 'audio.transcriptions' },
		upstream: { protocol: 'dashscope', operations: ['audio.transcriptions.async'] },
		modality: 'audio',
		modelKind: 'asr',
		exchange: 'job',
		billing: 'per_second',
		requestPayload: 'multipart',
		responsePayload: 'json',
		requiredUpstreamCapabilities: ['audio.transcriptions', 'audio.transcriptions.tasks'],
		publicPath: '/v1/audio/transcriptions',
		roles: ['upstream'],
		protectedUpstreamPaths: ['input.file_urls'],
	},
	{
		id: 'dashscope-asr-qwen-audio-file-async',
		optionKey: 'dashscope-asr-qwen-audio-file-async',
		upstreamModels: { include: QWEN_AUDIO_FILETRANS_MODELS },
		request: { protocol: 'openai', operation: 'audio.transcriptions' },
		upstream: { protocol: 'dashscope', operations: ['audio.transcriptions.async'] },
		modality: 'audio',
		modelKind: 'asr',
		exchange: 'job',
		billing: 'per_second',
		requestPayload: 'multipart',
		responsePayload: 'json',
		requiredUpstreamCapabilities: ['audio.transcriptions', 'audio.transcriptions.tasks'],
		publicPath: '/v1/audio/transcriptions',
		roles: ['upstream'],
		presetIntent: 'dashscope-asr-filetrans',
		protectedUpstreamPaths: ['input.file_urls'],
	},
	{
		id: 'dashscope-asr-fun-async',
		optionKey: 'dashscope-asr-fun-async',
		upstreamModels: { include: FUN_ASR_ASYNC_MODELS },
		request: { protocol: 'openai', operation: 'audio.transcriptions' },
		upstream: { protocol: 'dashscope', operations: ['audio.transcriptions.async'] },
		modality: 'audio',
		modelKind: 'asr',
		exchange: 'job',
		billing: 'per_second',
		requestPayload: 'multipart',
		responsePayload: 'json',
		requiredUpstreamCapabilities: ['audio.transcriptions', 'audio.transcriptions.tasks'],
		publicPath: '/v1/audio/transcriptions',
		roles: ['upstream'],
		protectedUpstreamPaths: ['input.file_urls'],
	},
	{
		id: 'dashscope-asr-paraformer-async',
		optionKey: 'dashscope-asr-paraformer-async',
		upstreamModels: { include: PARAFORMER_ASYNC_MODELS },
		request: { protocol: 'openai', operation: 'audio.transcriptions' },
		upstream: { protocol: 'dashscope', operations: ['audio.transcriptions.async'] },
		modality: 'audio',
		modelKind: 'asr',
		exchange: 'job',
		billing: 'per_second',
		requestPayload: 'multipart',
		responsePayload: 'json',
		requiredUpstreamCapabilities: ['audio.transcriptions', 'audio.transcriptions.tasks'],
		publicPath: '/v1/audio/transcriptions',
		roles: ['upstream'],
		protectedUpstreamPaths: ['input.file_urls'],
	},
	{
		id: 'dashscope-tts-speech',
		optionKey: 'dashscope-tts-speech',
		upstreamModels: { include: COSYVOICE_TTS_MODELS },
		request: { protocol: 'openai', operation: 'audio.speech' },
		upstream: { protocol: 'dashscope', operations: ['audio.speech'] },
		modality: 'audio',
		modelKind: 'tts',
		exchange: 'unary',
		billing: 'per_character',
		requestPayload: 'json',
		responsePayload: 'binary',
		requiredUpstreamCapabilities: ['audio.speech'],
		publicPath: '/v1/audio/speech',
		roles: ['upstream'],
		presetIntent: 'dashscope-tts-nonrealtime',
		protectedUpstreamPaths: ['input.format'],
		extraBodyNote: 'dashscope_tts_input',
	},
	{
		id: 'dashscope-tts-qwen-audio',
		optionKey: 'dashscope-tts-qwen-audio',
		upstreamModels: { include: QWEN_AUDIO_TTS_MODELS },
		request: { protocol: 'openai', operation: 'audio.speech' },
		upstream: { protocol: 'dashscope', operations: ['audio.speech'] },
		modality: 'audio',
		modelKind: 'tts',
		exchange: 'unary',
		billing: 'per_character',
		requestPayload: 'json',
		responsePayload: 'binary',
		requiredUpstreamCapabilities: ['audio.speech'],
		publicPath: '/v1/audio/speech',
		roles: ['upstream'],
		protectedUpstreamPaths: ['input.format'],
		extraBodyNote: 'dashscope_tts_input',
	},
	{
		id: 'dashscope-tts-qwen',
		optionKey: 'dashscope-tts-qwen',
		upstreamModels: QWEN_TTS_HTTP_MODELS,
		request: { protocol: 'openai', operation: 'audio.speech' },
		upstream: { protocol: 'dashscope', operations: ['audio.speech.multimodal'] },
		modality: 'audio',
		modelKind: 'tts',
		exchange: 'unary',
		billing: 'per_character',
		requestPayload: 'json',
		responsePayload: 'binary',
		requiredUpstreamCapabilities: ['audio.speech.multimodal'],
		publicPath: '/v1/audio/speech',
		roles: [],
		protectedUpstreamPaths: [],
		extraBodyNote: 'dashscope_tts_input',
	},
	{
		id: 'dashscope-tts-minimax',
		optionKey: 'dashscope-tts-minimax',
		upstreamModels: { include: MINIMAX_TTS_MODELS },
		request: { protocol: 'openai', operation: 'audio.speech' },
		upstream: { protocol: 'dashscope', operations: ['audio.speech.multimodal'] },
		modality: 'audio',
		modelKind: 'tts',
		exchange: 'unary',
		billing: 'per_character',
		requestPayload: 'json',
		responsePayload: 'binary',
		requiredUpstreamCapabilities: ['audio.speech.multimodal'],
		publicPath: '/v1/audio/speech',
		roles: [],
		protectedUpstreamPaths: ['input.audio_setting.format', 'input.stream_options'],
		extraBodyNote: 'dashscope_tts_input',
	},
	{
		id: 'dashscope-image-qwen',
		optionKey: 'dashscope-image-qwen',
		upstreamModels: { include: QWEN_IMAGE_MODELS },
		request: { protocol: 'openai', operation: 'images.generations' },
		upstream: { protocol: 'dashscope', operations: ['images.generations.multimodal'] },
		modality: 'image',
		modelKind: 'image',
		exchange: 'unary',
		billing: 'per_image',
		requestPayload: 'json',
		responsePayload: 'json',
		requiredUpstreamCapabilities: ['images.generations.multimodal'],
		publicPath: '/v1/images/generations',
		roles: ['upstream'],
		presetIntent: 'dashscope-image-qwen',
		lossyFeatures: ['size_abbreviation', 'background'],
		protectedUpstreamPaths: ['parameters.n'],
		extraBodyExample: { parameters: { negative_prompt: 'blurry', seed: 42 } },
	},
	{
		id: 'dashscope-image-wan',
		optionKey: 'dashscope-image-wan',
		upstreamModels: { include: WAN_IMAGE_MODELS },
		request: { protocol: 'openai', operation: 'images.generations' },
		upstream: { protocol: 'dashscope', operations: ['images.generations.multimodal'] },
		modality: 'image',
		modelKind: 'image',
		exchange: 'unary',
		billing: 'per_image',
		requestPayload: 'json',
		responsePayload: 'json',
		requiredUpstreamCapabilities: ['images.generations.multimodal'],
		publicPath: '/v1/images/generations',
		roles: ['upstream'],
		presetIntent: 'dashscope-image-wan',
		lossyFeatures: ['background'],
		protectedUpstreamPaths: ['parameters.n'],
		extraBodyExample: { parameters: { negative_prompt: 'blurry', seed: 42 } },
	},
	{
		id: 'minimax-asr-file',
		optionKey: 'minimax-asr-file',
		request: { protocol: 'openai', operation: 'audio.transcriptions' },
		upstream: { protocol: 'minimax', operations: ['audio.transcriptions'] },
		modality: 'audio',
		modelKind: 'asr',
		exchange: 'unary',
		billing: 'per_second',
		requestPayload: 'multipart',
		responsePayload: 'json',
		requiredUpstreamCapabilities: ['audio.transcriptions'],
		publicPath: '/v1/audio/transcriptions',
		roles: ['upstream'],
		lossyFeatures: ['prompt', 'temperature'],
		protectedUpstreamPaths: ['response_format'],
		extraBodyExample: { timestamp_level: 'sentence' },
	},
	{
		id: 'minimax-tts',
		optionKey: 'minimax-tts',
		upstreamModels: { include: MINIMAX_NATIVE_TTS_MODELS },
		request: { protocol: 'openai', operation: 'audio.speech' },
		upstream: { protocol: 'minimax', operations: ['audio.speech'] },
		modality: 'audio',
		modelKind: 'tts',
		exchange: 'unary',
		billing: 'per_character',
		requestPayload: 'json',
		responsePayload: 'binary',
		requiredUpstreamCapabilities: ['audio.speech'],
		publicPath: '/v1/audio/speech',
		roles: ['upstream'],
		lossyFeatures: ['response_format_aac', 'openai_speed_range'],
		protectedUpstreamPaths: ['stream', 'stream_options', 'output_format', 'audio_setting.format'],
		extraBodyExample: { voice_setting: { emotion: 'happy' }, language_boost: 'Chinese' },
	},
	{
		id: 'minimax-image',
		optionKey: 'minimax-image',
		upstreamModels: { include: MINIMAX_IMAGE_MODELS },
		request: { protocol: 'openai', operation: 'images.generations' },
		upstream: { protocol: 'minimax', operations: ['images.generations.legacy'] },
		modality: 'image',
		modelKind: 'image',
		exchange: 'unary',
		billing: 'per_image',
		requestPayload: 'json',
		responsePayload: 'json',
		requiredUpstreamCapabilities: ['images.generations.legacy'],
		publicPath: '/v1/images/generations',
		roles: ['upstream'],
		lossyFeatures: ['background', 'quality'],
		protectedUpstreamPaths: ['n', 'response_format'],
		extraBodyExample: { prompt_optimizer: true, aigc_watermark: false },
	},
	{
		id: 'volcengine-image',
		optionKey: 'volcengine-image',
		upstreamModels: { include: VOLCENGINE_IMAGE_MODELS },
		request: { protocol: 'openai', operation: 'images.generations' },
		upstream: { protocol: 'volcengine', operations: ['images.generations'] },
		modality: 'image',
		modelKind: 'image',
		exchange: 'unary',
		billing: 'per_image',
		requestPayload: 'json',
		responsePayload: 'json',
		requiredUpstreamCapabilities: ['images.generations'],
		publicPath: '/v1/images/generations',
		roles: ['upstream'],
		lossyFeatures: ['quality'],
		protectedUpstreamPaths: [
			'stream',
			'sequential_image_generation',
			'sequential_image_generation_options',
			'sequential_image_generation_options.max_images',
			'response_format',
		],
		extraBodyExample: { watermark: false, image: 'https://example.com/ref.png' },
	},
	{
		id: 'gemini-image',
		optionKey: 'gemini-image',
		upstreamModels: { include: GEMINI_IMAGE_MODELS },
		request: { protocol: 'openai', operation: 'images.generations' },
		upstream: { protocol: 'gemini', operations: ['models.generate'] },
		modality: 'image',
		modelKind: 'image',
		exchange: 'unary',
		billing: 'tokens',
		requestPayload: 'json',
		responsePayload: 'json',
		requiredUpstreamCapabilities: ['models.generate'],
		publicPath: '/v1/images/generations',
		roles: ['upstream'],
		lossyFeatures: ['background', 'quality'],
		protectedUpstreamPaths: ['contents', 'generationConfig.candidateCount'],
		extraBodyExample: {
			generationConfig: { imageConfig: { aspectRatio: '16:9', imageSize: '2K' } },
		},
	},
	{
		id: 'elevenlabs-tts',
		optionKey: 'elevenlabs-tts',
		upstreamModels: ELEVENLABS_TTS_MODELS,
		request: { protocol: 'openai', operation: 'audio.speech' },
		upstream: { protocol: 'elevenlabs', operations: ['audio.speech'] },
		modality: 'audio',
		modelKind: 'tts',
		exchange: 'unary',
		billing: 'per_character',
		requestPayload: 'json',
		responsePayload: 'binary',
		requiredUpstreamCapabilities: ['audio.speech'],
		publicPath: '/v1/audio/speech',
		roles: ['upstream'],
		lossyFeatures: ['response_format_aac', 'response_format_flac', 'openai_speed_range', 'instructions'],
		protectedUpstreamPaths: ['text', 'model_id', 'output_format'],
		extraBodyExample: {
			voice_settings: { stability: 0.5, similarity_boost: 0.75 },
			language_code: 'en',
			seed: 42,
		},
	},
	{
		id: 'elevenlabs-asr-file',
		optionKey: 'elevenlabs-asr-file',
		upstreamModels: ELEVENLABS_STT_MODELS,
		request: { protocol: 'openai', operation: 'audio.transcriptions' },
		upstream: { protocol: 'elevenlabs', operations: ['audio.transcriptions'] },
		modality: 'audio',
		modelKind: 'asr',
		exchange: 'unary',
		billing: 'per_second',
		requestPayload: 'multipart',
		responsePayload: 'json',
		requiredUpstreamCapabilities: ['audio.transcriptions'],
		publicPath: '/v1/audio/transcriptions',
		roles: ['upstream'],
		lossyFeatures: ['prompt'],
		protectedUpstreamPaths: ['model_id', 'timestamps_granularity', 'webhook'],
		extraBodyExample: { tag_audio_events: false, num_speakers: 2 },
	},
	{
		id: 'xai-image',
		optionKey: 'xai-image',
		upstreamModels: { include: XAI_IMAGE_MODELS },
		request: { protocol: 'openai', operation: 'images.generations' },
		upstream: { protocol: 'openai', operations: ['images.generations'] },
		modality: 'image',
		modelKind: 'image',
		exchange: 'unary',
		billing: 'per_image',
		requestPayload: 'json',
		responsePayload: 'json',
		requiredUpstreamCapabilities: ['images.generations'],
		publicPath: '/v1/images/generations',
		roles: ['upstream'],
		lossyFeatures: ['background'],
		protectedUpstreamPaths: ['n', 'stream'],
		extraBodyExample: { aspect_ratio: '16:9', resolution: '1k' },
	},
	{
		id: 'xai-image-edit',
		optionKey: 'xai-image-edit',
		upstreamModels: { include: XAI_IMAGE_MODELS },
		request: { protocol: 'openai', operation: 'images.edits' },
		upstream: { protocol: 'openai', operations: ['images.edits'] },
		modality: 'image',
		modelKind: 'image',
		exchange: 'unary',
		billing: 'per_image',
		requestPayload: 'multipart',
		responsePayload: 'json',
		requiredUpstreamCapabilities: ['images.edits'],
		publicPath: '/v1/images/edits',
		roles: ['upstream'],
		lossyFeatures: ['background'],
		protectedUpstreamPaths: ['n', 'stream'],
		extraBodyExample: { aspect_ratio: '16:9', resolution: '1k' },
	},
	{
		id: 'minimax-image-generation',
		optionKey: 'minimax-image-generation',
		upstreamModels: MINIMAX_MODERN_IMAGE_MODELS,
		request: { protocol: 'openai', operation: 'images.generations' },
		upstream: { protocol: 'minimax', operations: ['images.generations'] },
		modality: 'image',
		modelKind: 'image',
		exchange: 'unary',
		billing: 'tokens',
		requestPayload: 'json',
		responsePayload: 'json',
		requiredUpstreamCapabilities: ['images.generations'],
		publicPath: '/v1/images/generations',
		roles: ['upstream'],
		lossyFeatures: ['background', 'quality'],
		protectedUpstreamPaths: ['n', 'stream'],
		extraBodyExample: {
			area: '1K',
			aspect_ratio: '16:9',
			disable_prompt_enhanced: false,
			aigc_watermark: false,
		},
	},
	{
		id: 'minimax-image-edit',
		optionKey: 'minimax-image-edit',
		upstreamModels: MINIMAX_MODERN_IMAGE_MODELS,
		request: { protocol: 'openai', operation: 'images.edits' },
		upstream: { protocol: 'minimax', operations: ['images.edits'] },
		modality: 'image',
		modelKind: 'image',
		exchange: 'unary',
		billing: 'tokens',
		requestPayload: 'multipart',
		responsePayload: 'json',
		requiredUpstreamCapabilities: ['images.edits'],
		publicPath: '/v1/images/edits',
		roles: ['upstream'],
		lossyFeatures: ['background', 'quality'],
		protectedUpstreamPaths: ['n', 'stream'],
		extraBodyExample: { area: '1K', aspect_ratio: '16:9', aigc_watermark: false },
	},
] as const satisfies readonly AdapterDescriptor[];

function passthroughDescriptor(input: {
	protocol: UpstreamProtocol;
	operation: string;
	modelKind: AdapterModelKind;
	modality: AdapterModality;
	exchange?: AdapterExchange;
	billing: AdapterBilling;
	requestPayload?: AdapterRequestPayload;
	responsePayload?: AdapterResponsePayload;
	requiredUpstreamCapabilities: readonly string[];
	publicPath: string;
	roles?: readonly AdapterSurfaceRole[];
	presetIntent?: AdapterPresetIntent;
	upstreamModels?: AdapterUpstreamModels;
	/** 同一协议 + operation 有多种模型种类时，用来避开默认 optionKey。 */
	optionKey?: string;
	protectedUpstreamPaths?: readonly string[];
	extraBodyExample?: { readonly [key: string]: unknown };
	extraBodyNote?: 'dashscope_tts_input';
	labelKey?: string;
}): AdapterDescriptor {
	return {
		id: PASSTHROUGH_ROUTE_ADAPTER,
		optionKey: input.optionKey ?? `${PASSTHROUGH_ROUTE_ADAPTER}:${input.protocol}:${input.operation}`,
		...(input.labelKey ? { labelKey: input.labelKey } : {}),
		request: { protocol: input.protocol, operation: input.operation },
		upstream: { protocol: input.protocol, operations: [input.operation] },
		modality: input.modality,
		modelKind: input.modelKind,
		exchange: input.exchange ?? 'unary',
		billing: input.billing,
		requestPayload: input.requestPayload ?? 'json',
		responsePayload: input.responsePayload ?? 'json',
		requiredUpstreamCapabilities: input.requiredUpstreamCapabilities,
		publicPath: input.publicPath,
		roles: input.roles ?? ['request', 'upstream'],
		presetIntent: input.presetIntent,
		...(input.upstreamModels ? { upstreamModels: input.upstreamModels } : {}),
		...(input.protectedUpstreamPaths ? { protectedUpstreamPaths: input.protectedUpstreamPaths } : {}),
		...(input.extraBodyExample ? { extraBodyExample: input.extraBodyExample } : {}),
		...(input.extraBodyNote ? { extraBodyNote: input.extraBodyNote } : {}),
	};
}

const PASSTHROUGH_ADAPTERS: readonly AdapterDescriptor[] = [
	passthroughDescriptor({
		protocol: 'openai',
		operation: 'chat',
		modelKind: 'llm',
		modality: 'text',
		exchange: 'sse',
		billing: 'tokens',
		requiredUpstreamCapabilities: ['chat'],
		publicPath: '/v1/chat/completions',
	}),
	passthroughDescriptor({
		protocol: 'openai',
		operation: 'responses',
		modelKind: 'llm',
		modality: 'text',
		exchange: 'sse',
		billing: 'tokens',
		requiredUpstreamCapabilities: ['responses'],
		publicPath: '/v1/responses',
	}),
	passthroughDescriptor({
		protocol: 'anthropic',
		operation: 'messages',
		modelKind: 'llm',
		modality: 'text',
		exchange: 'sse',
		billing: 'tokens',
		requiredUpstreamCapabilities: ['messages'],
		publicPath: '/v1/messages',
	}),
	passthroughDescriptor({
		protocol: 'gemini',
		operation: 'models.generate',
		modelKind: 'llm',
		modality: 'text',
		exchange: 'sse',
		billing: 'tokens',
		requiredUpstreamCapabilities: ['models.generate'],
		publicPath: `/v1beta/models/${SURFACE_PATH_MODEL_PLACEHOLDER}:{generateContent|streamGenerateContent}`,
	}),
	passthroughDescriptor({
		protocol: 'gemini',
		operation: 'models.generate',
		optionKey: 'passthrough:gemini:models.generate:image',
		modelKind: 'image',
		modality: 'image',
		exchange: 'sse',
		billing: 'tokens',
		requiredUpstreamCapabilities: ['models.generate'],
		publicPath: `/v1beta/models/${SURFACE_PATH_MODEL_PLACEHOLDER}:{generateContent|streamGenerateContent}`,
		upstreamModels: { include: GEMINI_IMAGE_MODELS },
	}),
	passthroughDescriptor({
		protocol: 'openai',
		operation: 'embeddings',
		modelKind: 'embedding',
		modality: 'embedding',
		billing: 'tokens',
		requiredUpstreamCapabilities: ['embeddings'],
		publicPath: '/v1/embeddings',
	}),
	passthroughDescriptor({
		protocol: 'gemini',
		operation: GEMINI_EMBED_OPERATION,
		modelKind: 'embedding',
		modality: 'embedding',
		billing: 'tokens',
		requiredUpstreamCapabilities: [GEMINI_EMBED_OPERATION],
		publicPath: `/v1beta/models/${SURFACE_PATH_MODEL_PLACEHOLDER}:{embedContent|batchEmbedContents}`,
	}),
	passthroughDescriptor({
		protocol: 'openai',
		operation: 'images.generations',
		modelKind: 'image',
		modality: 'image',
		billing: 'per_image',
		requiredUpstreamCapabilities: ['images.generations'],
		publicPath: '/v1/images/generations',
		protectedUpstreamPaths: ['n', 'stream'],
		extraBodyExample: { seed: 42 },
		upstreamModels: {
			include: [],
			exclude: [...MINIMAX_IMAGE_MODELS, ...MINIMAX_MODERN_IMAGE_MODELS.include, ...XAI_IMAGE_MODELS],
		},
	}),
	passthroughDescriptor({
		protocol: 'openai',
		operation: 'images.edits',
		modelKind: 'image',
		modality: 'image',
		billing: 'per_image',
		requestPayload: 'multipart',
		requiredUpstreamCapabilities: ['images.edits'],
		publicPath: '/v1/images/edits',
		protectedUpstreamPaths: ['n'],
		upstreamModels: {
			include: [],
			exclude: [...MINIMAX_IMAGE_MODELS, ...MINIMAX_MODERN_IMAGE_MODELS.include, ...XAI_IMAGE_MODELS],
		},
	}),
	passthroughDescriptor({
		protocol: 'openai',
		operation: 'audio.transcriptions',
		modelKind: 'asr',
		modality: 'audio',
		billing: 'per_second',
		requestPayload: 'multipart',
		requiredUpstreamCapabilities: ['audio.transcriptions'],
		publicPath: '/v1/audio/transcriptions',
		protectedUpstreamPaths: ['response_format'],
	}),
	passthroughDescriptor({
		protocol: 'openai',
		operation: 'audio.speech',
		modelKind: 'tts',
		modality: 'audio',
		billing: 'per_character',
		responsePayload: 'binary',
		requiredUpstreamCapabilities: ['audio.speech'],
		publicPath: '/v1/audio/speech',
		protectedUpstreamPaths: ['stream'],
	}),
	passthroughDescriptor({
		protocol: 'minimax',
		operation: 'audio.transcriptions',
		modelKind: 'asr',
		modality: 'audio',
		billing: 'per_second',
		requestPayload: 'multipart',
		requiredUpstreamCapabilities: ['audio.transcriptions'],
		publicPath: MINIMAX_SPEECH_TO_TEXT_PATH,
	}),
	passthroughDescriptor({
		protocol: 'minimax',
		operation: 'audio.speech',
		modelKind: 'tts',
		modality: 'audio',
		exchange: 'sse',
		billing: 'per_character',
		responsePayload: 'sse',
		requiredUpstreamCapabilities: ['audio.speech'],
		publicPath: MINIMAX_T2A_PATH,
		upstreamModels: { include: MINIMAX_NATIVE_TTS_MODELS },
	}),
	passthroughDescriptor({
		protocol: 'elevenlabs',
		operation: 'audio.transcriptions',
		modelKind: 'asr',
		modality: 'audio',
		billing: 'per_second',
		requestPayload: 'multipart',
		requiredUpstreamCapabilities: ['audio.transcriptions'],
		publicPath: ELEVENLABS_SPEECH_TO_TEXT_PATH,
		upstreamModels: ELEVENLABS_STT_MODELS,
	}),
	passthroughDescriptor({
		protocol: 'elevenlabs',
		operation: 'audio.speech',
		modelKind: 'tts',
		modality: 'audio',
		exchange: 'sse',
		billing: 'per_character',
		responsePayload: 'binary',
		requiredUpstreamCapabilities: ['audio.speech'],
		publicPath: ELEVENLABS_TEXT_TO_SPEECH_PATH,
		upstreamModels: ELEVENLABS_TTS_MODELS,
	}),
	passthroughDescriptor({
		protocol: 'elevenlabs',
		operation: 'audio.transcriptions.realtime',
		modelKind: 'asr',
		modality: 'audio',
		exchange: 'websocket',
		billing: 'per_second',
		responsePayload: 'websocket',
		requiredUpstreamCapabilities: ['audio.transcriptions.realtime'],
		publicPath: `${ELEVENLABS_SPEECH_TO_TEXT_REALTIME_PATH}?model_id=${SURFACE_PATH_MODEL_PLACEHOLDER}`,
		upstreamModels: ELEVENLABS_STT_REALTIME_MODELS,
	}),
	passthroughDescriptor({
		protocol: 'elevenlabs',
		operation: 'audio.speech.realtime',
		modelKind: 'tts',
		modality: 'audio',
		exchange: 'websocket',
		billing: 'per_character',
		responsePayload: 'websocket',
		requiredUpstreamCapabilities: ['audio.speech.realtime'],
		publicPath: `${ELEVENLABS_TEXT_TO_SPEECH_REALTIME_PATH}?model_id=${SURFACE_PATH_MODEL_PLACEHOLDER}`,
		upstreamModels: ELEVENLABS_TTS_MODELS,
	}),
	passthroughDescriptor({
		protocol: 'minimax',
		operation: 'images.generations',
		modelKind: 'image',
		modality: 'image',
		exchange: 'sse',
		billing: 'tokens',
		requestPayload: 'json',
		responsePayload: 'sse',
		requiredUpstreamCapabilities: ['images.generations'],
		publicPath: MINIMAX_IMAGE_GENERATIONS_PATH,
		upstreamModels: MINIMAX_MODERN_IMAGE_MODELS,
	}),
	passthroughDescriptor({
		protocol: 'minimax',
		operation: 'images.edits',
		modelKind: 'image',
		modality: 'image',
		exchange: 'sse',
		billing: 'tokens',
		requestPayload: 'multipart',
		responsePayload: 'sse',
		requiredUpstreamCapabilities: ['images.edits'],
		publicPath: MINIMAX_IMAGE_EDITS_PATH,
		upstreamModels: MINIMAX_MODERN_IMAGE_MODELS,
	}),
	passthroughDescriptor({
		protocol: 'minimax',
		operation: 'images.generations.legacy',
		modelKind: 'image',
		modality: 'image',
		billing: 'per_image',
		requiredUpstreamCapabilities: ['images.generations.legacy'],
		publicPath: MINIMAX_IMAGE_GENERATION_PATH,
		upstreamModels: { include: MINIMAX_IMAGE_MODELS },
	}),
	passthroughDescriptor({
		protocol: 'volcengine',
		operation: 'images.generations',
		modelKind: 'image',
		modality: 'image',
		exchange: 'sse',
		billing: 'per_image',
		responsePayload: 'sse',
		requiredUpstreamCapabilities: ['images.generations'],
		publicPath: VOLCENGINE_IMAGE_GENERATIONS_PATH,
		upstreamModels: { include: VOLCENGINE_IMAGE_MODELS },
	}),
	passthroughDescriptor({
		protocol: 'dashscope',
		operation: 'audio.transcriptions.multimodal',
		optionKey: 'passthrough:dashscope:audio.transcriptions.multimodal:qwen3',
		labelKey: 'passthrough-qwen3',
		modelKind: 'asr',
		modality: 'audio',
		billing: 'per_second',
		requiredUpstreamCapabilities: ['audio.transcriptions.multimodal'],
		publicPath: DASHSCOPE_MULTIMODAL_GENERATION_PATH,
		upstreamModels: { include: QWEN3_ASR_SYNC_MODELS },
	}),
	passthroughDescriptor({
		protocol: 'dashscope',
		operation: 'audio.transcriptions.multimodal',
		optionKey: 'passthrough:dashscope:audio.transcriptions.multimodal:qwen-audio',
		labelKey: 'passthrough-qwen-audio-asr',
		modelKind: 'asr',
		modality: 'audio',
		billing: 'per_second_or_tokens',
		requiredUpstreamCapabilities: ['audio.transcriptions.multimodal'],
		publicPath: DASHSCOPE_MULTIMODAL_GENERATION_PATH,
		presetIntent: 'dashscope-asr-flash-passthrough',
		// Understanding uses native messages and output.choices, unlike the Flash file converter.
		upstreamModels: { include: [...QWEN_AUDIO_ASR_SYNC_MODELS, 'qwen-audio-3.1-understanding'] },
	}),
	passthroughDescriptor({
		protocol: 'dashscope',
		operation: 'audio.transcriptions.multimodal',
		optionKey: 'passthrough:dashscope:audio.transcriptions.multimodal:fun',
		labelKey: 'passthrough-fun-asr',
		modelKind: 'asr',
		modality: 'audio',
		billing: 'per_second',
		requiredUpstreamCapabilities: ['audio.transcriptions.multimodal'],
		publicPath: DASHSCOPE_MULTIMODAL_GENERATION_PATH,
		upstreamModels: { include: FUN_ASR_SYNC_MODELS },
	}),
	passthroughDescriptor({
		protocol: 'dashscope',
		operation: 'audio.transcriptions.realtime.inference',
		optionKey: 'passthrough:dashscope:audio.transcriptions.realtime.inference:fun',
		labelKey: 'passthrough-fun-asr',
		modelKind: 'asr',
		modality: 'audio',
		exchange: 'websocket',
		billing: 'per_second',
		responsePayload: 'websocket',
		requiredUpstreamCapabilities: ['audio.realtime.inference'],
		publicPath: DASHSCOPE_REALTIME_INFERENCE_PATH,
		upstreamModels: { include: FUN_ASR_INFERENCE_MODELS },
	}),
	passthroughDescriptor({
		protocol: 'dashscope',
		operation: 'audio.transcriptions.realtime.inference',
		optionKey: 'passthrough:dashscope:audio.transcriptions.realtime.inference:paraformer',
		labelKey: 'passthrough-paraformer',
		modelKind: 'asr',
		modality: 'audio',
		exchange: 'websocket',
		billing: 'per_second',
		responsePayload: 'websocket',
		requiredUpstreamCapabilities: ['audio.realtime.inference'],
		publicPath: DASHSCOPE_REALTIME_INFERENCE_PATH,
		upstreamModels: { include: PARAFORMER_INFERENCE_MODELS },
	}),
	passthroughDescriptor({
		protocol: 'dashscope',
		operation: 'audio.transcriptions.realtime.inference',
		optionKey: 'passthrough:dashscope:audio.transcriptions.realtime.inference:qwen-audio',
		labelKey: 'passthrough-qwen-audio-asr',
		modelKind: 'asr',
		modality: 'audio',
		exchange: 'websocket',
		billing: 'per_second',
		responsePayload: 'websocket',
		requiredUpstreamCapabilities: ['audio.realtime.inference'],
		publicPath: DASHSCOPE_REALTIME_INFERENCE_PATH,
		upstreamModels: { include: QWEN_AUDIO_ASR_INFERENCE_MODELS },
	}),
	passthroughDescriptor({
		protocol: 'dashscope',
		operation: 'audio.transcriptions.realtime.session',
		modelKind: 'asr',
		modality: 'audio',
		exchange: 'websocket',
		billing: 'per_second',
		responsePayload: 'websocket',
		requiredUpstreamCapabilities: ['audio.realtime.session'],
		publicPath: `${DASHSCOPE_REALTIME_SESSION_PATH}?model=${SURFACE_PATH_MODEL_PLACEHOLDER}`,
		upstreamModels: { include: DASHSCOPE_ASR_SESSION_MODELS },
	}),
	passthroughDescriptor({
		protocol: 'dashscope',
		operation: 'audio.speech.realtime.inference',
		modelKind: 'tts',
		modality: 'audio',
		exchange: 'websocket',
		billing: 'per_character',
		responsePayload: 'websocket',
		requiredUpstreamCapabilities: ['audio.realtime.inference'],
		publicPath: DASHSCOPE_REALTIME_INFERENCE_PATH,
		presetIntent: 'dashscope-tts-realtime',
		upstreamModels: { include: TTS_REALTIME_INFERENCE_MODELS },
	}),
	passthroughDescriptor({
		protocol: 'dashscope',
		operation: 'audio.speech',
		optionKey: 'passthrough:dashscope:audio.speech:cosyvoice',
		labelKey: 'passthrough-cosyvoice',
		modelKind: 'tts',
		modality: 'audio',
		billing: 'per_character',
		responsePayload: 'binary',
		requiredUpstreamCapabilities: ['audio.speech'],
		publicPath: DASHSCOPE_SPEECH_SYNTHESIZER_PATH,
		upstreamModels: { include: COSYVOICE_TTS_MODELS },
	}),
	passthroughDescriptor({
		protocol: 'dashscope',
		operation: 'audio.speech',
		optionKey: 'passthrough:dashscope:audio.speech:qwen-audio',
		labelKey: 'passthrough-qwen-audio-tts',
		modelKind: 'tts',
		modality: 'audio',
		billing: 'per_character',
		responsePayload: 'binary',
		requiredUpstreamCapabilities: ['audio.speech'],
		publicPath: DASHSCOPE_SPEECH_SYNTHESIZER_PATH,
		upstreamModels: { include: QWEN_AUDIO_TTS_MODELS },
	}),
	passthroughDescriptor({
		protocol: 'dashscope',
		operation: 'audio.speech.stream',
		optionKey: 'passthrough:dashscope:audio.speech.stream:cosyvoice',
		labelKey: 'passthrough-cosyvoice',
		modelKind: 'tts',
		modality: 'audio',
		exchange: 'sse',
		billing: 'per_character',
		responsePayload: 'sse',
		requiredUpstreamCapabilities: ['audio.speech'],
		publicPath: DASHSCOPE_SPEECH_SYNTHESIZER_PATH,
		upstreamModels: { include: COSYVOICE_TTS_MODELS },
	}),
	passthroughDescriptor({
		protocol: 'dashscope',
		operation: 'audio.speech.stream',
		optionKey: 'passthrough:dashscope:audio.speech.stream:qwen-audio',
		labelKey: 'passthrough-qwen-audio-tts',
		modelKind: 'tts',
		modality: 'audio',
		exchange: 'sse',
		billing: 'per_character',
		responsePayload: 'sse',
		requiredUpstreamCapabilities: ['audio.speech'],
		publicPath: DASHSCOPE_SPEECH_SYNTHESIZER_PATH,
		upstreamModels: { include: QWEN_AUDIO_TTS_MODELS },
	}),
	passthroughDescriptor({
		protocol: 'dashscope',
		operation: 'audio.speech.multimodal',
		modelKind: 'tts',
		modality: 'audio',
		billing: 'per_character',
		requiredUpstreamCapabilities: ['audio.speech.multimodal'],
		publicPath: DASHSCOPE_MULTIMODAL_GENERATION_PATH,
		upstreamModels: QWEN_TTS_HTTP_MODELS,
	}),
	passthroughDescriptor({
		protocol: 'dashscope',
		operation: 'audio.speech.realtime.session',
		modelKind: 'tts',
		modality: 'audio',
		exchange: 'websocket',
		billing: 'per_character',
		responsePayload: 'websocket',
		requiredUpstreamCapabilities: ['audio.realtime.session'],
		publicPath: `${DASHSCOPE_REALTIME_SESSION_PATH}?model=${SURFACE_PATH_MODEL_PLACEHOLDER}`,
		upstreamModels: { include: QWEN_TTS_REALTIME_SESSION_MODELS },
	}),
	passthroughDescriptor({
		protocol: 'dashscope',
		operation: 'images.generations.multimodal',
		modelKind: 'image',
		modality: 'image',
		billing: 'per_image',
		requiredUpstreamCapabilities: ['images.generations.multimodal'],
		publicPath: DASHSCOPE_MULTIMODAL_GENERATION_PATH,
	}),
	passthroughDescriptor({
		protocol: 'dashscope',
		operation: 'audio.transcriptions.async',
		optionKey: 'passthrough:dashscope:audio.transcriptions.async:qwen3',
		labelKey: 'passthrough-qwen3',
		modelKind: 'asr',
		modality: 'audio',
		exchange: 'job',
		billing: 'per_second',
		requiredUpstreamCapabilities: ['audio.transcriptions', 'audio.transcriptions.tasks'],
		publicPath: DASHSCOPE_FILE_TRANSCRIPTION_PATH,
		upstreamModels: { include: QWEN3_FILETRANS_MODELS },
	}),
	passthroughDescriptor({
		protocol: 'dashscope',
		operation: 'audio.transcriptions.async',
		optionKey: 'passthrough:dashscope:audio.transcriptions.async:qwen-audio',
		labelKey: 'passthrough-qwen-audio-asr',
		modelKind: 'asr',
		modality: 'audio',
		exchange: 'job',
		billing: 'per_second',
		requiredUpstreamCapabilities: ['audio.transcriptions', 'audio.transcriptions.tasks'],
		publicPath: DASHSCOPE_FILE_TRANSCRIPTION_PATH,
		upstreamModels: { include: QWEN_AUDIO_FILETRANS_MODELS },
	}),
	passthroughDescriptor({
		protocol: 'dashscope',
		operation: 'audio.transcriptions.async',
		optionKey: 'passthrough:dashscope:audio.transcriptions.async:fun',
		labelKey: 'passthrough-fun-asr',
		modelKind: 'asr',
		modality: 'audio',
		exchange: 'job',
		billing: 'per_second',
		requiredUpstreamCapabilities: ['audio.transcriptions', 'audio.transcriptions.tasks'],
		publicPath: DASHSCOPE_FILE_TRANSCRIPTION_PATH,
		upstreamModels: { include: FUN_ASR_ASYNC_MODELS },
	}),
	passthroughDescriptor({
		protocol: 'dashscope',
		operation: 'audio.transcriptions.async',
		optionKey: 'passthrough:dashscope:audio.transcriptions.async:paraformer',
		labelKey: 'passthrough-paraformer',
		modelKind: 'asr',
		modality: 'audio',
		exchange: 'job',
		billing: 'per_second',
		requiredUpstreamCapabilities: ['audio.transcriptions', 'audio.transcriptions.tasks'],
		publicPath: DASHSCOPE_FILE_TRANSCRIPTION_PATH,
		upstreamModels: { include: PARAFORMER_ASYNC_MODELS },
	}),
];

/** Display-only surfaces that are not selectable request operations. */
/** 仅用于展示上游路径，不能选作请求入口。 */
const DISPLAY_PATH_SURFACES: readonly AdapterDescriptor[] = [
	passthroughDescriptor({
		protocol: 'dashscope',
		operation: 'audio.transcriptions',
		modelKind: 'asr',
		modality: 'audio',
		billing: 'per_second',
		requestPayload: 'multipart',
		requiredUpstreamCapabilities: ['audio.transcriptions'],
		publicPath: '/v1/audio/transcriptions',
		roles: [],
	}),
];

export const ADAPTER_REGISTRY: readonly AdapterDescriptor[] = [
	...PASSTHROUGH_ADAPTERS,
	...CONVERSION_ADAPTERS,
	...DISPLAY_PATH_SURFACES,
];

export const ROUTE_ADAPTERS = [
	PASSTHROUGH_ROUTE_ADAPTER,
	...CONVERSION_ADAPTERS.map((adapter) => adapter.id),
] as const;

export type RouteAdapter = (typeof ROUTE_ADAPTERS)[number];

/** 转换 adapter：在 `ROUTE_ADAPTER_MAPPINGS` 中有条目（不含 passthrough）。 */
export type ConversionRouteAdapter = Exclude<RouteAdapter, typeof PASSTHROUGH_ROUTE_ADAPTER>;

export type RouteAdapterMapping = {
	requestProtocol: UpstreamProtocol;
	requestOperation: string;
	upstreamProtocol: UpstreamProtocol;
	upstreamOperation: string;
};

export const ROUTE_ADAPTER_MAPPINGS: Record<ConversionRouteAdapter, RouteAdapterMapping> =
	Object.fromEntries(
		CONVERSION_ADAPTERS.map((adapter) => [
			adapter.id,
			{
				requestProtocol: adapter.request.protocol,
				requestOperation: adapter.request.operation,
				upstreamProtocol: adapter.upstream.protocol,
				upstreamOperation: adapter.upstream.operations[0]!,
			} satisfies RouteAdapterMapping,
		]),
	) as Record<ConversionRouteAdapter, RouteAdapterMapping>;

export function isRouteAdapter(raw: string): raw is RouteAdapter {
	return (ROUTE_ADAPTERS as readonly string[]).includes(raw);
}

export function isConversionRouteAdapter(raw: string): raw is ConversionRouteAdapter {
	return raw !== PASSTHROUGH_ROUTE_ADAPTER && isRouteAdapter(raw);
}

/** OpenAI 转写 → DashScope 异步 file_urls。系列各自一个 id，提交体目前相同。 */
export const DASHSCOPE_ASYNC_FILE_ADAPTERS = [
	'dashscope-asr-qwen-file-async',
	'dashscope-asr-qwen-audio-file-async',
	'dashscope-asr-fun-async',
	'dashscope-asr-paraformer-async',
] as const satisfies readonly ConversionRouteAdapter[];

export function isDashScopeAsyncFileAdapter(adapter: string): boolean {
	return (DASHSCOPE_ASYNC_FILE_ADAPTERS as readonly string[]).includes(adapter);
}

export function listConversionAdapters(): readonly AdapterDescriptor[] {
	return CONVERSION_ADAPTERS;
}

export function listSelectableAdapters(): readonly AdapterDescriptor[] {
	return ADAPTER_REGISTRY.filter(
		(adapter) => adapter.optionKey === adapter.id || adapter.roles.includes('request')
	);
}

export function getAdapterById(id: string): AdapterDescriptor | undefined {
	return ADAPTER_REGISTRY.find((adapter) => adapter.id === id && adapter.optionKey === id)
		?? ADAPTER_REGISTRY.find((adapter) => adapter.id === id);
}

export function getAdapterByOptionKey(optionKey: string): AdapterDescriptor | undefined {
	return ADAPTER_REGISTRY.find((adapter) => adapter.optionKey === optionKey);
}

export function getAdapterByPresetIntent(intent: AdapterPresetIntent): AdapterDescriptor | undefined {
	return ADAPTER_REGISTRY.find((adapter) => adapter.presetIntent === intent);
}

export function adaptersForModelKind(kind: AdapterModelKind): readonly AdapterDescriptor[] {
	return listSelectableAdapters().filter((adapter) => adapter.modelKind === kind);
}

export function requestOperationsFromRegistry(
	protocol: UpstreamProtocol,
	kind: AdapterModelKind
): readonly string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const adapter of ADAPTER_REGISTRY) {
		if (adapter.modelKind !== kind) continue;
		if (adapter.request.protocol !== protocol) continue;
		if (!adapter.roles.includes('request')) continue;
		if (seen.has(adapter.request.operation)) continue;
		seen.add(adapter.request.operation);
		out.push(adapter.request.operation);
	}
	return out;
}

export function upstreamOperationsFromRegistry(
	protocol: UpstreamProtocol,
	kind: AdapterModelKind
): readonly string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const adapter of ADAPTER_REGISTRY) {
		if (adapter.modelKind !== kind) continue;
		if (adapter.upstream.protocol !== protocol) continue;
		if (!adapter.roles.includes('upstream')) continue;
		for (const operation of adapter.upstream.operations) {
			if (seen.has(operation)) continue;
			seen.add(operation);
			out.push(operation);
		}
	}
	return out;
}

export function requiredCapabilitiesForUpstreamOperation(
	protocol: UpstreamProtocol,
	operation: string
): readonly string[] {
	const match = ADAPTER_REGISTRY.find(
		(adapter) =>
			adapter.upstream.protocol === protocol &&
			adapter.upstream.operations.includes(operation) &&
			adapter.roles.includes('upstream')
	);
	return match?.requiredUpstreamCapabilities ?? [operation];
}

function lookupPublicPath(protocol: string, operation: string): string | undefined {
	const match = ADAPTER_REGISTRY.find(
		(adapter) => adapter.request.protocol === protocol && adapter.request.operation === operation
	);
	return match?.publicPath;
}

export function requestSurfacePath(
	protocol: string,
	operation: string,
	modelId?: string
): string {
	const modelSegment =
		modelId && modelId.length > 0 ? modelId : SURFACE_PATH_MODEL_PLACEHOLDER;
	if (protocol === 'openai') {
		if (operation === '*') return '/v1/*';
		return lookupPublicPath(protocol, operation) ?? `/v1/${operation}`;
	}
	if (protocol === 'anthropic') {
		return operation === '*' ? '/v1/*' : '/v1/messages';
	}
	if (protocol === 'gemini') {
		if (operation === 'models.generate') {
			return `/v1beta/models/${modelSegment}:{generateContent|streamGenerateContent}`;
		}
		if (operation === GEMINI_EMBED_OPERATION) {
			return `/v1beta/models/${modelSegment}:{embedContent|batchEmbedContents}`;
		}
		return `/v1beta/models/${modelSegment}:${operation}`;
	}
	if (protocol === 'minimax' || protocol === 'volcengine' || protocol === 'elevenlabs') {
		if (operation === '*') return '/*';
		const path = lookupPublicPath(protocol, operation) ?? `/${operation}`;
		// ElevenLabs 实时入口的 `model_id` query 提示；有具体模型时替换占位符。
		if (modelId && modelId.length > 0 && path.includes(SURFACE_PATH_MODEL_PLACEHOLDER)) {
			return path.replace(SURFACE_PATH_MODEL_PLACEHOLDER, encodeURIComponent(modelId));
		}
		return path;
	}
	if (protocol === 'dashscope') {
		if (operation.includes('.realtime.')) {
			// inference（run-task）协议的模型在帧里；session 协议用官方 `?model=`。
			if (operation.endsWith('.inference')) return DASHSCOPE_REALTIME_INFERENCE_PATH;
			const modelParam =
				modelId && modelId.length > 0
					? encodeURIComponent(modelId)
					: SURFACE_PATH_MODEL_PLACEHOLDER;
			return `${DASHSCOPE_REALTIME_SESSION_PATH}?model=${modelParam}`;
		}
		if (operation === '*') return '/*';
		return lookupPublicPath(protocol, operation) ?? `/${operation}`;
	}
	return operation === '*' ? '/*' : `/${operation}`;
}
