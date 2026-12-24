import { getCloudflareEnv } from '@/lib/cloudflare';

export const LIMITS = Object.freeze({ requestBytes: 256 * 1024, responseBytes: 512 * 1024, depth: 32, durationMs: 30_000, requests: 4, writes: 1, logBytes: 32 * 1024 });
export const MCP_MODULES = ['models', 'providers', 'routes', 'mcp_servers'] as const;

export function readMcpConfig(request?: Request) {
	// Read new bindings locally; do not extend the old runtime's shared types.
	const env = (getCloudflareEnv(request) ?? (typeof process === 'undefined' ? {} : process.env)) as Record<string, unknown>;
	return {
		// Available after deployment without an opt-in; retain an explicit emergency off switch.
		enabled: !['0', 'false', 'no', 'off'].includes(String(env.MCP_ADMIN_ENABLED ?? '').trim().toLowerCase()),
		modules: [...new Set(String(env.MCP_ADMIN_ENABLED_MODULES ?? MCP_MODULES.join(',')).split(',').map((s) => s.trim()).filter((s) => MCP_MODULES.some((module) => module === s)))],
		origins: String(env.MCP_ADMIN_ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
		resolveServerConnection: (reference: string): { url: string; authHeaders: Record<string, string> } | undefined => {
			// Resolve only explicit connection writes; no reveal, old-secret merge or arbitrary env lookup.
			try {
				const refs: unknown = JSON.parse(String(env.MCP_ADMIN_SERVER_CONNECTION_REFS ?? '{}'));
				if (!refs || typeof refs !== 'object' || Array.isArray(refs) || !Object.hasOwn(refs, reference)) return undefined;
				const binding = (refs as Record<string, unknown>)[reference];
				if (typeof binding !== 'string' || !/^[A-Z][A-Z0-9_]{0,127}$/.test(binding) || !Object.hasOwn(env, binding)) return undefined;
				const connection: unknown = JSON.parse(String(env[binding]));
				if (!connection || typeof connection !== 'object' || Array.isArray(connection)) return undefined;
				const value = connection as Record<string, unknown>;
				if (Object.keys(value).some((key) => key !== 'url' && key !== 'authHeaders') || typeof value.url !== 'string' || !value.url.trim()) return undefined;
				if (!value.authHeaders || typeof value.authHeaders !== 'object' || Array.isArray(value.authHeaders) || Object.values(value.authHeaders).some((header) => typeof header !== 'string')) return undefined;
				return { url: value.url, authHeaders: value.authHeaders as Record<string, string> };
			} catch { return undefined; }
		},
		resolveProviderCredential: (reference: string): string | undefined => {
			// Parse only on an explicit write. Disabled modules and reads do not depend on credential setup.
			try {
				const refs: unknown = JSON.parse(String(env.MCP_ADMIN_CREDENTIAL_REFS ?? '{}'));
				if (!refs || typeof refs !== 'object' || Array.isArray(refs) || !Object.hasOwn(refs, reference)) return undefined;
				const binding = (refs as Record<string, unknown>)[reference];
				if (typeof binding !== 'string' || !/^[A-Z][A-Z0-9_]{0,127}$/.test(binding) || !Object.hasOwn(env, binding)) return undefined;
				const value = env[binding];
				return typeof value === 'string' && value.trim() ? value.trim() : undefined;
			} catch { return undefined; }
		},
	};
}
