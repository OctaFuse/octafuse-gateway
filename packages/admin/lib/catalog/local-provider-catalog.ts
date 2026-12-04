import { readFileSync } from 'node:fs';
import type { StaticProviderImportPresetRow } from '../provider-catalog-pure';
import { websiteProviderCatalogFile } from '../../../../scripts/catalog/website-catalog-root.mjs';

function loadProviderRows(): StaticProviderImportPresetRow[] {
	const file = websiteProviderCatalogFile();
	const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown;
	if (!Array.isArray(parsed)) {
		throw new Error('供应商模板 catalog/providers.json 必须是数组');
	}
	return parsed as StaticProviderImportPresetRow[];
}

export const localProviderRows = loadProviderRows();
