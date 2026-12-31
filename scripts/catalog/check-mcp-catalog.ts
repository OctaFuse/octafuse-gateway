/**
 * Validates `catalog/mcp-servers.json` against Gateway's MCP catalog contract.
 *
 * Run via `npm run check:mcp-catalog`.
 * Pass `--check-website-sync` to also verify `../octafuse-website/catalog/mcp-servers.json` matches.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { assertMcpSlug } from '../../packages/core/src/mcp/namespace';
import { assertMcpUpstreamUrl } from '../../packages/core/src/mcp/url-guard';
import { MCP_CATALOG_LOCALES, parseMcpServerCatalogRow } from '../../packages/admin/lib/mcp-catalog';
import { websiteCatalogRoot } from './website-catalog-root.mjs';

const catalogPath = resolve(process.cwd(), 'catalog/mcp-servers.json');
assert.ok(existsSync(catalogPath), `Missing MCP catalog file: ${catalogPath}`);

const rawText = readFileSync(catalogPath, 'utf8');
const parsed = JSON.parse(rawText) as unknown;
assert.ok(Array.isArray(parsed) && parsed.length > 0, 'catalog/mcp-servers.json must be a non-empty JSON array');

const failures: string[] = [];
const seenIds = new Set<string>();
const seenSlugs = new Set<string>();

for (const [index, entry] of parsed.entries()) {
	if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
		failures.push(`row[${index}]: must be an object`);
		continue;
	}
	const record = entry as Record<string, unknown>;
	const label = typeof record.id === 'string' && record.id.trim() ? record.id.trim() : `row[${index}]`;
	const row = parseMcpServerCatalogRow(record);
	if (!row) {
		failures.push(`${label}: failed parseMcpServerCatalogRow contract validation`);
		continue;
	}
	try {
		assertMcpSlug(row.id);
		assertMcpSlug(row.slug);
		if (row.url) assertMcpUpstreamUrl(row.url);
	} catch (error) {
		failures.push(`${label}: core validation failed: ${error instanceof Error ? error.message : String(error)}`);
		continue;
	}
	if (seenIds.has(row.id)) failures.push(`${label}: duplicate id "${row.id}"`);
	seenIds.add(row.id);
	if (seenSlugs.has(row.slug)) failures.push(`${label}: duplicate slug "${row.slug}"`);
	seenSlugs.add(row.slug);

	for (const locale of MCP_CATALOG_LOCALES) {
		const copy = row.i18n[locale];
		if (!copy?.name || !copy?.description) {
			failures.push(`${label}: missing required i18n.${locale} name/description`);
		}
	}
}

if (process.argv.includes('--check-website-sync')) {
	const websiteCatalogPath = resolve(websiteCatalogRoot(), 'catalog/mcp-servers.json');
	if (!existsSync(websiteCatalogPath)) {
		failures.push(`Missing synced website catalog: ${websiteCatalogPath}`);
	} else {
		const websiteParsed = JSON.parse(readFileSync(websiteCatalogPath, 'utf8')) as unknown;
		try {
			assert.deepStrictEqual(websiteParsed, parsed);
		} catch {
			failures.push(`Website catalog differs from gateway catalog: ${websiteCatalogPath}`);
		}
	}
}

if (failures.length > 0) {
	console.error(`MCP catalog check failed (${failures.length} issues):\n- ${failures.join('\n- ')}`);
	process.exit(1);
}

console.log(`Verified ${parsed.length} MCP server catalog presets in catalog/mcp-servers.json.`);
