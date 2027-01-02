import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { readRouteCatalogFilters, writeRouteCatalogFilters } from './route-filter-query';
import { fileURLToPath } from 'node:url';
import type { GatewayModel, GatewayModelRoute, GatewayProvider } from '@/lib/types';
import {
	adapterOptionMappingSuffix,
	buildOpenAiAdapterCallSample,
	buildTierPreviews,
	resolveTierInheritance,
	buildTierStrategyDialog,
	buildTierStrategyPatch,
	applyDashScopeAsrRoutePreset,
	applyDashScopeImageRoutePreset,
	applyDashScopeTtsRoutePreset,
	alignRouteScheduleWindowsToCatalog,
	composeCustomParamsJson,
	isRouteConfigurationAvailable,
	buildFormDataFromRoute,
	buildRouteSavePayload,
	buildRoutePriceOverride,
	independentProviderWindows,
	previewRouteBillingFactors,
	catalogScheduleWindowsFromModel,
	formatRoutePriceOverridePreview,
	buildRouteSurfaceCatalog,
	buildRoutesByModel,
	compareRoutesWithinPriorityLayer,
	compatibleAdaptersForRoute,
	alignRouteFormAdapter,
	listAdapterOptionsForModel,
	factorChipClassForValue,
	factorLevelForValue,
	formatFactorMultiplierForChip,
	formatScheduleWindowsHint,
	formatSharedScheduleWindowsHint,
	providerFactorTiming,
	groupScheduleWindows,
	resolveRouteScheduleDisplay,
	scheduleWindowShapeKey,
	hasBasePricingInversion,
	parseCustomParamsForm,
	summarizeRouteCustomParams,
	requestOperationsForModel,
	resolveAdapterOptionKey,
	requestLogProtocolPath,
	requestSurfacePath,
	resolveEffectiveRouteStrategy,
	splitRoutesByProtocolAndRouteGroup,
	SURFACE_PATH_MODEL_PLACEHOLDER,
	upstreamOperationsForProviderModel,
	type RouteModelGroup,
} from './route-utils';
import { getAdapterByOptionKey, listConversionAdapters } from '@octafuse/core/adapters/registry';
import { testProviderCatalog } from '@/lib/catalog/test-catalog-fixtures';
const listStaticProviderImportPresets = testProviderCatalog.listStaticProviderImportPresets;
import { resolveRouteEffectiveFactors } from '@octafuse/core/db/pricing-schedule';
import { EMPTY_ROUTE_FORM } from './types';

function model(overrides: Partial<GatewayModel> = {}): GatewayModel {
	return {
		id: 'model-1',
		display_name: 'Model 1',
		vendor: 'other',
		context_window: 128_000,
		max_tokens: 4096,
		tags: '[]',
		note: null,
		metadata: null,
		created_at: '',
		...overrides,
	};
}

function provider(endpoints: object): GatewayProvider {
	return {
		id: 'provider-1',
		name: 'Provider 1',
		endpoints: JSON.stringify(endpoints),
		note: null,
		created_at: '',
	};
}

describe('request surface path', () => {
	it('maps OpenAI audio operations to their real slash-separated endpoints', () => {
		assert.equal(requestSurfacePath('openai', 'audio.transcriptions', 'audio-model'), '/v1/audio/transcriptions');
		assert.equal(requestSurfacePath('openai', 'audio.speech', 'audio-model'), '/v1/audio/speech');
	});

	it('shows the official-style DashScope realtime WebSocket entries', () => {
		assert.equal(
			requestSurfacePath('dashscope', 'audio.transcriptions.realtime.inference', 'my fun/asr'),
			'/dashscope/api-ws/v1/inference',
		);
	});

	it('uses a model placeholder when the catalog path is not bound to one model', () => {
		assert.equal(
			requestSurfacePath('gemini', 'models.generate'),
			`/v1beta/models/${SURFACE_PATH_MODEL_PLACEHOLDER}:{generateContent|streamGenerateContent}`,
		);
		assert.equal(
			requestSurfacePath('dashscope', 'audio.transcriptions.realtime.inference'),
			'/dashscope/api-ws/v1/inference',
		);
	});

	it('maps DashScope HTTP audio operations to native passthrough endpoints', () => {
		assert.equal(
			requestSurfacePath('dashscope', 'audio.speech', 'cosyvoice-v2'),
			'/dashscope/api/v1/services/audio/tts/SpeechSynthesizer',
		);
		assert.equal(
			requestSurfacePath('dashscope', 'audio.speech.multimodal'),
			'/dashscope/api/v1/services/aigc/multimodal-generation/generation',
		);
		assert.equal(requestSurfacePath('dashscope', 'audio.transcriptions'), '/v1/audio/transcriptions');
		assert.equal(
			requestSurfacePath('dashscope', 'audio.transcriptions.async'),
			'/dashscope/api/v1/services/audio/asr/transcription',
		);
		assert.equal(
			requestSurfacePath('dashscope', 'audio.transcriptions.multimodal'),
			'/dashscope/api/v1/services/aigc/multimodal-generation/generation',
		);
		assert.equal(
			requestSurfacePath('dashscope', 'images.generations.multimodal'),
			'/dashscope/api/v1/services/aigc/multimodal-generation/generation',
		);
	});

	it('compacts Gemini endpoints for request-log rows', () => {
		assert.equal(requestLogProtocolPath('gemini', 'models.generate'), '/v1beta/models');
		assert.equal(requestLogProtocolPath('gemini', 'streamGenerateContent'), '/v1beta/models');
		assert.equal(requestLogProtocolPath('openai', 'chat'), '/v1/chat/completions');
		assert.equal(
			requestLogProtocolPath('dashscope', 'audio.speech'),
			'/dashscope/api/v1/services/audio/tts/SpeechSynthesizer',
		);
	});
});

describe('route form capability filters', () => {
	it('builds DashScope TTS presets for both public modes', () => {
		const nonRealtime = applyDashScopeTtsRoutePreset(EMPTY_ROUTE_FORM, 'nonrealtime');
		assert.deepEqual(
			{
				requestProtocol: nonRealtime.request_protocol,
				requestOperation: nonRealtime.request_operation,
				upstreamProtocol: nonRealtime.upstream_protocol,
				upstreamOperation: nonRealtime.upstream_operation,
				adapter: nonRealtime.adapter,
			},
			{
				requestProtocol: 'openai',
				requestOperation: 'audio.speech',
				upstreamProtocol: 'dashscope',
				upstreamOperation: 'audio.speech',
				adapter: 'dashscope-tts-speech',
			},
		);

		const realtime = applyDashScopeTtsRoutePreset(EMPTY_ROUTE_FORM, 'realtime');
		assert.deepEqual(
			{
				requestProtocol: realtime.request_protocol,
				requestOperation: realtime.request_operation,
				upstreamProtocol: realtime.upstream_protocol,
				upstreamOperation: realtime.upstream_operation,
				adapter: realtime.adapter,
			},
			{
				requestProtocol: 'dashscope',
				requestOperation: 'audio.speech.realtime.inference',
				upstreamProtocol: 'dashscope',
				upstreamOperation: 'audio.speech.realtime.inference',
				adapter: 'passthrough',
			},
		);
	});

	it('builds DashScope ASR presets for convert, passthrough and filetrans', () => {
		const convert = applyDashScopeAsrRoutePreset(EMPTY_ROUTE_FORM, 'flash-convert');
		assert.deepEqual(
			{
				requestProtocol: convert.request_protocol,
				requestOperation: convert.request_operation,
				upstreamProtocol: convert.upstream_protocol,
				upstreamOperation: convert.upstream_operation,
				adapter: convert.adapter,
			},
			{
				requestProtocol: 'openai',
				requestOperation: 'audio.transcriptions',
				upstreamProtocol: 'dashscope',
				upstreamOperation: 'audio.transcriptions.multimodal',
				adapter: 'dashscope-asr-qwen-audio-file',
			},
		);
		const passthrough = applyDashScopeAsrRoutePreset(EMPTY_ROUTE_FORM, 'flash-passthrough');
		assert.equal(passthrough.request_protocol, 'dashscope');
		assert.equal(passthrough.request_operation, 'audio.transcriptions.multimodal');
		assert.equal(passthrough.adapter, 'passthrough');
		const filetrans = applyDashScopeAsrRoutePreset(EMPTY_ROUTE_FORM, 'filetrans');
		assert.equal(filetrans.upstream_operation, 'audio.transcriptions.async');
		assert.equal(filetrans.adapter, 'dashscope-asr-qwen-audio-file-async');
	});

	it('wires qwen-audio-3.0-asr-flash on Token Plan to convert and passthrough, not filetrans', () => {
		const qwenTokenPlan = listStaticProviderImportPresets().find(
			(row) => row.name === 'Qwen AI Platform (Token Plan)',
		);
		assert.ok(qwenTokenPlan);
		const asr = model({
			id: 'qwen-audio-3.0-asr-flash',
			pricing_profile: JSON.stringify({
				audio_billing_mode: 'per_second',
				audio: { price_per_second: 0.0001 },
			}),
		});
		assert.deepEqual(
			upstreamOperationsForProviderModel(
				provider(qwenTokenPlan.endpoints),
				asr,
				'dashscope',
				'qwen-audio-3.0-asr-flash',
			),
			['audio.transcriptions.multimodal', 'audio.transcriptions.realtime.inference'],
		);
		assert.equal(
			applyDashScopeAsrRoutePreset(EMPTY_ROUTE_FORM, 'flash-convert').adapter,
			'dashscope-asr-qwen-audio-file',
		);
		assert.equal(applyDashScopeAsrRoutePreset(EMPTY_ROUTE_FORM, 'flash-passthrough').adapter, 'passthrough');
	});

	it('builds DashScope image presets for Qwen and Wan families', () => {
		const qwen = applyDashScopeImageRoutePreset(EMPTY_ROUTE_FORM, 'qwen');
		assert.deepEqual(
			{
				requestProtocol: qwen.request_protocol,
				requestOperation: qwen.request_operation,
				upstreamProtocol: qwen.upstream_protocol,
				upstreamOperation: qwen.upstream_operation,
				adapter: qwen.adapter,
			},
			{
				requestProtocol: 'openai',
				requestOperation: 'images.generations',
				upstreamProtocol: 'dashscope',
				upstreamOperation: 'images.generations.multimodal',
				adapter: 'dashscope-image-qwen',
			},
		);
		const wan = applyDashScopeImageRoutePreset(EMPTY_ROUTE_FORM, 'wan');
		assert.equal(wan.adapter, 'dashscope-image-wan');
		assert.equal(wan.upstream_operation, 'images.generations.multimodal');
	});

	it('limits public operations by model modality', () => {
		assert.deepEqual(requestOperationsForModel(model(), 'openai'), ['chat', 'responses']);
		const imageModel = model({
			input_modalities: '["text","image"]',
			output_modalities: '["image"]',
		});
		assert.deepEqual(requestOperationsForModel(imageModel, 'openai'), ['images.generations', 'images.edits']);
		assert.deepEqual(requestOperationsForModel(imageModel, 'gemini', 'gemini-3.1-flash-image'), [
			'models.generate',
		]);
		assert.equal(
			resolveAdapterOptionKey(
				{
					...EMPTY_ROUTE_FORM,
					adapter: 'passthrough',
					request_protocol: 'gemini',
					request_operation: 'models.generate',
					upstream_protocol: 'gemini',
					upstream_operation: 'models.generate',
				},
				'image',
			),
			'passthrough:gemini:models.generate:image',
		);
		assert.equal(
			resolveAdapterOptionKey(
				{
					...EMPTY_ROUTE_FORM,
					adapter: 'passthrough',
					request_protocol: 'gemini',
					request_operation: 'models.generate',
					upstream_protocol: 'gemini',
					upstream_operation: 'models.generate',
				},
				'llm',
			),
			'passthrough:gemini:models.generate',
		);
		assert.equal(
			resolveAdapterOptionKey(
				{
					...EMPTY_ROUTE_FORM,
					adapter: 'passthrough',
					request_protocol: 'dashscope',
					request_operation: 'audio.speech',
					upstream_protocol: 'dashscope',
					upstream_operation: 'audio.speech',
				},
				'tts',
				'qwen-audio-3.1-tts-flash',
			),
			'passthrough:dashscope:audio.speech:qwen-audio',
		);
		assert.equal(
			resolveAdapterOptionKey(
				{
					...EMPTY_ROUTE_FORM,
					adapter: 'passthrough',
					request_protocol: 'dashscope',
					request_operation: 'audio.speech',
					upstream_protocol: 'dashscope',
					upstream_operation: 'audio.speech',
				},
				'tts',
				'cosyvoice-v3-flash',
			),
			'passthrough:dashscope:audio.speech:cosyvoice',
		);
		const geminiOptions = listAdapterOptionsForModel(
			imageModel,
			provider({ gemini: { base: 'https://generativelanguage.googleapis.com/v1beta/models' } }),
			'gemini-3.1-flash-image',
		);
		assert.equal(
			geminiOptions.options.some(
				(option) =>
					option.descriptor.optionKey === 'passthrough:gemini:models.generate:image' &&
					option.modelMatch === 'match',
			),
			true,
		);
		const geminiOnly = provider({
			gemini: { base: 'https://generativelanguage.googleapis.com/v1beta/models' },
		});
		const misaligned = alignRouteFormAdapter(
			{
				...EMPTY_ROUTE_FORM,
				adapter: 'passthrough',
				request_protocol: 'openai',
				request_operation: 'images.generations',
				upstream_protocol: 'gemini',
				upstream_operation: 'models.generate',
				provider_model_name: 'gemini-nano-banana-2.1',
			},
			imageModel,
			geminiOnly,
		);
		assert.equal(misaligned.request_protocol, 'gemini');
		assert.equal(misaligned.request_operation, 'models.generate');
		assert.equal(misaligned.upstream_protocol, 'gemini');
		assert.equal(misaligned.upstream_operation, 'models.generate');
		assert.equal(misaligned.adapter, 'passthrough');
		assert.equal(
			resolveAdapterOptionKey(misaligned, 'image'),
			'passthrough:gemini:models.generate:image',
		);
		const openaiPassthrough = {
			...EMPTY_ROUTE_FORM,
			adapter: 'passthrough',
			request_protocol: 'openai' as const,
			request_operation: 'images.generations',
			upstream_protocol: 'openai' as const,
			upstream_operation: 'images.generations',
			provider_model_name: 'gpt-image-2',
		};
		const kept = alignRouteFormAdapter(
			openaiPassthrough,
			imageModel,
			provider({ openai: { base: 'https://api.openai.com/v1' } }),
		);
		assert.equal(kept, openaiPassthrough);
		const alreadyGemini = {
			...EMPTY_ROUTE_FORM,
			adapter: 'passthrough',
			request_protocol: 'gemini' as const,
			request_operation: 'models.generate',
			upstream_protocol: 'gemini' as const,
			upstream_operation: 'models.generate',
			provider_model_name: 'gemini-nano-banana-2.1',
		};
		assert.equal(alignRouteFormAdapter(alreadyGemini, imageModel, geminiOnly), alreadyGemini);
		assert.deepEqual(
			requestOperationsForModel(
				model({
					input_modalities: '["audio"]',
					output_modalities: '["text"]',
					pricing_profile: JSON.stringify({
						audio_billing_mode: 'per_second',
						audio: { price_per_second: 0.0001, minimum_seconds: 1 },
					}),
				}),
				'openai',
			),
			['audio.transcriptions'],
		);
		assert.deepEqual(
			requestOperationsForModel(
				model({
					pricing_profile: JSON.stringify({
						audio_billing_mode: 'per_second',
						audio: { price_per_second: 0.0001 },
					}),
				}),
				'dashscope',
			),
			[
				'audio.transcriptions.multimodal',
				'audio.transcriptions.realtime.inference',
				'audio.transcriptions.realtime.session',
				'audio.transcriptions.async',
			],
		);
		assert.deepEqual(
			requestOperationsForModel(
				model({
					pricing_profile: JSON.stringify({
						audio_billing_mode: 'per_second',
						audio: { price_per_second: 0.0001 },
					}),
				}),
				'dashscope',
				'fun-asr-realtime',
			),
			[
				'audio.transcriptions.multimodal',
				'audio.transcriptions.realtime.inference',
				'audio.transcriptions.async',
			],
		);
		assert.deepEqual(
			requestOperationsForModel(
				model({
					pricing_profile: JSON.stringify({
						audio_billing_mode: 'per_second',
						audio: { price_per_second: 0.0001 },
					}),
				}),
				'dashscope',
				'qwen3-asr-flash-realtime',
			),
			[
				'audio.transcriptions.multimodal',
				'audio.transcriptions.realtime.session',
				'audio.transcriptions.async',
			],
		);
		assert.deepEqual(
			requestOperationsForModel(
				model({
					input_modalities: '["text"]',
					output_modalities: '["audio"]',
					pricing_profile: JSON.stringify({
						audio_billing_mode: 'per_character',
						audio: { price_per_character: 0.0001 },
					}),
				}),
				'openai',
			),
			['audio.speech'],
		);
		assert.deepEqual(
			requestOperationsForModel(
				model({
					pricing_profile: JSON.stringify({
						audio_billing_mode: 'per_character',
						audio: { price_per_character: 0.0001 },
					}),
				}),
				'dashscope',
			),
			[
				'audio.speech.realtime.inference',
				'audio.speech',
				'audio.speech.stream',
				'audio.speech.multimodal',
				'audio.speech.realtime.session',
			],
		);
	});

	it('intersects provider endpoint capabilities with the model modality', () => {
		const baseProvider = provider({
			openai: { base: 'https://example.com/v1' },
		});
		assert.deepEqual(upstreamOperationsForProviderModel(baseProvider, model(), 'openai'), [
			'chat',
			'responses',
		]);
		assert.deepEqual(
			upstreamOperationsForProviderModel(
				baseProvider,
				model({
					input_modalities: '["text","image"]',
					output_modalities: '["image"]',
				}),
				'openai',
			),
			['images.generations', 'images.edits'],
		);

		const endpointOnlyProvider = provider({
			openai: {
				endpoints: {
					'images.edits': 'https://example.com/v1/images/edits',
				},
			},
		});
		assert.deepEqual(
			upstreamOperationsForProviderModel(
				endpointOnlyProvider,
				model({
					input_modalities: '["text","image"]',
					output_modalities: '["image"]',
				}),
				'openai',
			),
			['images.edits'],
		);
	});

	it('maps DashScope endpoint capabilities to explicit audio route operations', () => {
		const dashScope = provider({
			dashscope: { base: 'https://dashscope.aliyuncs.com/api/v1' },
		});
		const asr = model({
			pricing_profile: JSON.stringify({
				audio_billing_mode: 'per_second',
				audio: { price_per_second: 0.0001 },
			}),
		});
		assert.deepEqual(upstreamOperationsForProviderModel(dashScope, asr, 'dashscope'), [
			'audio.transcriptions.multimodal',
			'audio.transcriptions.async',
			'audio.transcriptions.realtime.inference',
			'audio.transcriptions.realtime.session',
		]);
		assert.deepEqual(
			upstreamOperationsForProviderModel(dashScope, asr, 'dashscope', 'fun-asr-realtime'),
			['audio.transcriptions.multimodal', 'audio.transcriptions.async', 'audio.transcriptions.realtime.inference'],
		);

		const tts = model({
			pricing_profile: JSON.stringify({
				audio_billing_mode: 'per_character',
				audio: { price_per_character: 0.0001 },
			}),
		});
		assert.deepEqual(upstreamOperationsForProviderModel(dashScope, tts, 'dashscope'), [
			'audio.speech',
			'audio.speech.stream',
			'audio.speech.multimodal',
			'audio.speech.realtime.inference',
			'audio.speech.realtime.session',
		]);

		const image = model({
			input_modalities: '["text","image"]',
			output_modalities: '["image"]',
		});
		assert.deepEqual(upstreamOperationsForProviderModel(dashScope, image, 'dashscope'), [
			'images.generations.multimodal',
		]);
	});

	it('only offers adapters that exactly match the selected topology', () => {
		assert.deepEqual(
			compatibleAdaptersForRoute({
				request_protocol: 'openai',
				request_operation: 'audio.transcriptions',
				upstream_protocol: 'dashscope',
				upstream_operation: 'audio.transcriptions.multimodal',
			}),
			['dashscope-asr-qwen-file', 'dashscope-asr-qwen-audio-file', 'dashscope-asr-fun-file'],
		);
		assert.deepEqual(
			compatibleAdaptersForRoute({
				request_protocol: 'openai',
				request_operation: 'audio.speech',
				upstream_protocol: 'dashscope',
				upstream_operation: 'audio.speech.multimodal',
			}),
			['dashscope-tts-qwen', 'dashscope-tts-minimax'],
		);
		assert.deepEqual(
			compatibleAdaptersForRoute({
				request_protocol: 'openai',
				request_operation: 'audio.transcriptions',
				upstream_protocol: 'dashscope',
				upstream_operation: 'audio.transcriptions.async',
			}),
			[
				'dashscope-asr-qwen-file-async',
				'dashscope-asr-qwen-audio-file-async',
				'dashscope-asr-fun-async',
				'dashscope-asr-paraformer-async',
			],
		);
		assert.deepEqual(
			compatibleAdaptersForRoute({
				request_protocol: 'openai',
				request_operation: 'audio.transcriptions',
				upstream_protocol: 'minimax',
				upstream_operation: 'audio.transcriptions',
			}),
			['minimax-asr-file'],
		);
		assert.deepEqual(
			compatibleAdaptersForRoute({
				request_protocol: 'openai',
				request_operation: 'images.generations',
				upstream_protocol: 'dashscope',
				upstream_operation: 'images.generations.multimodal',
			}),
			['dashscope-image-qwen', 'dashscope-image-wan'],
		);
	});

	it('builds dropdown mapping suffixes from the registry', () => {
		const passthrough = getAdapterByOptionKey('passthrough:openai:audio.transcriptions');
		assert.ok(passthrough);
		assert.equal(adapterOptionMappingSuffix(passthrough), ' · openai/audio.transcriptions');

		const syncAsr = getAdapterByOptionKey('dashscope-asr-qwen-audio-file');
		assert.ok(syncAsr);
		assert.equal(
			adapterOptionMappingSuffix(syncAsr),
			' · openai/audio.transcriptions → dashscope/audio.transcriptions.multimodal',
		);

		const asyncAsr = getAdapterByOptionKey('dashscope-asr-qwen-audio-file-async');
		assert.ok(asyncAsr);
		assert.equal(
			adapterOptionMappingSuffix(asyncAsr),
			' · openai/audio.transcriptions → dashscope/audio.transcriptions.async',
		);

		const tts = getAdapterByOptionKey('dashscope-tts-qwen');
		assert.ok(tts);
		assert.equal(
			adapterOptionMappingSuffix(tts),
			' · openai/audio.speech → dashscope/audio.speech.multimodal',
		);
	});

	function visibleAdapterKeys(
		listed: ReturnType<typeof listAdapterOptionsForModel>,
		providerModelName = 'named',
	): string[] {
		return listed.options
			.filter((option) => {
				if (!option.available) return false;
				if (!providerModelName.trim() || listed.modelUnrecognized) return true;
				return option.modelMatch !== 'mismatch';
			})
			.map((option) => option.descriptor.optionKey)
			.sort();
	}

	it('does not treat another protocol capability as satisfying this adapter', () => {
		const dashscopeOnly = provider({
			dashscope: { base: 'https://dashscope.aliyuncs.com/api/v1' },
		});
		const asr = model({
			pricing_profile: JSON.stringify({
				audio_billing_mode: 'per_second',
				audio: { price_per_second: 0.0001 },
			}),
		});
		const listed = listAdapterOptionsForModel(asr, dashscopeOnly, 'qwen3-asr-flash');
		assert.equal(
			listed.options.find((option) => option.descriptor.optionKey === 'passthrough:openai:audio.transcriptions')
				?.available,
			false,
		);
		assert.equal(
			listed.options.find((option) => option.descriptor.optionKey === 'passthrough:minimax:audio.transcriptions')
				?.available,
			false,
		);
		assert.equal(listed.modelUnrecognized, false);
		assert.deepEqual(visibleAdapterKeys(listed), [
			'dashscope-asr-qwen-file',
			'passthrough:dashscope:audio.transcriptions.multimodal:qwen3',
		]);
	});

	it('filters Token Plan TTS adapters to CosyVoice and Qwen-Audio families', () => {
		const qwenTokenPlan = listStaticProviderImportPresets().find(
			(row) => row.name === 'Qwen AI Platform (Token Plan)',
		);
		assert.ok(qwenTokenPlan);
		const tts = model({
			id: 'qwen-audio-3.0-tts-plus',
			pricing_profile: JSON.stringify({
				audio_billing_mode: 'per_character',
				audio: { price_per_character: 0.0001 },
			}),
		});
		const listed = listAdapterOptionsForModel(
			tts,
			provider(qwenTokenPlan.endpoints),
			'qwen-audio-3.0-tts-plus',
		);
		assert.equal(listed.modelUnrecognized, false);
		assert.equal(
			listed.options.find((option) => option.descriptor.optionKey === 'passthrough:openai:audio.speech')
				?.available,
			false,
		);
		assert.deepEqual(visibleAdapterKeys(listed), [
			'dashscope-tts-qwen-audio',
			'passthrough:dashscope:audio.speech.stream:qwen-audio',
			'passthrough:dashscope:audio.speech:qwen-audio',
		]);
	});

	it('keeps MiniMax file transcription adapters and hides other protocols', () => {
		const minimax = listStaticProviderImportPresets().find((row) => row.name === 'MiniMax');
		assert.ok(minimax);
		const asr = model({
			pricing_profile: JSON.stringify({
				audio_billing_mode: 'per_second',
				audio: { price_per_second: 0.0001 },
			}),
		});
		const listed = listAdapterOptionsForModel(asr, provider(minimax.endpoints), 'asr-1.0');
		assert.equal(listed.modelUnrecognized, false);
		assert.equal(
			listed.options.find((option) => option.descriptor.optionKey === 'passthrough:openai:audio.transcriptions')
				?.available,
			false,
		);
		assert.deepEqual(visibleAdapterKeys(listed), [
			'minimax-asr-file',
			'passthrough:minimax:audio.transcriptions',
		]);
	});

	it('offers MiniMax speech passthrough for native speech models', () => {
		const minimax = listStaticProviderImportPresets().find((row) => row.name === 'MiniMax');
		assert.ok(minimax);
		const speech = model({
			id: 'minimax-speech-2.8-turbo',
			pricing_profile: JSON.stringify({
				audio_billing_mode: 'per_character',
				audio: { price_per_character: 0.0002 },
			}),
			output_modalities: JSON.stringify(['audio']),
		});
		const listed = listAdapterOptionsForModel(speech, provider(minimax.endpoints), 'speech-2.8-turbo');
		assert.equal(listed.modelUnrecognized, false);
		assert.deepEqual(visibleAdapterKeys(listed), [
			'minimax-tts',
			'passthrough:minimax:audio.speech',
		]);
		assert.deepEqual(
			upstreamOperationsForProviderModel(provider(minimax.endpoints), speech, 'minimax', 'speech-2.8-turbo'),
			['audio.speech'],
		);
	});

	it('offers MiniMax image passthrough for image-01 models', () => {
		const minimax = listStaticProviderImportPresets().find((row) => row.name === 'MiniMax');
		assert.ok(minimax);
		const image = model({
			id: 'minimax-image-01',
			pricing_profile: JSON.stringify({
				image_billing_mode: 'per_image',
				image: { default: 0.025 },
			}),
			output_modalities: JSON.stringify(['image']),
		});
		const listed = listAdapterOptionsForModel(image, provider(minimax.endpoints), 'image-01');
		assert.equal(listed.modelUnrecognized, false);
		assert.deepEqual(visibleAdapterKeys(listed), [
			'minimax-image',
			'passthrough:minimax:images.generations.legacy',
		]);
	});

	it('prefers MiniMax modern image adapters over minimax protocol and isolates legacy minimax-image', () => {
		const minimaxNative = provider({
			openai: {
				endpoints: {
					chat: 'https://api.minimax.cn/v1/chat/completions',
					responses: 'https://api.minimax.cn/v1/responses',
				},
			},
			minimax: { base: 'https://api.minimax.cn/v1' },
		});
		const h3Model = model({
			id: 'minimax-h3-image',
			pricing_profile: JSON.stringify({
				image_billing_mode: 'token',
				tiers: [{ upto: null, input_price: 2.3, output_price: 0, image_input_price: 1.5, image_output_price: 3.8 }],
			}),
			input_modalities: JSON.stringify(['text', 'image']),
			output_modalities: JSON.stringify(['image']),
		});
		for (const modelName of ['MiniMax-H3-Image', 'MiniMax-H3-Image-Highspeed']) {
			const listed = listAdapterOptionsForModel(h3Model, minimaxNative, modelName);
			assert.equal(listed.modelUnrecognized, false);
			assert.deepEqual(visibleAdapterKeys(listed, modelName), [
				'minimax-image-edit',
				'minimax-image-generation',
				'passthrough:minimax:images.edits',
				'passthrough:minimax:images.generations',
			]);
			const aligned = alignRouteFormAdapter(
				{
					...EMPTY_ROUTE_FORM,
					adapter: 'minimax-image',
					request_protocol: 'openai',
					request_operation: 'images.generations',
					upstream_protocol: 'minimax',
					upstream_operation: 'images.generations.legacy',
					provider_model_name: modelName,
				},
				h3Model,
				minimaxNative,
			);
			assert.equal(aligned.adapter, 'passthrough');
			assert.equal(aligned.request_protocol, 'minimax');
			assert.equal(aligned.request_operation, 'images.generations');
			assert.equal(aligned.upstream_protocol, 'minimax');
			assert.equal(aligned.upstream_operation, 'images.generations');

			const keptOpenAiAdapter = alignRouteFormAdapter(
				{
					...EMPTY_ROUTE_FORM,
					adapter: 'minimax-image-generation',
					request_protocol: 'openai',
					request_operation: 'images.generations',
					upstream_protocol: 'minimax',
					upstream_operation: 'images.generations',
					provider_model_name: modelName,
				},
				h3Model,
				minimaxNative,
			);
			assert.equal(keptOpenAiAdapter.adapter, 'minimax-image-generation');
			assert.equal(keptOpenAiAdapter.upstream_protocol, 'minimax');
			assert.equal(keptOpenAiAdapter.upstream_operation, 'images.generations');
		}

		const xaiProvider = provider({
			openai: {
				endpoints: {
					chat: 'https://api.x.ai/v1/chat/completions',
					responses: 'https://api.x.ai/v1/responses',
					'images.generations': 'https://api.x.ai/v1/images/generations',
					'images.edits': 'https://api.x.ai/v1/images/edits',
				},
			},
		});
		const xaiModel = model({
			id: 'grok-imagine-image-2.0',
			pricing_profile: JSON.stringify({
				image_billing_mode: 'per_image',
				tiers: [{ upto: null, input_price: 0, output_price: 0, image_price: 0.02 }],
			}),
			input_modalities: JSON.stringify(['text', 'image']),
			output_modalities: JSON.stringify(['image']),
		});
		const xaiListed = listAdapterOptionsForModel(xaiModel, xaiProvider, 'grok-imagine-image-2.0');
		assert.equal(xaiListed.modelUnrecognized, false);
		assert.deepEqual(visibleAdapterKeys(xaiListed, 'grok-imagine-image-2.0'), [
			'xai-image',
			'xai-image-edit',
		]);
		const xaiAligned = alignRouteFormAdapter(
			{
				...EMPTY_ROUTE_FORM,
				adapter: 'passthrough',
				request_protocol: 'openai',
				request_operation: 'images.generations',
				upstream_protocol: 'openai',
				upstream_operation: 'images.generations',
				provider_model_name: 'grok-imagine-image-2.0',
			},
			xaiModel,
			xaiProvider,
		);
		assert.equal(xaiAligned.adapter, 'xai-image');
		assert.equal(xaiAligned.request_protocol, 'openai');
		assert.equal(xaiAligned.upstream_protocol, 'openai');

		const legacyListed = listAdapterOptionsForModel(h3Model, minimaxNative, 'image-01');
		assert.equal(legacyListed.modelUnrecognized, false);
		assert.deepEqual(visibleAdapterKeys(legacyListed, 'image-01'), [
			'minimax-image',
			'passthrough:minimax:images.generations.legacy',
		]);
		const legacyAligned = alignRouteFormAdapter(
			{
				...EMPTY_ROUTE_FORM,
				adapter: 'passthrough',
				request_protocol: 'openai',
				request_operation: 'images.generations',
				upstream_protocol: 'openai',
				upstream_operation: 'images.generations',
				provider_model_name: 'image-01',
			},
			h3Model,
			minimaxNative,
		);
		assert.equal(legacyAligned.adapter, 'passthrough');
		assert.equal(legacyAligned.request_protocol, 'minimax');
		assert.equal(legacyAligned.upstream_protocol, 'minimax');
		assert.equal(legacyAligned.upstream_operation, 'images.generations.legacy');
	});

	it('offers only native DashScope passthrough for Qwen Audio Understanding', () => {
		const id = 'qwen-audio-3.1-understanding';
		const understanding = model({
			id,
			input_modalities: '["audio","text"]',
			output_modalities: '["text"]',
			pricing_profile: JSON.stringify({
				audio_billing_mode: 'token',
				tiers: [{ upto: null, input_price: 6, output_price: 2.7 }],
			}),
		});
		const dashscope = provider({ dashscope: { base: 'https://dashscope.aliyuncs.com/api/v1' } });
		const listed = listAdapterOptionsForModel(understanding, dashscope, id);
		assert.equal(listed.modelUnrecognized, false);
		assert.deepEqual(visibleAdapterKeys(listed), ['passthrough:dashscope:audio.transcriptions.multimodal:qwen-audio']);
	});

	it('shows every available adapter when the provider model name matches no rule', () => {
		const dashscope = provider({
			dashscope: { base: 'https://dashscope.aliyuncs.com/api/v1' },
		});
		const asr = model({
			pricing_profile: JSON.stringify({
				audio_billing_mode: 'per_second',
				audio: { price_per_second: 0.0001 },
			}),
		});
		const listed = listAdapterOptionsForModel(asr, dashscope, 'brand-new-asr');
		assert.equal(listed.modelUnrecognized, true);
		assert.deepEqual(visibleAdapterKeys(listed), [
			'dashscope-asr-fun-async',
			'dashscope-asr-fun-file',
			'dashscope-asr-paraformer-async',
			'dashscope-asr-qwen-audio-file',
			'dashscope-asr-qwen-audio-file-async',
			'dashscope-asr-qwen-file',
			'dashscope-asr-qwen-file-async',
			'passthrough:dashscope:audio.transcriptions.async:fun',
			'passthrough:dashscope:audio.transcriptions.async:paraformer',
			'passthrough:dashscope:audio.transcriptions.async:qwen-audio',
			'passthrough:dashscope:audio.transcriptions.async:qwen3',
			'passthrough:dashscope:audio.transcriptions.multimodal:fun',
			'passthrough:dashscope:audio.transcriptions.multimodal:qwen-audio',
			'passthrough:dashscope:audio.transcriptions.multimodal:qwen3',
			'passthrough:dashscope:audio.transcriptions.realtime.inference:fun',
			'passthrough:dashscope:audio.transcriptions.realtime.inference:paraformer',
			'passthrough:dashscope:audio.transcriptions.realtime.inference:qwen-audio',
			'passthrough:dashscope:audio.transcriptions.realtime.session',
		]);

		const unnamed = listAdapterOptionsForModel(asr, dashscope, '  ');
		assert.equal(unnamed.modelUnrecognized, false);
		assert.ok(unnamed.options.every((option) => option.modelMatch === 'generic'));
	});
});

describe('route factor presentation', () => {
	it('classifies distance from the catalog baseline', () => {
		assert.equal(factorLevelForValue(Number.NaN), 'invalid');
		assert.equal(factorLevelForValue(-1), 'invalid');
		assert.equal(factorLevelForValue(0), 'zero');
		assert.equal(factorLevelForValue(0.79), 'veryLow');
		assert.equal(factorLevelForValue(0.8), 'low');
		assert.equal(factorLevelForValue(0.95), 'baseline');
		assert.equal(factorLevelForValue(1.05), 'baseline');
		assert.equal(factorLevelForValue(1.06), 'high');
		assert.equal(factorLevelForValue(1.2), 'high');
		assert.equal(factorLevelForValue(1.21), 'veryHigh');
	});

	it('uses different low-factor semantics for charged price and metered cost', () => {
		assert.match(factorChipClassForValue(0.9, 'charged'), /bg-sky-100/);
		assert.match(factorChipClassForValue(0.9, 'metered'), /bg-emerald-100/);
		assert.match(factorChipClassForValue(0.5, 'charged'), /bg-orange-100/);
		assert.match(factorChipClassForValue(0.5, 'metered'), /bg-emerald-200/);
		assert.match(factorChipClassForValue(1, 'charged'), /bg-zinc-100/);
		assert.match(factorChipClassForValue(1.1, 'metered'), /bg-amber-100/);
		assert.match(factorChipClassForValue(1.5, 'metered'), /bg-rose-100/);
	});

	it('flags a base-price inversion only when charged is below metered', () => {
		assert.equal(hasBasePricingInversion(0.9, 1), true);
		assert.equal(hasBasePricingInversion(1, 1), false);
		assert.equal(hasBasePricingInversion(1.1, 1), false);
		assert.equal(hasBasePricingInversion(Number.NaN, 1), false);
	});

	it('drops trailing zeros on chip multipliers', () => {
		assert.equal(formatFactorMultiplierForChip(1), '×1');
		assert.equal(formatFactorMultiplierForChip(0), '×0');
		assert.equal(formatFactorMultiplierForChip(1.9), '×1.9');
		assert.equal(formatFactorMultiplierForChip(0.75), '×0.75');
	});
});

describe('priority strategy editor', () => {
	const policy = JSON.stringify({
		rules: {
			'openai:default': { strategy: 'weighted_random' },
			'openai.chat:default': { strategy: 'weight_priority' },
		},
	});
	const [section] = splitRoutesByProtocolAndRouteGroup([route()]);
	const chat = { ...section, requestOperation: 'chat' };

	it('keeps other priorities and only submits tier overrides', () => {
		const dialog = buildTierStrategyDialog('Demo', {
			...chat,
			poolId: 'p1',
			poolStrategy: 'weighted_round_robin',
			poolTierStrategies: JSON.stringify({ 0: 'weighted_random', 10: 'weight_priority' }),
		}, 0, policy, 'hash_affinity');
		assert.equal(resolveTierInheritance(dialog).strategy, 'weighted_round_robin');
		assert.equal(resolveTierInheritance(dialog).source, 'pool');
		assert.equal(dialog.savedOverride, 'weighted_random');
		assert.deepEqual(buildTierStrategyPatch(dialog, 'hash_affinity'), {
			tier_strategies: { 0: 'hash_affinity', 10: 'weight_priority' },
		});
		assert.deepEqual(buildTierStrategyPatch(dialog, ''), { tier_strategies: { 10: 'weight_priority' } });
	});

	it('clears the last override and inherits the operation rule before the protocol rule', () => {
		const dialog = buildTierStrategyDialog('Demo', {
			...chat,
			poolId: 'p1',
			poolTierStrategies: JSON.stringify({ 1: 'hash_affinity' }),
		}, 1, policy, null);
		assert.deepEqual(buildTierStrategyPatch(dialog, ''), { tier_strategies: null });
		assert.equal(resolveTierInheritance(dialog).strategy, 'weight_priority');
		assert.equal(resolveTierInheritance(dialog).source, 'modelOperation');
	});

	it('distinguishes a saved override from the same strategy inherited from global config', () => {
		const pool = { ...chat, poolId: 'p1', poolTierStrategies: JSON.stringify({ 10: 'hash_affinity' }) };
		const pinned = buildTierStrategyDialog('Demo', pool, 10, null, 'hash_affinity');
		const inherited = buildTierStrategyDialog('Demo', pool, 0, null, 'hash_affinity');
		assert.equal(resolveTierInheritance(pinned).source, 'global');
		assert.equal(pinned.savedOverride, 'hash_affinity');
		assert.equal(resolveTierInheritance(inherited).strategy, pinned.savedOverride);
		assert.equal(inherited.savedOverride, '');
	});

	it('preserves the read-only protocol preview for a legacy route without a pool', () => {
		const dialog = buildTierStrategyDialog('Demo', chat, 1, policy, 'hash_affinity');
		assert.equal(dialog.poolId, null);
		assert.equal(dialog.savedOverride, '');
		assert.equal(resolveTierInheritance(dialog).source, 'modelProtocol');
		assert.equal(resolveTierInheritance(dialog).strategy, 'weighted_random');
		assert.equal(resolveEffectiveRouteStrategy({
			routePolicyRaw: policy, protocol: 'openai', requestOperation: 'chat', routeGroup: 'default',
		}).strategy, 'weight_priority');
	});
});

describe('buildTierPreviews', () => {
	it('uses the unfiltered tier in source order, including separate targets for one provider', () => {
		const visible = route({ route_pool_id: 'pool', priority: 10, weight: 2, route_group: 'pro' });
		const [section] = splitRoutesByProtocolAndRouteGroup([visible]);
		const dialog = buildTierStrategyDialog('Demo', section, 10, null, null);
		const providers = new Map([
			['p1', { id: 'p1', name: 'Account' }],
			['off', { id: 'off', name: 'Disabled', status: 'disabled' }],
		]);
		const preview = buildTierPreviews(dialog, [
			visible,
			{ ...visible, id: 'r2', provider_id: 'p2', provider_name: 'Snapshot', weight: 5 },
			{ ...visible, id: 'r3', provider_model_name: 'other', weight: 3 },
			{ ...visible, id: 'r4', priority: 0 },
			{ ...visible, id: 'r5', route_pool_id: 'other' },
			{ ...visible, id: 'r6', status: 'inactive' },
			{ ...visible, id: 'r7', provider_id: 'off' },
		], providers)[0].tier;
		assert.deepEqual(preview, {
			modelId: 'm1', protocol: 'openai', routeGroup: 'pro',
			targets: [
				{ providerId: 'p1', name: 'Account', weight: 2 },
				{ providerId: 'p2', name: 'Snapshot', weight: 5 },
				{ providerId: 'p1', name: 'Account', weight: 3 },
			],
		});
		assert.deepEqual(buildTierPreviews(dialog, [{ ...visible, pool_status: 'disabled' }], providers)[0].tier.targets, []);
	});

	it('keeps only adapters compatible with the selected ingress in a shared pool', () => {
		const pool = {
			route_pool_id: 'pool',
			surfaces: JSON.stringify([
				{ request_protocol: 'openai', request_operation: 'audio.speech' },
				{ request_protocol: 'openai', request_operation: 'chat' },
			]),
		};
		const routes = [
			route({ ...pool, upstream_protocol: 'dashscope', upstream_operation: 'audio.speech', adapter: 'dashscope-tts-speech' }),
			route({ ...pool, id: 'r2', provider_id: 'p2', upstream_operation: 'chat' }),
		];
		const byOperation = Object.fromEntries(splitRoutesByProtocolAndRouteGroup(routes).map(section => {
			const dialog = buildTierStrategyDialog('Demo', section, 0, null, null);
			return [section.requestOperation, buildTierPreviews(dialog, routes, new Map())[0].tier.targets];
		}));
		assert.deepEqual(byOperation, {
			'audio.speech': [{ providerId: 'p1', name: 'p1', weight: 1 }],
			chat: [{ providerId: 'p2', name: 'p2', weight: 1 }],
		});
	});

	it('limits legacy rows to the same model, route group and protocol without a pool', () => {
		const [section] = splitRoutesByProtocolAndRouteGroup([route()]);
		const dialog = buildTierStrategyDialog('Demo', section, 0, null, null);
		const preview = buildTierPreviews(dialog, [
			route({ route_group: 'DEFAULT', weight: 0 }),
			route({ id: 'r2', provider_id: 'p2', model_id: 'other' }),
			route({ id: 'r3', provider_id: 'p3', route_group: 'pro' }),
			route({ id: 'r4', provider_id: 'p4', upstream_protocol: 'gemini' }),
			route({ id: 'r5', provider_id: 'p5', route_pool_id: 'pool' }),
		], new Map())[0].tier;
		assert.deepEqual(preview.targets, [{ providerId: 'p1', name: 'p1', weight: 1 }]);
	});

	it('excludes providers with a cleared key from tier previews and accepts older options without a key flag', () => {
		const routes = ['empty', 'configured', 'legacy'].map(id => route({ id, provider_id: id, route_pool_id: 'pool' }));
		const [section] = splitRoutesByProtocolAndRouteGroup(routes);
		const dialog = buildTierStrategyDialog('Demo', section, 0, null, null);
		const providers = new Map([
			['empty', { id: 'empty', name: 'Empty', status: 'active', has_api_key: false }],
			['configured', { id: 'configured', name: 'Configured', status: 'active', has_api_key: true }],
			['legacy', { id: 'legacy', name: 'Legacy', status: 'active' }],
		]);
		const { targets } = buildTierPreviews(dialog, routes, providers)[0].tier;
		assert.deepEqual(targets.map(target => target.providerId), ['configured', 'legacy']);
	});

	it('separates wildcard requests by operation and inherits the matching model rule', () => {
		const pool = { route_pool_id: 'pool', surfaces: JSON.stringify([{ request_protocol: 'openai', request_operation: '*', status: 'active' }]) };
		const rows = ['chat', 'responses', '*'].map((operation, i) =>
			route({ ...pool, id: 'r' + i, provider_id: 'p' + i, upstream_operation: operation }));
		const [section] = splitRoutesByProtocolAndRouteGroup(rows);
		const policy = JSON.stringify({ rules: { 'openai.chat:default': { strategy: 'weight_priority' } } });
		const dialog = buildTierStrategyDialog('Demo', section, 0, policy, 'hash_affinity');
		const previews = buildTierPreviews(dialog, rows, new Map(), model({ id: 'm1' }));
		assert.deepEqual(previews.map(({ operation, tier, inherited }) =>
			[operation, tier.targets.map(t => t.providerId), inherited.strategy]), [
			['chat', ['p0', 'p2'], 'weight_priority'],
			['responses', ['p1', 'p2'], 'hash_affinity'],
		]);
	});

	it('includes a wildcard-only choice, unless an exact surface already owns that operation', () => {
		const rows = [
			route({ route_pool_id: 'pool', upstream_operation: 'chat' }),
			route({ route_pool_id: 'pool', id: 'r2', provider_id: 'p2', upstream_operation: '*' }),
		];
		const [section] = splitRoutesByProtocolAndRouteGroup(rows);
		const dialog = buildTierStrategyDialog('Demo', section, 0, null, null);
		const options = (routes: GatewayModelRoute[]) => buildTierPreviews(dialog, routes, new Map(), model({ id: 'm1' }))
			.map(({ operation, tier }) => [operation, tier.targets.map(t => t.providerId)]);
		assert.deepEqual(options(rows), [['chat', ['p1', 'p2']], ['responses', ['p2']]]);
		assert.deepEqual(options([rows[1]]), [['*', ['p2']]]);
		const exact = route({
			id: 'exact', route_pool_id: 'other', status: 'inactive',
			surfaces: JSON.stringify([{ request_protocol: 'openai', request_operation: 'chat', status: 'active' }]),
		});
		assert.deepEqual(options([...rows, exact]), [['responses', ['p2']]]);
	});
});

describe('resolveEffectiveRouteStrategy', () => {
	it('prefers tier override over pool strategy', () => {
		const effective = resolveEffectiveRouteStrategy({
			poolStrategy: 'weighted_random',
			poolTierStrategies: JSON.stringify({ '10': 'weight_priority' }),
			priority: 10,
			protocol: 'openai',
			requestOperation: 'chat',
			routeGroup: 'default',
			globalStrategy: 'hash_affinity',
		});
		assert.deepEqual(effective, {
			strategy: 'weight_priority',
			source: 'tier',
			inherited: false,
		});
	});

	it('inherits pool strategy when the tier has no override', () => {
		const effective = resolveEffectiveRouteStrategy({
			poolStrategy: 'weighted_random',
			poolTierStrategies: JSON.stringify({ '0': 'weight_priority' }),
			priority: 10,
			protocol: 'openai',
			requestOperation: 'chat',
			routeGroup: 'default',
			globalStrategy: 'hash_affinity',
		});
		assert.deepEqual(effective, {
			strategy: 'weighted_random',
			source: 'pool',
			inherited: true,
		});
	});

	it('falls back through model / global when pool is unset', () => {
		const effective = resolveEffectiveRouteStrategy({
			priority: 1,
			routePolicyRaw: JSON.stringify({ strategy: 'weighted_round_robin' }),
			protocol: 'openai',
			requestOperation: 'chat',
			routeGroup: 'default',
			globalStrategy: 'hash_affinity',
		});
		assert.deepEqual(effective, {
			strategy: 'weighted_round_robin',
			source: 'model',
			inherited: true,
		});
	});
});

describe('provider sticky pool mapping', () => {
	it('maps pool sticky columns onto protocol sections with defaults', () => {
		const sections = splitRoutesByProtocolAndRouteGroup([
			{
				id: 'r1',
				route_pool_id: 'pool-1',
				pool_name: 'Pool',
				route_group: 'default',
				upstream_protocol: 'openai',
				pool_sticky_enabled: 1,
				pool_sticky_idle_ttl_seconds: 1800,
				surfaces: JSON.stringify([
					{
						id: 'surf-1',
						request_protocol: 'openai',
						request_operation: 'chat',
						status: 'active',
					},
				]),
			},
			{
				id: 'r2',
				route_pool_id: 'pool-2',
				pool_name: 'Pool 2',
				route_group: 'default',
				upstream_protocol: 'openai',
				pool_sticky_enabled: 0,
				pool_sticky_idle_ttl_seconds: null,
				surfaces: JSON.stringify([
					{
						id: 'surf-2',
						request_protocol: 'openai',
						request_operation: 'chat',
						status: 'active',
					},
				]),
			},
		]);
		const stickyOn = sections.find((s) => s.poolId === 'pool-1');
		const stickyOff = sections.find((s) => s.poolId === 'pool-2');
		assert.equal(stickyOn?.poolStickyEnabled, true);
		assert.equal(stickyOn?.poolStickyIdleTtlSeconds, 1800);
		assert.equal(stickyOff?.poolStickyEnabled, false);
		assert.equal(stickyOff?.poolStickyIdleTtlSeconds, 3600);
	});
});

function catalogCard(
	overrides: Partial<RouteModelGroup> & Pick<RouteModelGroup, 'model_id' | 'groupRoutes'>,
): RouteModelGroup {
	return {
		title: overrides.title ?? overrides.model_id,
		activeCount: overrides.activeCount ?? overrides.groupRoutes.length,
		vendor: overrides.vendor ?? 'other',
		...overrides,
	};
}

describe('surface catalog grouping', () => {
	it('inverts model cards into request-surface → model → route-group rows', () => {
		const openaiSurface = JSON.stringify([
			{
				id: 'surf-chat',
				request_protocol: 'openai',
				request_operation: 'chat',
				status: 'active',
			},
		]);
		const catalog = buildRouteSurfaceCatalog([
			catalogCard({
				model_id: 'gpt-4o',
				groupRoutes: [
					{
						id: 'r-default',
						model_id: 'gpt-4o',
						upstream_protocol: 'openai',
						route_group: 'default',
						route_pool_id: 'pool-default',
						surfaces: openaiSurface,
					} as RouteModelGroup['groupRoutes'][number],
					{
						id: 'r-vip',
						model_id: 'gpt-4o',
						upstream_protocol: 'openai',
						route_group: 'vip',
						route_pool_id: 'pool-vip',
						surfaces: openaiSurface,
					} as RouteModelGroup['groupRoutes'][number],
				],
			}),
			catalogCard({
				model_id: 'gpt-4.1',
				groupRoutes: [
					{
						id: 'r-41',
						model_id: 'gpt-4.1',
						upstream_protocol: 'openai',
						route_group: 'default',
						route_pool_id: 'pool-41',
						surfaces: openaiSurface,
					} as RouteModelGroup['groupRoutes'][number],
				],
			}),
			catalogCard({
				model_id: 'orphan',
				groupRoutes: [],
			}),
		]);

		assert.equal(catalog.surfaces.length, 1);
		assert.equal(catalog.surfaces[0]?.protocol, 'openai');
		assert.equal(catalog.surfaces[0]?.requestOperation, 'chat');
		assert.deepEqual(
			catalog.surfaces[0]?.models.map((row) => row.card.model_id),
			['gpt-4o', 'gpt-4.1'],
		);
		assert.deepEqual(
			catalog.surfaces[0]?.models[0]?.sections.map((section) => section.group),
			['default', 'vip'],
		);
		assert.deepEqual(
			catalog.unrouted.map((card) => card.model_id),
			['orphan'],
		);
	});
});

describe('formatScheduleWindowsHint', () => {
	it('returns null for an empty schedule', () => {
		assert.equal(formatScheduleWindowsHint([]), null);
	});

	it('groups consecutive windows that share a factor', () => {
		assert.equal(
			formatScheduleWindowsHint([
				{ start: '09:00', end: '12:00', factor: 2 },
				{ start: '14:00', end: '18:00', factor: 2 },
			]),
			'9:00-12:00, 14:00-18:00 ×2',
		);
	});

	it('keeps different factors as separate groups', () => {
		assert.equal(
			formatScheduleWindowsHint([
				{ start: '00:00', end: '08:00', factor: 0.5 },
				{ start: '09:00', end: '18:00', factor: 2 },
			]),
			'0:00-8:00 ×0.5 · 9:00-18:00 ×2',
		);
	});

	it('keeps minutes when a window is not on the hour', () => {
		assert.equal(
			formatScheduleWindowsHint([{ start: '09:30', end: '12:15', factor: 2 }]),
			'9:30-12:15 ×2',
		);
	});

	it('strips leading zeros from hours', () => {
		assert.equal(
			formatScheduleWindowsHint([{ start: '09:00', end: '12:00', factor: 1.9 }]),
			'9:00-12:00 ×1.9',
		);
	});
});

describe('schedule window helpers', () => {
	it('treats matching start/end sequences as the same shape', () => {
		assert.equal(
			scheduleWindowShapeKey([
				{ start: '09:00', end: '12:00', factor: 1.9 },
				{ start: '14:00', end: '18:00', factor: 1.9 },
			]),
			scheduleWindowShapeKey([
				{ start: '09:00', end: '12:00', factor: 2 },
				{ start: '14:00', end: '18:00', factor: 2 },
			]),
		);
	});

	it('groups readable ranges for tooltip hints', () => {
		assert.deepEqual(
			groupScheduleWindows([
				{ start: '09:00', end: '12:00', factor: 1.9 },
				{ start: '14:00', end: '18:00', factor: 1.9 },
			]),
			[{ ranges: ['9:00-12:00', '14:00-18:00'], factor: 1.9 }],
		);
	});
});

function route(overrides: Partial<GatewayModelRoute> = {}): GatewayModelRoute {
	return {
		id: 'r1',
		model_id: 'm1',
		provider_id: 'p1',
		provider_model_name: 'gpt',
		priority: 0,
		status: 'active',
		route_group: 'default',
		price_override: null,
		custom_params: null,
		upstream_protocol: 'openai',
		...overrides,
	};
}

describe('buildFormDataFromRoute / buildRouteSavePayload schedule', () => {
	it('bakes legacy multiply windows into shared override rows', () => {
		const form = buildFormDataFromRoute(
			route({
				price_override: JSON.stringify({
					charged_factor: 1.2,
					metered_factor: 1,
					schedule: {
						charged: [{ start: '09:00', end: '12:00', factor: 0.5 }],
						metered: [{ start: '09:00', end: '18:00', factor: 2 }],
					},
				}),
			}),
			[],
		);
		assert.deepEqual(form.schedule_windows, [
			{ start: '09:00', end: '12:00', charged_factor: '0.6', metered_factor: '2', provider_factor: '1', days: [] },
			{ start: '12:00', end: '18:00', charged_factor: '1.2', metered_factor: '2', provider_factor: '1', days: [] },
		]);
	});

	it('list display bakes multiply metered 0.5 × window 2 to effective 1', () => {
		const windows = resolveRouteScheduleDisplay(
			JSON.stringify({
				charged_factor: 1,
				metered_factor: 0.5,
				schedule: {
					charged: [
						{ start: '09:00', end: '12:00', factor: 2 },
						{ start: '14:00', end: '18:00', factor: 2 },
					],
					metered: [
						{ start: '09:00', end: '12:00', factor: 2 },
						{ start: '14:00', end: '18:00', factor: 2 },
					],
				},
			}),
		);
		assert.deepEqual(windows, [
			{ start: '09:00', end: '12:00', charged_factor: 2, metered_factor: 1, provider_factor: 1 },
			{ start: '14:00', end: '18:00', charged_factor: 2, metered_factor: 1, provider_factor: 1 },
		]);
		assert.equal(
			formatSharedScheduleWindowsHint(windows),
			'9:00-12:00 C ×2 · M ×1 · 14:00-18:00 C ×2 · M ×1',
		);
	});

	it('writes schedule.mode override with shared windows', () => {
		const payload = buildRouteSavePayload(
			{
				...EMPTY_ROUTE_FORM,
				model_id: 'm1',
				provider_id: 'p1',
				provider_model_name: 'gpt',
				charged_factor: '1',
				metered_factor: '1',
				schedule_windows: [
					{ start: '09:00', end: '12:00', charged_factor: '2', metered_factor: '2', days: [] },
				],
			},
			null,
		);
		assert.equal(
			payload.price_override,
			JSON.stringify({
				charged_factor: 1,
				metered_factor: 1,
				schedule: {
					mode: 'override',
					charged: [{ start: '09:00', end: '12:00', factor: 2 }],
					metered: [{ start: '09:00', end: '12:00', factor: 2 }],
				},
			}),
		);
	});

	it('previews the same price_override JSON that save writes', () => {
		const form = {
			...EMPTY_ROUTE_FORM,
			model_id: 'm1',
			provider_id: 'p1',
			provider_model_name: 'gpt',
			charged_factor: '1',
			metered_factor: '1',
			schedule_windows: [
				{ start: '09:00', end: '12:00', charged_factor: '2', metered_factor: '2', days: [] },
				{ start: '14:00', end: '18:00', charged_factor: '2', metered_factor: '2', days: [] },
			],
		};
		const preview = formatRoutePriceOverridePreview(form);
		assert.equal(preview.ok, true);
		const payload = buildRouteSavePayload(form, null);
		assert.equal(preview.text, JSON.stringify(JSON.parse(String(payload.price_override)), null, 2));
	});

	it('previews an error when a schedule window is invalid', () => {
		const preview = formatRoutePriceOverridePreview({
			...EMPTY_ROUTE_FORM,
			schedule_windows: [{ start: '09:00', end: '09:00', charged_factor: '2', metered_factor: '2', days: [] }],
		});
		assert.equal(preview.ok, false);
		assert.match(preview.text, /duration must be non-zero/);
	});

	it('writes weekday and weekend days and omits a full week', () => {
		const payload = buildRouteSavePayload(
			{
				...EMPTY_ROUTE_FORM,
				model_id: 'm1',
				provider_id: 'p1',
				provider_model_name: 'gpt',
				charged_factor: '1',
				metered_factor: '1',
				schedule_windows: [
					{
						start: '00:00',
						end: '24:00',
						charged_factor: '1.2',
						metered_factor: '1.2',
						days: [1, 2, 3, 4, 5],
					},
					{
						start: '00:00',
						end: '24:00',
						charged_factor: '0.8',
						metered_factor: '0.8',
						days: [6, 7],
					},
				],
			},
			null,
		);
		assert.equal(
			payload.price_override,
			JSON.stringify({
				charged_factor: 1,
				metered_factor: 1,
				schedule: {
					mode: 'override',
					charged: [
						{ start: '00:00', end: '24:00', factor: 1.2, days: [1, 2, 3, 4, 5] },
						{ start: '00:00', end: '24:00', factor: 0.8, days: [6, 7] },
					],
					metered: [
						{ start: '00:00', end: '24:00', factor: 1.2, days: [1, 2, 3, 4, 5] },
						{ start: '00:00', end: '24:00', factor: 0.8, days: [6, 7] },
					],
				},
			}),
		);

		const form = buildFormDataFromRoute(
			route({ price_override: String(payload.price_override) }),
			[],
		);
		assert.deepEqual(form.schedule_windows, [
			{ start: '00:00', end: '24:00', charged_factor: '1.2', metered_factor: '1.2', provider_factor: '1', days: [1, 2, 3, 4, 5] },
			{ start: '00:00', end: '24:00', charged_factor: '0.8', metered_factor: '0.8', provider_factor: '1', days: [6, 7] },
		]);
		assert.equal(
			formatSharedScheduleWindowsHint(resolveRouteScheduleDisplay(String(payload.price_override))),
			'Mon–Fri 0:00-24:00 ×1.2 · Sat–Sun 0:00-24:00 ×0.8',
		);
	});

	it('round-trips an official factor and reports its timing', () => {
		const payload = buildRouteSavePayload(
			{
				...EMPTY_ROUTE_FORM,
				model_id: 'm1',
				provider_id: 'p1',
				provider_model_name: 'gpt',
				charged_factor: '1',
				metered_factor: '0.68',
				provider_factor: '0.5',
				provider_factor_starts_at: '2026-10-01T00:00:00.000Z',
				provider_factor_expires_at: '2026-11-01T00:00:00.000Z',
			},
			null,
		);
		const saved = JSON.parse(String(payload.price_override)) as {
			provider_factor: number;
			provider_factor_starts_at: string;
			schedule?: { provider?: unknown[] };
		};
		assert.equal(saved.provider_factor, 0.5);
		assert.equal(saved.provider_factor_starts_at, '2026-10-01T00:00:00.000Z');
		assert.equal(saved.schedule, undefined);

		const form = buildFormDataFromRoute(route({ price_override: String(payload.price_override) }), []);
		assert.equal(form.provider_factor, '0.5');
		assert.equal(form.provider_factor_expires_at, '2026-11-01T00:00:00.000Z');
		assert.equal(
			providerFactorTiming(String(payload.price_override), new Date('2026-10-15T00:00:00.000Z')),
			'active',
		);
		assert.equal(
			providerFactorTiming(String(payload.price_override), new Date('2026-09-01T00:00:00.000Z')),
			'scheduled',
		);
		assert.equal(
			providerFactorTiming(String(payload.price_override), new Date('2026-11-01T00:00:00.000Z')),
			'expired',
		);
		assert.equal(providerFactorTiming(JSON.stringify({ charged_factor: 1 })), null);
	});

	it('rebuilds route windows from catalog and keeps existing factors', () => {
		const catalogModel = model({
			id: 'm1',
			pricing_profile: JSON.stringify({
				tiers: [{ upto: null, input_price: 1, output_price: 2 }],
				schedule: [
					{ start: '00:30', end: '08:30', factor: 0.5 },
					{ start: '09:00', end: '12:00', factor: 1.6, days: [1, 2, 3, 4, 5] },
				],
			}),
		});
		assert.deepEqual(catalogScheduleWindowsFromModel(catalogModel), [
			{ start: '00:30', end: '08:30', factor: 0.5 },
			{ start: '09:00', end: '12:00', factor: 1.6, days: [1, 2, 3, 4, 5] },
		]);
		assert.deepEqual(
			alignRouteScheduleWindowsToCatalog(catalogScheduleWindowsFromModel(catalogModel), [
				{ start: '00:30', end: '08:30', charged_factor: '0.8', metered_factor: '0.9', days: [] },
				{ start: '13:00', end: '14:00', charged_factor: '3', metered_factor: '3', days: [] },
			]),
			[
				{ start: '00:30', end: '08:30', days: [], charged_factor: '0.8', metered_factor: '0.9', provider_factor: '1' },
				{
					start: '09:00',
					end: '12:00',
					days: [1, 2, 3, 4, 5],
					charged_factor: '1',
					metered_factor: '1',
					provider_factor: '1',
				},
			],
		);
		const form = buildFormDataFromRoute(
			route({
				model_id: 'm1',
				price_override: JSON.stringify({
					charged_factor: 1,
					metered_factor: 1,
					schedule: {
						mode: 'override',
						charged: [{ start: '00:30', end: '08:30', factor: 0.7 }],
						metered: [{ start: '00:30', end: '08:30', factor: 0.6 }],
					},
				}),
			}),
			[catalogModel],
		);
		assert.deepEqual(form.schedule_windows, [
			{ start: '00:30', end: '08:30', days: [], charged_factor: '0.7', metered_factor: '0.6', provider_factor: '1' },
			{ start: '09:00', end: '12:00', days: [1, 2, 3, 4, 5], charged_factor: '1', metered_factor: '1', provider_factor: '1' },
		]);
	});
});

describe('custom params headers / body form', () => {
	it('splits stored custom_params into header rows and pretty-printed body', () => {
		const parsed = parseCustomParamsForm(
			JSON.stringify({
				temperature: 0.7,
				headers: { 'HTTP-Referer': 'https://example.com', 'X-Title': 'My App' },
			}),
		);
		assert.equal(parsed.custom_params_json, JSON.stringify({ temperature: 0.7 }, null, 2));
		assert.deepEqual(parsed.custom_headers, [
			{ name: 'HTTP-Referer', value: 'https://example.com' },
			{ name: 'X-Title', value: 'My App' },
		]);
	});

	it('keeps invalid JSON in the body editor so the user can fix it', () => {
		const parsed = parseCustomParamsForm('{not json');
		assert.equal(parsed.custom_params_json, '{not json');
		assert.deepEqual(parsed.custom_headers, []);
	});

	it('starts with no header rows when custom_params has no headers', () => {
		assert.deepEqual(parseCustomParamsForm(null).custom_headers, []);
		assert.deepEqual(parseCustomParamsForm(JSON.stringify({ temperature: 0.2 })).custom_headers, []);
	});

	it('round-trips headers and body through the route form', () => {
		const form = buildFormDataFromRoute(
			route({
				custom_params: JSON.stringify({
					temperature: 0.7,
					headers: { 'HTTP-Referer': 'https://example.com', 'X-Title': 'My App' },
				}),
			}),
			[],
		);
		assert.equal(form.custom_params_json, JSON.stringify({ temperature: 0.7 }, null, 2));
		assert.deepEqual(form.custom_headers, [
			{ name: 'HTTP-Referer', value: 'https://example.com' },
			{ name: 'X-Title', value: 'My App' },
		]);
		const payload = buildRouteSavePayload(
			{
				...EMPTY_ROUTE_FORM,
				...form,
				model_id: 'm1',
				provider_id: 'p1',
				provider_model_name: 'gpt',
			},
			null,
		);
		assert.deepEqual(JSON.parse(String(payload.custom_params)), {
			headers: { 'HTTP-Referer': 'https://example.com', 'X-Title': 'My App' },
			body: { temperature: 0.7 },
		});
	});

	it('saves headers-only custom_params without a body object', () => {
		const payload = buildRouteSavePayload(
			{
				...EMPTY_ROUTE_FORM,
				model_id: 'm1',
				provider_id: 'p1',
				provider_model_name: 'gpt',
				custom_params_json: '',
				custom_headers: [{ name: 'X-Title', value: 'My App' }],
			},
			null,
		);
		assert.deepEqual(JSON.parse(String(payload.custom_params)), {
			headers: { 'X-Title': 'My App' },
		});
	});

	it('omits empty headers and empty body', () => {
		assert.equal(composeCustomParamsJson('', []), null);
		assert.equal(composeCustomParamsJson('', [{ name: '', value: '' }]), null);
		assert.equal(composeCustomParamsJson('  ', [{ name: '  ', value: 'x' }]), null);
		assert.deepEqual(JSON.parse(composeCustomParamsJson('', [], { body: true }) ?? '{}'), {
			force_override: { body: true },
		});
		const payload = buildRouteSavePayload(
			{
				...EMPTY_ROUTE_FORM,
				model_id: 'm1',
				provider_id: 'p1',
				provider_model_name: 'gpt',
			},
			null,
		);
		assert.equal(payload.custom_params, null);
	});

	it('round-trips independent force_override flags through the envelope', () => {
		const form = buildFormDataFromRoute(
			route({
				custom_params: JSON.stringify({
					headers: { 'X-Title': 'My App' },
					body: { max_tokens: 32000 },
					force_override: { body: true },
				}),
			}),
			[],
		);
		assert.equal(form.custom_params_force_override_body, true);
		assert.equal(form.custom_params_force_override_headers, false);
		const payload = buildRouteSavePayload(
			{
				...EMPTY_ROUTE_FORM,
				...form,
				model_id: 'm1',
				provider_id: 'p1',
				provider_model_name: 'gpt',
				custom_params_force_override_headers: true,
			},
			null,
		);
		assert.equal(payload.custom_params_force_override, undefined);
		assert.deepEqual(JSON.parse(String(payload.custom_params)), {
			headers: { 'X-Title': 'My App' },
			body: { max_tokens: 32000 },
			force_override: { headers: true, body: true },
		});
	});

	it('reads old flat custom_params with force override off', () => {
		const form = buildFormDataFromRoute(
			route({
				custom_params: JSON.stringify({ temperature: 0.7, headers: { 'X-Title': 'A' } }),
			}),
			[],
		);
		assert.equal(form.custom_params_force_override_headers, false);
		assert.equal(form.custom_params_force_override_body, false);
		assert.equal(form.custom_params_json, JSON.stringify({ temperature: 0.7 }, null, 2));
		const payload = buildRouteSavePayload(
			{
				...EMPTY_ROUTE_FORM,
				...form,
				model_id: 'm1',
				provider_id: 'p1',
				provider_model_name: 'gpt',
			},
			null,
		);
		assert.deepEqual(JSON.parse(String(payload.custom_params)), {
			headers: { 'X-Title': 'A' },
			body: { temperature: 0.7 },
		});
	});

	it('defaults force override flags to false', () => {
		const form = buildFormDataFromRoute(route(), []);
		assert.equal(form.custom_params_force_override_headers, false);
		assert.equal(form.custom_params_force_override_body, false);
		const payload = buildRouteSavePayload(
			{
				...EMPTY_ROUTE_FORM,
				model_id: 'm1',
				provider_id: 'p1',
				provider_model_name: 'gpt',
			},
			null,
		);
		assert.equal(payload.custom_params, null);
		assert.equal(payload.custom_params_force_override, undefined);
	});

	it('strips a headers key pasted into the body editor', () => {
		assert.deepEqual(
			JSON.parse(
				composeCustomParamsJson(
					JSON.stringify({ temperature: 0.5, headers: { leftover: 'nope' } }),
					[{ name: 'X-Title', value: 'My App' }],
				) ?? '{}',
			),
			{
				headers: { 'X-Title': 'My App' },
				body: { temperature: 0.5 },
			},
		);
	});
});

describe('compareRoutesWithinPriorityLayer', () => {
	const ark = { en: 'Volcengine Ark', zh: '火山方舟' };
	const studio = { en: 'Alibaba Cloud Model Studio', zh: '阿里云百炼' };
	const providersById = new Map([
		['studio-late', { name: '谷仓', kind: 'studio', kind_labels: studio }],
		['ark-b', { name: '8612', kind: 'ark', kind_labels: ark }],
		['ark-a', { name: '1084', kind: 'ark', kind_labels: ark }],
		['heavy', { name: '重', kind: 'ark', kind_labels: ark }],
		['off', { name: '停用', kind: 'ark', kind_labels: ark }],
	]);
	const context = { providersById, locale: 'zh', customKindLabel: '自定义' };

	function layer(id: string, providerId: string, overrides: Partial<GatewayModelRoute> = {}) {
		return route({
			id,
			provider_id: providerId,
			provider_model_name: 'upstream',
			weight: 1,
			status: 'active',
			...overrides,
		});
	}

	it('orders routes by weight, then localized provider kind and account name regardless of status', () => {
		const sorted = [
			layer('off', 'off', { status: 'inactive', weight: 99 }),
			layer('heavy', 'heavy', { weight: 5 }),
			layer('ark-b', 'ark-b'),
			layer('studio', 'studio-late'),
			layer('ark-a', 'ark-a'),
		].sort((a, b) => compareRoutesWithinPriorityLayer(a, b, context));
		assert.deepEqual(
			sorted.map((item) => item.id),
			['off', 'heavy', 'studio', 'ark-a', 'ark-b'],
		);
	});

	it('keeps route position stable when toggling between active and inactive', () => {
		const before = [
			layer('ark-b', 'ark-b', { status: 'active' }),
			layer('studio', 'studio-late', { status: 'active' }),
			layer('ark-a', 'ark-a', { status: 'active' }),
		].sort((a, b) => compareRoutesWithinPriorityLayer(a, b, context));

		const after = [
			layer('ark-b', 'ark-b', { status: 'active' }),
			layer('studio', 'studio-late', { status: 'inactive' }),
			layer('ark-a', 'ark-a', { status: 'inactive' }),
		].sort((a, b) => compareRoutesWithinPriorityLayer(a, b, context));

		assert.deepEqual(
			after.map((item) => item.id),
			before.map((item) => item.id),
		);
	});
});


describe('route workspace search', () => {
	const models = [model({ id: 'm1', display_name: 'DeepSeek Flash' }), model({ id: 'm2', display_name: 'Unrouted model' })];
	const base = {
		models,
		modelMeta: new Map(models.map(m => [m.id, m])),
		routes: [route({ id: 'r1', provider_model_name: 'upstream-flash' }), route({ id: 'r2', provider_id: 'p2', status: 'inactive' })],
		providers: [{ ...provider({}), id: 'p1', name: '谷仓' }, { ...provider({}), id: 'p2', name: 'Backup' }],
		filterRouteGroup: '', filterStatus: '',
	};
	it('matches model names case-insensitively and keeps the complete failover topology', () => {
		const result = buildRoutesByModel({ ...base, searchQuery: '  DEEPSEEK   flash ' });
		assert.equal(result.length, 1);
		assert.equal(result[0].groupRoutes.length, 2);
	});
	it('finds upstream model IDs and provider names without hiding sibling routes', () => {
		for (const searchQuery of ['upstream-flash', '谷仓', 'Backup']) {
			const result = buildRoutesByModel({ ...base, searchQuery });
			assert.equal(result.length, 1);
			assert.equal(result[0].groupRoutes.length, 2);
		}
	});
	it('respects route filters and can find models without any routes', () => {
		assert.equal(buildRoutesByModel({ ...base, filterStatus: 'active', searchQuery: 'Backup' }).length, 0);
		assert.equal(buildRoutesByModel({ ...base, searchQuery: 'Unrouted' })[0].groupRoutes.length, 0);
		assert.equal(buildRoutesByModel({ ...base, searchQuery: 'no-match' }).length, 0);
		assert.equal(buildRoutesByModel({ ...base, searchQuery: ' ' }).length, 2);
	});
});

describe('provider validity form round trip', () => {
	it('preserves legacy billed amounts through editing and saving, including multiply mode', () => {
		const legacy = JSON.stringify({
			charged_factor: 2,
			metered_factor: 0.8,
			provider_factor: 0.5,
			provider_factor_starts_at: '2026-10-01T00:00:00.000Z',
			provider_factor_expires_at: '2026-11-01T00:00:00.000Z',
			schedule: {
				charged: [{ start: '09:00', end: '12:00', factor: 0.5, days: [1, 2, 3, 4, 5] }],
				provider: [{ start: '09:00', end: '12:00', factor: 0.4, days: [1, 2, 3, 4, 5] }],
			},
		});
		const loaded = buildFormDataFromRoute(route({ price_override: legacy }), []);
		const rows = independentProviderWindows(loaded, loaded.schedule_windows);
		const saved = buildRoutePriceOverride({ ...loaded, schedule_windows: rows });
		for (const time of [
			'2026-09-30T02:00:00Z',
			'2026-10-01T02:00:00Z',
			'2026-10-01T12:00:00Z',
			'2026-11-02T02:00:00Z',
		]) {
			const options = { nowUtc: new Date(time), timezone: 'Asia/Shanghai' };
			const before = resolveRouteEffectiveFactors({ ...options, priceOverrideJson: legacy });
			const after = resolveRouteEffectiveFactors({ ...options, priceOverrideJson: JSON.stringify(saved) });
			assert.equal(after.chargedTotal, before.chargedTotal);
			assert.equal(after.meteredTotal, before.meteredTotal);
		}
		const changedBase = buildRoutePriceOverride({
			...loaded,
			schedule_windows: rows,
			provider_factor_starts_at: '2027-01-01T00:00:00Z',
			provider_factor_expires_at: '',
		});
		assert.equal(
			resolveRouteEffectiveFactors({
				priceOverrideJson: JSON.stringify(changedBase),
				nowUtc: new Date('2026-10-01T02:00:00Z'),
				timezone: 'Asia/Shanghai',
			}).provider.effective,
			0.2
		);
	});
	it('retains unlimited and dated rows even with the same factor as the base', () => {
		const form = {
			...EMPTY_ROUTE_FORM,
			provider_factor: '0.5',
			provider_factor_expires_at: '2026-01-01T00:00:00.000Z',
			schedule_windows: [
				{
					start: '09:00',
					end: '12:00',
					days: [1, 2, 3, 4, 5],
					charged_factor: '1',
					metered_factor: '0.5',
					provider_factor: '0.5',
					provider_validity: {},
				},
				{
					start: '12:00',
					end: '18:00',
					days: [1, 2, 3, 4, 5],
					charged_factor: '1',
					metered_factor: '0.5',
					provider_factor: '0.5',
					provider_validity: { starts_at: '2026-10-01T00:00:00.000Z' },
				},
			],
		};
		const saved = buildRoutePriceOverride(form);
		const loaded = buildFormDataFromRoute(route({ price_override: JSON.stringify(saved) }), []);
		assert.deepEqual(loaded.schedule_windows, form.schedule_windows);
		assert.deepEqual(buildRoutePriceOverride(loaded), saved);
		const catalog = form.schedule_windows.map((w) => ({
			start: w.start,
			end: w.end,
			days: w.days,
			factor: 2,
		}));
		assert.deepEqual(
			alignRouteScheduleWindowsToCatalog(catalog, loaded.schedule_windows),
			form.schedule_windows
		);
	});
	it('freezes unlimited inherited rows before changing base validity and rejects reversed row dates', () => {
		const window = {
			start: '09:00',
			end: '12:00',
			days: [],
			charged_factor: '1',
			metered_factor: '1',
			provider_factor: '0.5',
		};
		assert.deepEqual(independentProviderWindows(EMPTY_ROUTE_FORM, [window])[0]?.provider_validity, {});
		assert.throws(
			() =>
				buildRoutePriceOverride({
					...EMPTY_ROUTE_FORM,
					schedule_windows: [
						{ ...window, provider_validity: { starts_at: '2026-11-01', expires_at: '2026-10-01' } },
					],
				}),
			/earlier than end/
		);
	});
});

describe('catalog rows with independent validity', () => {
	it('does not lose dates or factors when adjacent equal rows were merged for display', () => {
		const catalog = [
			{ start: '09:00', end: '12:00', days: [1, 2, 3, 4, 5], factor: 2 },
			{ start: '12:00', end: '18:00', days: [1, 2, 3, 4, 5], factor: 2 },
		];
		const validity = { starts_at: '2026-10-01T00:00:00.000Z' };
		const original = {
			charged_factor: 1,
			metered_factor: 1,
			schedule: {
				mode: 'override',
				charged: catalog.map((w) => ({ ...w, factor: 0.8 })),
				metered: catalog.map((w) => ({ ...w, factor: 0.4 })),
				provider: catalog.map((w) => ({ ...w, factor: 0.5, validity })),
			},
		};
		const loaded = buildFormDataFromRoute(route({ price_override: JSON.stringify(original) }), [
			model({
				id: 'm1',
				pricing_profile: JSON.stringify({
					tiers: [{ upto: null, input_price: 1, output_price: 4 }],
					schedule: catalog,
				}),
			}),
		]);
		assert.equal(loaded.schedule_windows.length, 2);
		assert.deepEqual(buildRoutePriceOverride(loaded), original);
	});
	it('shows each row timing independently of the default row', () => {
		const now = new Date('2026-10-02T00:00:00Z');
		const json = JSON.stringify({ provider_factor: 0.5, provider_factor_expires_at: '2026-01-01T00:00:00Z' });
		const row = { start: '09:00', end: '12:00', charged_factor: 1, metered_factor: 1, provider_factor: 0.3 };
		assert.equal(providerFactorTiming(json, now), 'expired');
		assert.equal(providerFactorTiming(json, now, { ...row, provider_validity: {} }), 'active');
		assert.equal(
			providerFactorTiming(json, now, { ...row, provider_validity: { starts_at: '2026-11-01T00:00:00Z' } }),
			'scheduled'
		);
	});
});


describe('previewRouteBillingFactors', () => {
	const now = new Date('2026-09-30T06:00:00Z');
	it('multiplies both sides independently and preserves zero without floating-point noise', () => {
		assert.deepEqual(
			previewRouteBillingFactors(
				{ provider_factor: '0.1', charged_factor: '0.2', metered_factor: '0' },
				{},
				now
			),
			{ charged: 0.02, metered: 0, provider: 0.1, providerInactive: false }
		);
	});
	it('uses a provider factor of one outside the row validity, including its exclusive end', () => {
		const factors = { provider_factor: '0.5', charged_factor: '0.8', metered_factor: '0.4' };
		const validity = { starts_at: '2026-09-30T06:00:00Z', expires_at: '2026-09-30T07:00:00Z' };
		assert.equal(previewRouteBillingFactors(factors, validity, now).charged, 0.4);
		for (const instant of ['2026-09-30T05:59:59Z', '2026-09-30T07:00:00Z']) {
			assert.deepEqual(previewRouteBillingFactors(factors, validity, new Date(instant)), {
				charged: 0.8,
				metered: 0.4,
				provider: 1,
				providerInactive: true,
			});
		}
	});
	it('matches save defaults while leaving an incomplete scheduled factor unknown', () => {
		const blank = { provider_factor: '', charged_factor: '', metered_factor: '' };
		assert.equal(previewRouteBillingFactors(blank, {}, now).charged, 1);
		assert.equal(previewRouteBillingFactors(blank, {}, now, true).charged, null);
	});
	it('does not display a valid multiplier for invalid input, dates, or overflow', () => {
		const factors = { provider_factor: '2', charged_factor: 'bad', metered_factor: '-1' };
		assert.equal(previewRouteBillingFactors(factors, {}, now).charged, null);
		assert.equal(previewRouteBillingFactors(factors, {}, now).metered, null);
		assert.equal(previewRouteBillingFactors({ ...factors, charged_factor: '1e308' }, {}, now).charged, null);
		assert.equal(
			previewRouteBillingFactors({ ...factors, charged_factor: '1' }, { starts_at: 'invalid' }, now).charged,
			null
		);
	});
});

describe('adapter call guide copy', () => {
	for (const locale of ['zh', 'en', 'ja', 'ko']) {
		it(`${locale} documents every OpenAI conversion adapter`, () => {
			const messages = JSON.parse(
				readFileSync(fileURLToPath(new URL(`../../../messages/${locale}.json`, import.meta.url)), 'utf8'),
			) as {
				routes: {
					modal: {
						adapterGuides: Record<string, { purpose?: string; mapping?: unknown }>;
						lossyFeatureNames: Record<string, string>;
					};
				};
			};
			const guides = messages.routes.modal.adapterGuides;
			assert.equal(typeof guides.passthrough?.purpose, 'string');
			assert.ok(guides.passthrough.purpose);
			for (const adapter of listConversionAdapters()) {
				if (adapter.request.protocol !== 'openai') continue;
				const guide = guides[adapter.id];
				assert.ok(guide, `${locale} ${adapter.id}`);
				assert.equal(typeof guide.purpose, 'string');
				assert.ok(guide.purpose && guide.purpose.length > 0);
				assert.ok(Array.isArray(guide.mapping) && guide.mapping.length > 0, adapter.id);
				for (const feature of adapter.lossyFeatures ?? []) {
					assert.equal(typeof messages.routes.modal.lossyFeatureNames[feature], 'string', feature);
				}
			}
		});
	}
});

describe('buildOpenAiAdapterCallSample', () => {
	it('renders OpenAI SDK calls and skips passthrough', () => {
		const wan = getAdapterByOptionKey('dashscope-image-wan');
		const wanSample = buildOpenAiAdapterCallSample(wan!);
		assert.match(wanSample ?? '', /client\.images\.generate\(/);
		assert.match(wanSample ?? '', /extra_body=\{"parameters": \{"negative_prompt": "blurry", "seed": 42\}\}/);

		const image = getAdapterByOptionKey('minimax-image');
		const imageSample = buildOpenAiAdapterCallSample(image!);
		assert.match(imageSample ?? '', /"prompt_optimizer": True/);
		assert.match(imageSample ?? '', /"aigc_watermark": False/);

		const speech = buildOpenAiAdapterCallSample(getAdapterByOptionKey('dashscope-tts-qwen')!);
		assert.match(speech ?? '', /client\.audio\.speech\.create\(/);
		assert.equal(speech?.includes('extra_body'), false);
		assert.match(speech ?? '', /response_format="wav"/);
		assert.match(speech ?? '', /voice="YOUR_VOICE_ID"/);

		const asr = buildOpenAiAdapterCallSample(getAdapterByOptionKey('minimax-asr-file')!);
		assert.match(asr ?? '', /client\.audio\.transcriptions\.create\(/);
		assert.match(asr ?? '', /"timestamp_level": "sentence"/);

		assert.equal(buildOpenAiAdapterCallSample(getAdapterByOptionKey('passthrough:openai:images.generations')!), null);

		const xaiEdit = buildOpenAiAdapterCallSample(getAdapterByOptionKey('xai-image-edit')!, 'grok-imagine-image-2.0');
		assert.match(xaiEdit ?? '', /client\.images\.edit\(/);
		assert.match(xaiEdit ?? '', /"aspect_ratio": "16:9"/);

		const h3Edit = buildOpenAiAdapterCallSample(getAdapterByOptionKey('minimax-image-edit')!, 'minimax-h3-image');
		assert.match(h3Edit ?? '', /client\.images\.edit\(/);
		assert.match(h3Edit ?? '', /"area": "1K"/);
	});
	it('uses the client model and group, escaping user-supplied text', () => {
		const sample = buildOpenAiAdapterCallSample(getAdapterByOptionKey('dashscope-image-qwen')!, 'my"model:free');
		assert.ok(sample?.includes(`model=${JSON.stringify('my"model:free')},`));
		assert.equal(sample?.includes('your-model'), false);
	});
	it('submits a public URL as multipart for asynchronous transcription', () => {
		const sample = buildOpenAiAdapterCallSample(getAdapterByOptionKey('dashscope-asr-qwen-audio-file-async')!, 'asr:free');
		assert.match(sample ?? '', /httpx\.post\(/);
		assert.match(sample ?? '', /"model": \(None, "asr:free"\)/);
		assert.match(sample ?? '', /"file_url": \(None, "https:\/\/example\.com\/audio\.mp3"\)/);
		assert.equal(sample?.includes('file=open'), false);
	});
});


describe('route custom params indicators', () => {
	it('recognizes headers and body in both envelope and legacy formats', () => {
		for (const raw of [
			'{"headers":{"X-Example":"demo"},"body":{"temperature":0}}',
			'{"headers":{"X-Example":"demo"},"temperature":0}',
		]) {
			assert.deepEqual(summarizeRouteCustomParams(raw), {
				headers: true, body: true, forceOverrideHeaders: false, forceOverrideBody: false,
			});
		}
		assert.equal(summarizeRouteCustomParams('{"headers":{"X-Example":""}}').headers, true);
		assert.equal(summarizeRouteCustomParams('{"headers":{"X-Example":"demo"}}').body, false);
		assert.equal(summarizeRouteCustomParams('{"body":{"stream":false}}').headers, false);
		assert.equal(summarizeRouteCustomParams('{"body":{"stream":false}}').body, true);
	});

	it('ignores empty, invalid and metadata-only configurations', () => {
		for (const raw of [null, '', '{}', '[]', 'null', '42', 'invalid', '{"headers":{},"body":{}}', '{"force_override":{"headers":true,"body":true}}']) {
			const summary = summarizeRouteCustomParams(raw);
			assert.equal(summary.headers, false);
			assert.equal(summary.body, false);
		}
	});

	it('keeps force override hints specific to each side', () => {
		assert.deepEqual(summarizeRouteCustomParams('{"headers":{"X-Example":"demo"},"body":{"temperature":0},"force_override":{"headers":true,"body":false}}'), {
			headers: true, body: true, forceOverrideHeaders: true, forceOverrideBody: false,
		});
	});
});


describe('route configuration availability', () => {
	it('requires an enabled route and a provider that is not disabled', () => {
		assert.equal(isRouteConfigurationAvailable({ status: 'active' }, { status: 'active' }), true);
		assert.equal(isRouteConfigurationAvailable({ status: 'active' }, { status: 'disabled' }), false);
		assert.equal(isRouteConfigurationAvailable({ status: 'disabled' }, { status: 'active' }), false);
		assert.equal(isRouteConfigurationAvailable({ status: 'disabled' }, { status: 'disabled' }), false);
		assert.equal(isRouteConfigurationAvailable({ status: 'active' }, undefined), true);
	});
});


describe('route catalog grouped filters', () => {
	const models = [model({ id: 'm1', vendor: 'openai' }), model({ id: 'm2', vendor: 'openai' }), model({ id: 'm3', vendor: 'anthropic' }), model({ id: 'm4', vendor: 'google' })];
	const base = {
		models, modelMeta: new Map(models.map(m => [m.id, m])),
		providers: [{ ...provider({}), id: 'p1', kind: 'OpenAI' }, { ...provider({}), id: 'p2', kind: 'OpenAI' }, { ...provider({}), id: 'p3', kind: undefined }],
		routes: [route({ id: 'r1', model_id: 'm1', provider_id: 'p1' }), route({ id: 'r2', model_id: 'm1', provider_id: 'p3' }), route({ id: 'r3', model_id: 'm2', provider_id: 'p2' }), route({ id: 'r4', model_id: 'm3', provider_id: 'p3' })],
		filterRouteGroup: '', filterStatus: '',
	};
	it('unions model vendors and individual models while retaining unrouted models', () => {
		const groups = buildRoutesByModel({ ...base, filterModels: { groups: ['openai'], items: ['m4'] } });
		assert.deepEqual(groups.map(g => g.model_id).sort(), ['m1', 'm2', 'm4']);
		assert.equal(groups.find(g => g.model_id === 'm1')?.groupRoutes.length, 2);
		assert.equal(groups.find(g => g.model_id === 'm4')?.groupRoutes.length, 0);
		assert.deepEqual(buildRoutesByModel({ ...base, filterModels: { groups: [], items: ['m1', 'm3'] } }).map(g => g.model_id).sort(), ['m1', 'm3']);
	});
	it('unions provider types and individual providers, hiding models without matching routes', () => {
		const groups = buildRoutesByModel({ ...base, filterProviders: { groups: ['OpenAI'], items: ['p3'] } });
		assert.deepEqual(groups.flatMap(g => g.groupRoutes.map(r => r.id)).sort(), ['r1', 'r2', 'r3', 'r4']);
		assert.ok(!groups.some(g => g.model_id === 'm4'));
		assert.deepEqual(buildRoutesByModel({ ...base, filterProviders: { groups: ['__unclassified__'], items: [] } }).flatMap(g => g.groupRoutes.map(r => r.id)).sort(), ['r2', 'r4']);
	});
	it('intersects model and provider selections with the other route filters', () => {
		const groups = buildRoutesByModel({ ...base, filterModels: { groups: ['openai'], items: [] }, filterProviders: { groups: [], items: ['p3'] }, filterStatus: 'active' });
		assert.deepEqual(groups.map(g => g.model_id), ['m1']);
		assert.deepEqual(groups[0].groupRoutes.map(r => r.id), ['r2']);
		assert.equal(buildRoutesByModel({ ...base, filterModels: { groups: [], items: ['deleted-model'] } }).length, 0);
		assert.equal(buildRoutesByModel({ ...base, filterProviders: { groups: [], items: ['deleted-provider'] } }).length, 0);
	});
	it('restores legacy vendor, model and provider links without broadening a provider ID', () => {
		const filters = readRouteCatalogFilters(new URLSearchParams('vendor=OpenAI&model_id=m3&provider_kind=OpenAI&provider_id=p2'));
		assert.deepEqual(filters.models, { groups: ['openai'], items: ['m3'] });
		assert.deepEqual(filters.providers, { groups: [], items: ['p2'] });
		assert.deepEqual(readRouteCatalogFilters(new URLSearchParams('provider_kind=__unclassified__')).providers, { groups: ['__unclassified__'], items: [] });
	});
	it('round-trips grouped selections and special IDs, removing obsolete filter aliases', () => {
		const models = { groups: ['openai', 'anthropic'], items: ['model/with+space'] };
		const providers = { groups: ['OpenAI', '__unclassified__'], items: ['provider+1'] };
		const params = writeRouteCatalogFilters(new URLSearchParams('vendor=google&provider_id=old&status=active'), models, providers);
		assert.equal(params.get('vendor'), null);assert.equal(params.get('provider_id'), null);assert.equal(params.get('status'), 'active');
		assert.deepEqual(readRouteCatalogFilters(new URLSearchParams(params.toString())), { models, providers });
		writeRouteCatalogFilters(params, { groups: [], items: [] }, { groups: [], items: [] });
		assert.equal(params.toString(), 'status=active');
	});
	it('prefers canonical filters, deduplicates values and allows explicit empty selections', () => {
		const filters = readRouteCatalogFilters(new URLSearchParams('vendor=google&model_vendors=OpenAI,openai&model_ids=m1,m1&provider_kind=OpenAI&provider_id=p1&provider_ids=&provider_kinds='));
		assert.deepEqual(filters.models, { groups: ['openai'], items: ['m1'] });
		assert.deepEqual(filters.providers, { groups: [], items: [] });
	});
	it('filters route model cards by input and output modalities combined with kind', () => {
		const typedModels = [
			model({ id: 'text-llm', input_modalities: '["text"]', output_modalities: '["text"]' }),
			model({ id: 'vision-llm', input_modalities: '["text","image"]', output_modalities: '["text"]' }),
			model({ id: 'omni-llm', input_modalities: '["text","image","audio","video"]', output_modalities: '["text","audio"]' }),
			model({ id: 'image-edit', input_modalities: '["text","image"]', output_modalities: '["image"]' }),
			model({ id: 'missing-mod', input_modalities: null, output_modalities: null }),
		];
		const scoped = {
			models: typedModels,
			modelMeta: new Map(typedModels.map((item) => [item.id, item])),
			routes: typedModels.map((item) => route({ id: `r-${item.id}`, model_id: item.id, provider_id: 'p1' })),
			filterRouteGroup: '',
			filterStatus: '',
		};
		assert.deepEqual(
			buildRoutesByModel({
				...scoped,
				filterKind: 'llm',
				filterInputModalities: ['image'],
				filterOutputModalities: ['text'],
			}).map((group) => group.model_id).sort(),
			['omni-llm', 'vision-llm'],
		);
		assert.deepEqual(
			buildRoutesByModel({
				...scoped,
				filterKind: 'all',
				filterInputModalities: ['image'],
			}).map((group) => group.model_id).sort(),
			['image-edit', 'omni-llm', 'vision-llm'],
		);
		assert.deepEqual(
			buildRoutesByModel({
				...scoped,
				filterKind: 'all',
				filterInputModalities: ['image'],
				filterOutputModalities: ['image'],
			}).map((group) => group.model_id),
			['image-edit'],
		);
		assert.deepEqual(
			buildRoutesByModel({
				...scoped,
				filterKind: 'all',
				filterInputModalities: ['image', 'video'],
			}).map((group) => group.model_id),
			['omni-llm'],
		);
	});
});

describe('modality filter i18n keys', () => {
	for (const locale of ['en', 'zh', 'ja', 'ko'] as const) {
		it(`provides filter and modality labels in ${locale}`, () => {
			const messages = JSON.parse(
				readFileSync(new URL(`../../../messages/${locale}.json`, import.meta.url), 'utf8'),
			) as {
				filter: Record<string, string>;
				modalities: Record<string, string>;
				models: { filter: Record<string, string> };
			};
			for (const key of [
				'inputModality',
				'outputModality',
				'inputModalityShort',
				'outputModalityShort',
				'modalityFilterHint',
			]) {
				assert.equal(typeof messages.filter[key], 'string', `${locale} filter.${key}`);
				assert.ok(messages.filter[key].length > 0, `${locale} filter.${key}`);
			}
			for (const key of ['toggleFilters', 'hideFilters', 'showFilters', 'removeFilter']) {
				assert.equal(typeof messages.models.filter[key], 'string', `${locale} models.filter.${key}`);
				assert.ok(messages.models.filter[key].length > 0, `${locale} models.filter.${key}`);
			}
			for (const modality of ['text', 'image', 'audio', 'video', 'file', 'embedding']) {
				assert.equal(typeof messages.modalities[modality], 'string', `${locale} modalities.${modality}`);
				assert.ok(messages.modalities[modality].length > 0, `${locale} modalities.${modality}`);
			}
		});
	}
});
