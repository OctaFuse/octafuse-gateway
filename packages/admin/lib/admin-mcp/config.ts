import { getCloudflareEnv } from '@/lib/cloudflare';

export const LIMITS = Object.freeze({ requestBytes: 256 * 1024, responseBytes: 512 * 1024, depth: 32, durationMs: 30_000, requests: 4, writes: 1 });

export function readMcpConfig(request?: Request) {
	// Read new bindings locally; do not extend the old runtime's shared types.
	const env = (getCloudflareEnv(request) ?? (typeof process === 'undefined' ? {} : process.env)) as Record<string, unknown>;
	return {
		origins: String(env.MCP_ADMIN_ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
	};
}
