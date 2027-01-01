import type { StaticMcpServerPresetRow } from '../mcp-catalog';
import type { StaticModelPresetRow } from '../model-preset';
import { createProviderCatalog } from '../provider-catalog';
import type { StaticProviderImportPresetRow } from '../provider-catalog-pure';

/**
 * Self-contained synthetic model presets for Gateway unit tests.
 * Covers all billing modes, currency combinations, schedules, and lifecycle states
 * without reading from the sibling `octafuse-website` repository.
 */
export const TEST_MODEL_PRESETS: readonly StaticModelPresetRow[] = [
	{
		id: 'test-llm-dual',
		display_name: 'Test LLM Dual Currency',
		vendor: 'openai',
		context_window: 128000,
		max_tokens: 16384,
		released: '2026-01-15',
		description: 'Dual-currency tiered LLM preset.',
		i18n: { en: 'Dual-currency LLM', zh: '双币阶梯模型', ja: '二通貨モデル', ko: '이중 통화 모델' },
		modalities: { input: ['text', 'image'], output: ['text'] },
		pricing: {
			usd: {
				tiers: [
					{ upto: 32000, label: '<=32K', input_price: 2, output_price: 8, cache_read_price: 0.2, cache_write_price: 2.5 },
					{ upto: null, label: '>32K', input_price: 4, output_price: 16, cache_read_price: 0.4, cache_write_price: 5 },
				],
			},
			cny: {
				tiers: [
					{ upto: 32000, label: '<=32K', input_price: 12, output_price: 48, cache_read_price: 1.2, cache_write_price: 15 },
					{ upto: null, label: '>32K', input_price: 24, output_price: 96, cache_read_price: 2.4, cache_write_price: 30 },
				],
			},
		},
	},
	{
		id: 'test-llm-cny-only',
		display_name: 'Test LLM CNY Only',
		vendor: 'bytedance',
		context_window: 1000000,
		max_tokens: 64000,
		released: '2026-06-01',
		modalities: { input: ['text'], output: ['text'] },
		pricing: {
			usd: null,
			cny: {
				tiers: [{ upto: null, input_price: 6, output_price: 30, cache_read_price: 1.2 }],
			},
		},
	},
	{
		id: 'test-llm-usd-only-scheduled',
		display_name: 'Test LLM USD Scheduled',
		vendor: 'deepseek',
		context_window: 128000,
		max_tokens: 8192,
		released: '2026-03-01',
		retired: '2026-12-01',
		modalities: { input: ['text'], output: ['text'] },
		pricing: {
			usd: {
				tiers: [{ upto: null, input_price: 0.5, output_price: 2, cache_read_price: 0.1 }],
				schedule: [{ start: '09:00', end: '12:00', factor: 2, days: [1, 2, 3, 4, 5] }],
			},
			cny: null,
		},
	},
	{
		id: 'test-omni-llm',
		display_name: 'Test Omni LLM',
		vendor: 'openai',
		context_window: 128000,
		max_tokens: 16384,
		modalities: { input: ['text', 'audio', 'image'], output: ['text', 'audio'] },
		pricing: {
			usd: { tiers: [{ upto: null, input_price: 2.5, output_price: 10 }] },
			cny: { tiers: [{ upto: null, input_price: 17.5, output_price: 70 }] },
		},
	},
	{
		id: 'test-image-token',
		display_name: 'Test Image Token',
		vendor: 'openai',
		context_window: 32000,
		max_tokens: 4096,
		modalities: { input: ['text', 'image'], output: ['image'] },
		pricing: {
			usd: {
				image_billing_mode: 'token',
				tiers: [{
					upto: null,
					input_price: 5,
					output_price: 0,
					cache_read_price: 1.25,
					image_input_price: 8,
					image_input_cache_price: 2,
					image_output_price: 30,
				}],
			},
		},
	},
	{
		id: 'test-image-per-image',
		display_name: 'Test Image Per-Image',
		vendor: 'aliyun',
		modalities: { input: ['text'], output: ['image'] },
		pricing: {
			cny: {
				image_billing_mode: 'per_image',
				image: {
					default: 0.2,
					by_size: { '1024x1024': 0.2, '2048x2048': 0.4 },
				},
			},
		},
	},
	{
		id: 'test-asr-per-second',
		display_name: 'Test ASR Per-Second',
		vendor: 'openai',
		modalities: { input: ['audio'], output: ['text'] },
		pricing: {
			usd: {
				audio_billing_mode: 'per_second',
				audio: { price_per_second: 0.0001, minimum_seconds: 1 },
			},
		},
	},
	{
		id: 'test-asr-token',
		display_name: 'Test ASR Token',
		vendor: 'openai',
		modalities: { input: ['audio'], output: ['text'] },
		pricing: {
			usd: {
				audio_billing_mode: 'token',
				tiers: [{ upto: null, input_price: 6, output_price: 10 }],
			},
		},
	},
	{
		id: 'test-tts-per-character',
		display_name: 'Test TTS Per-Character',
		vendor: 'aliyun',
		modalities: { input: ['text'], output: ['audio'] },
		pricing: {
			cny: {
				audio_billing_mode: 'per_character',
				audio: { price_per_character: 0.0002, minimum_characters: 0 },
			},
		},
	},
	{
		id: 'test-embedding',
		display_name: 'Test Embedding',
		vendor: 'openai',
		context_window: 8191,
		max_tokens: null,
		modalities: { input: ['text'], output: ['embedding'] },
		pricing: {
			usd: { tiers: [{ upto: null, input_price: 0.13, output_price: 0 }] },
		},
	},
];

/**
 * Self-contained synthetic provider presets for Gateway unit tests.
 * Covers multi-protocol bases, explicit endpoints, Vertex/Azure placeholders,
 * localized labels, product icons, and referral links.
 */
export const TEST_PROVIDER_PRESETS: readonly StaticProviderImportPresetRow[] = [
	{
		name: 'OpenAI',
		vendor_key: 'openai',
		category: 'model_vendor',
		catalog: {
			links: { platform: 'https://platform.openai.com' },
			i18n: {
				en: { name: 'OpenAI', description: 'Official OpenAI API.' },
				zh: { name: 'OpenAI', description: 'OpenAI 官方接口。' },
				ja: { name: 'OpenAI', description: 'OpenAI 公式 API。' },
				ko: { name: 'OpenAI', description: 'OpenAI 공식 API.' },
			},
		},
		endpoints: {
			openai: { base: 'https://api.openai.com/v1' },
		},
	},
	{
		name: 'Anthropic',
		vendor_key: 'anthropic',
		category: 'model_vendor',
		catalog: {
			links: { platform: 'https://console.anthropic.com' },
			i18n: {
				en: { name: 'Anthropic', description: 'Official Claude API.' },
				zh: { name: 'Anthropic', description: 'Anthropic 官方接口。' },
			},
		},
		endpoints: {
			anthropic: { base: 'https://api.anthropic.com' },
		},
	},
	{
		name: 'MiniMax',
		vendor_key: 'minimax',
		category: 'model_vendor',
		catalog: {
			links: { platform: 'https://platform.minimaxi.com' },
			i18n: {
				en: { name: 'MiniMax', description: 'MiniMax official endpoints.' },
				zh: { name: 'MiniMax', description: 'MiniMax 官方接口。' },
			},
		},
		endpoints: {
			openai: {
				endpoints: {
					chat: 'https://api.minimaxi.com/v1/chat/completions',
					responses: 'https://api.minimaxi.com/v1/responses',
				},
			},
			anthropic: { base: 'https://api.minimaxi.com/anthropic' },
			minimax: { base: 'https://api.minimaxi.com/v1' },
		},
	},
	{
		name: 'Qwen AI Platform (Token Plan)',
		vendor_key: 'aliyun',
		category: 'cloud',
		plan: true,
		icon_key: 'qwen',
		catalog: {
			links: {
				platform: 'https://bailian.console.aliyun.com',
				referral: 'https://www.aliyun.com/benefit?ref=octafuse',
			},
			i18n: {
				en: { name: 'Qwen AI Platform (Token Plan)', description: 'Qwen Token Plan endpoints.' },
				zh: { name: '千问 AI 平台（Token Plan）', description: '千问套餐专用端点。' },
				ja: { name: 'Qwen AI Platform (Token Plan)', description: 'Qwen Token Plan エンドポイント。' },
				ko: { name: 'Qwen AI Platform (Token Plan)', description: 'Qwen Token Plan 엔드포인트.' },
			},
		},
		endpoints: {
			openai: {
				endpoints: {
					chat: 'https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1/chat/completions',
					responses: 'https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1/responses',
				},
			},
			dashscope: {
				endpoints: {
					'audio.transcriptions.multimodal':
						'https://token-plan.maas.qianwenaiapi.com/api/v1/services/aigc/multimodal-generation/generation',
					'images.generations.multimodal':
						'https://token-plan.maas.qianwenaiapi.com/api/v1/services/aigc/multimodal-generation/generation',
					'audio.speech':
						'https://token-plan.maas.qianwenaiapi.com/api/v1/services/audio/tts/SpeechSynthesizer',
					'audio.realtime.inference':
						'wss://token-plan.maas.qianwenaiapi.com/api-ws/v1/inference',
					'audio.realtime.session':
						'wss://token-plan.maas.qianwenaiapi.com/api-ws/v1/realtime',
				},
			},
			anthropic: { base: 'https://token-plan.maas.qianwenaiapi.com/apps/anthropic' },
		},
	},
	{
		name: 'Google Vertex AI',
		vendor_key: 'google',
		category: 'cloud',
		icon_key: 'vertexai',
		catalog: {
			links: { platform: 'https://cloud.google.com/vertex-ai' },
			i18n: {
				en: { name: 'Google Vertex AI', description: 'Vertex AI managed endpoints.' },
				zh: { name: 'Google Vertex AI', description: 'Google Vertex AI 托管端点。' },
			},
		},
		endpoints: {
			openai: {
				endpoints: {
					chat: 'https://aiplatform.googleapis.com/v1/projects/YOUR_PROJECT_ID/locations/global/endpoints/openapi/chat/completions',
				},
			},
			gemini: {
				base: 'https://aiplatform.googleapis.com/v1/projects/YOUR_PROJECT_ID/locations/global/publishers/google/models',
				auth: 'bearer',
			},
		},
	},
	{
		name: 'Azure OpenAI',
		vendor_key: 'azure',
		category: 'cloud',
		catalog: {
			links: { platform: 'https://portal.azure.com' },
			i18n: {
				en: { name: 'Azure OpenAI', description: 'Azure OpenAI v1 endpoint.' },
				zh: { name: 'Azure OpenAI', description: 'Azure OpenAI v1 接口。' },
			},
		},
		endpoints: {
			openai: { base: 'https://YOUR_RESOURCE_NAME.openai.azure.com/openai/v1' },
		},
	},
	{
		name: 'Qiniu Cloud',
		vendor_key: 'qiniu',
		category: 'cloud',
		catalog: {
			links: { platform: 'https://www.qiniu.com' },
		},
		endpoints: {
			gemini: {
				base: 'https://api.qnaigc.com/bypass/vertex/v1/models',
				auth: 'bearer',
			},
		},
	},
];

export const testProviderCatalog = createProviderCatalog(TEST_PROVIDER_PRESETS);

/**
 * Self-contained synthetic remote MCP server presets for Gateway unit tests.
 * Covers keyless, OAuth (with recommended scopes), query template, and static header presets.
 */
export const TEST_MCP_SERVER_PRESETS: readonly StaticMcpServerPresetRow[] = [
	{
		id: 'test-docs',
		slug: 'test-docs',
		category: 'docs',
		url: 'https://mcp.docs.example/mcp',
		auth: { type: 'none' },
		i18n: {
			en: { name: 'Test Docs', description: 'Keyless documentation search.', setup_hint: 'Save and sync directly.' },
			zh: { name: '测试文档', description: '免鉴权文档检索。', setup_hint: '直接保存后同步目录即可。' },
		},
		links: { homepage: 'https://docs.example' },
	},
	{
		id: 'test-oauth',
		slug: 'test-oauth',
		category: 'design',
		url: 'https://apps.design.example/mcp',
		auth: { type: 'oauth', oauth: { recommended_scopes: ['mcp:tools', 'media:generate'] } },
		defaults: { timeout_ms: 60000 },
		i18n: {
			en: { name: 'Test Design', description: 'OAuth design server.', setup_hint: 'Authorize after saving.' },
			zh: { name: '测试设计', description: 'OAuth 上游设计服务。', setup_hint: '保存后按提示完成 OAuth 授权。' },
		},
		links: { homepage: 'https://design.example', docs: 'https://design.example/docs' },
	},
	{
		id: 'test-query',
		slug: 'test-query',
		category: 'search',
		url: 'https://mcp.search.example/mcp/?apiKey={{API_KEY}}',
		url_is_template: true,
		auth: { type: 'query' },
		i18n: {
			en: { name: 'Test Search', description: 'Query-key search server.' },
			zh: { name: '测试搜索', description: '查询参数鉴权搜索服务。' },
		},
	},
	{
		id: 'test-headers',
		slug: 'test-headers',
		category: 'search',
		url: 'https://api.headers.example/mcp',
		auth: { type: 'headers', headers: [{ key: 'Authorization', value_prefix: 'Bearer ', required: true }] },
		i18n: {
			en: { name: 'Test Headers', description: 'Static bearer header server.' },
			zh: { name: '测试请求头', description: '静态请求头鉴权服务。' },
		},
	},
];
