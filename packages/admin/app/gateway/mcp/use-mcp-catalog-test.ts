'use client';

import { useEffect, useRef, useState } from 'react';
import { useProxyBaseUrlInput } from '@/components/proxy-connection-provider';
import { useTranslations } from 'next-intl';
import {
	buildMcpCatalogRequest,
	mcpProxyBaseUrl,
	normalizeMcpApiKey,
	parseMcpCatalogResponse,
	redactMcpRequest,
	type McpCatalogMethod,
	type McpCatalogRequest,
} from './mcp-catalog-test-utils';

export type McpCatalogTestResponse = {
	request: McpCatalogRequest;
	status: number;
	elapsedMs: number;
	receivedAt: string;
	headers: Record<string, string>;
	rawText: string;
	parsed: ReturnType<typeof parseMcpCatalogResponse>;
	ok: boolean;
};

export function useMcpCatalogTest(initialSlug: string) {
	const t = useTranslations('mcp.catalogTest');
	const proxyConnection = useProxyBaseUrlInput();
	const baseUrl = proxyConnection.value;
	const setBaseUrl = proxyConnection.setValue;
	const [slug, setSlug] = useState(initialSlug);
	const [method, setMethod] = useState<McpCatalogMethod>('tools/list');
	const [protocolVersion, setProtocolVersion] = useState('2025-06-18');
	const [apiKey, setApiKey] = useState('');
	const [visibleKey, setVisibleKey] = useState(false);
	const [sending, setSending] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [response, setResponse] = useState<McpCatalogTestResponse | null>(null);
	const [sentRequest, setSentRequest] = useState<McpCatalogRequest | null>(null);
	const [view, setView] = useState<'raw' | 'grouped'>('raw');
	const requestId = useRef(0);
	const activeRequest = useRef<AbortController | null>(null);

	useEffect(() => {
		return () => {
			activeRequest.current?.abort();
			activeRequest.current = null;
		};
	}, []);

	function invalidate() {
		setResponse(null);
		setSentRequest(null);
		setError(null);
	}

	async function send() {
		if (activeRequest.current) return;
		const base = mcpProxyBaseUrl(baseUrl);
		if (!base) {
			setError(t('invalidUrl'));
			return;
		}
		const key = normalizeMcpApiKey(apiKey);
		if (!key || /[\r\n]/.test(key)) {
			setError(t('keyRequired'));
			return;
		}
		const controller = new AbortController();
		activeRequest.current = controller;
		const request = buildMcpCatalogRequest({
			baseUrl: base,
			slug,
			method,
			protocolVersion,
			apiKey: key,
			id: ++requestId.current,
		});
		setSentRequest(redactMcpRequest(request));
		setResponse(null);
		setError(null);
		setSending(true);
		proxyConnection.commit();
		const started = performance.now();
		const timer = setTimeout(() => controller.abort('timeout'), 30_000);
		try {
			const result = await fetch(request.url, {
				method: request.method,
				headers: request.headers,
				body: request.bodyText,
				signal: controller.signal,
				credentials: 'omit',
				redirect: 'error',
				cache: 'no-store',
			});
			const rawText = await result.text();
			if (activeRequest.current !== controller) return;
			const parsed = parseMcpCatalogResponse(rawText, request);
			const ok = result.ok && parsed.valid;
			setResponse({
				request: redactMcpRequest(request),
				status: result.status,
				elapsedMs: Math.round(performance.now() - started),
				receivedAt: new Date().toISOString(),
				headers: Object.fromEntries(result.headers.entries()),
				rawText,
				parsed,
				ok,
			});
			if (!result.ok) setError(t('httpError', { status: result.status }));
			else if (parsed.rpcError) setError(t('rpcError', { message: parsed.rpcError }));
			else if (!parsed.valid) setError(t('invalidResponse'));
		} catch {
			if (activeRequest.current !== controller) return;
			setError(
				controller.signal.aborted
					? t(controller.signal.reason === 'timeout' ? 'timeout' : 'cancelled')
					: t('networkError')
			);
		} finally {
			clearTimeout(timer);
			if (activeRequest.current === controller) {
				activeRequest.current = null;
				setSending(false);
			}
		}
	}

	const preview = buildMcpCatalogRequest({
		baseUrl: mcpProxyBaseUrl(baseUrl) ?? baseUrl.trim().replace(/\/+$/, ''),
		slug,
		method,
		protocolVersion,
		apiKey: '',
		id: requestId.current + 1,
	});
	return {
		proxyConnection,
		resetBaseUrl: () => {
			proxyConnection.reset();
			invalidate();
		},
		baseUrl,
		setBaseUrl: (value: string) => {
			setBaseUrl(value);
			invalidate();
		},
		slug,
		setSlug: (value: string) => {
			setSlug(value);
			invalidate();
		},
		method,
		setMethod: (value: McpCatalogMethod) => {
			setMethod(value);
			invalidate();
		},
		protocolVersion,
		setProtocolVersion: (value: string) => {
			setProtocolVersion(value);
			invalidate();
		},
		apiKey,
		setApiKey: (value: string) => {
			setApiKey(value);
			invalidate();
		},
		visibleKey,
		setVisibleKey,
		sending,
		error,
		response,
		view,
		setView,
		request: sentRequest ?? redactMcpRequest(preview),
		send,
		stop: () => activeRequest.current?.abort('cancelled'),
	};
}
