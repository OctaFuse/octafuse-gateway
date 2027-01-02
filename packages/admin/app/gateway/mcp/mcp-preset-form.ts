import {
	allocateUniqueMcpSlug,
	hasUnreplacedMcpPlaceholder,
	isIncompletePrefixedHeaderValue,
	mcpCatalogCopy,
	type McpCatalogAuthType,
	type McpCatalogLinks,
	type StaticMcpServerPresetRow,
} from '@/lib/mcp-catalog';
import { DEFAULT_PRICING_DRAFT } from './mcp-pricing-draft';
import { EMPTY_FORM, type HeaderDraft, type ServerForm } from './mcp-types';

export type McpSelectedPreset = {
	id: string;
	name: string;
	authType: McpCatalogAuthType;
	urlIsTemplate: boolean;
	setupHint?: string;
	links?: McpCatalogLinks;
	/** Lowercased header key -> preset prefix (for example `authorization -> "Bearer "`). */
	headerPrefixes: Record<string, string>;
	recommendedScopes?: string[];
};

export type McpPresetValidationError =
	| 'replacePlaceholderUrl'
	| 'replacePlaceholderHeader'
	| 'fillHeaderCredential';

export function buildServerFormFromPreset(
	preset: StaticMcpServerPresetRow,
	locale: string,
	existingSlugs: Iterable<string>,
): { form: ServerForm; meta: McpSelectedPreset } {
	const copy = mcpCatalogCopy(preset, locale);
	const headers: HeaderDraft[] = preset.auth.headers?.length
		? preset.auth.headers.map((header) => ({
				key: header.key,
				value: header.value_prefix ?? '',
		  }))
		: [{ key: '', value: '' }];

	const headerPrefixes: Record<string, string> = {};
	for (const header of preset.auth.headers ?? []) {
		if (header.value_prefix) {
			headerPrefixes[header.key.toLowerCase()] = header.value_prefix;
		}
	}

	const form: ServerForm = {
		slug: allocateUniqueMcpSlug(preset.slug, existingSlugs),
		name: copy.name,
		description: copy.description,
		url: preset.url ?? '',
		headers,
		pricing: { ...DEFAULT_PRICING_DRAFT },
		timeoutMs: String(preset.defaults?.timeout_ms ?? EMPTY_FORM.timeoutMs),
		maxResponseBytes: String(preset.defaults?.max_response_bytes ?? EMPTY_FORM.maxResponseBytes),
	};

	const meta: McpSelectedPreset = {
		id: preset.id,
		name: copy.name,
		authType: preset.auth.type,
		urlIsTemplate: preset.url_is_template === true,
		...(copy.setup_hint ? { setupHint: copy.setup_hint } : {}),
		...(preset.links ? { links: preset.links } : {}),
		headerPrefixes,
		...(preset.auth.oauth?.recommended_scopes?.length
			? { recommendedScopes: [...preset.auth.oauth.recommended_scopes] }
			: {}),
	};

	return { form, meta };
}

export function findPresetFormValidationError(
	form: Pick<ServerForm, 'url' | 'headers'>,
	preset: McpSelectedPreset | null,
): McpPresetValidationError | null {
	if (hasUnreplacedMcpPlaceholder(form.url)) {
		return 'replacePlaceholderUrl';
	}
	for (const row of form.headers) {
		const key = row.key.trim();
		if (!key) continue;
		if (hasUnreplacedMcpPlaceholder(row.value)) {
			return 'replacePlaceholderHeader';
		}
		const prefix = preset?.headerPrefixes[key.toLowerCase()];
		if (isIncompletePrefixedHeaderValue(row.value, prefix)) {
			return 'fillHeaderCredential';
		}
	}
	return null;
}
