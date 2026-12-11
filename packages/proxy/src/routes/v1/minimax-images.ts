/**
 * MiniMax 新版生图 / 图像编辑原生透传：
 * - `POST /minimax/v1/images/generations`（JSON，支持同步 JSON 与 `stream: true` SSE）
 * - `POST /minimax/v1/images/edits`（`application/json` 或 `multipart/form-data`，支持同步 JSON 与 `stream: true` SSE）
 * 请求和响应保持 MiniMax 原文，只替换 model。按 Images usage token 计费。
 */
import { isImageGenerationModel, type GatewayRepositories } from '@octafuse/core';
import { Hono } from 'hono';
import type { Context } from 'hono';
import type { Env } from '../../app';
import { requireApiKey, type ApiKeyContext } from '../../middleware/auth';
import { resolveRoutesForSurface } from '../../services/model-router';
import { resolveModelRouting } from '../../services/resolve-model-route-group';
import {
	buildAffinityKey,
	buildTierKeyPrefix,
	resolveRouteStrategyPlan,
} from '../../services/route-strategies';
import {
	proxyMiniMaxImageEditsPassthrough,
	proxyMiniMaxImageGenerationsPassthrough,
	type ProxyResult,
} from '../../services/proxy';
import { resolveImageTimeoutMs } from '../../services/upstream-timeout-env';
import { countJsonEditReferenceImages } from './images';
import { openAiImageBillingSize } from '../../services/image-generation-extras';
import {
	IMAGE_MAX_BYTES_PER_FILE,
	IMAGE_MAX_REFERENCE_COUNT,
	IMAGE_MAX_TOTAL_UPLOAD_BYTES,
	countValidImageResults,
	redactImageRequestForLog,
	type ImageEditUpload,
} from '../../services/egress/openai-images-driver';
import type { MiniMaxImageEditPassthroughInput } from '../../services/egress/minimax-images-driver';
import { finalizeRequestLogJson } from '../../services/request-log-shared';
import {
	canAffordImageCost,
	estimateImageBudgetPrecheck,
	recordImageUsage,
	type ImageCostBreakdown,
} from '../../services/image-usage-charge';
import { apiKeyHasBalance } from '../../services/tool-usage-charge';
import {
	formatHttpErrorTextForRequestLog,
	materializeNonOkResponse,
} from '../../services/request-log-record-status';
import {
	maybeBlockUserModelCircuit,
	maybeTriggerUserModelCircuitFromUpstream,
	markUserModelSuccess,
} from '../../services/user-model-circuit-route';
import { GatewayErrorCode, NO_AVAILABLE_ROUTE_MESSAGE } from '../../services/gateway-error-codes';
import { gatewayErrorJson } from '../../services/gateway-error-response';
import { RequestTimingCollector } from '../../services/request-timing';
import { scheduleBackgroundWork } from '../../runtime/schedule-background-work';
import { stickyConfigFromSurface } from '../../services/provider-sticky-routing';

type ImageEnv = Env & { Variables: { apiKey: ApiKeyContext } };

const DATA_URL_RE = /^data:[^;]+;base64,/i;

export const miniMaxImageGenerationsRoutes = new Hono<ImageEnv>();
export const miniMaxImageEditsRoutes = new Hono<ImageEnv>();

miniMaxImageGenerationsRoutes.use('*', requireApiKey);
miniMaxImageEditsRoutes.use('*', requireApiKey);

function redactImageValue(value: unknown): unknown {
	if (typeof value === 'string' && DATA_URL_RE.test(value)) {
		return `[redacted data-url ${value.length} chars]`;
	}
	if (Array.isArray(value)) {
		return value.map((item) => redactImageValue(item));
	}
	if (value && typeof value === 'object') {
		const obj = value as Record<string, unknown>;
		const out: Record<string, unknown> = { ...obj };
		if (typeof out.image_url === 'string' && DATA_URL_RE.test(out.image_url)) {
			out.image_url = `[redacted data-url ${out.image_url.length} chars]`;
		}
		if (typeof out.url === 'string' && DATA_URL_RE.test(out.url)) {
			out.url = `[redacted data-url ${out.url.length} chars]`;
		}
		return out;
	}
	return value;
}

function redactMiniMaxH3Body(body: Record<string, unknown>): Record<string, unknown> {
	const clone = structuredClone(body);
	if ('images' in clone) clone.images = redactImageValue(clone.images);
	if ('image' in clone) clone.image = redactImageValue(clone.image);
	return clone;
}

function requestedImageCount(rawN: unknown): number {
	const n = typeof rawN === 'number' ? rawN : typeof rawN === 'string' ? Number(rawN) : 1;
	return Number.isFinite(n) && n > 0 ? Math.floor(n) : 1;
}

function isFileLike(value: unknown): value is File {
	return typeof value === 'object' && value !== null && 'arrayBuffer' in value;
}

async function parseMiniMaxEditsRequest(c: Context<ImageEnv>): Promise<
	| {
			ok: true;
			rawModelId: string;
			input: MiniMaxImageEditPassthroughInput;
			imageCount: number;
			referenceCount: number;
			billingSize: string;
			streaming: boolean;
			requestBodyForLog: string | null;
	  }
	| { ok: false; status: 400; message: string; code: (typeof GatewayErrorCode)[keyof typeof GatewayErrorCode] }
> {
	const contentType = (c.req.header('content-type') ?? '').trim().toLowerCase();
	if (contentType.startsWith('application/json')) {
		let body: unknown;
		try {
			body = await c.req.json();
		} catch {
			return { ok: false, status: 400, code: GatewayErrorCode.invalidJson, message: 'Invalid JSON body' };
		}
		if (body == null || typeof body !== 'object' || Array.isArray(body)) {
			return {
				ok: false,
				status: 400,
				code: GatewayErrorCode.invalidRequest,
				message: 'JSON body must be an object',
			};
		}
		const requestBody = body as Record<string, unknown>;
		const rawModelId = typeof requestBody.model === 'string' ? requestBody.model.trim() : '';
		if (!rawModelId) {
			return { ok: false, status: 400, code: GatewayErrorCode.invalidRequest, message: 'Missing model' };
		}
		const referenceCount = countJsonEditReferenceImages(requestBody);
		return {
			ok: true,
			rawModelId,
			input: { mode: 'json', body: requestBody },
			imageCount: requestedImageCount(requestBody.n),
			referenceCount,
			billingSize: openAiImageBillingSize(
				typeof requestBody.size === 'string' ? requestBody.size : undefined,
				requestBody,
			),
			streaming: requestBody.stream === true,
			requestBodyForLog: finalizeRequestLogJson(redactMiniMaxH3Body(requestBody)),
		};
	}

	if (!contentType.startsWith('multipart/form-data')) {
		return {
			ok: false,
			status: 400,
			code: GatewayErrorCode.invalidRequest,
			message: `Unsupported Content-Type for /minimax/v1/images/edits: expected application/json or multipart/form-data`,
		};
	}

	let parsedBody: Record<string, unknown>;
	try {
		parsedBody = (await c.req.parseBody({ all: true })) as Record<string, unknown>;
	} catch {
		return {
			ok: false,
			status: 400,
			code: GatewayErrorCode.invalidRequest,
			message: 'Invalid multipart/form-data body',
		};
	}
	const rawModelId = typeof parsedBody.model === 'string' ? parsedBody.model.trim() : '';
	if (!rawModelId) {
		return { ok: false, status: 400, code: GatewayErrorCode.invalidRequest, message: 'Missing model' };
	}

	const fields: Array<[string, string]> = [];
	const files: Array<{ fieldName: string; file: ImageEditUpload }> = [];
	let totalBytes = 0;
	let prompt = '';
	let nRaw: unknown;
	let sizeRaw: string | undefined;
	let areaRaw: string | undefined;
	let streamRaw = false;

	for (const [key, rawValue] of Object.entries(parsedBody)) {
		const values = Array.isArray(rawValue) ? rawValue : [rawValue];
		for (const item of values) {
			if (isFileLike(item)) {
				if (files.length >= IMAGE_MAX_REFERENCE_COUNT) {
					return {
						ok: false,
						status: 400,
						code: GatewayErrorCode.invalidRequest,
						message: `At most ${IMAGE_MAX_REFERENCE_COUNT} reference images are allowed`,
					};
				}
				const declaredSize = typeof item.size === 'number' && Number.isFinite(item.size) ? item.size : null;
				if (declaredSize != null) {
					if (declaredSize > IMAGE_MAX_BYTES_PER_FILE) {
						return {
							ok: false,
							status: 400,
							code: GatewayErrorCode.invalidRequest,
							message: `each image must be at most ${IMAGE_MAX_BYTES_PER_FILE} bytes`,
						};
					}
					if (totalBytes + declaredSize > IMAGE_MAX_TOTAL_UPLOAD_BYTES) {
						return {
							ok: false,
							status: 400,
							code: GatewayErrorCode.invalidRequest,
							message: `total image upload must be at most ${IMAGE_MAX_TOTAL_UPLOAD_BYTES} bytes`,
						};
					}
				}
				const buf = new Uint8Array(await item.arrayBuffer());
				if (buf.byteLength > IMAGE_MAX_BYTES_PER_FILE) {
					return {
						ok: false,
						status: 400,
						code: GatewayErrorCode.invalidRequest,
						message: `each image must be at most ${IMAGE_MAX_BYTES_PER_FILE} bytes`,
					};
				}
				if (totalBytes + buf.byteLength > IMAGE_MAX_TOTAL_UPLOAD_BYTES) {
					return {
						ok: false,
						status: 400,
						code: GatewayErrorCode.invalidRequest,
						message: `total image upload must be at most ${IMAGE_MAX_TOTAL_UPLOAD_BYTES} bytes`,
					};
				}
				totalBytes += buf.byteLength;
				files.push({
					fieldName: key,
					file: {
						filename: (item as { name?: string }).name || 'image.png',
						mimeType: item.type || 'application/octet-stream',
						bytes: buf,
					},
				});
			} else if (typeof item === 'string') {
				if (key === 'prompt') prompt = item;
				else if (key === 'n') nRaw = item;
				else if (key === 'size') sizeRaw = item.trim() || undefined;
				else if (key === 'area') areaRaw = item.trim() || undefined;
				else if (key === 'stream') streamRaw = item.trim().toLowerCase() === 'true';
				if (key !== 'model') {
					fields.push([key, item]);
				}
			}
		}
	}

	const imageCount = requestedImageCount(nRaw);
	return {
		ok: true,
		rawModelId,
		input: { mode: 'multipart', fields, files, stream: streamRaw },
		imageCount,
		referenceCount: files.length,
		billingSize: openAiImageBillingSize(sizeRaw, areaRaw ? { area: areaRaw } : undefined),
		streaming: streamRaw,
		requestBodyForLog: finalizeRequestLogJson(
			redactImageRequestForLog({
				operation: 'edits',
				model: rawModelId,
				n: imageCount,
				size: sizeRaw,
				prompt,
				referenceCount: files.length,
			}),
		),
	};
}

async function finalizeMiniMaxH3Response(params: {
	c: Context<ImageEnv>;
	repos: GatewayRepositories;
	apiKey: ApiKeyContext;
	baseModelId: string;
	effectiveRouteGroup: string;
	modelNameForLog: string;
	modelPricingProfileJson: string | null;
	operation: 'generations' | 'edits';
	requestOperation: 'images.generations' | 'images.edits';
	requestBodyForLog: string | null;
	billingSize: string;
	imageCount: number;
	referenceCount: number;
	budgetPrecheck: ImageCostBreakdown;
	streaming: boolean;
	proxyResult: ProxyResult;
	start: number;
	timing: RequestTimingCollector;
}): Promise<Response> {
	const {
		c,
		repos,
		apiKey,
		baseModelId,
		effectiveRouteGroup,
		modelNameForLog,
		modelPricingProfileJson,
		operation,
		requestOperation,
		requestBodyForLog,
		billingSize,
		imageCount: requestedCount,
		referenceCount,
		budgetPrecheck,
		streaming,
		proxyResult,
		start,
		timing,
	} = params;
	const { response, errorBodyText, internalErrorCode, isGatewaySelfError } =
		await materializeNonOkResponse(proxyResult.response);
	if (!streaming) await proxyResult.usagePromise.catch(() => undefined);
	if (response.ok && !streaming) {
		const count = proxyResult.meta?.imageCount ?? countValidImageResults(proxyResult.meta?.parsedBody);
		if (count > 0) markUserModelSuccess(apiKey.userId, baseModelId);
	}
	const userModelCircuitEvent =
		!response.ok && errorBodyText != null && !isGatewaySelfError
			? maybeTriggerUserModelCircuitFromUpstream(
					apiKey.userId,
					baseModelId,
					proxyResult.response.status,
					proxyResult.response.headers.get('content-type'),
					errorBodyText,
					formatHttpErrorTextForRequestLog(
						proxyResult.response.status,
						proxyResult.response.headers.get('content-type'),
						errorBodyText,
					),
					{ clientErrorCircuitEnabled: false, apiKeyId: apiKey.keyId, surfaceCategory: 'images', isGatewaySelfError },
				)
			: null;
	const alertCircuitEvents = userModelCircuitEvent
		? [...proxyResult.circuitEvents, userModelCircuitEvent]
		: proxyResult.circuitEvents;
	scheduleBackgroundWork(
		c,
		(async () => {
			if (streaming) await proxyResult.usagePromise.catch(() => undefined);
			const imageAbortReason = proxyResult.meta?.imageAbortReason ?? null;
			const parsedBody = proxyResult.meta?.parsedBody ?? null;
			const validImages =
				response.ok && imageAbortReason == null
					? Math.max(0, proxyResult.meta?.imageCount ?? countValidImageResults(parsedBody))
					: 0;
			if (streaming && response.ok && imageAbortReason == null && validImages > 0) {
				markUserModelSuccess(apiKey.userId, baseModelId);
			}
			const imageUsage = response.ok ? (proxyResult.meta?.imageUsage ?? null) : null;
			const clientAbortPrecheck =
				imageAbortReason === 'client_abort' || imageAbortReason === 'gateway_timeout'
					? budgetPrecheck
					: null;
			const status = response.ok && imageAbortReason == null && validImages > 0 ? 'success' : 'error';
			const stickyTraceSnapshot = proxyResult.stickyTrace ? await proxyResult.stickyTrace() : null;
			await recordImageUsage({
				repos,
				apiKeyId: apiKey.keyId,
				userId: apiKey.userId,
				userEmail: apiKey.userEmail,
				ingressHost: apiKey.ingressHost,
				modelId: baseModelId,
				providerId: proxyResult.chosenRoute.providerId,
				providerModelName: proxyResult.chosenRoute.providerModelName,
				modelName: modelNameForLog,
				providerName: proxyResult.chosenRoute.providerName,
				providerKind: proxyResult.chosenRoute.providerKind ?? null,
				requestBody: requestBodyForLog,
				requestProtocol: 'minimax',
				requestOperation,
				upstreamProtocol: proxyResult.chosenRoute.upstreamProtocol,
				upstreamOperation: proxyResult.chosenRoute.upstreamOperation,
				modelSurfaceId: proxyResult.chosenRoute.modelSurfaceId,
				routePoolId: proxyResult.chosenRoute.routePoolId,
				routeTargetId: proxyResult.chosenRoute.targetId,
				adapter: proxyResult.chosenRoute.adapter,
				stickyTrace: stickyTraceSnapshot,
				routeGroup: effectiveRouteGroup,
				status,
				latencyMs: Date.now() - start,
				errorMessage:
					status === 'error'
						? errorBodyText != null
							? formatHttpErrorTextForRequestLog(
									proxyResult.response.status,
									proxyResult.response.headers.get('content-type'),
									errorBodyText,
								)
							: imageAbortReason != null
								? imageAbortReason
								: response.ok
									? 'Upstream returned no image data'
									: `HTTP ${proxyResult.response.status}`
						: undefined,
				gatewayErrorCode: internalErrorCode,
				billing: {
					modelPricingProfileJson,
					catalogModelId: baseModelId,
					userChargedCostFactorsJson: apiKey.chargedCostFactors,
					routeGroup: effectiveRouteGroup,
					routePriceOverrideJson: proxyResult.chosenRoute.priceOverrideRaw,
					quality: 'auto',
					size: billingSize,
					imageCount: requestedCount,
					isEdit: operation === 'edits',
					referenceCount,
					operation,
					requestStartedAtMs: start,
				},
				effectiveImageCount: validImages,
				imageUsage,
				clientAbortPrecheck,
				imageAbortReason,
				resultConfirmed: status === 'success' && validImages > 0,
				providerKeyId: proxyResult.chosenRoute.providerKeyId ?? null,
				providerKeyLabel: proxyResult.chosenRoute.providerKeyLabel ?? null,
				providerKeyFingerprint: proxyResult.chosenRoute.providerKeyFingerprint ?? null,
				upstreamRequestId: proxyResult.upstreamRequestId,
				timing: timing.snapshot(),
				circuitEvents: alertCircuitEvents.length > 0 ? alertCircuitEvents : undefined,
				suppressErrorAlert: proxyResult.suppressErrorAlert || undefined,
			});
		})().catch((error) => {
			console.error(
				`[Gateway Image] record MiniMax ${operation} passthrough failed baseModelId=${baseModelId} error=${
					error instanceof Error ? error.message : String(error)
				}`,
			);
		}),
	);
	if (proxyResult.stickyMutationPromise) scheduleBackgroundWork(c, proxyResult.stickyMutationPromise);
	return response;
}

miniMaxImageGenerationsRoutes.post('/', async (c) => {
	const repos = c.get('repositories');
	const apiKey = c.get('apiKey');
	const start = Date.now();
	const timing = new RequestTimingCollector();
	let body: unknown;
	try {
		body = await c.req.json();
	} catch {
		return gatewayErrorJson(c, { status: 400, code: GatewayErrorCode.invalidJson, message: 'Invalid JSON body' });
	}
	if (body == null || typeof body !== 'object' || Array.isArray(body)) {
		return gatewayErrorJson(c, {
			status: 400,
			code: GatewayErrorCode.invalidRequest,
			message: 'JSON body must be an object',
		});
	}
	const requestBody = body as Record<string, unknown>;
	const rawModelId = typeof requestBody.model === 'string' ? requestBody.model.trim() : '';
	if (!rawModelId) {
		return gatewayErrorJson(c, { status: 400, code: GatewayErrorCode.invalidRequest, message: 'Missing model' });
	}
	const preview = await resolveModelRouting(repos, rawModelId);
	if (!preview) {
		return gatewayErrorJson(c, {
			status: 404,
			code: GatewayErrorCode.modelNotFound,
			message: `Model not found: ${rawModelId.slice(0, 200)}`,
		});
	}
	if (!isImageGenerationModel(preview.model)) {
		return gatewayErrorJson(c, {
			status: 400,
			code: GatewayErrorCode.invalidRequest,
			message: 'MiniMax image passthrough requires an image model',
		});
	}
	const { model, baseModelId, explicitGroup } = preview;
	const effectiveRouteGroup = explicitGroup?.trim() || 'default';
	let resolvedSurface;
	try {
		resolvedSurface = await resolveRoutesForSurface(repos, {
			modelId: baseModelId,
			routeGroup: effectiveRouteGroup,
			requestProtocol: 'minimax',
			requestOperation: 'images.generations',
		});
	} catch (err) {
		return gatewayErrorJson(c, {
			status: 502,
			code: GatewayErrorCode.routeResolutionFailed,
			message: err instanceof Error ? err.message : 'Model route resolution failed',
		});
	}
	if (resolvedSurface.routes.length === 0) {
		return gatewayErrorJson(c, { status: 404, code: GatewayErrorCode.noRoute, message: NO_AVAILABLE_ROUTE_MESSAGE });
	}
	const routes = resolvedSurface.routes;
	const modelNameForLog =
		model.display_name != null && String(model.display_name).trim() !== ''
			? String(model.display_name).trim()
			: baseModelId;
	if (!apiKeyHasBalance(apiKey)) {
		return gatewayErrorJson(c, { status: 403, code: GatewayErrorCode.budgetExceeded, message: 'Budget exceeded' });
	}
	const imageCount = requestedImageCount(requestBody.n);
	const billingSize = openAiImageBillingSize(
		typeof requestBody.size === 'string' ? requestBody.size : undefined,
		requestBody,
	);
	const estimate = await estimateImageBudgetPrecheck(
		repos,
		{
			modelPricingProfileJson: model.pricing_profile ?? null,
			catalogModelId: baseModelId,
			userChargedCostFactorsJson: apiKey.chargedCostFactors,
			routeGroup: effectiveRouteGroup,
			quality: 'auto',
			size: billingSize,
			imageCount,
			isEdit: false,
			referenceCount: 0,
			operation: 'generations',
			requestStartedAtMs: start,
		},
		routes.map((route) => route.priceOverrideRaw),
	);
	if (
		!canAffordImageCost(
			apiKey.budgetMax,
			apiKey.budgetSpent,
			estimate.chargedCost,
			apiKey.walletGranted,
			apiKey.walletSpent,
		)
	) {
		return gatewayErrorJson(c, { status: 403, code: GatewayErrorCode.budgetExceeded, message: 'Budget exceeded' });
	}
	const requestBodyForLog = finalizeRequestLogJson(redactMiniMaxH3Body(requestBody));
	const circuitBlocked = maybeBlockUserModelCircuit(c, repos, apiKey, {
		baseModelId,
		modelNameForLog,
		requestBodyForLog,
		requestProtocol: 'minimax',
		startMs: start,
		timing,
		clientErrorCircuitEnabled: false,
	});
	if (circuitBlocked) return circuitBlocked;
	const strategyPlan = await resolveRouteStrategyPlan({
		routePolicyRaw: model.route_policy ?? null,
		poolStrategy: resolvedSurface.surface?.pool_strategy ?? null,
		poolTierStrategies: resolvedSurface.surface?.pool_tier_strategies ?? null,
		protocol: 'minimax',
		capability: 'images.generations',
		routeGroup: effectiveRouteGroup,
		repos,
	});
	timing.markGatewayComplete();
	const streaming = requestBody.stream === true;
	const proxyResult = await proxyMiniMaxImageGenerationsPassthrough(
		repos,
		routes,
		requestBody,
		c.req.raw.signal,
		{
			affinityKey: buildAffinityKey(apiKey.userId, baseModelId, effectiveRouteGroup, 'minimax'),
			tierKeyPrefix: buildTierKeyPrefix(baseModelId, effectiveRouteGroup, 'minimax'),
			strategy: strategyPlan.base,
			tierStrategies: strategyPlan.tierOverrides,
			timing,
			sticky: stickyConfigFromSurface(resolvedSurface.surface),
			inboundHeaders: c.req.raw.headers,
			upstreamTimeoutMs: resolveImageTimeoutMs(c.env),
		},
	);
	return finalizeMiniMaxH3Response({
		c,
		repos,
		apiKey,
		baseModelId,
		effectiveRouteGroup,
		modelNameForLog,
		modelPricingProfileJson: model.pricing_profile ?? null,
		operation: 'generations',
		requestOperation: 'images.generations',
		requestBodyForLog,
		billingSize,
		imageCount,
		referenceCount: 0,
		budgetPrecheck: estimate,
		streaming,
		proxyResult,
		start,
		timing,
	});
});

miniMaxImageEditsRoutes.post('/', async (c) => {
	const repos = c.get('repositories');
	const apiKey = c.get('apiKey');
	const start = Date.now();
	const timing = new RequestTimingCollector();
	const parsed = await parseMiniMaxEditsRequest(c);
	if (!parsed.ok) {
		return gatewayErrorJson(c, { status: parsed.status, code: parsed.code, message: parsed.message });
	}
	const preview = await resolveModelRouting(repos, parsed.rawModelId);
	if (!preview) {
		return gatewayErrorJson(c, {
			status: 404,
			code: GatewayErrorCode.modelNotFound,
			message: `Model not found: ${parsed.rawModelId.slice(0, 200)}`,
		});
	}
	if (!isImageGenerationModel(preview.model)) {
		return gatewayErrorJson(c, {
			status: 400,
			code: GatewayErrorCode.invalidRequest,
			message: 'MiniMax image passthrough requires an image model',
		});
	}
	const { model, baseModelId, explicitGroup } = preview;
	const effectiveRouteGroup = explicitGroup?.trim() || 'default';
	let resolvedSurface;
	try {
		resolvedSurface = await resolveRoutesForSurface(repos, {
			modelId: baseModelId,
			routeGroup: effectiveRouteGroup,
			requestProtocol: 'minimax',
			requestOperation: 'images.edits',
		});
	} catch (err) {
		return gatewayErrorJson(c, {
			status: 502,
			code: GatewayErrorCode.routeResolutionFailed,
			message: err instanceof Error ? err.message : 'Model route resolution failed',
		});
	}
	if (resolvedSurface.routes.length === 0) {
		return gatewayErrorJson(c, { status: 404, code: GatewayErrorCode.noRoute, message: NO_AVAILABLE_ROUTE_MESSAGE });
	}
	const routes = resolvedSurface.routes;
	const modelNameForLog =
		model.display_name != null && String(model.display_name).trim() !== ''
			? String(model.display_name).trim()
			: baseModelId;
	if (!apiKeyHasBalance(apiKey)) {
		return gatewayErrorJson(c, { status: 403, code: GatewayErrorCode.budgetExceeded, message: 'Budget exceeded' });
	}
	const estimate = await estimateImageBudgetPrecheck(
		repos,
		{
			modelPricingProfileJson: model.pricing_profile ?? null,
			catalogModelId: baseModelId,
			userChargedCostFactorsJson: apiKey.chargedCostFactors,
			routeGroup: effectiveRouteGroup,
			quality: 'auto',
			size: parsed.billingSize,
			imageCount: parsed.imageCount,
			isEdit: true,
			referenceCount: parsed.referenceCount,
			operation: 'edits',
			requestStartedAtMs: start,
		},
		routes.map((route) => route.priceOverrideRaw),
	);
	if (
		!canAffordImageCost(
			apiKey.budgetMax,
			apiKey.budgetSpent,
			estimate.chargedCost,
			apiKey.walletGranted,
			apiKey.walletSpent,
		)
	) {
		return gatewayErrorJson(c, { status: 403, code: GatewayErrorCode.budgetExceeded, message: 'Budget exceeded' });
	}
	const circuitBlocked = maybeBlockUserModelCircuit(c, repos, apiKey, {
		baseModelId,
		modelNameForLog,
		requestBodyForLog: parsed.requestBodyForLog,
		requestProtocol: 'minimax',
		startMs: start,
		timing,
		clientErrorCircuitEnabled: false,
	});
	if (circuitBlocked) return circuitBlocked;
	const strategyPlan = await resolveRouteStrategyPlan({
		routePolicyRaw: model.route_policy ?? null,
		poolStrategy: resolvedSurface.surface?.pool_strategy ?? null,
		poolTierStrategies: resolvedSurface.surface?.pool_tier_strategies ?? null,
		protocol: 'minimax',
		capability: 'images.edits',
		routeGroup: effectiveRouteGroup,
		repos,
	});
	timing.markGatewayComplete();
	const proxyResult = await proxyMiniMaxImageEditsPassthrough(
		repos,
		routes,
		parsed.input,
		c.req.raw.signal,
		{
			affinityKey: buildAffinityKey(apiKey.userId, baseModelId, effectiveRouteGroup, 'minimax'),
			tierKeyPrefix: buildTierKeyPrefix(baseModelId, effectiveRouteGroup, 'minimax'),
			strategy: strategyPlan.base,
			tierStrategies: strategyPlan.tierOverrides,
			timing,
			sticky: stickyConfigFromSurface(resolvedSurface.surface),
			inboundHeaders: c.req.raw.headers,
			upstreamTimeoutMs: resolveImageTimeoutMs(c.env),
		},
	);
	return finalizeMiniMaxH3Response({
		c,
		repos,
		apiKey,
		baseModelId,
		effectiveRouteGroup,
		modelNameForLog,
		modelPricingProfileJson: model.pricing_profile ?? null,
		operation: 'edits',
		requestOperation: 'images.edits',
		requestBodyForLog: parsed.requestBodyForLog,
		billingSize: parsed.billingSize,
		imageCount: parsed.imageCount,
		referenceCount: parsed.referenceCount,
		budgetPrecheck: estimate,
		streaming: parsed.streaming,
		proxyResult,
		start,
		timing,
	});
});
