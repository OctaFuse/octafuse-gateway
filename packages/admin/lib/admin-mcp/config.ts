import { getCloudflareEnv } from '@/lib/cloudflare';

export const LIMITS = Object.freeze({ requestBytes: 256 * 1024, responseBytes: 512 * 1024, depth: 32, durationMs: 30_000, requests: 4, writes: 1, logBytes: 32 * 1024 });

export function readMcpConfig(request?: Request) {
	// Read new bindings locally; do not extend the old runtime's shared types.
	const env = (getCloudflareEnv(request) ?? (typeof process === 'undefined' ? {} : process.env)) as Record<string, unknown>;
	return {
		enabled: ['1', 'true', 'yes', 'on'].includes(String(env.MCP_ADMIN_ENABLED ?? '').toLowerCase()),
		modules: [...new Set(String(env.MCP_ADMIN_ENABLED_MODULES ?? 'models').split(',').map((s) => s.trim()).filter((s) => s === 'models' || s === 'providers'))],
		origins: String(env.MCP_ADMIN_ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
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
