'use client';

import { deferQuery } from '@/lib/defer-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useProxyBaseUrlInput } from '@/components/proxy-connection-provider';
import { useLocale, useTranslations } from 'next-intl';
import { compareProvidersByKindThenName, liveProviderPickerLabel } from '@/lib/provider-kind';
import type { GatewayProvider } from '@/lib/types';
import { useFeedback } from '@/components/feedback';
import { flushSync } from 'react-dom';
import { miniMaxSpeechObjectUrl } from '@/lib/minimax-speech-preview';
import { readApiJson } from '@/lib/api-json';
import { validateAudioTranscriptionFile } from '@/lib/audio-transcriptions';
import { resolveModelKind } from '@octafuse/core/db/model-kind';
import {
	modelMatchesModalityFilter,
	type ModelInputModality,
	type ModelOutputModality,
} from '@octafuse/core/db/model-modalities';
import {
	imageRequestMetaFromBody,
	parseImagesGenerationsResponse,
	validateEditImageFiles,
	type ImageOperation,
	type ImagePreviewItem,
} from '@/lib/image-generations';
import { embeddingBodyTemplateFor, joinEmbeddingUsageHint } from '@/lib/embeddings';
import { inferPlaygroundParseMode, type PlaygroundProtocol } from '@/lib/playground/merge-assistant-text';
import { previewPlaygroundResponse, readPlaygroundTextStream } from '@/lib/playground/response-preview';
import { normalizeProtocol, parseLastStreamUsage, tryParseUsageSummary } from '@/lib/playground/usage-parsing';
import {
	buildSimulatorRequest,
	buildSimulatorDashScopeRealtimeUrl,
	buildSimulatorElevenLabsRealtimeUrl,
	withDashScopeRunTaskModel,
	type SimulatorGeminiAction,
	type SimulatorProtocol,
} from '@/lib/simulator/endpoint';
import {
	dashScopeRealtimeAudioContentType,
	defaultAudioInputModeForDashScopeOperation,
	isDashScopeRealtimeOperation,
	openDashScopeRealtimeClient,
	type DashScopeRealtimeOperation,
} from '@/lib/dashscope-realtime-client';
import {
	defaultAudioInputModeForElevenLabsOperation,
	elevenLabsRealtimeAudioBlob,
	elevenLabsRealtimeOutputFormat,
	extractElevenLabsRealtimeTranscript,
	isElevenLabsRealtimeOperation,
	openElevenLabsRealtimeClient,
	prepareElevenLabsRealtimeRequest,
	stopRealtimeClient,
} from '@/lib/elevenlabs-realtime-client';
import { useAdminPagePermissions } from '@/lib/admin-page-permissions';
import type { AdminModelRow } from '@/lib/services/admin/types';
import type { ApiResponse } from '@/lib/types';
import {
	DEFAULT_INVOKE_KIND,
	emptyModelKindCounts,
	GATEWAY_TOOL_IDS,
	audioOperationForKind,
	isAudioKind,
	isInvokeKind,
	isModelKindFilter,
	normalizeLegacyKindParam,
	parseGatewayToolId,
	resolveRequestOperation,
	type AudioOperation,
	type GatewayToolId,
	type InvokeKind,
	type ModelKindFilter,
	type OpenaiLlmOperation,
} from '@/lib/invoke-kind';
import { GATEWAY_TOOLS } from '@/lib/gateway-tools';
import {
	BODY_TEMPLATES,
	bodyTemplateForSelection,
	bodyTemplateForTool,
	LS_INVOKE_KIND,
	LS_MODEL_ID,
	LS_MODEL_KIND,
	LS_OPENAI_LLM_OPERATION,
	LS_PROTOCOL,
	LS_ROUTE_GROUP,
	LS_TOOL_ID,
	buildModelRoutingString,
	filterMatchingActiveRoutes,
	isBodyDirty,
	listDashScopeAudioClientOperations,
	listElevenLabsAudioClientOperations,
	listGatewayTools,
	listSupportedClientSurfaces,
	redactHeaders,
	resolveSimulatorMiniMaxImageOperation,
	tryParseProxyBaseUrl,
	type SimulatorClientSurfaceOptions,
} from './simulator-utils';
import type { ResponseMeta, ResponseTab, RouteListRow, SendBlockReason, WirePreview } from './types';

function manualSurfaces(kind: InvokeKind): SimulatorClientSurfaceOptions {
	const protocols: SimulatorProtocol[] = kind === 'asr' || kind === 'tts'
		? ['openai', 'dashscope', 'minimax', 'elevenlabs']
		: kind === 'image' ? ['openai', 'dashscope', 'minimax', 'volcengine', 'gemini']
		: kind === 'embedding' ? ['openai'] : ['openai', 'anthropic', 'gemini'];
	return { protocols, openaiLlmOperations: ['chat', 'responses'],
		geminiActions: ['generateContent', 'streamGenerateContent'], imageOperations: ['generations', 'edits'] };
}

function manualAudioOperations(protocol: SimulatorProtocol, operation: AudioOperation): string[] {
	const prefix = operation === 'transcriptions' ? 'audio.transcriptions' : 'audio.speech';
	if (protocol === 'elevenlabs') return [prefix + '.realtime'];
	if (protocol === 'dashscope') return [
		prefix + '.realtime.inference', prefix + '.realtime.session',
		...(operation === 'transcriptions' ? ['audio.transcriptions.multimodal', 'audio.transcriptions.async']
			: ['audio.speech', 'audio.speech.stream']),
	];
	return [];
}

function kindOfModel(m: AdminModelRow | null | undefined): ModelKindFilter {
	return m ? resolveModelKind(m) : 'llm';
}

export function useSimulatorPageState() {
	const t = useTranslations('simulator');
	const tCommon = useTranslations('common');
	const tKind = useTranslations('providers.kind');
	const locale = useLocale();
	const { confirm } = useFeedback();

	const proxyConnection = useProxyBaseUrlInput();
	const proxyBaseUrl = proxyConnection.value;
	const setProxyBaseUrl = proxyConnection.setValue;
	const [protocol, setProtocolState] = useState<SimulatorProtocol>('openai');
	const [openaiLlmOperation, setOpenaiLlmOperationState] = useState<OpenaiLlmOperation>('chat');
	const [geminiAction, setGeminiAction] = useState<SimulatorGeminiAction>('streamGenerateContent');
	const [imageOperation, setImageOperationState] = useState<ImageOperation>('generations');
	const [editFiles, setEditFiles] = useState<File[]>([]);
	const [audioFile, setAudioFile] = useState<File | null>(null);
	const [audioInputMode, setAudioInputModeState] = useState<'file' | 'microphone'>('file');

	const permissions = useAdminPagePermissions();
	const canReadModels = permissions.includes('models.read');
	const canReadRoutes = permissions.includes('routes.read');
	const canReadProviders = permissions.includes('providers.read');
	const manualRouting = !canReadModels || !canReadRoutes;
	const [models, setModels] = useState<AdminModelRow[]>([]);
	const [routes, setRoutes] = useState<RouteListRow[]>([]);
	const [providersById, setProvidersById] = useState<Map<string, GatewayProvider>>(new Map());
	const [loadingCatalog, setLoadingCatalog] = useState(true);
	const [catalogError, setCatalogError] = useState<string | null>(null);

	/** Tool mode uses `/v1/tools/*`; model mode keeps its own last selected type. */
	const [filterKind, setFilterKind] = useState<InvokeKind>(DEFAULT_INVOKE_KIND);
	const [filterInputModalities, setFilterInputModalities] = useState<ModelInputModality[]>([]);
	const [filterOutputModalities, setFilterOutputModalities] = useState<ModelOutputModality[]>([]);
	const lastModelKindRef = useRef<ModelKindFilter>('llm');
	const [filterModel, setFilterModel] = useState('');
	const [selectedModelId, setSelectedModelId] = useState('');
	const [selectedToolId, setSelectedToolId] = useState<GatewayToolId>(GATEWAY_TOOL_IDS[0] ?? 'web-search');
	const [dashScopeRealtimeOperation, setDashScopeRealtimeOperation] = useState<string>('');
	const [routeGroup, setRouteGroup] = useState('');
	const isToolKind = filterKind === 'tool';

	const [revealedSk, setRevealedSk] = useState('');

	const [bodyText, setBodyText] = useState(BODY_TEMPLATES.openai);
	const [bodyError, setBodyError] = useState<string | null>(null);
	const [infoHint, setInfoHint] = useState<string | null>(null);

	/** 切换音频输入方式时清除文件模式的旧错误，避免它继续显示在麦克风模式下。 */
	const setAudioInputMode = useCallback((mode: 'file' | 'microphone') => {
		setAudioInputModeState(mode);
		setBodyError(null);
	}, []);

	const [sending, setSending] = useState(false);
	const [interrupted, setInterrupted] = useState(false);
	const abortRef = useRef<AbortController | null>(null);
	const realtimeRef = useRef<WebSocket | null>(null);
	const [responseMeta, setResponseMeta] = useState<ResponseMeta | null>(null);
	const [responseText, setResponseText] = useState('');
	const [responseProtocol, setResponseProtocol] = useState<PlaygroundProtocol>('openai');
	const [usageHint, setUsageHint] = useState<string | null>(null);
	const [wirePreview, setWirePreview] = useState<WirePreview | null>(null);
	const [sentWireSnapshot, setSentWireSnapshot] = useState('');
	const [responseTab, setResponseTab] = useState<ResponseTab>('merged');
	const [imagePreviews, setImagePreviews] = useState<ImagePreviewItem[]>([]);
	const [audioPreviewUrl, setAudioPreviewUrl] = useState<string | null>(null);
	const realtimeAudioChunksRef = useRef<ArrayBuffer[]>([]);
	const [hydrated, setHydrated] = useState(false);

	// A response belongs to the execution target, not a later selection in the editor.
	useEffect(() => {
		setResponseMeta(null);
		setResponseText('');
		setUsageHint(null);
		setImagePreviews([]);
		setAudioPreviewUrl(null);
		setWirePreview(null);
		setBodyError(null);
		setInfoHint(null);
	}, [
		proxyBaseUrl,
		filterKind,
		selectedModelId,
		selectedToolId,
		routeGroup,
		protocol,
		openaiLlmOperation,
		geminiAction,
		imageOperation,
		dashScopeRealtimeOperation,
	]);

	const streamEndRef = useRef<HTMLSpanElement>(null);
	const mergedStreamEndRef = useRef<HTMLSpanElement>(null);

	const modelIdsWithActiveRouter = useMemo(() => {
		const s = new Set<string>();
		for (const r of routes) {
			if (r.model_id && String(r.status).toLowerCase() === 'active') {
				s.add(r.model_id);
			}
		}
		return s;
	}, [routes]);

	const routedModels = useMemo(
		() => models.filter((m) => modelIdsWithActiveRouter.has(m.id)),
		[models, modelIdsWithActiveRouter]
	);

	const modalityFilteredModels = useMemo(
		() =>
			routedModels.filter((m) =>
				modelMatchesModalityFilter(m, {
					input: filterInputModalities,
					output: filterOutputModalities,
				})
			),
		[routedModels, filterInputModalities, filterOutputModalities]
	);

	const kindCounts = useMemo(() => {
		const counts = { ...emptyModelKindCounts(), tool: GATEWAY_TOOLS.length };
		for (const m of modalityFilteredModels) {
			counts[kindOfModel(m)] += 1;
		}
		return counts;
	}, [modalityFilteredModels]);

	const modelsInKind = useMemo(
		() =>
			isToolKind
				? []
				: modalityFilteredModels.filter((m) => kindOfModel(m) === (filterKind as ModelKindFilter)),
		[modalityFilteredModels, filterKind, isToolKind]
	);

	const filteredModels = useMemo(() => {
		const q = filterModel.trim().toLowerCase();
		if (!q) return modelsInKind;
		return modelsInKind.filter(
			(m) =>
				m.id.toLowerCase().includes(q) ||
				(m.display_name ?? '').toLowerCase().includes(q) ||
				m.vendor.toLowerCase().includes(q)
		);
	}, [modelsInKind, filterModel]);

	const setFilterKindAndClear = useCallback(
		(next: InvokeKind) => {
			if (next === filterKind) return;
			if (next !== 'tool') lastModelKindRef.current = next;
			else if (filterKind !== 'tool') lastModelKindRef.current = filterKind;
			setFilterKind(next);
			setFilterModel('');
			setSelectedModelId('');
			setRouteGroup('');
			if (next === 'tool') {
				setBodyText(bodyTemplateForTool(selectedToolId));
				setBodyError(null);
			} else {
				setBodyText(
					bodyTemplateForSelection(
						protocol,
						next === 'image',
						imageOperation,
						next === 'asr' ? 'transcriptions' : next === 'tts' ? 'speech' : null,
						undefined,
						undefined,
						undefined,
						next === 'llm' ? openaiLlmOperation : 'chat'
					)
				);
				setBodyError(null);
			}
		},
		[filterKind, selectedToolId, protocol, imageOperation, openaiLlmOperation]
	);

	const setSimulatorMode = useCallback(
		(mode: 'models' | 'tools') => {
			if (sending) return;
			setFilterKindAndClear(mode === 'tools' ? 'tool' : lastModelKindRef.current);
		},
		[sending, setFilterKindAndClear]
	);

	const selectTool = useCallback((id: string) => {
		const parsed = parseGatewayToolId(id);
		if (!parsed) return;
		setSelectedToolId(parsed);
		setBodyText(bodyTemplateForTool(parsed));
		setBodyError(null);
	}, []);

	const routeGroupsForModel = useMemo(() => {
		if (!selectedModelId) return [] as string[];
		const set = new Set<string>();
		for (const r of routes) {
			if (r.model_id === selectedModelId && String(r.status).toLowerCase() === 'active' && r.route_group) {
				set.add(r.route_group);
			}
		}
		return Array.from(set).sort((a, b) => a.localeCompare(b));
	}, [routes, selectedModelId]);

	const selectedModel = useMemo(
		() => (isToolKind ? null : models.find((m) => m.id === selectedModelId) ?? null),
		[models, selectedModelId, isToolKind]
	);

	// Before a model is selected, use the active category for templates and controls too.
	const selectedModelKind = useMemo(
		() => (selectedModel ? kindOfModel(selectedModel) : isToolKind ? 'llm' : (filterKind as ModelKindFilter)),
		[selectedModel, filterKind, isToolKind]
	);
	const selectedModelIsImage = selectedModelKind === 'image';
	const selectedModelIsEmbedding = selectedModelKind === 'embedding';

	const selectedAudioOperation = useMemo<AudioOperation | null>(
		() => (isAudioKind(selectedModelKind) ? audioOperationForKind(selectedModelKind) : null),
		[selectedModelKind]
	);

	const selectedModelIsAudio = selectedAudioOperation != null;
	const realtimeOperationOptions = useMemo(
		() =>
			selectedModelId && selectedAudioOperation
				? manualRouting
					? manualAudioOperations(protocol, selectedAudioOperation)
					: protocol === 'elevenlabs'
					? listElevenLabsAudioClientOperations(routes, selectedModelId, routeGroup, selectedAudioOperation)
					: listDashScopeAudioClientOperations(routes, selectedModelId, routeGroup, selectedAudioOperation)
				: [],
		[routes, selectedModelId, routeGroup, selectedAudioOperation, protocol, manualRouting]
	);
	const selectedRealtimeOperation = useMemo(() => {
		if ((protocol !== 'dashscope' && protocol !== 'elevenlabs') || selectedAudioOperation == null) return null;
		if (dashScopeRealtimeOperation && realtimeOperationOptions.includes(dashScopeRealtimeOperation)) {
			return dashScopeRealtimeOperation;
		}
		// 没有匹配路由时不能虚构默认 operation，否则浏览器只会得到无法解释的握手错误。
		return realtimeOperationOptions[0] ?? null;
	}, [protocol, selectedAudioOperation, dashScopeRealtimeOperation, realtimeOperationOptions]);
	/** ElevenLabs 实时路由（`audio.*.realtime`）；HTTP 透传不算。 */
	const selectedElevenLabsRealtimeOperation =
		protocol === 'elevenlabs' && selectedRealtimeOperation && isElevenLabsRealtimeOperation(selectedRealtimeOperation)
			? selectedRealtimeOperation
			: null;
	// DashScope 实时 ASR 为 `audio.transcriptions.realtime.*`，ElevenLabs 为 `audio.transcriptions.realtime`。
	const selectedCanUseMicrophone = selectedRealtimeOperation?.startsWith('audio.transcriptions.realtime') ?? false;
	const setDashScopeRealtimeOperationForSelection = useCallback(
		(operation: string) => {
			if (!realtimeOperationOptions.includes(operation)) {
				return;
			}
			setDashScopeRealtimeOperation(operation);
			if (protocol === 'elevenlabs' && selectedAudioOperation) {
				setBodyText(
					bodyTemplateForSelection('elevenlabs', false, 'generations', selectedAudioOperation, undefined, operation)
				);
				setBodyError(null);
				return;
			}
			if (protocol === 'dashscope' && selectedAudioOperation) {
				const providerModelName = filterMatchingActiveRoutes(
					routes,
					selectedModelId,
					routeGroup,
					'dashscope',
					operation
				)[0]?.provider_model_name;
				setBodyText(
					bodyTemplateForSelection(
						'dashscope',
						false,
						'generations',
						selectedAudioOperation,
						undefined,
						operation as DashScopeRealtimeOperation,
						providerModelName
					)
				);
				setBodyError(null);
			}
		},
		[protocol, selectedAudioOperation, realtimeOperationOptions, routes, selectedModelId, routeGroup]
	);
	const selectedUsesDashScopeHttpAsr =
		protocol === 'dashscope' &&
		(selectedRealtimeOperation === 'audio.transcriptions.multimodal' ||
			selectedRealtimeOperation === 'audio.transcriptions.async' ||
			selectedRealtimeOperation === 'audio.speech' ||
			selectedRealtimeOperation === 'audio.speech.stream' ||
			selectedRealtimeOperation === 'audio.speech.multimodal');
	/** DashScope / ElevenLabs 实时 ASR 的麦克风模式不需要上传文件；发送和按钮校验共用这个判定。 */
	const usesDashScopeMicrophone = selectedCanUseMicrophone && audioInputMode === 'microphone';

	const modelRoutingString = useMemo(() => {
		if (!selectedModelId) return '';
		return buildModelRoutingString(selectedModelId, routeGroup);
	}, [selectedModelId, routeGroup]);

	const minimaxImageOperation = useMemo(
		() =>
			!isToolKind && selectedModelIsImage && !selectedModelIsAudio && protocol === 'minimax'
				? resolveSimulatorMiniMaxImageOperation(routes, selectedModelId, routeGroup, imageOperation)
				: undefined,
		[isToolKind, selectedModelIsImage, selectedModelIsAudio, protocol, routes, selectedModelId, routeGroup, imageOperation]
	);

	const requestOperation = isToolKind
		? null
		: (protocol === 'dashscope' || protocol === 'elevenlabs') && selectedRealtimeOperation
		? selectedRealtimeOperation
		: resolveRequestOperation({
				kind: filterKind,
				protocol,
				imageOperation,
				minimaxImageOperation,
				geminiAction,
				llmOperation: protocol === 'openai' ? openaiLlmOperation : undefined,
		  });
	const matchingRoutes = useMemo(
		() =>
			isToolKind
				? []
				: filterMatchingActiveRoutes(routes, selectedModelId, routeGroup, protocol, requestOperation ?? undefined),
		[routes, selectedModelId, routeGroup, protocol, requestOperation, isToolKind]
	);
	const customKindLabel = tKind('custom');
	const providerLabelFor = useCallback(
		(route: { provider_id: string; provider_name?: string | null }) => {
			const provider = providersById.get(route.provider_id);
			if (provider) return liveProviderPickerLabel(provider, locale, customKindLabel, route.provider_id);
			return (route.provider_name ?? '').trim() || route.provider_id;
		},
		[providersById, locale, customKindLabel]
	);
	const matchingRoutesForDisplay = useMemo(
		() =>
			[...matchingRoutes].sort((a, b) =>
				compareProvidersByKindThenName(
					providersById.get(a.provider_id) ?? {
						name: a.provider_name ?? a.provider_id,
					},
					providersById.get(b.provider_id) ?? {
						name: b.provider_name ?? b.provider_id,
					},
					locale,
					customKindLabel
				)
			),
		[matchingRoutes, providersById, locale, customKindLabel]
	);
	const supportedSurfaces = useMemo(
		() =>
			isToolKind
				? listSupportedClientSurfaces([], '', '')
				: manualRouting ? manualSurfaces(filterKind) : listSupportedClientSurfaces(routes, selectedModelId, routeGroup),
		[isToolKind, routes, selectedModelId, routeGroup, manualRouting, filterKind]
	);
	const selectedDashScopeTtsProviderModelName = useMemo(() => {
		if (selectedAudioOperation === 'speech' || (selectedModelIsImage && !selectedModelIsAudio)) {
			return (
				matchingRoutes.find((candidate) => candidate.upstream_protocol === protocol)?.provider_model_name ??
				matchingRoutes.find((candidate) => candidate.upstream_protocol === 'dashscope')?.provider_model_name ??
				matchingRoutes.find((candidate) => candidate.upstream_protocol === 'minimax')?.provider_model_name ??
				matchingRoutes.find((candidate) => candidate.upstream_protocol === 'elevenlabs')?.provider_model_name ??
				matchingRoutes[0]?.provider_model_name
			);
		}
		return undefined;
	}, [matchingRoutes, protocol, selectedAudioOperation, selectedModelIsAudio, selectedModelIsImage]);

	const sendBlockReason = useMemo((): SendBlockReason => {
		const parsed = tryParseProxyBaseUrl(proxyBaseUrl);
		if (!parsed.ok) return 'proxyBaseUrl';
		if (isToolKind) {
			if (!selectedToolId) return 'tool';
		} else {
			if (!selectedModelId) return 'model';
			if (
				selectedModelIsAudio &&
				protocol !== 'openai' &&
				protocol !== 'dashscope' &&
				protocol !== 'minimax' &&
				protocol !== 'elevenlabs'
			) {
				return 'audioProtocol';
			}
			if (
				selectedModelIsImage &&
				!selectedModelIsAudio &&
				protocol !== 'openai' &&
				protocol !== 'dashscope' &&
				protocol !== 'minimax' &&
				protocol !== 'volcengine' &&
				protocol !== 'gemini'
			) {
				return 'imageProtocol';
			}
			if (!manualRouting && matchingRoutes.length === 0) return 'route';
			if (
				selectedAudioOperation === 'transcriptions' &&
				(protocol === 'openai' || protocol === 'dashscope' || protocol === 'minimax' || protocol === 'elevenlabs')
			) {
				const fileUrl = (() => {
					try {
						const parsed = JSON.parse(bodyText) as { file_url?: unknown };
						return typeof parsed.file_url === 'string' ? parsed.file_url.trim() : '';
					} catch {
						return '';
					}
				})();
				if (!usesDashScopeMicrophone && !selectedUsesDashScopeHttpAsr && !fileUrl) {
					const validated = validateAudioTranscriptionFile(audioFile);
					if (!validated.ok) return 'audioFile';
				}
			}
			if (
				selectedModelIsImage &&
				!selectedModelIsAudio &&
				(protocol === 'openai' || protocol === 'minimax') &&
				imageOperation === 'edits'
			) {
				const hasJsonEditImages =
					protocol === 'minimax' &&
					(() => {
						try {
							const parsed = JSON.parse(bodyText) as { images?: unknown };
							return Array.isArray(parsed.images) && parsed.images.length > 0;
						} catch {
							return false;
						}
					})();
				if (!hasJsonEditImages) {
					const validated = validateEditImageFiles(editFiles);
					if (!validated.ok) return 'editImages';
				}
			}
		}
		if (!revealedSk || !revealedSk.startsWith('sk-')) return 'key';
		return null;
	}, [
		proxyBaseUrl,
		isToolKind,
		selectedToolId,
		selectedModelId,
		selectedModelIsImage,
		selectedModelIsAudio,
		selectedAudioOperation,
		usesDashScopeMicrophone,
		selectedUsesDashScopeHttpAsr,
		bodyText,
		protocol,
		imageOperation,
		editFiles,
		audioFile,
		revealedSk,
		matchingRoutes,
		manualRouting,
	]);

	const sendBlockedHint = useMemo(() => {
		switch (sendBlockReason) {
			case 'proxyBaseUrl':
				return t('readyNeedProxyUrl');
			case 'model':
				return t('readyNeedModel');
			case 'tool':
				return t('readyNeedTool');
			case 'imageProtocol':
				return t('readyNeedOpenaiForImage');
			case 'audioProtocol':
				return t('protocolLockedAudio');
			case 'audioFile': {
				if (!audioFile) return null;
				const validated = validateAudioTranscriptionFile(audioFile);
				return validated.ok ? null : validated.error;
			}
			case 'route':
				return t('matchingRoutesEmpty');
			case 'editImages': {
				// Empty-file hint is shown under the reference-images control; only surface size/count errors here.
				if (editFiles.length === 0) return null;
				const validated = validateEditImageFiles(editFiles);
				return validated.ok ? null : validated.error;
			}
			case 'keyLoading':
				return t('readyNeedKeyLoading');
			case 'key':
				return t('readyNeedKey');
			default:
				return null;
		}
	}, [sendBlockReason, editFiles, audioFile, t]);

	const liveWirePreview = useMemo((): WirePreview | null => {
		const parsed = tryParseProxyBaseUrl(proxyBaseUrl);
		if (!parsed.ok || !revealedSk?.startsWith('sk-')) return null;
		if (isToolKind) {
			if (!selectedToolId) return null;
		} else if (!selectedModelId) {
			return null;
		}
		let bodyObj: Record<string, unknown>;
		try {
			bodyObj = JSON.parse(bodyText) as Record<string, unknown>;
			if (bodyObj === null || typeof bodyObj !== 'object' || Array.isArray(bodyObj)) return null;
		} catch {
			return null;
		}
		const routing = modelRoutingString;
		if (!isToolKind && (protocol === 'openai' || protocol === 'anthropic')) {
			bodyObj = { ...bodyObj, model: routing };
		}
		try {
			const audioOperation =
				!isToolKind &&
				(protocol === 'openai' || protocol === 'dashscope' || protocol === 'minimax' || protocol === 'elevenlabs')
					? selectedAudioOperation
					: null;
			if (selectedElevenLabsRealtimeOperation && audioOperation) {
				const prepared = prepareElevenLabsRealtimeRequest(selectedElevenLabsRealtimeOperation, bodyObj);
				const url = buildSimulatorElevenLabsRealtimeUrl({
					baseUrl: parsed.base,
					modelForRouting: routing,
					operation: selectedElevenLabsRealtimeOperation,
					voiceId: prepared.voiceId,
					query: prepared.query,
				});
				return {
					method: 'WebSocket',
					url,
					headers: {
						'Sec-WebSocket-Protocol': 'octafuse-api-key.***',
					},
					bodyText: JSON.stringify({ first_frame: prepared.initFrame, text: prepared.text }, null, 2),
				};
			}
			if (protocol === 'dashscope' && audioOperation && !selectedUsesDashScopeHttpAsr) {
				const operation = selectedRealtimeOperation;
				if (!operation) return null;
				const url = buildSimulatorDashScopeRealtimeUrl({
					baseUrl: parsed.base,
					modelForRouting: routing,
					operation,
				});
				return {
					method: 'WebSocket',
					url,
					headers: {
						'Sec-WebSocket-Protocol': 'octafuse-api-key.***',
					},
					bodyText: JSON.stringify(withDashScopeRunTaskModel(bodyObj, operation, routing), null, 2),
				};
			}
			const useImages =
				!isToolKind &&
				selectedModelIsImage &&
				!selectedModelIsAudio &&
				(protocol === 'openai' || protocol === 'minimax' || protocol === 'volcengine' || protocol === 'gemini');
			const built = buildSimulatorRequest({
				baseUrl: parsed.base,
				kind: filterKind,
				toolId: isToolKind ? selectedToolId : undefined,
				protocol,
				modelForRouting: routing || selectedToolId,
				geminiAction: protocol === 'gemini' ? geminiAction : undefined,
				llmOperation: protocol === 'openai' ? openaiLlmOperation : undefined,
				body: bodyObj,
				apiKey: revealedSk,
				audioOperation: audioOperation ?? undefined,
				audioFile: audioOperation === 'transcriptions' ? audioFile : undefined,
				dashscopeRequestOperation: selectedUsesDashScopeHttpAsr ? selectedRealtimeOperation ?? undefined : undefined,
				imageOperation: useImages ? imageOperation : undefined,
				minimaxImageOperation: useImages && protocol === 'minimax' ? minimaxImageOperation : undefined,
				editImages: useImages && imageOperation === 'edits' ? editFiles : undefined,
			});
			return {
				method: 'POST',
				url: built.url,
				headers: redactHeaders(built.headers),
				bodyText: built.formData ? built.multipartSummary ?? '(multipart)' : built.bodyText,
				isMultipart: Boolean(built.formData),
			};
		} catch {
			return null;
		}
	}, [
		proxyBaseUrl,
		isToolKind,
		selectedToolId,
		selectedModelId,
		revealedSk,
		bodyText,
		modelRoutingString,
		protocol,
		geminiAction,
		openaiLlmOperation,
		filterKind,
		selectedModelIsImage,
		selectedModelIsAudio,
		selectedAudioOperation,
		selectedRealtimeOperation,
		selectedElevenLabsRealtimeOperation,
		imageOperation,
		minimaxImageOperation,
		editFiles,
		audioFile,
		selectedUsesDashScopeHttpAsr,
	]);

	const wireSent = Boolean(wirePreview && sentWireSnapshot === JSON.stringify(liveWirePreview));
	const displayWire = wireSent ? wirePreview : liveWirePreview;

	const mergedAssistantParts = useMemo(
		() =>
			previewPlaygroundResponse(
				responseText,
				responseProtocol,
				responseMeta?.contentType ?? null,
				!sending && !interrupted
			),
		[responseText, responseProtocol, responseMeta?.contentType, sending, interrupted]
	);

	const { mergedReasoningDisplay, mergedBodyDisplay } = useMemo(() => {
		const hasRaw = responseText.trim().length > 0;
		const p = mergedAssistantParts;
		const reasoningDisplay =
			p.reasoning || (sending && hasRaw ? t('receiving') : '') || (!sending && hasRaw && !p.reasoning ? '—' : '');
		const bodyDisplay =
			p.body ||
			(sending && hasRaw ? t('receiving') : '') ||
			(!sending && hasRaw && !p.body ? (!p.reasoning ? t('couldNotExtractBody') : '—') : '');
		return {
			mergedReasoningDisplay: reasoningDisplay,
			mergedBodyDisplay: bodyDisplay,
		};
	}, [mergedAssistantParts, responseText, sending, t]);

	const scrollStreamToBottom = useCallback(() => {
		const scrollOverflowParent = (el: HTMLElement | null) => {
			const container = el?.parentElement;
			if (!container) return;
			container.scrollTop = container.scrollHeight;
		};
		scrollOverflowParent(streamEndRef.current);
		scrollOverflowParent(mergedStreamEndRef.current);
	}, []);

	/** 每次替换或离开页面时释放浏览器生成的语音 Blob URL。 */
	useEffect(() => {
		return () => {
			if (audioPreviewUrl) URL.revokeObjectURL(audioPreviewUrl);
		};
	}, [audioPreviewUrl]);

	useEffect(() => {
		try {
			const p = localStorage.getItem(LS_PROTOCOL);
			const llmOpRaw = localStorage.getItem(LS_OPENAI_LLM_OPERATION);
			const llmOp: OpenaiLlmOperation = llmOpRaw === 'responses' ? 'responses' : 'chat';
			if (llmOpRaw === 'responses' || llmOpRaw === 'chat') {
				setOpenaiLlmOperationState(llmOp);
			}
			if (p === 'openai' || p === 'anthropic' || p === 'gemini' || p === 'dashscope') {
				setProtocolState(p);
				setBodyText(
					p === 'openai'
						? bodyTemplateForSelection('openai', false, 'generations', null, undefined, undefined, undefined, llmOp)
						: BODY_TEMPLATES[p]
				);
			} else if (llmOp === 'responses') {
				setBodyText(
					bodyTemplateForSelection('openai', false, 'generations', null, undefined, undefined, undefined, llmOp)
				);
			}
			const savedModelKind = localStorage.getItem(LS_MODEL_KIND);
			if (savedModelKind && isModelKindFilter(savedModelKind)) lastModelKindRef.current = savedModelKind;
			const storedKind = localStorage.getItem(LS_INVOKE_KIND);
			const kindRaw = storedKind ? normalizeLegacyKindParam(storedKind) : storedKind;
			if (kindRaw && isInvokeKind(kindRaw)) {
				setFilterKind(kindRaw);
				if (kindRaw !== 'tool') lastModelKindRef.current = kindRaw;
			}
			const toolRaw = localStorage.getItem(LS_TOOL_ID);
			const toolParsed = parseGatewayToolId(toolRaw);
			if (toolParsed) setSelectedToolId(toolParsed);
			if (kindRaw === 'tool') {
				setBodyText(bodyTemplateForTool(toolParsed ?? GATEWAY_TOOL_IDS[0] ?? 'web-search'));
			}
			const mid = localStorage.getItem(LS_MODEL_ID);
			if (mid) setSelectedModelId(mid);
			const rg = localStorage.getItem(LS_ROUTE_GROUP);
			if (rg != null) setRouteGroup(rg);
		} catch {
			// ignore
		}
		setHydrated(true);
	}, []);

	useEffect(() => {
		if (!hydrated) return;
		try {
			localStorage.setItem(LS_PROTOCOL, protocol);
		} catch {
			// ignore
		}
	}, [protocol, hydrated]);

	useEffect(() => {
		if (!hydrated) return;
		try {
			localStorage.setItem(LS_OPENAI_LLM_OPERATION, openaiLlmOperation);
		} catch {
			// ignore
		}
	}, [openaiLlmOperation, hydrated]);

	useEffect(() => {
		if (!hydrated) return;
		try {
			if (selectedModelId) localStorage.setItem(LS_MODEL_ID, selectedModelId);
			else localStorage.removeItem(LS_MODEL_ID);
		} catch {
			// ignore
		}
	}, [selectedModelId, hydrated]);

	useEffect(() => {
		if (!hydrated) return;
		try {
			localStorage.setItem(LS_ROUTE_GROUP, routeGroup);
		} catch {
			// ignore
		}
	}, [routeGroup, hydrated]);

	useEffect(() => {
		if (!hydrated) return;
		try {
			localStorage.setItem(LS_INVOKE_KIND, filterKind);
			if (filterKind !== 'tool') {
				lastModelKindRef.current = filterKind;
				localStorage.setItem(LS_MODEL_KIND, filterKind);
			}
		} catch {
			// ignore
		}
	}, [filterKind, hydrated]);

	useEffect(() => {
		if (!hydrated) return;
		try {
			localStorage.setItem(LS_TOOL_ID, selectedToolId);
		} catch {
			// ignore
		}
	}, [selectedToolId, hydrated]);

	useEffect(() => {
		let cancelled = false;
		const cancel = deferQuery(async () => {
			setLoadingCatalog(true);
			setCatalogError(null);
			try {
				const [mRes, rRes, pRes] = await Promise.all([
					canReadModels ? fetch('/api/admin/models') : Response.json({ success: true, data: [] }),
					canReadRoutes ? fetch('/api/admin/routes') : Response.json({ success: true, data: [] }),
					canReadProviders ? fetch('/api/admin/providers') : Response.json({ success: true, data: [] }),
				]);
				const mData = await readApiJson<AdminModelRow[]>(mRes);
				const rData = await readApiJson<RouteListRow[]>(rRes);
				const pData = await readApiJson<GatewayProvider[]>(pRes);
				if (cancelled) return;
				if (mData.success && Array.isArray(mData.data)) {
					setModels(mData.data);
				} else {
					setCatalogError(mData.message ?? tCommon('failedToLoadModels'));
				}
				if (rData.success && Array.isArray(rData.data)) {
					setRoutes(rData.data);
				} else if (!cancelled) {
					setCatalogError((prev) => prev ?? rData.message ?? tCommon('failedToLoadRoutes'));
				}
				if (pData.success && Array.isArray(pData.data)) {
					setProvidersById(new Map(pData.data.map((provider) => [provider.id, provider])));
				}
			} catch (e) {
				if (!cancelled) setCatalogError(e instanceof Error ? e.message : tCommon('failedToLoadModels'));
			} finally {
				if (!cancelled) setLoadingCatalog(false);
			}
		});
		return () => {
			cancel();
			cancelled = true;
		};
	}, [tCommon, canReadModels, canReadRoutes, canReadProviders]);

	useEffect(() => {
		if (!selectedModelId) return;
		if (routeGroup && !routeGroupsForModel.includes(routeGroup) && routeGroupsForModel.length > 0) {
			setRouteGroup('');
		}
	}, [selectedModelId, routeGroup, routeGroupsForModel]);

	useEffect(() => {
		if (loadingCatalog || manualRouting || isToolKind || !selectedModelId) return;
		if (!modelIdsWithActiveRouter.has(selectedModelId)) {
			setSelectedModelId('');
			setRouteGroup('');
		}
	}, [loadingCatalog, manualRouting, isToolKind, selectedModelId, modelIdsWithActiveRouter]);

	/**
	 * localStorage 恢复的模型可能是 Image/Audio：把 Kind 对齐到该模型，
	 * 避免默认 LLM 视图立刻把选中项清掉。Tools 模式不跟模型对齐。
	 */
	useEffect(() => {
		if (isToolKind) return;
		if (!selectedModelId || models.length === 0) return;
		const m = models.find((x) => x.id === selectedModelId);
		if (!m) return;
		const k = kindOfModel(m);
		if (k !== filterKind) {
			setFilterKind(k);
		}
	}, [models, selectedModelId, filterKind, isToolKind]);

	const prevSelectedSpecialKindRef = useRef<'none' | 'image' | 'audio' | 'embedding'>('none');

	/** Image / Audio models: force openai + kind template; leaving restores chat template. */
	useEffect(() => {
		if (isToolKind) {
			prevSelectedSpecialKindRef.current = 'none';
			return;
		}
		if (selectedAudioOperation) {
			const audioProtocol =
				protocol === 'dashscope' || protocol === 'minimax' || protocol === 'elevenlabs'
					? protocol
					: ('openai' as const);
			if (protocol !== audioProtocol) setProtocolState(audioProtocol);
			setBodyText(
				bodyTemplateForSelection(
					audioProtocol,
					false,
					'generations',
					selectedAudioOperation,
					undefined,
					selectedRealtimeOperation,
					selectedDashScopeTtsProviderModelName
				)
			);
			setBodyError(null);
			setImagePreviews([]);
			setAudioPreviewUrl(null);
			setEditFiles([]);
			setAudioFile(null);
			setAudioInputMode(
				protocol === 'elevenlabs'
					? defaultAudioInputModeForElevenLabsOperation(selectedRealtimeOperation)
					: defaultAudioInputModeForDashScopeOperation(selectedRealtimeOperation)
			);
			prevSelectedSpecialKindRef.current = 'audio';
			return;
		}
		if (selectedModelIsEmbedding) {
			const embeddingProtocol = protocol === 'gemini' ? 'gemini' : ('openai' as const);
			if (protocol !== embeddingProtocol) setProtocolState(embeddingProtocol);
			setBodyText(embeddingBodyTemplateFor({ protocol: embeddingProtocol }));
			setBodyError(null);
			setImagePreviews([]);
			setAudioPreviewUrl(null);
			setEditFiles([]);
			setAudioFile(null);
			prevSelectedSpecialKindRef.current = 'embedding';
			return;
		}
		if (selectedModelIsImage) {
			const imageProtocol =
				protocol === 'dashscope' || protocol === 'minimax' || protocol === 'volcengine' || protocol === 'gemini'
					? protocol
					: 'openai';
			if (protocol !== imageProtocol) setProtocolState(imageProtocol);
			setBodyText(
				bodyTemplateForSelection(
					imageProtocol,
					true,
					imageOperation,
					null,
					undefined,
					undefined,
					selectedDashScopeTtsProviderModelName,
					'chat',
					undefined,
					selectedModelId
				)
			);
			setBodyError(null);
			setImagePreviews([]);
			setAudioPreviewUrl(null);
			setAudioFile(null);
			prevSelectedSpecialKindRef.current = 'image';
			return;
		}
		if (prevSelectedSpecialKindRef.current !== 'none') {
			setImageOperationState('generations');
			setEditFiles([]);
			setAudioFile(null);
			setBodyText(
				bodyTemplateForSelection(
					protocol,
					false,
					'generations',
					null,
					undefined,
					undefined,
					undefined,
					openaiLlmOperation
				)
			);
			setBodyError(null);
			setImagePreviews([]);
			setAudioPreviewUrl(null);
			prevSelectedSpecialKindRef.current = 'none';
		}
	}, [
		selectedModelId,
		selectedModelIsImage,
		selectedModelIsEmbedding,
		selectedAudioOperation,
		selectedRealtimeOperation,
		selectedDashScopeTtsProviderModelName,
		matchingRoutes,
		manualRouting,
		protocol,
		imageOperation,
		openaiLlmOperation,
		setAudioInputMode,
		isToolKind,
	]);

	useEffect(() => {
		if (isToolKind || !selectedModelId || supportedSurfaces.protocols.length === 0) return;
		const nextProtocol = supportedSurfaces.protocols.includes(protocol) ? protocol : supportedSurfaces.protocols[0];
		const nextOpenaiOp =
			nextProtocol === 'openai' &&
			supportedSurfaces.openaiLlmOperations.length > 0 &&
			!supportedSurfaces.openaiLlmOperations.includes(openaiLlmOperation)
				? supportedSurfaces.openaiLlmOperations[0]
				: openaiLlmOperation;
		const nextImageOp =
			selectedModelIsImage &&
			supportedSurfaces.imageOperations.length > 0 &&
			!supportedSurfaces.imageOperations.includes(imageOperation)
				? supportedSurfaces.imageOperations[0]
				: imageOperation;
		if (nextProtocol === protocol && nextOpenaiOp === openaiLlmOperation && nextImageOp === imageOperation) {
			return;
		}
		if (nextProtocol !== protocol) setProtocolState(nextProtocol);
		if (nextOpenaiOp !== openaiLlmOperation) setOpenaiLlmOperationState(nextOpenaiOp);
		if (nextImageOp !== imageOperation) setImageOperationState(nextImageOp);
		setBodyText(
			bodyTemplateForSelection(
				nextProtocol,
				selectedModelIsImage &&
					selectedAudioOperation == null &&
					(nextProtocol === 'openai' ||
						nextProtocol === 'dashscope' ||
						nextProtocol === 'minimax' ||
						nextProtocol === 'volcengine' ||
						nextProtocol === 'gemini'),
				nextImageOp,
				nextProtocol === 'openai' || nextProtocol === 'dashscope' ? selectedAudioOperation : null,
				undefined,
				nextProtocol === 'dashscope' ? selectedRealtimeOperation : null,
				selectedDashScopeTtsProviderModelName,
				nextProtocol === 'openai' ? nextOpenaiOp : 'chat',
				undefined,
				selectedModelId
			)
		);
		setBodyError(null);
	}, [
		isToolKind,
		selectedModelId,
		supportedSurfaces,
		protocol,
		openaiLlmOperation,
		imageOperation,
		selectedModelIsImage,
		selectedAudioOperation,
		selectedRealtimeOperation,
		selectedDashScopeTtsProviderModelName,
	]);

	const setImageOperation = useCallback(
		(next: ImageOperation) => {
			if (next === imageOperation) return;
			setImageOperationState(next);
			if (selectedModelIsImage && (protocol === 'openai' || protocol === 'minimax')) {
				setBodyText(
					bodyTemplateForSelection(
						protocol,
						true,
						next,
						null,
						undefined,
						undefined,
						selectedDashScopeTtsProviderModelName,
						'chat',
						undefined,
						selectedModelId
					)
				);
				setBodyError(null);
			}
			if (next === 'generations') {
				setEditFiles([]);
			}
		},
		[imageOperation, selectedModelIsImage, protocol, selectedDashScopeTtsProviderModelName, selectedModelId]
	);

	const applyProtocolTemplate = useCallback(
		(next: SimulatorProtocol) => {
			setProtocolState(next);
			const nextMinimaxImageOp =
				next === 'minimax' && selectedModelIsImage && !selectedModelIsAudio
					? resolveSimulatorMiniMaxImageOperation(routes, selectedModelId, routeGroup, imageOperation)
					: undefined;
			const nextRequestOperation =
				next === 'dashscope' && selectedRealtimeOperation
					? selectedRealtimeOperation
					: resolveRequestOperation({
							kind: filterKind,
							protocol: next,
							imageOperation,
							minimaxImageOperation: nextMinimaxImageOp,
							geminiAction,
							llmOperation: next === 'openai' ? openaiLlmOperation : undefined,
					  });
			const matched = filterMatchingActiveRoutes(
				routes,
				selectedModelId,
				routeGroup,
				next,
				nextRequestOperation ?? undefined
			);
			const providerModelName =
				matched.find((candidate) => candidate.upstream_protocol === next)?.provider_model_name ??
				matched.find((candidate) => candidate.upstream_protocol === 'dashscope')?.provider_model_name ??
				matched.find((candidate) => candidate.upstream_protocol === 'minimax')?.provider_model_name ??
				matched.find((candidate) => candidate.upstream_protocol === 'elevenlabs')?.provider_model_name ??
				matched[0]?.provider_model_name;
			setBodyText(
				bodyTemplateForSelection(
					next,
					selectedModelIsImage &&
						selectedAudioOperation == null &&
						(next === 'openai' ||
							next === 'dashscope' ||
							next === 'minimax' ||
							next === 'volcengine' ||
							next === 'gemini'),
					imageOperation,
					next === 'openai' || next === 'dashscope' || next === 'minimax' || next === 'elevenlabs'
						? selectedAudioOperation
						: null,
					undefined,
					next === 'dashscope' ? selectedRealtimeOperation : null,
					providerModelName,
					next === 'openai' ? openaiLlmOperation : 'chat',
					undefined,
					selectedModelId
				)
			);
			setBodyError(null);
		},
		[
			selectedModelIsImage,
			selectedAudioOperation,
			selectedRealtimeOperation,
			imageOperation,
			filterKind,
			geminiAction,
			openaiLlmOperation,
			routes,
			selectedModelId,
			routeGroup,
		]
	);

	const requestProtocolChange = useCallback(
		async (next: SimulatorProtocol) => {
			if (next === protocol) return;
			if (selectedModelIsEmbedding) {
				if (next !== 'openai' && next !== 'gemini') {
					setInfoHint(t('protocolLockedEmbedding'));
					return;
				}
				setProtocolState(next);
				setBodyText(embeddingBodyTemplateFor({ protocol: next }));
				setBodyError(null);
				return;
			}
			if (
				selectedModelIsAudio &&
				next !== 'openai' &&
				next !== 'dashscope' &&
				next !== 'minimax' &&
				next !== 'elevenlabs'
			) {
				setInfoHint(t('protocolLockedAudio'));
				return;
			}
			if (
				selectedModelIsImage &&
				!selectedModelIsAudio &&
				next !== 'openai' &&
				next !== 'dashscope' &&
				next !== 'minimax' &&
				next !== 'volcengine' &&
				next !== 'gemini'
			) {
				setInfoHint(t('readyNeedOpenaiForImage'));
				return;
			}
			if (
				isBodyDirty(
					bodyText,
					protocol,
					selectedModelIsImage && !selectedModelIsAudio,
					imageOperation,
					selectedAudioOperation,
					undefined,
					selectedRealtimeOperation,
					selectedDashScopeTtsProviderModelName,
					openaiLlmOperation,
					undefined,
					selectedModelId
				)
			) {
				const ok = await confirm({ title: t('protocolSwitchConfirm') });
				if (!ok) return;
			}
			applyProtocolTemplate(next);
		},
		[
			protocol,
			bodyText,
			t,
			applyProtocolTemplate,
			selectedModelIsImage,
			selectedModelIsAudio,
			selectedModelIsEmbedding,
			selectedAudioOperation,
			selectedRealtimeOperation,
			selectedDashScopeTtsProviderModelName,
			imageOperation,
			openaiLlmOperation,
			selectedModelId,
			confirm,
		]
	);

	const requestOpenaiLlmOperationChange = useCallback(
		async (next: OpenaiLlmOperation) => {
			if (next === openaiLlmOperation) return;
			if (
				isBodyDirty(
					bodyText,
					protocol,
					selectedModelIsImage && !selectedModelIsAudio,
					imageOperation,
					selectedAudioOperation,
					undefined,
					selectedRealtimeOperation,
					selectedDashScopeTtsProviderModelName,
					openaiLlmOperation,
					undefined,
					selectedModelId
				)
			) {
				const ok = await confirm({ title: t('openaiOperationSwitchConfirm') });
				if (!ok) return;
			}
			setOpenaiLlmOperationState(next);
			setBodyText(
				bodyTemplateForSelection(
					protocol,
					selectedModelIsImage && !selectedModelIsAudio,
					imageOperation,
					selectedAudioOperation,
					undefined,
					selectedRealtimeOperation,
					selectedDashScopeTtsProviderModelName,
					next,
					undefined,
					selectedModelId
				)
			);
			setBodyError(null);
		},
		[
			openaiLlmOperation,
			bodyText,
			protocol,
			selectedModelIsImage,
			selectedModelIsAudio,
			imageOperation,
			selectedAudioOperation,
			selectedRealtimeOperation,
			selectedDashScopeTtsProviderModelName,
			selectedModelId,
			t,
			confirm,
		]
	);

	const applyCurrentTemplate = useCallback(() => {
		setBodyText(
			isToolKind
				? bodyTemplateForTool(selectedToolId)
				: bodyTemplateForSelection(
						protocol,
						selectedModelIsImage && !selectedModelIsAudio,
						imageOperation,
						selectedAudioOperation,
						undefined,
						selectedRealtimeOperation,
						selectedDashScopeTtsProviderModelName,
						openaiLlmOperation,
						undefined,
						selectedModelId
				  )
		);
		setBodyError(null);
	}, [
		isToolKind,
		selectedToolId,
		protocol,
		selectedModelIsImage,
		selectedModelIsAudio,
		selectedAudioOperation,
		selectedRealtimeOperation,
		selectedDashScopeTtsProviderModelName,
		imageOperation,
		openaiLlmOperation,
		selectedModelId,
	]);

	const stop = useCallback(() => {
		setInterrupted(true);
		abortRef.current?.abort();
		if (realtimeRef.current) {
			stopRealtimeClient(realtimeRef.current);
			realtimeRef.current = null;
		}
	}, []);

	const send = useCallback(async () => {
		setInfoHint(null);
		const parsed = tryParseProxyBaseUrl(proxyBaseUrl);
		if (!parsed.ok) {
			setBodyError(parsed.reason === 'empty' ? t('errProxyUrlRequired') : t('errProxyUrlInvalid'));
			return;
		}
		const base = parsed.base;

		if (isToolKind) {
			if (!selectedToolId) {
				setBodyError(t('errSelectTool'));
				return;
			}
		} else if (!selectedModelId) {
			setBodyError(t('errSelectModel'));
			return;
		} else if (!manualRouting && matchingRoutes.length === 0) {
			// WebSocket API 不暴露非 101 握手正文，发送前直接给出真实路由错误。
			setBodyError(t('matchingRoutesEmpty'));
			return;
		}
		if (!revealedSk || !revealedSk.startsWith('sk-')) {
			setBodyError(t('errSelectKey'));
			return;
		}

		let bodyObj: Record<string, unknown>;
		try {
			bodyObj = JSON.parse(bodyText) as Record<string, unknown>;
			if (bodyObj === null || typeof bodyObj !== 'object' || Array.isArray(bodyObj)) {
				setBodyError(t('errBodyMustBeObject'));
				return;
			}
		} catch {
			setBodyError(tCommon('invalidJson'));
			return;
		}

		const protoNorm = normalizeProtocol(protocol);
		setResponseProtocol(protoNorm);

		const routing = modelRoutingString;
		if (!isToolKind && (protocol === 'openai' || protocol === 'anthropic')) {
			const prev = bodyObj.model;
			bodyObj = { ...bodyObj, model: routing };
			if (prev !== routing) {
				setInfoHint(t('infoModelOverwritten', { model: routing }));
			}
		}

		const audioOperation =
			!isToolKind &&
			(protocol === 'openai' || protocol === 'dashscope' || protocol === 'minimax' || protocol === 'elevenlabs')
				? selectedAudioOperation
				: null;
		const useImages =
			!isToolKind &&
			selectedModelIsImage &&
			!selectedModelIsAudio &&
			(protocol === 'openai' || protocol === 'minimax' || protocol === 'volcengine' || protocol === 'gemini');
		if (audioOperation === 'transcriptions') {
			const fileUrl = typeof bodyObj.file_url === 'string' ? bodyObj.file_url.trim() : '';
			if (!usesDashScopeMicrophone && !selectedUsesDashScopeHttpAsr && !fileUrl) {
				const validated = validateAudioTranscriptionFile(audioFile);
				if (!validated.ok) {
					setBodyError(validated.error);
					return;
				}
			}
		}

		const isDashScopeRealtime = protocol === 'dashscope' && audioOperation != null && !selectedUsesDashScopeHttpAsr;
		if (isDashScopeRealtime) {
			const operation = selectedRealtimeOperation;
			if (!operation || !isDashScopeRealtimeOperation(operation)) {
				setBodyError(t('readyNeedModel'));
				return;
			}
			const url = buildSimulatorDashScopeRealtimeUrl({
				baseUrl: base,
				modelForRouting: routing,
				operation,
			});
			// inference 入口按 run-task 的 payload.model 选路由，URL 不再带 ?model=。
			bodyObj = withDashScopeRunTaskModel(bodyObj, operation, routing);
			setBodyError(null);
			setInterrupted(false);
			setSending(true);
			setResponseText('');
			setUsageHint(null);
			setImagePreviews([]);
			setAudioPreviewUrl(null);
			realtimeAudioChunksRef.current = [];
			setResponseMeta(null);
			setResponseTab('raw');
			setSentWireSnapshot(JSON.stringify(liveWirePreview));
			setWirePreview({
				method: 'WebSocket',
				url,
				headers: {
					'Sec-WebSocket-Protocol': 'octafuse-api-key.***',
				},
				bodyText: JSON.stringify(bodyObj, null, 2),
			});
			const startedAt = performance.now();
			const realtimeAudioType = dashScopeRealtimeAudioContentType(JSON.stringify(bodyObj));
			try {
				const socket = openDashScopeRealtimeClient({
					url,
					operation,
					apiKey: revealedSk,
					initialMessage: JSON.stringify(bodyObj),
					audioInput: selectedCanUseMicrophone ? audioInputMode : 'file',
					audioFile: audioOperation === 'transcriptions' && audioInputMode === 'file' ? audioFile : undefined,
					onOpen: () => {
						setResponseMeta({
							status: 101,
							latencyMs: String(Math.round(performance.now() - startedAt)),
							requestUrl: url,
							contentType: 'application/x-ndjson',
						});
					},
					onMessage: (message) => {
						const text = typeof message === 'string' ? message : `[binary frame: ${message.byteLength} bytes]`;
						setResponseText((previous) => (previous ? `${previous}\n${text}` : text));
					},
					onAudioChunk: (chunk) => {
						if (audioOperation === 'speech') realtimeAudioChunksRef.current.push(chunk);
					},
					onError: (error) =>
						setBodyError(error instanceof Error ? error.message : 'Realtime WebSocket transport error'),
					onClose: (event) => {
						if (audioOperation === 'speech' && realtimeAudioChunksRef.current.length > 0) {
							const blob = new Blob(realtimeAudioChunksRef.current, {
								type: realtimeAudioType,
							});
							setAudioPreviewUrl(URL.createObjectURL(blob));
							realtimeAudioChunksRef.current = [];
						}
						setSending(false);
						realtimeRef.current = null;
						setResponseMeta(
							(previous) =>
								previous ?? {
									status: 101,
									latencyMs: String(Math.round(performance.now() - startedAt)),
									requestUrl: url,
									contentType: 'application/x-ndjson',
								}
						);
						if (event.code !== 1000 && event.reason) setBodyError(event.reason);
					},
				});
				realtimeRef.current = socket;
			} catch (error) {
				setSending(false);
				setBodyError(error instanceof Error ? error.message : tCommon('requestFailed'));
			}
			return;
		}
		if (selectedElevenLabsRealtimeOperation && audioOperation) {
			const operation = selectedElevenLabsRealtimeOperation;
			let prepared: ReturnType<typeof prepareElevenLabsRealtimeRequest>;
			let url: string;
			try {
				prepared = prepareElevenLabsRealtimeRequest(operation, bodyObj);
				url = buildSimulatorElevenLabsRealtimeUrl({
					baseUrl: base,
					modelForRouting: routing,
					operation,
					voiceId: prepared.voiceId,
					query: prepared.query,
				});
			} catch (error) {
				setBodyError(error instanceof Error ? error.message : tCommon('requestFailed'));
				return;
			}
			setBodyError(null);
			setInterrupted(false);
			setSending(true);
			setResponseText('');
			setUsageHint(null);
			setImagePreviews([]);
			setAudioPreviewUrl(null);
			realtimeAudioChunksRef.current = [];
			setResponseMeta(null);
			setResponseTab('raw');
			setSentWireSnapshot(JSON.stringify(liveWirePreview));
			setWirePreview({
				method: 'WebSocket',
				url,
				headers: {
					'Sec-WebSocket-Protocol': 'octafuse-api-key.***',
				},
				bodyText: JSON.stringify({ first_frame: prepared.initFrame, text: prepared.text }, null, 2),
			});
			const startedAt = performance.now();
			const outputFormat = elevenLabsRealtimeOutputFormat(prepared);
			try {
				const socket = openElevenLabsRealtimeClient({
					url,
					operation,
					apiKey: revealedSk,
					body: bodyObj,
					audioInput: selectedCanUseMicrophone ? audioInputMode : 'file',
					audioFile: audioOperation === 'transcriptions' && audioInputMode === 'file' ? audioFile : undefined,
					onOpen: () => {
						setResponseMeta({
							status: 101,
							latencyMs: String(Math.round(performance.now() - startedAt)),
							requestUrl: url,
							contentType: 'application/x-ndjson',
						});
					},
					onMessage: (message) => setResponseText((previous) => (previous ? `${previous}\n${message}` : message)),
					onAudioChunk: (chunk) => {
						if (audioOperation === 'speech') realtimeAudioChunksRef.current.push(chunk);
					},
					onError: (error) =>
						setBodyError(error instanceof Error ? error.message : 'Realtime WebSocket transport error'),
					onClose: (event) => {
						if (audioOperation === 'speech' && realtimeAudioChunksRef.current.length > 0) {
							const blob = elevenLabsRealtimeAudioBlob(realtimeAudioChunksRef.current, outputFormat);
							setAudioPreviewUrl(URL.createObjectURL(blob));
							setResponseTab('merged');
							realtimeAudioChunksRef.current = [];
						}
						setSending(false);
						realtimeRef.current = null;
						setResponseMeta(
							(previous) =>
								previous ?? {
									status: 101,
									latencyMs: String(Math.round(performance.now() - startedAt)),
									requestUrl: url,
									contentType: 'application/x-ndjson',
								}
						);
						if (event.code !== 1000 && event.reason) setBodyError(event.reason);
					},
				});
				realtimeRef.current = socket;
			} catch (error) {
				setSending(false);
				setBodyError(error instanceof Error ? error.message : tCommon('requestFailed'));
			}
			return;
		}
		if (useImages && (protocol === 'openai' || protocol === 'minimax') && imageOperation === 'edits') {
			const hasJsonEditImages =
				protocol === 'minimax' && Array.isArray(bodyObj.images) && bodyObj.images.length > 0;
			if (!hasJsonEditImages) {
				const validated = validateEditImageFiles(editFiles);
				if (!validated.ok) {
					setBodyError(validated.error);
					return;
				}
			}
		}

		let built;
		try {
			built = buildSimulatorRequest({
				baseUrl: base,
				kind: filterKind,
				toolId: isToolKind ? selectedToolId : undefined,
				protocol,
				modelForRouting: routing || selectedToolId,
				geminiAction: protocol === 'gemini' ? geminiAction : undefined,
				llmOperation: protocol === 'openai' ? openaiLlmOperation : undefined,
				body: bodyObj,
				apiKey: revealedSk,
				audioOperation: audioOperation ?? undefined,
				audioFile: audioOperation === 'transcriptions' ? audioFile : undefined,
				dashscopeRequestOperation: selectedUsesDashScopeHttpAsr ? selectedRealtimeOperation ?? undefined : undefined,
				imageOperation: useImages ? imageOperation : undefined,
				minimaxImageOperation: useImages && protocol === 'minimax' ? minimaxImageOperation : undefined,
				editImages: useImages && imageOperation === 'edits' ? editFiles : undefined,
			});
		} catch (e) {
			setBodyError(e instanceof Error ? e.message : tCommon('requestFailed'));
			return;
		}

		setBodyError(null);
		setInterrupted(false);
		setSending(true);
		setResponseText('');
		setUsageHint(null);
		setImagePreviews([]);
		setAudioPreviewUrl(null);
		setResponseMeta(null);
		setResponseTab('merged');
		setSentWireSnapshot(JSON.stringify(liveWirePreview));
		setWirePreview({
			method: 'POST',
			url: built.url,
			headers: redactHeaders(built.headers),
			bodyText: built.formData ? built.multipartSummary ?? '(multipart)' : built.bodyText,
			isMultipart: Boolean(built.formData),
		});

		const ac = new AbortController();
		abortRef.current = ac;
		const t0 = performance.now();

		try {
			const res = await fetch(built.url, {
				method: 'POST',
				headers: built.headers,
				body: built.formData ?? built.bodyText,
				signal: ac.signal,
			});

			if (abortRef.current !== ac) return;
			const latencyMs = String(Math.round(performance.now() - t0));
			const ct = res.headers.get('Content-Type') ?? '';
			const requestLogId = res.headers.get('X-OctaFuse-Request-Id');

			setResponseMeta({
				status: res.status,
				latencyMs,
				requestUrl: built.url,
				contentType: ct,
				requestLogId,
			});

			if (
				audioOperation === 'speech' &&
				res.ok &&
				(ct.toLowerCase().startsWith('audio/') || ct.toLowerCase().startsWith('application/octet-stream'))
			) {
				const blob = await res.blob();
				setAudioPreviewUrl(URL.createObjectURL(blob));
				setResponseText(t('audioResponseReceived', { bytes: blob.size }));
				setSending(false);
				return;
			}

			const jsonErr = ct.includes('application/json') && !ct.includes('text/event-stream');
			if (jsonErr) {
				const j = (await res.json()) as ApiResponse<unknown> & {
					error?: string | { message?: string };
					message?: string;
				};
				setResponseText(JSON.stringify(j, null, 2));
				if (!res.ok) {
					setUsageHint(null);
					const errObj = j.error;
					const nestedMsg =
						errObj && typeof errObj === 'object' && 'message' in errObj
							? String((errObj as { message?: unknown }).message ?? '')
							: '';
					const nestedUrl =
						errObj && typeof errObj === 'object' && 'upstream_url' in errObj
							? String((errObj as { upstream_url?: unknown }).upstream_url ?? '')
							: '';
					let msg = (j.message ?? '').trim();
					if (!msg && typeof errObj === 'string') msg = errObj;
					if (!msg) msg = nestedMsg.trim();
					if (!msg) msg = tCommon('requestFailed');
					if (nestedUrl) msg = `${msg}\nupstream: ${nestedUrl}`;
					setBodyError(msg);
				} else if (useImages) {
					const parsedImg = parseImagesGenerationsResponse(JSON.stringify(j), imageRequestMetaFromBody(bodyObj));
					setImagePreviews(parsedImg.images);
					setUsageHint(parsedImg.usageHint);
				} else {
					if (protocol === 'minimax' && audioOperation === 'speech') {
						const audioUrl = miniMaxSpeechObjectUrl(JSON.stringify(j));
						if (audioUrl) setAudioPreviewUrl(audioUrl);
					}
					setUsageHint(
						filterKind === 'embedding'
							? joinEmbeddingUsageHint(JSON.stringify(j), protoNorm)
							: tryParseUsageSummary(JSON.stringify(j), protoNorm)
					);
				}
				setSending(false);
				return;
			}

			const streamMode = inferPlaygroundParseMode(ct);
			if ((streamMode === 'sse' || streamMode === 'ndjson') && res.body) {
				const acc = await readPlaygroundTextStream(res, (text) => {
					if (abortRef.current !== ac || ac.signal.aborted) return;
					flushSync(() => setResponseText(text));
					scrollStreamToBottom();
				});
				if (!ac.signal.aborted && abortRef.current === ac) {
					setUsageHint(parseLastStreamUsage(acc, protoNorm));
					if (protocol === 'minimax' && audioOperation === 'speech') {
						const audioUrl = miniMaxSpeechObjectUrl(acc);
						if (audioUrl) setAudioPreviewUrl(audioUrl);
					}
				}
				return;
			}

			const text = await res.text();
			setResponseText(text);
			if (useImages && res.ok) {
				const parsedImg = parseImagesGenerationsResponse(text, imageRequestMetaFromBody(bodyObj));
				setImagePreviews(parsedImg.images);
				setUsageHint(parsedImg.usageHint);
			} else {
				let summary: string | null = null;
				try {
					summary = tryParseUsageSummary(text, protoNorm);
				} catch {
					summary = null;
				}
				setUsageHint(summary);
			}
			if (!res.ok) {
				setBodyError(text.slice(0, 500) || `HTTP ${res.status}`);
			}
		} catch (e) {
			if (abortRef.current !== ac) return;
			if (ac.signal.aborted || (e instanceof Error && e.name === 'AbortError')) {
				setBodyError(tCommon('requestCancelled'));
				setInterrupted(true);
			} else {
				setInterrupted(true);
				setBodyError(e instanceof Error ? e.message : tCommon('requestFailed'));
			}
		} finally {
			if (abortRef.current === ac) {
				setSending(false);
				abortRef.current = null;
			}
		}
	}, [
		proxyBaseUrl,
		isToolKind,
		filterKind,
		selectedToolId,
		selectedModelId,
		selectedModelIsImage,
		selectedModelIsAudio,
		selectedAudioOperation,
		selectedRealtimeOperation,
		selectedElevenLabsRealtimeOperation,
		matchingRoutes,
		manualRouting,
		selectedCanUseMicrophone,
		imageOperation,
		editFiles,
		audioFile,
		audioInputMode,
		usesDashScopeMicrophone,
		revealedSk,
		bodyText,
		protocol,
		modelRoutingString,
		geminiAction,
		openaiLlmOperation,
		t,
		tCommon,
		scrollStreamToBottom,
		liveWirePreview,
		selectedUsesDashScopeHttpAsr,
	]);

	const selectModel = useCallback((id: string) => {
		setSelectedModelId(id);
		setRouteGroup('');
	}, []);

	return {
		loadingCatalog,
		catalogError,
		proxyConnection,
		proxyBaseUrl,
		setProxyBaseUrl,
		protocol,
		supportedSurfaces,
		requestProtocolChange,
		applyCurrentTemplate,
		bodyDirty: isBodyDirty(
			bodyText,
			protocol,
			selectedModelIsImage && !selectedModelIsAudio,
			imageOperation,
			selectedAudioOperation,
			isToolKind ? selectedToolId : null,
			selectedRealtimeOperation,
			selectedDashScopeTtsProviderModelName,
			openaiLlmOperation,
			undefined,
			selectedModelId
		),
		geminiAction,
		setGeminiAction,
		openaiLlmOperation,
		requestOpenaiLlmOperationChange,
		imageOperation,
		setImageOperation,
		editFiles,
		setEditFiles,
		audioFile,
		setAudioFile,
		audioInputMode,
		setAudioInputMode,
		selectedCanUseMicrophone,
		filterKind,
		setFilterKind: setFilterKindAndClear,
		filterInputModalities,
		setFilterInputModalities,
		filterOutputModalities,
		setFilterOutputModalities,
		isToolKind,
		setSimulatorMode,
		kindCounts,
		filterModel,
		setFilterModel,
		filteredModels,
		models,
		modelsInKind,
		selectedModelId,
		selectModel,
		selectedToolId,
		selectTool,
		gatewayTools: listGatewayTools(),
		routeGroup,
		setRouteGroup,
		routeGroupsForModel,
		selectedModel,
		selectedModelIsImage,
		selectedModelIsAudio,
		selectedModelIsEmbedding,
		selectedAudioOperation,
		dashScopeRealtimeOperation,
		setDashScopeRealtimeOperation: setDashScopeRealtimeOperationForSelection,
		realtimeOperationOptions,
		selectedRealtimeOperation,
		selectedElevenLabsRealtimeOperation,
		modelRoutingString,
		matchingRoutes,
		manualRouting,
		matchingRoutesForDisplay,
		providerLabelFor,
		imagePreviews,
		audioPreviewUrl,
		revealedSk,
		setRevealedSk,
		setSelectedModelId,
		bodyText,
		setBodyText,
		bodyError,
		infoHint,
		sending,
		send,
		stop,
		sendBlockReason,
		sendBlockedHint,
		canSend: sendBlockReason === null && !sending,
		responseMeta,
		responseText,
		usageHint:
			isToolKind || selectedModelIsImage || selectedModelIsAudio || selectedModelIsEmbedding
				? usageHint
				: tryParseUsageSummary(
						JSON.stringify({
							[responseProtocol === 'gemini' ? 'usageMetadata' : 'usage']: mergedAssistantParts.usage,
						}),
						responseProtocol
				  ) ?? usageHint,
		wireSent,
		displayWire,
		responsePreview: mergedAssistantParts,
		interrupted,
		responseTab,
		setResponseTab,
		mergedReasoningDisplay,
		mergedBodyDisplay,
		streamEndRef,
		mergedStreamEndRef,
	};
}

export type SimulatorPageState = ReturnType<typeof useSimulatorPageState>;
