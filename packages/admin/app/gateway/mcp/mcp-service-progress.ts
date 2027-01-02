import type { ServerSummary } from './mcp-types';
import { needsUpstreamAuthorization } from './mcp-upstream-oauth';

type ServiceState = Pick<
	ServerSummary,
	'status' | 'upstreamOAuth' | 'lastSyncError' | 'lastSyncedAt' | 'enabledCount' | 'pendingCount'
>;

// An active service can still have an empty catalog. Changed definitions keep the previous version published.
export function mcpServiceStep(server: ServiceState) {
	if (needsUpstreamAuthorization(server.upstreamOAuth)) return 'authorize';
	if (server.lastSyncError) return 'repair';
	if (server.pendingCount) return 'review';
	if (server.enabledCount) return server.status === 'active' ? 'connect' : 'resume';
	return server.lastSyncedAt ? 'enable' : 'sync';
}
