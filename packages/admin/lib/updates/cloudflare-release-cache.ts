import { releaseStatus } from './release-source';

export function cloudflareReleaseStatus(check: boolean) {
	return releaseStatus(check, 'cloudflare');
}
