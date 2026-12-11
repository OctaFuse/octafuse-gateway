import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const gatewayRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/** 官网仓库根目录。模板只在 octafuse-website 的 catalog/ 维护。 */
export function websiteCatalogRoot() {
	const configured = process.env.OCTAFUSE_WEBSITE_ROOT?.trim();
	const root = configured ? resolve(configured) : resolve(gatewayRoot, '../octafuse-website');
	const modelsDir = join(root, 'catalog', 'models');
	const providersFile = join(root, 'catalog', 'providers.json');
	if (!existsSync(modelsDir) || !existsSync(providersFile)) {
		throw new Error(
			`找不到官网目录模板（${root}）。将 octafuse-website 克隆到 Gateway 仓库上一级，或设置 OCTAFUSE_WEBSITE_ROOT 指向官网仓库根目录。`,
		);
	}
	return root;
}

export function websiteModelCatalogDir() {
	return join(websiteCatalogRoot(), 'catalog', 'models');
}

export function websiteProviderCatalogFile() {
	return join(websiteCatalogRoot(), 'catalog', 'providers.json');
}

export function websiteProviderModelsCatalogDir() {
	return join(websiteCatalogRoot(), 'catalog', 'provider-models');
}
