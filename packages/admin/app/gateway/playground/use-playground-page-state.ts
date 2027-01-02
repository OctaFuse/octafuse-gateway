'use client';

import { deferQuery } from '@/lib/defer-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useTranslations, useLocale } from 'next-intl';
import { flushSync } from 'react-dom';
import { validateAudioTranscriptionFile } from '@/lib/audio-transcriptions';
import { isDashScopeAsyncFileAdapter } from '@octafuse/core/adapters/registry';
import type { ModelKind } from '@octafuse/core/db/model-kind';
import {
	modelMatchesModalityFilter,
	type ModelInputModality,
	type ModelOutputModality,
} from '@octafuse/core/db/model-modalities';
import { emptyModelKindCounts } from '@/lib/invoke-kind';
import {
	imageRequestMetaFromBody,
	parseImagesGenerationsResponse,
	readFileAsDataUrl,
	validateEditImageFiles,
	type ImageOperation,
	type ImagePreviewItem,
} from '@/lib/image-generations';
import { joinEmbeddingUsageHint } from '@/lib/embeddings';
import { inferPlaygroundParseMode, type PlaygroundProtocol } from '@/lib/playground/merge-assistant-text';
import { describePlaygroundUpstreamUrl } from '@/lib/playground/preview-upstream-url';
import { observePlaygroundResponse } from '@/lib/playground/response-observations';
import { previewPlaygroundResponse, readPlaygroundTextStream } from '@/lib/playground/response-preview';
import {
	normalizeProtocol,
	parseLastStreamUsage,
	tryParseUsageSummary,
} from '@/lib/playground/usage-parsing';
import {
	dashScopeRealtimeAudioContentType,
	defaultAudioInputModeForDashScopeOperation,
	isDashScopeRealtimeOperation,
	openDashScopeRealtimeClient,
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
import { miniMaxSpeechObjectUrl } from '@/lib/minimax-speech-preview';
import { readApiJson } from '@/lib/api-json';
import { useAdminPagePermissions } from '@/lib/admin-page-permissions';
import { PLAYGROUND_REQUEST_SOURCES_HEADER } from '@/lib/playground/request-sources';
import type { ApiResponse } from '@/lib/types';
import { DEFAULT_KIND_FILTER, type ModelKindFilter } from '../models/types';
import {
	BODY_TEMPLATES,
	decodeWireRequestBodyHeader,
	defaultImageOperationForRoute,
	isPlaygroundBodyDirty,
	playgroundLlmSampleBody,
	playgroundModelHintFromRoute,
	previewPlaygroundMergedBody,
	resolvePlaygroundLlmFamily,
	routeMatchesSearch,
	templateForRoute,
	type PlaygroundLlmSampleId,
} from './playground-utils';
import { decodePlaygroundRequestHeadersHeader } from '@/lib/playground/outbound-headers';
import { liveProviderPickerLabel, sortProvidersByKindThenName } from '@/lib/provider-kind';
import type {
	FilterOption,
	GeminiAction,
	PlaygroundMode,
	PlaygroundModelModalities,
	PlaygroundOptions,
	PlaygroundProvider,
	ResponseMeta,
	ResponseTab,
	RouteListRow,
} from './types';

function isAbortError(error: unknown): boolean {
	return (
		(error instanceof DOMException && error.name === 'AbortError') ||
		(error instanceof Error && error.name === 'AbortError')
	);
}

export function usePlaygroundPageState() {
	const t = useTranslations('playground');
	const tKind = useTranslations('providers.kind');
	const locale = useLocale();
	const tCommon = useTranslations('common');
	const permissions = useAdminPagePermissions();
	const canReadRoutes = permissions.includes('routes.read');
	const canReadProviders = permissions.includes('providers.read');
	const searchParams = useSearchParams();
	const initialMode: PlaygroundMode =
		searchParams.get('mode') === 'tools' || searchParams.get('tool') ? 'tools' : 'routes';
	const initialRouteId = searchParams.get('routeId')?.trim() ?? '';
	const initialToolId = searchParams.get('tool');
	const initialProvider = searchParams.get('provider');

	const [playgroundMode, setPlaygroundMode] = useState<PlaygroundMode>(initialMode);
	const [routes, setRoutes] = useState<RouteListRow[]>([]);
	const [modelKinds, setModelKinds] = useState<Map<string, ModelKind>>(new Map());
	const [modelModalities, setModelModalities] = useState<Map<string, PlaygroundModelModalities>>(new Map());
	const [providersById, setProvidersById] = useState<Map<string, PlaygroundProvider>>(new Map());
	const [loadingRoutes, setLoadingRoutes] = useState(true);
	const [loadError, setLoadError] = useState<string | null>(null);

	const [filterKind, setFilterKind] = useState<ModelKindFilter>(DEFAULT_KIND_FILTER);
	const [filterInputModalities, setFilterInputModalities] = useState<ModelInputModality[]>([]);
	const [filterOutputModalities, setFilterOutputModalities] = useState<ModelOutputModality[]>([]);
	const [filterModel, setFilterModel] = useState('');
	const [filterProvider, setFilterProvider] = useState('');
	const [routeSearch, setRouteSearch] = useState('');

	const [selectedId, setSelectedId] = useState('');
	const [bodyText, setBodyTextState] = useState(BODY_TEMPLATES.openai);
	const [templateBody, setTemplateBody] = useState(BODY_TEMPLATES.openai);
	const [bodyError, setBodyError] = useState<string | null>(null);
	const [bodyDirtyHint, setBodyDirtyHint] = useState(false);
	const [geminiAction, setGeminiAction] = useState<GeminiAction>('streamGenerateContent');
	const [imageOperation, setImageOperation] = useState<ImageOperation>('generations');
	const [editFiles, setEditFiles] = useState<File[]>([]);
	const [audioFile, setAudioFile] = useState<File | null>(null);
	const [audioInputMode, setAudioInputMode] = useState<'file' | 'microphone'>('microphone');
	const [audioPreviewUrl, setAudioPreviewUrl] = useState<string | null>(null);
	const realtimeAudioChunksRef = useRef<ArrayBuffer[]>([]);
	const realtimeRef = useRef<WebSocket | null>(null);
	const abortRef = useRef<AbortController | null>(null);
	const bodyDirtyRef = useRef(false);
	const appliedDeepLinkRef = useRef(false);

	const [sending, setSending] = useState(false);
	const [interrupted, setInterrupted] = useState(false);
	const [responseMeta, setResponseMeta] = useState<ResponseMeta | null>(null);
	const [responseText, setResponseText] = useState('');
	const [responseProtocol, setResponseProtocol] = useState<PlaygroundProtocol>('openai');
	const [responseTab, setResponseTab] = useState<ResponseTab>('merged');
	const [usageHint, setUsageHint] = useState<string | null>(null);
	const [imagePreviews, setImagePreviews] = useState<ImagePreviewItem[]>([]);
	const [lastSentWireBody, setLastSentWireBody] = useState<string | null>(null);
	const [lastSentWireHeaders, setLastSentWireHeaders] = useState<Record<string, string> | null>(null);
	const [lastSentRequestSources, setLastSentRequestSources] = useState<string | null>(null);
	const [lastSentInputSnapshot, setLastSentInputSnapshot] = useState<string | null>(null);
	const streamEndRef = useRef<HTMLSpanElement>(null);
	const mergedStreamEndRef = useRef<HTMLSpanElement>(null);

	const selected = useMemo(() => routes.find((r) => r.id === selectedId) ?? null, [routes, selectedId]);
	const currentTemplate = selected
		? templateForRoute(selected, modelKinds.get(selected.model_id), imageOperation)
		: BODY_TEMPLATES.openai;
	bodyDirtyRef.current = isPlaygroundBodyDirty(bodyText, templateBody);

	const selectedModelKind = selected ? modelKinds.get(selected.model_id) ?? 'llm' : null;
	const selectedIsImage = selectedModelKind === 'image';
	const selectedIsEmbedding = selectedModelKind === 'embedding';
	const selectedIsAudio = selectedModelKind === 'asr' || selectedModelKind === 'tts';
	const selectedIsAudioTranscription = selectedModelKind === 'asr';
	const selectedDashScopeRealtimeOperation =
		selectedIsAudio &&
		selected?.upstream_protocol === 'dashscope' &&
		isDashScopeRealtimeOperation(selected?.upstream_operation ?? '')
			? (selected?.upstream_operation as
					| 'audio.transcriptions.realtime.inference'
					| 'audio.transcriptions.realtime.session'
					| 'audio.speech.realtime.inference')
			: null;

	const selectedElevenLabsRealtimeOperation =
		selectedIsAudio &&
		selected?.upstream_protocol === 'elevenlabs' &&
		isElevenLabsRealtimeOperation(selected?.upstream_operation)
			? selected.upstream_operation
			: null;

	const selectedImageUpstreamProtocol = normalizeProtocol(selected?.upstream_protocol ?? 'openai');
	const imageSendBlocked =
		selectedIsImage &&
		selectedImageUpstreamProtocol !== 'openai' &&
		selectedImageUpstreamProtocol !== 'dashscope' &&
		selectedImageUpstreamProtocol !== 'minimax' &&
		selectedImageUpstreamProtocol !== 'volcengine' &&
		selectedImageUpstreamProtocol !== 'gemini';
	const selectedImageUsesDashScope = selectedIsImage && selectedImageUpstreamProtocol === 'dashscope';
	const selectedAudioUpstreamProtocol = (selected?.upstream_protocol ?? 'openai').trim().toLowerCase();
	const audioSendBlocked =
		selectedIsAudio &&
		selectedAudioUpstreamProtocol !== 'openai' &&
		selectedAudioUpstreamProtocol !== 'dashscope' &&
		selectedAudioUpstreamProtocol !== 'minimax' &&
		selectedAudioUpstreamProtocol !== 'elevenlabs';
	const selectedAudioUsesDashScope = selectedIsAudio && selectedAudioUpstreamProtocol === 'dashscope';
	const selectedUsesDashScopeRealtime = selectedDashScopeRealtimeOperation != null;
	const selectedUsesElevenLabsRealtime = selectedElevenLabsRealtimeOperation != null;
	const selectedUsesRealtime = selectedUsesDashScopeRealtime || selectedUsesElevenLabsRealtime;
	const selectedCanUseMicrophone =
		(selectedDashScopeRealtimeOperation?.startsWith('audio.transcriptions.realtime.') ?? false) ||
		selectedElevenLabsRealtimeOperation === 'audio.transcriptions.realtime';
	const selectedNeedsAudioFile =
		selectedIsAudioTranscription &&
		!isDashScopeAsyncFileAdapter(selected?.adapter ?? '') &&
		!(
			selected?.adapter === 'passthrough' &&
			selected?.upstream_operation === 'audio.transcriptions.multimodal'
		) &&
		(!selectedCanUseMicrophone || audioInputMode === 'file');

	const previewUpstream = useMemo(() => {
		if (!selected) return { url: null, target: null };
		return describePlaygroundUpstreamUrl({
			provider: providersById.get(selected.provider_id),
			adapter: selected.adapter,
			upstreamProtocol: selected.upstream_protocol,
			upstreamOperation: selected.upstream_operation,
			providerModelName: selected.provider_model_name,
			modelKind: selectedModelKind ?? 'llm',
			imageOperation: selectedIsImage ? imageOperation : undefined,
			geminiAction,
		});
	}, [selected, providersById, selectedModelKind, selectedIsImage, imageOperation, geminiAction]);
	const previewUpstreamUrl = previewUpstream.url;

	const requestFingerprint = JSON.stringify([selectedId, bodyText, geminiAction, imageOperation]);
	const requestTargetUrl =
		lastSentInputSnapshot === requestFingerprint
			? responseMeta?.upstreamUrl ?? previewUpstreamUrl
			: previewUpstreamUrl;

	const mergedAssistantParts = useMemo(
		() =>
			previewPlaygroundResponse(
				responseText,
				responseProtocol,
				responseMeta?.contentType ?? null,
				!sending && !interrupted,
			),
		[responseText, responseProtocol, responseMeta?.contentType, sending, interrupted],
	);

	const observationTags = useMemo(() => {
		if (selectedIsImage || selectedIsAudio || selectedIsEmbedding) return [];
		return observePlaygroundResponse({
			raw: responseText,
			protocol: responseProtocol,
			contentType: responseMeta?.contentType,
			requestBodyText: lastSentWireBody ?? bodyText,
		});
	}, [
		selectedIsImage,
		selectedIsAudio,
		selectedIsEmbedding,
		responseText,
		responseProtocol,
		responseMeta?.contentType,
		lastSentWireBody,
		bodyText,
	]);

	const { mergedReasoningDisplay, mergedBodyDisplay } = useMemo(() => {
		const hasRaw = responseText.trim().length > 0;
		if (selectedUsesRealtime) {
			// ElevenLabs 实时转写：直接展示还原后的转写文本（已提交句子 + 未提交 partial）。
			const transcript =
				selectedElevenLabsRealtimeOperation === 'audio.transcriptions.realtime'
					? extractElevenLabsRealtimeTranscript(responseText)
					: '';
			return {
				mergedReasoningDisplay: '',
				mergedBodyDisplay:
					transcript ||
					mergedAssistantParts.body ||
					responseText.trim() ||
					(sending ? t('realtimeWaitingTaskStarted') : ''),
			};
		}
		const p = mergedAssistantParts;
		const receiving = t('receiving');
		const reasoningDisplay =
			p.reasoning || (sending && hasRaw ? receiving : '') || (!sending && hasRaw && !p.reasoning ? '—' : '');
		const bodyDisplay =
			p.body ||
			(sending && hasRaw ? receiving : '') ||
			(!sending && hasRaw && !p.body ? (!p.reasoning ? t('cannotExtractBody') : '—') : '');
		return {
			mergedReasoningDisplay: reasoningDisplay,
			mergedBodyDisplay: bodyDisplay,
		};
	}, [
		mergedAssistantParts,
		responseText,
		sending,
		selectedUsesRealtime,
		selectedElevenLabsRealtimeOperation,
		t,
	]);

	const modalityFilteredRoutes = useMemo(
		() =>
			routes.filter((r) =>
				modelMatchesModalityFilter(modelModalities.get(r.model_id), {
					input: filterInputModalities,
					output: filterOutputModalities,
				}),
			),
		[routes, modelModalities, filterInputModalities, filterOutputModalities],
	);

	const kindCounts = useMemo(() => {
		const counts = emptyModelKindCounts();
		const seen = new Set<string>();
		for (const r of modalityFilteredRoutes) {
			if (seen.has(r.model_id)) continue;
			seen.add(r.model_id);
			counts[modelKinds.get(r.model_id) ?? 'llm'] += 1;
		}
		return counts;
	}, [modalityFilteredRoutes, modelKinds]);

	const routesInKind = useMemo(
		() => modalityFilteredRoutes.filter((r) => (modelKinds.get(r.model_id) ?? 'llm') === filterKind),
		[modalityFilteredRoutes, modelKinds, filterKind],
	);

	const filteredRoutes = useMemo(
		() =>
			routesInKind.filter((r) => {
				if (filterModel && r.model_id !== filterModel) return false;
				if (filterProvider && r.provider_id !== filterProvider) return false;
				return routeMatchesSearch(r, routeSearch);
			}),
		[routesInKind, filterModel, filterProvider, routeSearch],
	);

	const modelOptions = useMemo(() => {
		const byId = new Map<string, FilterOption>();
		for (const r of routesInKind) {
			if (filterProvider && r.provider_id !== filterProvider) continue;
			if (byId.has(r.model_id)) continue;
			const name = (r.model_name ?? '').trim();
			byId.set(r.model_id, {
				id: r.model_id,
				label: name && name !== r.model_id ? `${name} (${r.model_id})` : r.model_id,
			});
		}
		return [...byId.values()].sort((a, b) => a.label.localeCompare(b.label));
	}, [routesInKind, filterProvider]);

	const providerOptions = useMemo(() => {
		const byId = new Map<string, PlaygroundProvider>();
		for (const r of routesInKind) {
			if (filterModel && r.model_id !== filterModel) continue;
			if (byId.has(r.provider_id)) continue;
			const provider = providersById.get(r.provider_id);
			byId.set(
				r.provider_id,
				provider ?? { id: r.provider_id, name: (r.provider_name ?? '').trim() || r.provider_id },
			);
		}
		return sortProvidersByKindThenName([...byId.values()], locale, tKind('custom')).map((provider) => {
			const label = liveProviderPickerLabel(provider, locale, tKind('custom'), provider.id ?? '');
			return {
				id: provider.id ?? '',
				label: label || provider.id || '',
			};
		});
	}, [routesInKind, filterModel, providersById, locale, tKind]);

	const providerLabelFor = useCallback(
		(route: { provider_id: string; provider_name?: string | null }) => {
			const provider = providersById.get(route.provider_id);
			if (provider) return liveProviderPickerLabel(provider, locale, tKind('custom'), route.provider_id);
			return (route.provider_name ?? '').trim() || route.provider_id;
		},
		[providersById, locale, tKind],
	);

	useEffect(() => {
		if (filterModel && !modelOptions.some((o) => o.id === filterModel)) {
			setFilterModel('');
		}
	}, [filterModel, modelOptions]);

	useEffect(() => {
		if (filterProvider && !providerOptions.some((o) => o.id === filterProvider)) {
			setFilterProvider('');
		}
	}, [filterProvider, providerOptions]);

	const onFilterKindChange = useCallback(
		(next: ModelKindFilter) => {
			if (next === filterKind) return;
			setFilterKind(next);
			setFilterModel('');
			setFilterProvider('');
			setRouteSearch('');
			if (selected && selectedModelKind !== next) {
				setSelectedId('');
			}
		},
		[filterKind, selected, selectedModelKind],
	);

	const selectRoute = useCallback((id: string) => {
		setSelectedId(id);
	}, []);

	const setBodyText = useCallback((value: string) => {
		setBodyTextState(value);
		setBodyError(null);
		setBodyDirtyHint(false);
	}, []);

	const applyCurrentTemplate = useCallback(() => {
		if (!selected) {
			setBodyTextState(BODY_TEMPLATES.openai);
			setTemplateBody(BODY_TEMPLATES.openai);
			setBodyError(null);
			setBodyDirtyHint(false);
			return;
		}
		const next = templateForRoute(selected, modelKinds.get(selected.model_id), imageOperation);
		setBodyTextState(next);
		setTemplateBody(next);
		setBodyError(null);
		setBodyDirtyHint(false);
	}, [selected, modelKinds, imageOperation]);

	const applyLlmSample = useCallback(
		(sampleId: PlaygroundLlmSampleId) => {
			const family = resolvePlaygroundLlmFamily(selected);
			if (!family) return;
			const next = playgroundLlmSampleBody(family, sampleId, playgroundModelHintFromRoute(selected));
			setBodyTextState(next);
			setTemplateBody(next);
			setBodyError(null);
			setBodyDirtyHint(false);
			if (family === 'gemini' && sampleId !== 'connectivity') {
				setGeminiAction('streamGenerateContent');
			}
		},
		[selected, setGeminiAction],
	);

	useEffect(() => {
		let cancelled = false;
		const cancel = deferQuery(async () => {
			setLoadingRoutes(true);
			setLoadError(null);
			try {
				const data = await readApiJson<PlaygroundOptions>(await fetch('/api/admin/playground/options'));
				if (cancelled) return;
				if (data.success && data.data) {
					setRoutes(data.data.routes);
					setModelKinds(new Map(data.data.modelKinds));
					setModelModalities(new Map(data.data.modelModalities ?? []));
					setProvidersById(new Map(data.data.providers.map((provider) => [provider.id, provider])));
				} else {
					setLoadError(data.message ?? tCommon('failedToLoadRoutes'));
				}
			} catch (e) {
				if (!cancelled) setLoadError(e instanceof Error ? e.message : tCommon('failedToLoadRoutes'));
			} finally {
				if (!cancelled) setLoadingRoutes(false);
			}
		});
		return () => {
			cancel();
			cancelled = true;
		};
	}, [canReadRoutes, canReadProviders, tCommon]);

	useEffect(() => {
		if (appliedDeepLinkRef.current || !initialRouteId || routes.length === 0) return;
		if (initialMode === 'tools') {
			appliedDeepLinkRef.current = true;
			return;
		}
		const route = routes.find((r) => r.id === initialRouteId);
		if (!route) return;
		appliedDeepLinkRef.current = true;
		setPlaygroundMode('routes');
		setFilterKind(modelKinds.get(route.model_id) ?? 'llm');
		setSelectedId(route.id);
	}, [initialRouteId, initialMode, routes, modelKinds]);

	useEffect(() => {
		setImagePreviews([]);
		setResponseMeta(null);
		setLastSentWireBody(null);
		setLastSentWireHeaders(null);
		setLastSentRequestSources(null);
		setLastSentInputSnapshot(null);
		setResponseText('');
		setUsageHint(null);
		setAudioPreviewUrl(null);
		const r = routes.find((x) => x.id === selectedId);
		if (!r) return;
		const nextImageOperation = defaultImageOperationForRoute(r);
		const nextTemplate = templateForRoute(r, modelKinds.get(r.model_id), nextImageOperation);
		setImageOperation(nextImageOperation);
		setEditFiles([]);
		setAudioFile(null);
		setAudioInputMode(
			r.upstream_protocol === 'elevenlabs'
				? defaultAudioInputModeForElevenLabsOperation(r.upstream_operation)
				: defaultAudioInputModeForDashScopeOperation(r.upstream_operation),
		);
		realtimeAudioChunksRef.current = [];
		if (!bodyDirtyRef.current) {
			setBodyTextState(nextTemplate);
			setBodyDirtyHint(false);
		} else {
			setBodyDirtyHint(true);
		}
		setTemplateBody(nextTemplate);
		setBodyError(null);

	}, [selectedId, routes, modelKinds]);

	useEffect(() => {
		return () => {
			if (audioPreviewUrl) URL.revokeObjectURL(audioPreviewUrl);
		};
	}, [audioPreviewUrl]);

	const onImageOperationChange = (next: ImageOperation) => {
		setImageOperation(next);
		if (selectedIsImage && selected && normalizeProtocol(selected.upstream_protocol ?? 'openai') === 'openai') {
			const nextTemplate = templateForRoute(selected, modelKinds.get(selected.model_id), next);
			if (!bodyDirtyRef.current) {
				setBodyTextState(nextTemplate);
			} else {
				setBodyDirtyHint(true);
			}
			setTemplateBody(nextTemplate);
			setBodyError(null);
		}
		if (next === 'generations') {
			setEditFiles([]);
		}
	};

	const scrollStreamToBottom = useCallback(() => {
		const scrollOverflowParent = (el: HTMLElement | null) => {
			const container = el?.parentElement;
			if (!container) return;
			container.scrollTop = container.scrollHeight;
		};
		scrollOverflowParent(streamEndRef.current);
		scrollOverflowParent(mergedStreamEndRef.current);
	}, []);

	const stop = useCallback(() => {
		setInterrupted(true);
		abortRef.current?.abort();
		if (realtimeRef.current) {
			stopRealtimeClient(realtimeRef.current);
			realtimeRef.current = null;
		}
		if (!abortRef.current) setSending(false);
	}, []);

	const selectedIsMiniMaxImageEdit =
		selectedIsImage &&
		!selectedIsAudio &&
		selectedImageUpstreamProtocol === 'minimax' &&
		(selected?.adapter === 'minimax-image-edit' || selected?.upstream_operation === 'images.edits');

	const sendBlockedHint = !selected
		? tCommon('selectRouteFirst')
		: imageSendBlocked
		? t('imageOpenaiOnly')
		: audioSendBlocked
		? t('audioOpenaiOnly')
		: selectedNeedsAudioFile && !validateAudioTranscriptionFile(audioFile).ok
		? t('audioFileRequired')
		: selectedIsImage &&
		  !selectedIsAudio &&
		  (selectedImageUpstreamProtocol === 'openai' || selectedIsMiniMaxImageEdit) &&
		  imageOperation === 'edits' &&
		  !validateEditImageFiles(editFiles).ok
		? t('referenceImagesRequired')
		: null;

	const canSend = !sending && sendBlockedHint == null;

	const send = async () => {
		if (!selected) {
			setBodyError(tCommon('selectRouteFirst'));
			return;
		}
		if (imageSendBlocked) {
			setBodyError(t('imageOpenaiOnly'));
			return;
		}
		if (audioSendBlocked) {
			setBodyError(t('audioOpenaiOnly'));
			return;
		}
		let bodyObj: Record<string, unknown>;
		try {
			bodyObj = JSON.parse(bodyText) as Record<string, unknown>;
			if (bodyObj === null || typeof bodyObj !== 'object' || Array.isArray(bodyObj)) {
				setBodyError(tCommon('bodyMustBeJsonObject'));
				return;
			}
		} catch {
			setBodyError(tCommon('invalidJson'));
			return;
		}

		const proto = normalizeProtocol(selected.upstream_protocol);
		const realtimeOperation = selectedDashScopeRealtimeOperation ?? selectedElevenLabsRealtimeOperation;
		const isRealtime = realtimeOperation != null;
		const useAudio =
			selectedIsAudio &&
			!isRealtime &&
			(selectedAudioUpstreamProtocol === 'openai' ||
				selectedAudioUpstreamProtocol === 'dashscope' ||
				selectedAudioUpstreamProtocol === 'minimax' ||
				selectedAudioUpstreamProtocol === 'elevenlabs');
		const useImages =
			selectedIsImage &&
			!selectedIsAudio &&
			(proto === 'openai' || proto === 'dashscope' || proto === 'minimax' || proto === 'volcengine' || proto === 'gemini');
		const effectiveImageOp: ImageOperation | undefined = useImages
			? proto === 'openai' || selectedIsMiniMaxImageEdit
				? imageOperation
				: 'generations'
			: undefined;

		if (isRealtime) {
			if (realtimeOperation.startsWith('audio.transcriptions') && selectedNeedsAudioFile) {
				const validated = validateAudioTranscriptionFile(audioFile);
				if (!validated.ok) {
					setBodyError(validated.error);
					return;
				}
			}
		} else if (useAudio && selectedIsAudioTranscription && selectedNeedsAudioFile) {
			const validated = validateAudioTranscriptionFile(audioFile);
			if (!validated.ok) {
				setBodyError(validated.error);
				return;
			}
			try {
				const dataUrl = await readFileAsDataUrl(audioFile!);
				bodyObj = { ...bodyObj, file: dataUrl, file_name: audioFile!.name };
			} catch (e) {
				setBodyError(e instanceof Error ? e.message : tCommon('requestFailed'));
				return;
			}
		}

		if (effectiveImageOp === 'edits') {
			const validated = validateEditImageFiles(editFiles);
			if (!validated.ok) {
				setBodyError(validated.error);
				return;
			}
			try {
				const dataUrls = await Promise.all(editFiles.map((f) => readFileAsDataUrl(f)));
				bodyObj = {
					...bodyObj,
					image: dataUrls.length === 1 ? dataUrls[0] : dataUrls,
				};
			} catch (e) {
				setBodyError(e instanceof Error ? e.message : tCommon('requestFailed'));
				return;
			}
		}

		abortRef.current?.abort();
		if (realtimeRef.current) {
			stopRealtimeClient(realtimeRef.current);
			realtimeRef.current = null;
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
		setLastSentWireBody(null);
		setLastSentWireHeaders(null);
		setLastSentRequestSources(null);
		setLastSentInputSnapshot(null);
		setResponseTab('merged');

		setResponseProtocol(proto);
		if (selectedElevenLabsRealtimeOperation != null) {
			const startedAt = performance.now();
			const waitingText = t('realtimeWaitingElevenLabs');
			try {
				const prepared = prepareElevenLabsRealtimeRequest(selectedElevenLabsRealtimeOperation, bodyObj);
				const realtimeUrl = `${window.location.origin}/api/admin/playground/realtime?${new URLSearchParams({
					routeId: selected.id,
					operation: selectedElevenLabsRealtimeOperation,
					...(prepared.voiceId ? { voice_id: prepared.voiceId } : {}),
					...prepared.query,
				}).toString()}`;
				const outputFormat = elevenLabsRealtimeOutputFormat(prepared);
				// 上游 model_id 由路由的供应商模型名决定，这里展示将要发送的 query 与帧。
				const realtimePreview = previewPlaygroundMergedBody({
					bodyText: JSON.stringify(bodyObj),
					customParams: selected.custom_params,
					upstreamProtocol: selected.upstream_protocol,
					upstreamOperation: selected.upstream_operation,
					providerModelName: selected.provider_model_name,
				});
				setLastSentWireBody(realtimePreview.status === 'preview' ? realtimePreview.json : JSON.stringify(bodyObj, null, 2));
				setLastSentInputSnapshot(requestFingerprint);
				setResponseText(waitingText);
				const socket = openElevenLabsRealtimeClient({
					url: realtimeUrl,
					operation: selectedElevenLabsRealtimeOperation,
					body: bodyObj,
					audioInput: selectedCanUseMicrophone ? audioInputMode : 'file',
					audioFile: selectedNeedsAudioFile ? audioFile : undefined,
					onOpen: () => {
						setResponseMeta({
							status: 101,
							latencyMs: String(Math.round(performance.now() - startedAt)),
							upstreamUrl: previewUpstreamUrl,
							contentType: 'application/x-ndjson',
						});
						setResponseText(waitingText);
					},
					onMessage: (message) =>
						setResponseText((previous) =>
							!previous || previous === waitingText ? message : `${previous}\n${message}`,
						),
					onAudioChunk: (chunk) => {
						realtimeAudioChunksRef.current.push(chunk);
					},
					onError: (error) =>
						setBodyError(error instanceof Error ? error.message : t('realtimeTransportError')),
					onClose: (event) => {
						if (!selectedIsAudioTranscription && realtimeAudioChunksRef.current.length > 0) {
							const blob = elevenLabsRealtimeAudioBlob(realtimeAudioChunksRef.current, outputFormat);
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
									upstreamUrl: previewUpstreamUrl,
									contentType: 'application/x-ndjson',
								},
						);
						if (event.code !== 1000 || event.reason) {
							setBodyError(
								t('realtimeClosed', {
									code: String(event.code),
									reason: event.reason ? `: ${event.reason}` : '',
								}),
							);
						}
					},
				});
				realtimeRef.current = socket;
			} catch (error) {
				setSending(false);
				setBodyError(error instanceof Error ? error.message : tCommon('requestFailed'));
			}
			return;
		}
		if (selectedDashScopeRealtimeOperation != null) {
			const realtimeUrl = `${window.location.origin}/api/admin/playground/realtime?${new URLSearchParams({
				routeId: selected.id,
				operation: selectedDashScopeRealtimeOperation,
			}).toString()}`;
			const startedAt = performance.now();
			const realtimeAudioType = dashScopeRealtimeAudioContentType(JSON.stringify(bodyObj));
			const realtimePreview = previewPlaygroundMergedBody({
				bodyText: JSON.stringify(bodyObj),
				customParams: selected.custom_params,
				upstreamProtocol: selected.upstream_protocol,
				upstreamOperation: selected.upstream_operation,
				providerModelName: selected.provider_model_name,
			});
			setLastSentWireBody(
				realtimePreview.status === 'preview' ? realtimePreview.json : JSON.stringify(bodyObj, null, 2),
			);
			setLastSentInputSnapshot(requestFingerprint);
			const waitingText = t('realtimeWaitingTaskStarted');
			setResponseText(waitingText);
			try {
				const socket = openDashScopeRealtimeClient({
					url: realtimeUrl,
					operation: selectedDashScopeRealtimeOperation,
					initialMessage: JSON.stringify(bodyObj),
					audioInput: selectedCanUseMicrophone ? audioInputMode : 'file',
					audioFile: selectedNeedsAudioFile ? audioFile : undefined,
					onOpen: () => {
						setResponseMeta({
							status: 101,
							latencyMs: String(Math.round(performance.now() - startedAt)),
							upstreamUrl: previewUpstreamUrl,
							contentType: 'application/x-ndjson',
						});
						setResponseText(waitingText);
					},
					onMessage: (message) => {
						const text =
							typeof message === 'string' ? message : `[binary frame: ${message.byteLength} bytes]`;
						setResponseText((previous) =>
							!previous || previous === waitingText ? text : `${previous}\n${text}`,
						);
					},
					onAudioChunk: (chunk) => {
						if (!selectedIsAudioTranscription) realtimeAudioChunksRef.current.push(chunk);
					},
					onError: (error) =>
						setBodyError(error instanceof Error ? error.message : t('realtimeTransportError')),
					onClose: (event) => {
						if (!selectedIsAudioTranscription && realtimeAudioChunksRef.current.length > 0) {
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
									upstreamUrl: previewUpstreamUrl,
									contentType: 'application/x-ndjson',
								},
						);
						if (event.code !== 1000 || event.reason) {
							setBodyError(
								t('realtimeClosed', {
									code: String(event.code),
									reason: event.reason ? `: ${event.reason}` : '',
								}),
							);
						}
					},
				});
				realtimeRef.current = socket;
			} catch (error) {
				setSending(false);
				setBodyError(error instanceof Error ? error.message : tCommon('requestFailed'));
			}
			return;
		}

		const payload: {
			routeId: string;
			body: Record<string, unknown>;
			geminiAction?: GeminiAction;
			imageOperation?: ImageOperation;
			includeRequestSources?: boolean;
		} = { routeId: selected.id, body: bodyObj };
		if (!selectedIsImage && !selectedIsAudio && !selectedIsEmbedding) {
			payload.includeRequestSources = true;
		}
		if (proto === 'gemini') {
			payload.geminiAction = geminiAction;
		}
		if (effectiveImageOp) {
			payload.imageOperation = effectiveImageOp;
		}

		const ac = new AbortController();
		abortRef.current = ac;

		try {
			const res = await fetch('/api/admin/playground', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(payload),
				signal: ac.signal,
			});

			if (abortRef.current !== ac) return;
			const latencyMs = res.headers.get('x-playground-latency-ms');
			const upstreamUrl = res.headers.get('x-playground-upstream-url');
			const ct = res.headers.get('Content-Type') ?? '';

			setLastSentWireBody(decodeWireRequestBodyHeader(res, t('decodeWireFailed')));
			setLastSentWireHeaders(decodePlaygroundRequestHeadersHeader(res));
			setLastSentRequestSources(res.headers.get(PLAYGROUND_REQUEST_SOURCES_HEADER));
			setLastSentInputSnapshot(requestFingerprint);

			setResponseMeta({
				status: res.status,
				latencyMs,
				upstreamUrl,
				contentType: ct,
			});

			if (
				selectedIsAudio &&
				!selectedIsAudioTranscription &&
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
					const nested =
						errObj && typeof errObj === 'object' && 'message' in errObj
							? String((errObj as { message?: unknown }).message ?? '')
							: '';
					let msg = (j.message ?? '').trim();
					if (!msg && typeof errObj === 'string') msg = errObj;
					if (!msg) msg = nested.trim();
					if (!msg) msg = tCommon('requestFailed');
					setBodyError(msg);
				} else if (useImages) {
					const parsedImg = parseImagesGenerationsResponse(
						JSON.stringify(j),
						imageRequestMetaFromBody(bodyObj),
					);
					setImagePreviews(parsedImg.images);
					setUsageHint(parsedImg.usageHint);
				} else if (selectedIsEmbedding) {
					setUsageHint(joinEmbeddingUsageHint(JSON.stringify(j), proto));
				} else {
					const summary = tryParseUsageSummary(JSON.stringify(j), proto);
					setUsageHint(summary);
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
					setUsageHint(parseLastStreamUsage(acc, proto));
					if (proto === 'minimax' && selected?.upstream_operation === 'audio.speech') {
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
			} else if (selectedIsEmbedding && res.ok) {
				setUsageHint(joinEmbeddingUsageHint(text, proto));
			} else {
				let summary: string | null = null;
				try {
					summary = tryParseUsageSummary(text, proto);
				} catch {
					summary = null;
				}
				setUsageHint(summary);
			}
		} catch (e) {
			if (abortRef.current !== ac) return;
			setInterrupted(true);
			if (ac.signal.aborted || isAbortError(e)) {
				return;
			}
			const raw = e instanceof Error ? e.message : tCommon('requestFailed');
			setBodyError(
				/network error|failed to fetch|fetch failed/i.test(raw)
					? t('streamDisconnected', { cause: raw })
					: raw,
			);
		} finally {
			if (abortRef.current === ac) {
				abortRef.current = null;
				setSending(false);
			}
		}
	};

	return {
		playgroundMode,
		setPlaygroundMode,
		initialToolId,
		initialProvider,
		loadingRoutes,
		loadError,
		filterKind,
		onFilterKindChange,
		filterInputModalities,
		setFilterInputModalities,
		filterOutputModalities,
		setFilterOutputModalities,
		kindCounts,
		filterModel,
		setFilterModel,
		filterProvider,
		setFilterProvider,
		routeSearch,
		setRouteSearch,
		modelOptions,
		providerOptions,
		providerLabelFor,
		routesInKind,
		filteredRoutes,
		selectedId,
		selectRoute,
		selected,
		bodyText,
		setBodyText,
		bodyDirtyHint,
		applyLlmSample,
		applyCurrentTemplate,
		applyLlmBody: (body: string) => {
			setBodyTextState(body);
			setTemplateBody(body);
			setBodyError(null);
			setBodyDirtyHint(false);
		},
		bodyError,
		geminiAction,
		setGeminiAction,
		imageOperation,
		onImageOperationChange,
		editFiles,
		setEditFiles,
		audioFile,
		setAudioFile,
		audioInputMode,
		setAudioInputMode,
		audioPreviewUrl,
		sending,
		canSend,
		sendBlockedHint,
		send,
		stop,
		responseMeta,
		responseText,
		responsePreview: mergedAssistantParts,
		interrupted,
		responseTab,
		setResponseTab,
		usageHint:
			selectedIsImage || selectedIsAudio || selectedIsEmbedding
				? usageHint
				: tryParseUsageSummary(
						JSON.stringify({
							[responseProtocol === 'gemini' ? 'usageMetadata' : 'usage']: mergedAssistantParts.usage,
						}),
						responseProtocol,
				  ) ?? usageHint,
		imagePreviews,
		lastSentWireBody:
			lastSentWireBody && lastSentInputSnapshot === requestFingerprint ? lastSentWireBody : null,
		lastSentWireHeaders:
			lastSentWireBody && lastSentInputSnapshot === requestFingerprint ? lastSentWireHeaders : null,
		lastSentRequestSources: lastSentInputSnapshot === requestFingerprint ? lastSentRequestSources : null,
		requestTargetUrl,
		requestTargetMissing: requestTargetUrl ? null : previewUpstream.target,
		selectedIsImage,
		selectedIsAudio,
		selectedIsEmbedding,
		selectedIsAudioTranscription,
		imageSendBlocked,
		selectedImageUsesDashScope,
		audioSendBlocked,
		selectedAudioUsesDashScope,
		selectedUsesDashScopeRealtime,
		selectedUsesElevenLabsRealtime,
		selectedUsesRealtime,
		selectedCanUseMicrophone,
		selectedNeedsAudioFile,
		selectedDashScopeRealtimeOperation,
		observationTags,
		mergedReasoningDisplay,
		mergedBodyDisplay,
		streamEndRef,
		mergedStreamEndRef,
	};
}
