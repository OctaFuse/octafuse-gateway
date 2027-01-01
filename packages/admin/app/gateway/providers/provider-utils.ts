import { maskProviderApiKeyForAdmin } from "@octafuse/core/db/provider-key-utils";
import {
	normalizeProviderCategory,
	providerImportCatalogMatchesQuery,
	type ProviderCategory,
} from "@/lib/provider-catalog-pure";
import type { GatewayProvider } from "@/lib/types";
import {
	listConfiguredCapabilities,
	parseProviderEndpoints,
	resolveUpstreamEndpoint,
	serializeProviderEndpoints,
	type ProviderEndpointCapability,
	type ProviderEndpointsMap,
	type ProtocolEndpointsConfig,
} from "@octafuse/core/provider-endpoints";
import { GEMINI_GENERATE_OPERATION } from "@octafuse/core/route-topology";
import type { UpstreamProtocol } from "@octafuse/core/upstream-protocol";
import type {
	GeminiLegacyPerActionEndpoints,
	ProtocolCustomParamsForm,
	ProtocolEndpointForm,
	ProviderCapabilityBadge,
	ProviderFormData,
	ProviderImportCatalogRow,
	ProviderKeyStatusKind,
	ProviderListCategoryFilter,
	ProviderListFilter,
	ProviderProtocolSummary,
} from "./types";
import { EMPTY_PROTOCOL_FORM } from "./types";
import { UPSTREAM_PROTOCOLS } from "@octafuse/core/upstream-protocol";
import { PROVIDER_ENDPOINT_FIELDS } from "./provider-endpoint-fields";

/** Fixed-width middle mask; never show short credentials or private service-account fields. */
export function providerApiKeyPreview(apiKey: string): string {
	if (!apiKey.trim()) return "";
	const masked = maskProviderApiKeyForAdmin(apiKey);
	const hidden = "••••••••••••";
	return masked === "***" ? hidden : masked.replace("…", hidden);
}

/** 完整 capability → 卡片紧凑标签（OpenAI images.* → images；audio.transcriptions → audio）。 */
export function capabilityDisplayBadges(
	capabilities: readonly ProviderEndpointCapability[]
): ProviderCapabilityBadge[] {
	const badges: ProviderCapabilityBadge[] = [];
	const set = new Set(capabilities);
	if (set.has("chat")) badges.push("chat");
	if (set.has("responses")) badges.push("responses");
	if (
		set.has("images.generations") ||
		set.has("images.edits") ||
		set.has("images.generations.legacy") ||
		set.has("images.generations.multimodal")
	) {
		badges.push("images");
	}
	if (capabilities.some((capability) => capability.startsWith("audio.")))
		badges.push("audio");
	if (set.has("embeddings")) badges.push("embeddings");
	if (set.has("messages")) badges.push("messages");
	if (
		set.has(GEMINI_GENERATE_OPERATION) ||
		set.has("generateContent") ||
		set.has("streamGenerateContent")
	) {
		badges.push("modelsGenerate");
	}
	if (set.has("models.embed")) badges.push("modelsEmbed");
	return badges;
}

/**
 * If both legacy URLs differ only by the trailing `:action`, collapse to a shared `{action}` template.
 */
export function tryCollapseGeminiLegacyEndpoints(
	generateContent: string,
	streamGenerateContent: string
): string | null {
	const gen = generateContent.trim();
	const stream = streamGenerateContent.trim();
	if (!gen || !stream) return null;
	const asTemplate = (url: string, action: string): string | null => {
		const suffix = `:${action}`;
		if (!url.endsWith(suffix)) return null;
		return `${url.slice(0, -suffix.length)}:{action}`;
	};
	const t1 = asTemplate(gen, "generateContent");
	const t2 = asTemplate(stream, "streamGenerateContent");
	if (t1 && t2 && t1 === t2) return t1;
	return null;
}

function protocolFormFromConfig(
	cfg: ProtocolEndpointsConfig | undefined
): ProtocolEndpointForm {
	const form: ProtocolEndpointForm = {
		...EMPTY_PROTOCOL_FORM,
		legacyPerAction: null,
	};
	if (!cfg) return form;
	form.base = cfg.base ?? "";
	form.auth = cfg.auth ?? "auto";
	const eps = cfg.endpoints ?? {};
	form.chat = eps.chat ?? "";
	form.responses = eps.responses ?? "";
	form.images_generations = eps["images.generations"] ?? "";
	form.images_generations_legacy = eps["images.generations.legacy"] ?? "";
	form.images_generations_multimodal =
		eps["images.generations.multimodal"] ?? "";
	form.images_edits = eps["images.edits"] ?? "";
	form.embeddings = eps.embeddings ?? "";
	form.modelsEmbed = eps["models.embed"] ?? "";
	form.audio_transcriptions = eps["audio.transcriptions"] ?? "";
	form.audio_transcriptions_multimodal =
		eps["audio.transcriptions.multimodal"] ?? "";
	form.audio_transcriptions_tasks = eps["audio.transcriptions.tasks"] ?? "";
	form.audio_speech = eps["audio.speech"] ?? "";
	form.audio_speech_realtime = eps["audio.speech.realtime"] ?? "";
	form.audio_transcriptions_realtime =
		eps["audio.transcriptions.realtime"] ?? "";
	form.audio_speech_multimodal = eps["audio.speech.multimodal"] ?? "";
	form.audio_realtime_inference = eps["audio.realtime.inference"] ?? "";
	form.audio_realtime_session = eps["audio.realtime.session"] ?? "";
	form.audio_hotwords = eps["audio.hotwords"] ?? "";
	form.audio_voices = eps["audio.voices"] ?? "";
	form.messages = eps.messages ?? "";

	const family = eps[GEMINI_GENERATE_OPERATION]?.trim() ?? "";
	const legacyGen = eps.generateContent?.trim() ?? "";
	const legacyStream = eps.streamGenerateContent?.trim() ?? "";
	if (family) {
		form.modelsGenerate = family;
		return form;
	}
	if (legacyGen && legacyStream) {
		const collapsed = tryCollapseGeminiLegacyEndpoints(legacyGen, legacyStream);
		if (collapsed) {
			form.modelsGenerate = collapsed;
			return form;
		}
		form.legacyPerAction = {
			generateContent: legacyGen,
			streamGenerateContent: legacyStream,
		};
		form.generateContent = legacyGen;
		form.streamGenerateContent = legacyStream;
		return form;
	}
	if (legacyGen || legacyStream) {
		const legacy: GeminiLegacyPerActionEndpoints = {
			generateContent: legacyGen,
			streamGenerateContent: legacyStream,
		};
		form.legacyPerAction = legacy;
		form.generateContent = legacyGen;
		form.streamGenerateContent = legacyStream;
	}
	return form;
}

/** `providers.custom_params` JSON → 按协议分组的表单状态；缺失/非法一律视为未配置（前端容错优先，不抛错）。 */
export function providerCustomParamsToFormData(
	provider: GatewayProvider
): Partial<Record<UpstreamProtocol, ProtocolCustomParamsForm>> {
	const raw = provider.custom_params;
	if (!raw) return {};
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return {};
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
	const result: Partial<Record<UpstreamProtocol, ProtocolCustomParamsForm>> = {};
	for (const protocol of UPSTREAM_PROTOCOLS) {
		const entry = (parsed as Record<string, unknown>)[protocol];
		if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
		const { headers, body } = entry as { headers?: unknown; body?: unknown };
		const headerRows =
			headers && typeof headers === "object" && !Array.isArray(headers)
				? Object.entries(headers as Record<string, unknown>).map(([name, value]) => ({
						name,
						value: typeof value === "string" ? value : String(value ?? ""),
				  }))
				: [];
		const bodyText =
			body && typeof body === "object" && !Array.isArray(body) && Object.keys(body).length > 0
				? JSON.stringify(body, null, 2)
				: "";
		if (headerRows.length === 0 && !bodyText) continue;
		result[protocol] = { headers: headerRows, bodyText };
	}
	return result;
}

/** Provider 行 → 弹窗表单；真实密钥由编辑器单独加载。 */
export function providerToFormData(
	provider: GatewayProvider
): Omit<ProviderFormData, "id" | "name" | "note"> {
	const map = parseProviderEndpoints(provider);
	return {
		api_key: "",
		kind: provider.kind?.trim() || "",
		status: provider.status === "disabled" ? "disabled" : "active",
		openai: protocolFormFromConfig(map.openai),
		anthropic: protocolFormFromConfig(map.anthropic),
		gemini: protocolFormFromConfig(map.gemini),
		dashscope: protocolFormFromConfig(map.dashscope),
		minimax: protocolFormFromConfig(map.minimax),
		volcengine: protocolFormFromConfig(map.volcengine),
		elevenlabs: protocolFormFromConfig(map.elevenlabs),
		customParams: providerCustomParamsToFormData(provider),
	};
}

function configFromProtocolForm(
	protocol: UpstreamProtocol,
	form: ProtocolEndpointForm
): ProtocolEndpointsConfig | undefined {
	const base = form.mode === "partial" ? "" : form.base.trim();
	const endpoints: NonNullable<ProtocolEndpointsConfig["endpoints"]> = {};
	if (form.mode !== "all") {
		for (const { field, capability } of PROVIDER_ENDPOINT_FIELDS[protocol]) {
			if (
				form.selectedCapabilities &&
				!form.selectedCapabilities.includes(capability)
			)
				continue;
			if (
				protocol === "gemini" &&
				field === "modelsGenerate" &&
				form.legacyPerAction
			) {
				const { generateContent, streamGenerateContent } = form.legacyPerAction;
				if (generateContent.trim())
					endpoints.generateContent = generateContent.trim();
				if (streamGenerateContent.trim())
					endpoints.streamGenerateContent = streamGenerateContent.trim();
			} else if (form[field].trim()) {
				endpoints[capability] = form[field].trim();
			}
		}
	}
	if (!base && Object.keys(endpoints).length === 0) return undefined;
	const cfg: ProtocolEndpointsConfig = {};
	if (base) cfg.base = base;
	if (Object.keys(endpoints).length > 0) cfg.endpoints = endpoints;
	if (
		protocol === "gemini" &&
		(form.auth === "query-key" || form.auth === "bearer")
	) {
		cfg.auth = form.auth;
	}
	return cfg;
}

/** 表单 → API `endpoints` 对象。 */
export function formDataToEndpointsMap(
	form: ProviderFormData
): ProviderEndpointsMap {
	const map: ProviderEndpointsMap = {};
	const openai = configFromProtocolForm("openai", form.openai);
	const anthropic = configFromProtocolForm("anthropic", form.anthropic);
	const gemini = configFromProtocolForm("gemini", form.gemini);
	const dashscope = configFromProtocolForm("dashscope", form.dashscope);
	const minimax = configFromProtocolForm("minimax", form.minimax);
	const volcengine = configFromProtocolForm("volcengine", form.volcengine);
	const elevenlabs = configFromProtocolForm("elevenlabs", form.elevenlabs);
	if (openai) map.openai = openai;
	if (anthropic) map.anthropic = anthropic;
	if (gemini) map.gemini = gemini;
	if (dashscope) map.dashscope = dashscope;
	if (minimax) map.minimax = minimax;
	if (volcengine) map.volcengine = volcengine;
	if (elevenlabs) map.elevenlabs = elevenlabs;
	return map;
}

/**
 * 校验所有已填 `bodyText` 的协议分组均为合法 JSON 对象；保存前调用，失败时返回首个出错的协议名
 * 供 UI 展示（不在这里静默吞掉非法 JSON，否则用户永远不知道自己写错了）。
 */
export function findInvalidCustomParamsBodyProtocol(
	form: ProviderFormData
): UpstreamProtocol | null {
	for (const protocol of UPSTREAM_PROTOCOLS) {
		const bodyText = form.customParams[protocol]?.bodyText?.trim();
		if (!bodyText) continue;
		try {
			const parsed = JSON.parse(bodyText);
			if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
				return protocol;
			}
		} catch {
			return protocol;
		}
	}
	return null;
}

/** 表单 → API `custom_params` 对象；调用前应先用 {@link findInvalidCustomParamsBodyProtocol} 校验。 */
export function formDataToCustomParamsMap(
	form: ProviderFormData
): Record<string, { headers?: Record<string, string>; body?: Record<string, unknown> }> {
	const result: Record<string, { headers?: Record<string, string>; body?: Record<string, unknown> }> = {};
	for (const protocol of UPSTREAM_PROTOCOLS) {
		const entry = form.customParams[protocol];
		if (!entry) continue;
		const headers: Record<string, string> = {};
		for (const { name, value } of entry.headers) {
			const trimmedName = name.trim();
			if (trimmedName) headers[trimmedName] = value;
		}
		let body: Record<string, unknown> | undefined;
		const bodyText = entry.bodyText.trim();
		if (bodyText) {
			try {
				const parsed = JSON.parse(bodyText) as unknown;
				if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
					body = parsed as Record<string, unknown>;
				}
			} catch {
				// 调用方应已通过 findInvalidCustomParamsBodyProtocol 拦截；此处兜底忽略，不让保存请求崩溃
			}
		}
		const hasHeaders = Object.keys(headers).length > 0;
		if (hasHeaders || body) {
			result[protocol] = { ...(hasHeaders ? { headers } : {}), ...(body ? { body } : {}) };
		}
	}
	return result;
}

/** Read-only preview of the exact endpoints field submitted by the provider form. */
export function formatProviderEndpointsPreview(form: ProviderFormData): string {
	return JSON.stringify({ endpoints: formDataToEndpointsMap(form) }, null, 2);
}

export function formDataToEndpointsJson(form: ProviderFormData): string | null {
	return serializeProviderEndpoints(formDataToEndpointsMap(form));
}

export function protocolSummariesFromEndpoints(
	endpoints: GatewayProvider["endpoints"],
	providerId = ""
): ProviderProtocolSummary[] {
	const map = parseProviderEndpoints({ endpoints });
	const rows: ProviderProtocolSummary[] = [];

	const appendProtocol = (
		key: ProviderProtocolSummary["key"],
		label: string
	) => {
		const config = map[key];
		if (!config) return;
		const capabilities = listConfiguredCapabilities(map, key);
		if (capabilities.length === 0) return;
		const endpoints = capabilities.flatMap((capability) => {
			try {
				const resolved = resolveUpstreamEndpoint(key, capability, map, {
					model: "{model}",
					action: key === "gemini" ? "generateContent" : undefined,
					// 异步任务 URL 必须保留任务占位符，供应商卡片才能展示完整端点。
					taskId: key === "dashscope" ? "{task_id}" : undefined,
					// ElevenLabs 文本转语音的音色是路径参数，卡片上保留占位符。
					voiceId: key === "elevenlabs" ? "{voice_id}" : undefined,
					providerId,
				})
					.replace(/%7Bmodel%7D/gi, "{model}")
					.replace(/%7Btask_id%7D/gi, "{task_id}")
					.replace(/%7Bvoice_id%7D/gi, "{voice_id}")
					.replace(/:generateContent$/i, ":{action}");
				const override =
					Boolean(config.endpoints?.[capability]) ||
					(key === "gemini" &&
						(Boolean(config.endpoints?.[GEMINI_GENERATE_OPERATION]) ||
							Boolean(config.endpoints?.generateContent) ||
							Boolean(config.endpoints?.streamGenerateContent)));
				return [
					{
						capability,
						url: resolved,
						source: override ? ("override" as const) : ("base" as const),
					},
				];
			} catch {
				return [];
			}
		});
		if (endpoints.length === 0) return;
		rows.push({
			key,
			label,
			baseUrl: config.base ?? null,
			overrideCount: Object.keys(config.endpoints ?? {}).length,
			capabilities,
			badges: capabilityDisplayBadges(capabilities),
			endpoints,
		});
	};

	appendProtocol("openai", "OpenAI");
	appendProtocol("anthropic", "Anthropic");
	appendProtocol("gemini", "Gemini");
	appendProtocol("dashscope", "DashScope");
	appendProtocol("minimax", "MiniMax");
	appendProtocol("volcengine", "Volcengine");
	appendProtocol("elevenlabs", "ElevenLabs");
	return rows;
}

export function getProviderProtocolSummaries(
	provider: GatewayProvider
): ProviderProtocolSummary[] {
	return protocolSummariesFromEndpoints(provider.endpoints, provider.id);
}

export function providerHasApiKey(provider: GatewayProvider): boolean {
	const masked = provider.api_key?.trim() || "";
	return Boolean(masked) && masked !== "(empty)" && !provider.has_pending_key;
}

/** 只反映密钥是否已填写，与供应商启用/停用无关。 */
export function getProviderKeyStatus(
	provider: GatewayProvider
): Exclude<ProviderKeyStatusKind, "disabled"> {
	if (provider.has_pending_key) return "pending";
	if (!providerHasApiKey(provider)) return "no_key";
	return "key_set";
}

export function providerMatchesSearch(
	provider: GatewayProvider,
	query: string
): boolean {
	const normalized = query.trim().toLowerCase();
	if (!normalized) return true;
	const endpointSearch = getProviderProtocolSummaries(provider)
		.flatMap((protocol) => [
			protocol.label,
			protocol.baseUrl ?? "",
			...protocol.capabilities,
			...protocol.endpoints.map((endpoint) => endpoint.url),
		])
		.join(" ");
	return [
		provider.name,
		provider.id,
		provider.note ?? "",
		provider.kind_descriptions?.en ?? "",
		provider.kind_descriptions?.zh ?? "",
		provider.kind_descriptions?.ja ?? "",
		provider.kind_descriptions?.ko ?? "",
		provider.status ?? "",
		endpointSearch,
	]
		.join(" ")
		.toLowerCase()
		.includes(normalized);
}

/** 与官方模板有差异，或 kind 已不在官方模板中（需要处理）。 */
export function providerHasOfficialUpdate(provider: GatewayProvider): boolean {
	return (
		Number(provider.official_update_count ?? 0) > 0 ||
		Boolean(provider.kind_orphaned)
	);
}

export function providerMatchesListFilter(
	provider: GatewayProvider,
	filter: ProviderListFilter
): boolean {
	if (filter === "all") return true;
	if (filter === "active") return provider.status !== "disabled";
	if (filter === "disabled") return provider.status === "disabled";
	if (filter === "pending") return Boolean(provider.has_pending_key);
	if (filter === "no_key") {
		return !providerHasApiKey(provider) && !provider.has_pending_key;
	}
	if (filter === "outdated") return providerHasOfficialUpdate(provider);
	return getProviderProtocolSummaries(provider).some(
		(protocol) => protocol.key === filter
	);
}

export function resolveProviderCategory(
	provider: Pick<GatewayProvider, "category">
): ProviderCategory {
	return normalizeProviderCategory(provider.category);
}

export function providerMatchesCategoryFilter(
	provider: Pick<GatewayProvider, "category">,
	category: ProviderListCategoryFilter
): boolean {
	return category === "all" || resolveProviderCategory(provider) === category;
}

export function providerMatchesPlanFilter(
	provider: Pick<GatewayProvider, "is_plan">,
	planOnly: boolean
): boolean {
	return !planOnly || Boolean(provider.is_plan);
}

/** 原始单项地址是否存在；包括未启用模式的草稿。 */
export function protocolFormHasOverrides(
	protocol: UpstreamProtocol,
	form: ProtocolEndpointForm
): boolean {
	return (
		PROVIDER_ENDPOINT_FIELDS[protocol].some(({ field }) =>
			Boolean(form[field].trim())
		) ||
		(protocol === "gemini" && Boolean(form.legacyPerAction))
	);
}

export function getProtocolEndpointMode(
	protocol: UpstreamProtocol,
	form: ProtocolEndpointForm
): "all" | "partial" {
	return (
		form.mode ?? (protocolFormHasOverrides(protocol, form) ? "partial" : "all")
	);
}

/** Suggest a URL only; callers must explicitly accept it before it becomes configured. */
export function suggestProtocolEndpointUrl(
	protocol: UpstreamProtocol,
	base: string,
	capability: ProviderEndpointCapability,
	legacyAction?: "generateContent" | "streamGenerateContent"
): string | null {
	if (!base.trim()) return null;
	try {
		if (!["http:", "https:"].includes(new URL(base.trim()).protocol))
			return null;
		const url = resolveUpstreamEndpoint(
			protocol,
			capability,
			{ [protocol]: { base: base.trim() } },
			{
				model: "{model}",
				action:
					capability === "models.embed"
						? "embedContent"
						: legacyAction ?? "generateContent",
				taskId: "{task_id}",
				voiceId: "{voice_id}",
			}
		).replace(/%7B(model|task_id|voice_id)%7D/gi, "{$1}");
		return protocol === "gemini" && !legacyAction
			? url.replace(/:(generateContent|embedContent)$/, ":{action}")
			: url;
	} catch {
		return null;
	}
}

/** Existing filled endpoints are selected by default; an explicit empty selection stays empty. */
export function getSelectedProtocolCapabilities(
	protocol: UpstreamProtocol,
	form: ProtocolEndpointForm
): ProviderEndpointCapability[] {
	if (form.selectedCapabilities) return form.selectedCapabilities;
	return PROVIDER_ENDPOINT_FIELDS[protocol]
		.filter(
			({ field }) =>
				Boolean(form[field].trim()) ||
				(protocol === "gemini" &&
					field === "modelsGenerate" &&
					Boolean(
						form.legacyPerAction?.generateContent.trim() ||
							form.legacyPerAction?.streamGenerateContent.trim()
					))
		)
		.map(({ capability }) => capability);
}

export function toggleProtocolCapability(
	protocol: UpstreamProtocol,
	form: ProtocolEndpointForm,
	capability: ProviderEndpointCapability,
	selected: boolean
): ProtocolEndpointForm {
	const capabilities = new Set(getSelectedProtocolCapabilities(protocol, form));
	if (selected) capabilities.add(capability);
	else capabilities.delete(capability);
	return {
		...form,
		mode: "partial",
		selectedCapabilities: PROVIDER_ENDPOINT_FIELDS[protocol]
			.filter((item) => capabilities.has(item.capability))
			.map((item) => item.capability),
	};
}

export function switchProtocolEndpointMode(
	protocol: UpstreamProtocol,
	form: ProtocolEndpointForm,
	mode: "all" | "partial"
): ProtocolEndpointForm {
	return {
		...form,
		mode,
		selectedCapabilities: getSelectedProtocolCapabilities(protocol, form),
	};
}

export function protocolFormIsConfigured(
	protocol: UpstreamProtocol,
	form: ProtocolEndpointForm
): boolean {
	return Boolean(configFromProtocolForm(protocol, form));
}

export function protocolCustomParamsHasValues(
	entry: ProtocolCustomParamsForm | undefined
): boolean {
	if (!entry) return false;
	return (
		entry.headers.some((row) => Boolean(row.name.trim() || row.value.trim())) ||
		Boolean(entry.bodyText.trim())
	);
}

/** 按分类、套餐、协议与关键词过滤供应商目录模板。 */
export function filterProviderImportCatalogRows(
	rows: readonly ProviderImportCatalogRow[],
	query: string,
	protocol: "all" | UpstreamProtocol,
	category: ProviderListCategoryFilter = "all",
	planOnly = false
): ProviderImportCatalogRow[] {
	const normalizedQuery = query.trim().toLowerCase();
	return rows.filter((row) => {
		if (category !== "all" && normalizeProviderCategory(row.category) !== category) {
			return false;
		}
		if (planOnly && !row.plan) {
			return false;
		}
		if (protocol !== "all" && !row.protocols.includes(protocol)) {
			return false;
		}
		return !normalizedQuery || providerImportCatalogMatchesQuery(row, normalizedQuery);
	});
}
