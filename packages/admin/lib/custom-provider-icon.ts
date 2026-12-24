/**
 * Deterministic geometric SVG icon generator for custom (unlisted) Providers.
 *
 * Derives a symmetric 4x4 grid badge and high-contrast accent color from a
 * stable seed (typically `provider.id`) so custom Providers remain visually
 * distinct across reloads without any database schema changes.
 */

export const CUSTOM_PROVIDER_ACCENTS = [
	'#2563eb',
	'#4f46e5',
	'#7c3aed',
	'#9333ea',
	'#c026d3',
	'#db2777',
	'#e11d48',
	'#dc2626',
	'#ea580c',
	'#d97706',
	'#059669',
	'#16a34a',
	'#0d9488',
	'#0891b2',
	'#0284c7',
	'#65a30d',
] as const;

export type CustomProviderIconStyle = 'rounded' | 'dots' | 'mixed';

export type CustomProviderIconCell = {
	x: number;
	y: number;
	size: number;
	rx: number;
	opacity: number;
};

export type CustomProviderIconSpec = {
	accent: string;
	mask: number;
	style: CustomProviderIconStyle;
	cells: CustomProviderIconCell[];
};

const CELL_COORDS = [2, 7.25, 12.5, 17.75] as const;
const CELL_SIZE = 4.25;
const ICON_STYLES: readonly CustomProviderIconStyle[] = ['rounded', 'dots', 'mixed'];

function popcount(n: number): number {
	let count = 0;
	let v = n;
	while (v > 0) {
		count += v & 1;
		v >>>= 1;
	}
	return count;
}

const VALID_MASKS: number[] = (() => {
	const masks: number[] = [];
	for (let mask = 0; mask <= 0xff; mask += 1) {
		const outerCol = mask & 0x0f;
		const innerCol = (mask >> 4) & 0x0f;
		const bits = popcount(mask);
		if (bits < 3 || bits > 6) continue;
		if (outerCol === 0 || innerCol === 0) continue;
		if (popcount(outerCol | innerCol) < 3) continue;
		masks.push(mask);
	}
	return masks;
})();

/** FNV-1a 32-bit string hash with optional domain-separation salt. */
export function fnv1a32(input: string, salt = ''): number {
	const text = salt ? `${salt}:${input}` : input;
	let hash = 0x811c9dc5;
	for (let i = 0; i < text.length; i += 1) {
		hash ^= text.charCodeAt(i);
		hash = Math.imul(hash, 0x01000193);
	}
	return hash >>> 0;
}

function cellRadius(style: CustomProviderIconStyle, col: number): number {
	if (style === 'dots') return 2.125;
	if (style === 'mixed') return col === 1 || col === 2 ? 1.1 : 2.125;
	return 1.2;
}

/**
 * Builds a deterministic, horizontally symmetric 4x4 geometric icon spec
 * inside a `24x24` SVG `viewBox`.
 */
export function buildCustomProviderIcon(seed: string): CustomProviderIconSpec {
	const normalized = seed.trim() || 'custom-provider';
	const accentHash = fnv1a32(normalized, 'accent');
	const maskHash = fnv1a32(normalized, 'mask');
	const styleHash = fnv1a32(normalized, 'style');

	const accent = CUSTOM_PROVIDER_ACCENTS[accentHash % CUSTOM_PROVIDER_ACCENTS.length];
	const mask = VALID_MASKS[maskHash % VALID_MASKS.length];
	const style = ICON_STYLES[styleHash % ICON_STYLES.length];

	const cells: CustomProviderIconCell[] = [];
	for (let row = 0; row < 4; row += 1) {
		const outerFilled = Boolean((mask >> row) & 1);
		const innerFilled = Boolean((mask >> (4 + row)) & 1);
		const colFilled = [outerFilled, innerFilled, innerFilled, outerFilled];
		for (let col = 0; col < 4; col += 1) {
			if (!colFilled[col]) continue;
			const isInner = col === 1 || col === 2;
			cells.push({
				x: CELL_COORDS[col],
				y: CELL_COORDS[row],
				size: CELL_SIZE,
				rx: cellRadius(style, col),
				opacity: isInner ? 1 : 0.72,
			});
		}
	}

	return { accent, mask, style, cells };
}

function formatUuidFromBytes(bytes: Uint8Array): string {
	bytes[6] = (bytes[6] & 0x0f) | 0x40;
	bytes[8] = (bytes[8] & 0x3f) | 0x80;
	const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0'));
	return `${hex.slice(0, 4).join('')}-${hex.slice(4, 6).join('')}-${hex.slice(6, 8).join('')}-${hex.slice(8, 10).join('')}-${hex.slice(10, 16).join('')}`;
}

/**
 * Generates an RFC 4122 v4 UUID for a new custom Provider, including a
 * `getRandomValues` fallback for non-HTTPS LAN origins where `randomUUID` may
 * be absent.
 */
export function generateCustomProviderId(): string {
	const webCrypto = globalThis.crypto;
	if (typeof webCrypto?.randomUUID === 'function') {
		return webCrypto.randomUUID();
	}
	const bytes = new Uint8Array(16);
	if (typeof webCrypto?.getRandomValues === 'function') {
		webCrypto.getRandomValues(bytes);
		return formatUuidFromBytes(bytes);
	}
	for (let i = 0; i < bytes.length; i += 1) {
		bytes[i] = Math.floor(Math.random() * 256);
	}
	return formatUuidFromBytes(bytes);
}

/**
 * Generates a fresh UUID guaranteed (up to 6 retries) to differ visually in
 * accent or mask from `currentSeed`.
 */
export function rerollCustomProviderId(currentSeed: string): string {
	const trimmed = currentSeed.trim();
	if (!trimmed) {
		return generateCustomProviderId();
	}
	const current = buildCustomProviderIcon(trimmed);
	let candidate = generateCustomProviderId();
	for (let attempt = 0; attempt < 6; attempt += 1) {
		const next = buildCustomProviderIcon(candidate);
		if (next.accent !== current.accent || next.mask !== current.mask) {
			return candidate;
		}
		candidate = generateCustomProviderId();
	}
	return candidate;
}
