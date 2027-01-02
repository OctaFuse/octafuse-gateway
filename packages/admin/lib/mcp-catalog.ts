export const MCP_CATALOG_LOCALES = ['zh', 'en', 'ja', 'ko'] as const;
export type McpCatalogLocale = (typeof MCP_CATALOG_LOCALES)[number];

export const MCP_CATALOG_CATEGORIES = ['docs', 'search', 'dev', 'design', 'productivity', 'other'] as const;
export type McpCatalogCategory = (typeof MCP_CATALOG_CATEGORIES)[number];

export const MCP_CATALOG_AUTH_TYPES = ['none', 'headers', 'query', 'oauth'] as const;
export type McpCatalogAuthType = (typeof MCP_CATALOG_AUTH_TYPES)[number];

export type McpCatalogHeaderPreset = {
	key: string;
	value_prefix?: string;
	required?: boolean;
};

export type McpCatalogOAuthPreset = {
	recommended_scopes?: string[];
};

export type McpCatalogAuth = {
	type: McpCatalogAuthType;
	headers?: McpCatalogHeaderPreset[];
	oauth?: McpCatalogOAuthPreset;
};

export type McpCatalogDefaults = {
	timeout_ms?: number;
	max_response_bytes?: number;
};

export type McpCatalogLocalizedCopy = {
	name: string;
	description: string;
	setup_hint?: string;
};

export type McpCatalogLinks = {
	homepage?: string;
	docs?: string;
	api_keys?: string;
};

export type StaticMcpServerPresetRow = {
	id: string;
	slug: string;
	category: McpCatalogCategory;
	url: string | null;
	url_is_template?: boolean;
	auth: McpCatalogAuth;
	defaults?: McpCatalogDefaults;
	i18n: Partial<Record<McpCatalogLocale, McpCatalogLocalizedCopy>>;
	links?: McpCatalogLinks;
};

const HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
const PROTECTED_HEADER = /^(host|content-length|connection|transfer-encoding)$/i;
const PLACEHOLDER_TOKEN = /\{\{[A-Z0-9_]+\}\}/;
const ANY_PLACEHOLDER = /\{\{[A-Za-z0-9_.-]+\}\}/;
const PRINTABLE_ASCII = /^[\x20-\x7e]+$/;
const SCOPE_TOKEN = /^[\x21-\x7e]+$/;
const MAX_TIMEOUT_MS = 120_000;
const MAX_RESPONSE_BYTES = 8_000_000;

function isRecord(value: unknown): value is Record<string, unknown> {
	return value != null && typeof value === 'object' && !Array.isArray(value);
}

function trimmedText(value: unknown, max: number): string | undefined {
	if (typeof value !== 'string') return undefined;
	const text = value.trim();
	if (!text || text.length > max) return undefined;
	return text;
}

function isDisallowedCatalogHost(hostname: string): boolean {
	const host = hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '');
	return (
		host === 'localhost' ||
		host === '127.0.0.1' ||
		host === '::1' ||
		host === '0.0.0.0' ||
		host === 'metadata.google.internal' ||
		host === 'metadata.google.com' ||
		host.endsWith('.localhost') ||
		host.endsWith('.local') ||
		host.endsWith('.internal')
	);
}

function parsePublicHttpsUrl(raw: unknown, allowPlaceholders = false): string | undefined {
	const text = trimmedText(raw, 2048);
	if (!text) return undefined;
	let parsed: URL;
	try {
		parsed = new URL(text);
	} catch {
		return undefined;
	}
	if (parsed.protocol !== 'https:' || parsed.username || parsed.password || isDisallowedCatalogHost(parsed.hostname)) {
		return undefined;
	}
	if (parsed.hostname.includes('{') || parsed.hostname.includes('}')) return undefined;
	if (!allowPlaceholders && (text.includes('{{') || text.includes('}}'))) return undefined;
	if (allowPlaceholders) {
		const pathAndQuery = `${parsed.pathname}${parsed.search}`;
		if (!PLACEHOLDER_TOKEN.test(text) || (!PLACEHOLDER_TOKEN.test(decodeURIComponentSafe(pathAndQuery)) && !PLACEHOLDER_TOKEN.test(pathAndQuery))) {
			return undefined;
		}
	}
	return text;
}

function decodeURIComponentSafe(value: string): string {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
}

function parseHeaderPresets(raw: unknown): McpCatalogHeaderPreset[] | undefined {
	if (!Array.isArray(raw) || raw.length > 10) return undefined;
	const seen = new Set<string>();
	const out: McpCatalogHeaderPreset[] = [];
	for (const entry of raw) {
		if (!isRecord(entry)) return undefined;
		const key = trimmedText(entry.key, 128);
		if (!key || !HEADER_NAME.test(key) || PROTECTED_HEADER.test(key)) return undefined;
		const lower = key.toLowerCase();
		if (lower === '__proto__' || seen.has(lower)) return undefined;
		seen.add(lower);

		let value_prefix: string | undefined;
		if (entry.value_prefix !== undefined) {
			if (
				typeof entry.value_prefix !== 'string' ||
				entry.value_prefix.length === 0 ||
				entry.value_prefix.length > 64 ||
				!PRINTABLE_ASCII.test(entry.value_prefix) ||
				entry.value_prefix.includes('{{') ||
				entry.value_prefix.includes('}}')
			) {
				return undefined;
			}
			value_prefix = entry.value_prefix;
		}

		let required: boolean | undefined;
		if (entry.required !== undefined) {
			if (typeof entry.required !== 'boolean') return undefined;
			required = entry.required;
		}

		out.push({
			key,
			...(value_prefix !== undefined ? { value_prefix } : {}),
			...(required !== undefined ? { required } : {}),
		});
	}
	return out;
}

function parseOAuthPreset(raw: unknown): McpCatalogOAuthPreset | undefined {
	if (!isRecord(raw)) return undefined;
	if (raw.recommended_scopes === undefined) return {};
	if (!Array.isArray(raw.recommended_scopes) || raw.recommended_scopes.length > 20) return undefined;
	const scopes: string[] = [];
	const seen = new Set<string>();
	let totalLength = 0;
	for (const scope of raw.recommended_scopes) {
		if (typeof scope !== 'string' || !SCOPE_TOKEN.test(scope)) return undefined;
		if (seen.has(scope)) return undefined;
		seen.add(scope);
		totalLength += scope.length + 1;
		if (totalLength > 2048) return undefined;
		scopes.push(scope);
	}
	return scopes.length > 0 ? { recommended_scopes: scopes } : {};
}

function parseDefaults(raw: unknown): McpCatalogDefaults | undefined {
	if (!isRecord(raw)) return undefined;
	const out: McpCatalogDefaults = {};
	if (raw.timeout_ms !== undefined) {
		if (typeof raw.timeout_ms !== 'number' || !Number.isInteger(raw.timeout_ms) || raw.timeout_ms < 1000 || raw.timeout_ms > MAX_TIMEOUT_MS) {
			return undefined;
		}
		out.timeout_ms = raw.timeout_ms;
	}
	if (raw.max_response_bytes !== undefined) {
		if (
			typeof raw.max_response_bytes !== 'number' ||
			!Number.isInteger(raw.max_response_bytes) ||
			raw.max_response_bytes < 1000 ||
			raw.max_response_bytes > MAX_RESPONSE_BYTES
		) {
			return undefined;
		}
		out.max_response_bytes = raw.max_response_bytes;
	}
	return Object.keys(out).length > 0 ? out : undefined;
}

function parseI18n(raw: unknown): Partial<Record<McpCatalogLocale, McpCatalogLocalizedCopy>> | undefined {
	if (!isRecord(raw)) return undefined;
	const out: Partial<Record<McpCatalogLocale, McpCatalogLocalizedCopy>> = {};
	for (const [locale, entry] of Object.entries(raw)) {
		if (!(MCP_CATALOG_LOCALES as readonly string[]).includes(locale)) return undefined;
		if (!isRecord(entry)) return undefined;
		const name = trimmedText(entry.name, 120);
		const description = trimmedText(entry.description, 2000);
		if (!name || !description) return undefined;
		let setup_hint: string | undefined;
		if (entry.setup_hint !== undefined && entry.setup_hint !== null && entry.setup_hint !== '') {
			setup_hint = trimmedText(entry.setup_hint, 2000);
			if (!setup_hint) return undefined;
		}
		out[locale as McpCatalogLocale] = {
			name,
			description,
			...(setup_hint ? { setup_hint } : {}),
		};
	}
	if (!out.en && !out.zh) return undefined;
	return out;
}

function parseLinks(raw: unknown): McpCatalogLinks | undefined {
	if (!isRecord(raw)) return undefined;
	const out: McpCatalogLinks = {};
	for (const key of ['homepage', 'docs', 'api_keys'] as const) {
		if (raw[key] === undefined || raw[key] === null || raw[key] === '') continue;
		const url = parsePublicHttpsUrl(raw[key], false);
		if (!url) return undefined;
		out[key] = url;
	}
	for (const key of Object.keys(raw)) {
		if (key !== 'homepage' && key !== 'docs' && key !== 'api_keys') return undefined;
	}
	return Object.keys(out).length > 0 ? out : undefined;
}

/** Validates and normalizes a single remote MCP server preset row. */
export function parseMcpServerCatalogRow(row: Record<string, unknown>): StaticMcpServerPresetRow | undefined {
	const id = trimmedText(row.id, 40);
	const slug = trimmedText(row.slug, 40);
	if (!id || !slug || id === 'builtin' || slug === 'builtin' || !SLUG_PATTERN.test(id) || !SLUG_PATTERN.test(slug)) {
		return undefined;
	}

	if (typeof row.category !== 'string' || !(MCP_CATALOG_CATEGORIES as readonly string[]).includes(row.category)) {
		return undefined;
	}
	const category = row.category as McpCatalogCategory;

	if (row.url_is_template !== undefined && typeof row.url_is_template !== 'boolean') return undefined;
	const urlIsTemplate = row.url_is_template === true;

	let url: string | null;
	if (row.url === null) {
		if (urlIsTemplate) return undefined;
		url = null;
	} else {
		const parsedUrl = parsePublicHttpsUrl(row.url, urlIsTemplate);
		if (!parsedUrl) return undefined;
		url = parsedUrl;
	}

	if (!isRecord(row.auth)) return undefined;
	if (typeof row.auth.type !== 'string' || !(MCP_CATALOG_AUTH_TYPES as readonly string[]).includes(row.auth.type)) {
		return undefined;
	}
	const authType = row.auth.type as McpCatalogAuthType;

	let headers: McpCatalogHeaderPreset[] | undefined;
	if (row.auth.headers !== undefined) {
		headers = parseHeaderPresets(row.auth.headers);
		if (!headers) return undefined;
	}

	let oauth: McpCatalogOAuthPreset | undefined;
	if (row.auth.oauth !== undefined) {
		oauth = parseOAuthPreset(row.auth.oauth);
		if (!oauth) return undefined;
	}

	if (authType === 'oauth') {
		if (!url || urlIsTemplate || /[?#]/.test(url)) return undefined;
		if (headers?.some((header) => header.key.toLowerCase() === 'authorization')) return undefined;
	}
	if (authType === 'query' && (!url || !urlIsTemplate)) return undefined;
	if (authType === 'headers' && (!headers || headers.length === 0)) return undefined;

	let defaults: McpCatalogDefaults | undefined;
	if (row.defaults !== undefined) {
		defaults = parseDefaults(row.defaults);
		if (!defaults) return undefined;
	}

	const i18n = parseI18n(row.i18n);
	if (!i18n) return undefined;

	let links: McpCatalogLinks | undefined;
	if (row.links !== undefined) {
		links = parseLinks(row.links);
		if (!links) return undefined;
	}

	const auth: McpCatalogAuth = {
		type: authType,
		...(headers && headers.length > 0 ? { headers } : {}),
		...(oauth && Object.keys(oauth).length > 0 ? { oauth } : {}),
	};

	return {
		id,
		slug,
		category,
		url,
		...(urlIsTemplate ? { url_is_template: true } : {}),
		auth,
		...(defaults ? { defaults } : {}),
		i18n,
		...(links ? { links } : {}),
	};
}

export function normalizeMcpCatalogLocale(locale: string): McpCatalogLocale {
	const prefix = locale.toLowerCase().split(/[-_]/)[0];
	if (prefix === 'zh' || prefix === 'en' || prefix === 'ja' || prefix === 'ko') return prefix;
	return 'en';
}

export function mcpCatalogCopy(
	preset: Pick<StaticMcpServerPresetRow, 'id' | 'i18n'>,
	locale: string,
): McpCatalogLocalizedCopy {
	const normalized = normalizeMcpCatalogLocale(locale);
	return (
		preset.i18n[normalized] ??
		preset.i18n.en ??
		preset.i18n.zh ?? {
			name: preset.id,
			description: '',
		}
	);
}

export function hasUnreplacedMcpPlaceholder(value: string): boolean {
	return ANY_PLACEHOLDER.test(value);
}

export function isIncompletePrefixedHeaderValue(value: string, prefix: string | undefined): boolean {
	if (!prefix) return false;
	const trimmed = value.trim();
	const prefixTrimmed = prefix.trim();
	if (!trimmed) return true;
	return prefixTrimmed.length > 0 && trimmed.toLowerCase() === prefixTrimmed.toLowerCase();
}

export function mcpEndpointOriginPath(raw: string | null | undefined): string | null {
	if (!raw) return null;
	try {
		const url = new URL(raw);
		const pathname = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, '') : url.pathname;
		return `${url.origin.toLowerCase()}${pathname}`;
	} catch {
		return null;
	}
}

export function isMcpCatalogPresetConfigured(
	preset: Pick<StaticMcpServerPresetRow, 'slug' | 'url'>,
	servers: readonly { slug: string; urlMasked: string }[],
): boolean {
	const presetEndpoint = mcpEndpointOriginPath(preset.url);
	return servers.some((server) => {
		if (server.slug === preset.slug) return true;
		if (!presetEndpoint) return false;
		return mcpEndpointOriginPath(server.urlMasked) === presetEndpoint;
	});
}

export function allocateUniqueMcpSlug(baseSlug: string, existingSlugs: Iterable<string>): string {
	const used = new Set(existingSlugs);
	if (!used.has(baseSlug)) return baseSlug;
	for (let suffix = 2; suffix < 1000; suffix++) {
		const tail = `-${suffix}`;
		const head = baseSlug.slice(0, Math.max(1, 40 - tail.length)).replace(/-+$/, '');
		const candidate = `${head}${tail}`;
		if (!used.has(candidate)) return candidate;
	}
	return baseSlug;
}
