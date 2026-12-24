/**
 * 上游非 2xx → `upstream.*` 错误码（供 materializeNonOkResponse 写响应头与脱敏）。
 */
import {
	GATEWAY_ERROR_CODE_HEADER,
	type GatewayErrorCodeValue,
} from './gateway-error-codes';
import {
	buildSanitizedProviderUnavailableBody,
	normalizeUpstreamError,
} from './upstream-error-normalizer';

export function classifyUpstreamErrorCode(
	status: number,
	contentType: string | null,
	bodyText: string
): GatewayErrorCodeValue {
	return normalizeUpstreamError({ status, contentType, bodyText }).internalCode;
}

/**
 * 给已重建的非 2xx Response 打上 `X-OctaFuse-Error-Code`（必要时执行风控 400 归一与供应商故障按协议 503 脱敏）。
 * 若响应本身已携带 `X-OctaFuse-Error-Code`（如 `gateway.*` / `circuit.*`），保留原头与原体，绝不覆写。
 */
export function withUpstreamErrorCodeHeader(
	response: Response,
	errorBodyText: string,
	options?: { requestProtocol?: string | null }
): Response {
	const existingCode = response.headers.get(GATEWAY_ERROR_CODE_HEADER)?.trim();
	if (existingCode) {
		return new Response(errorBodyText, {
			status: response.status,
			statusText: response.statusText,
			headers: new Headers(response.headers),
		});
	}

	const normalized = normalizeUpstreamError({
		status: response.status,
		contentType: response.headers.get('content-type'),
		bodyText: errorBodyText,
	});
	const headers = new Headers(response.headers);
	headers.set(GATEWAY_ERROR_CODE_HEADER, normalized.clientCode);

	if (normalized.sanitizeClientBody) {
		headers.set('Content-Type', 'application/json');
		headers.delete('content-length');
		return new Response(buildSanitizedProviderUnavailableBody(options?.requestProtocol), {
			status: normalized.clientStatus,
			headers,
		});
	}

	return new Response(errorBodyText, {
		status: normalized.clientStatus,
		statusText: normalized.clientStatus === response.status ? response.statusText : '',
		headers,
	});
}
