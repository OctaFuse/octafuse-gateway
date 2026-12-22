import { CatalogError, catalogFingerprint, fetchUpdateArtifact, fetchUpdateCatalog, releaseMode, type UpdatePlatform } from '@octafuse/core/lib/update-metadata';
import { adminAppVersion } from '../app-version';
import { UpdateError } from './types';

export async function verifyCatalogTarget(platform: UpdatePlatform, target: string, current = adminAppVersion) {
	try {
		const catalog = await fetchUpdateCatalog(platform, { origin: process.env.OCTAFUSE_UPDATE_CATALOG_ORIGIN, current, fresh: true });
		if (catalog.latest !== target || !catalog.releases.length)
			throw new UpdateError(409, 'UPDATE_TARGET_SUPERSEDED', 'Prepare the latest catalog version again.');
		const artifact = await fetchUpdateArtifact(platform, catalog);
		if (artifact.automaticUpdate !== 'allowed')
			throw new UpdateError(409, 'UPDATE_NOT_AVAILABLE', 'This version requires a manual update.');
		return { commit: artifact.sourceCommit as string, installationMode: releaseMode(catalog.releases), fingerprint: await catalogFingerprint(catalog) };
	} catch (error) {
		if (error instanceof UpdateError) throw error;
		if (error instanceof CatalogError && error.status >= 400 && error.status <= 599)
			throw new UpdateError(error.status, error.code, 'Update catalog could not confirm this version.');
		throw new UpdateError(503, 'UPDATE_SOURCE_UNAVAILABLE', 'Update catalog or artifact could not be verified.');
	}
}
