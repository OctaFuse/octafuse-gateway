import { Hono, type Context } from 'hono';
import { RBAC_WRITE_CONFLICT, type AdminApiKeyRow, type AdminRbacRepository, type AdminIntegrationKeyPatch } from '@octafuse/core';
import type { AdminEnv } from '@/lib/admin-env';
import { CONSOLE_ONLY_PERMISSIONS, hasFullConsoleAccess, hasAdminPermission, isAdminPermission, normalizeAdminPermissions, parseAdminPermissions, type AdminPermission } from '@/lib/admin-principal';
import { adminPermissionDenied } from '@/lib/admin-authorize';
import { authorizationUnavailable, employeePrincipal } from '@/lib/admin-rbac';
import { generateAdminApiKey } from '@/lib/auth';

export const adminAccessKeysRoutes = new Hono<AdminEnv>();

type Ctx = Context<AdminEnv>;
type KeyMutation = Parameters<Parameters<AdminRbacRepository['mutate']>[0]>[0];

async function withKeyScope(
	c: Ctx, required: AdminPermission[], id: string | null, grants: AdminPermission[],
	apply: (tx: KeyMutation, target: Awaited<ReturnType<KeyMutation['apiKeyScope']>>) => Response,
): Promise<Response> {
	const { adminRbac } = c.get('repositories');
	const actor = c.get('principal');
	if (actor.type === 'api_key') return adminPermissionDenied();
	try {
		return await adminRbac.mutate(async (tx) => {
			const target = id ? await tx.apiKeyScope(id) : null;
			if (id && !target) return c.json({ success: false, message: 'Admin API key not found' }, 404);
			if (actor.type === 'employee') {
				const snapshot = await tx.employeeById(actor.userId);
				if (!snapshot || snapshot.employee.status !== 'active') return adminPermissionDenied();
				const current = employeePrincipal(snapshot, c.env.ADMIN_RBAC_PRESETS_JSON);
				const targetGrants = target ? parseAdminPermissions(target.permissions_json) : [];
				if (![...required, ...grants, ...targetGrants].every((permission) =>
					permission === '*' ? hasFullConsoleAccess(current) : hasAdminPermission(current, permission))) return adminPermissionDenied();
			}
			return apply(tx, target);
		});
	} catch (error) {
		if (isUniqueConflict(error) || String(error).includes(RBAC_WRITE_CONFLICT)) {
			return c.json({ success: false, message: 'The admin API key has changed or already exists' }, 409);
		}
		console.error('Admin API key operation unavailable', { error: error instanceof Error ? error.name : typeof error });
		return authorizationUnavailable();
	}
}

const SECRET_KEY_RE = /^sk-admin-[0-9a-f]{64}$/i;

function publicKey(row: AdminApiKeyRow) {
	const safePrefix = row.keyPrefix.slice(0, Math.max(0, row.secretKey.length - 4));
	return {
		id: row.id,
		name: row.name,
		description: row.description,
		key: `${safePrefix}••••••••`,
		key_prefix: safePrefix,
		permissions: parseAdminPermissions(row.permissionsJson),
		status: row.status,
		last_used_at: row.lastUsedAt,
		created_at: row.createdAt,
		updated_at: row.updatedAt,
		revoked_at: row.revokedAt,
	};
}

function parsePermissions(value: unknown): AdminPermission[] | null {
	if (!Array.isArray(value) || !value.every((item: unknown) => isAdminPermission(item) && !CONSOLE_ONLY_PERMISSIONS.has(item))) {
		return null;
	}
	const normalized = normalizeAdminPermissions(value);
	return normalized.length > 0 ? normalized : null;
}

function isUniqueConflict(error: unknown): boolean {
	const message = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
	return message.includes('unique') || message.includes('duplicate');
}

function parseOptionalSecret(value: unknown): string | null | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== 'string' || !SECRET_KEY_RE.test(value.trim())) return null;
	return value.trim();
}

adminAccessKeysRoutes.get('/', async (c) => {
	const rows = await c.get('repositories').adminAccess.listApiKeys();
	return c.json({ success: true, data: rows.map(publicKey) });
});

adminAccessKeysRoutes.post('/', async (c) => {
	let body: { name?: unknown; description?: unknown; permissions?: unknown; secret_key?: unknown };
	try {
		body = await c.req.json();
	} catch {
		return c.json({ success: false, message: 'Invalid JSON body' }, 400);
	}
	if (!body || typeof body !== 'object' || Array.isArray(body)) return c.json({ success: false, message: 'Invalid JSON body' }, 400);
	const name = typeof body.name === 'string' ? body.name.trim() : '';
	const permissions = parsePermissions(body.permissions);
	const providedSecret = parseOptionalSecret(body.secret_key);
	if (body.secret_key !== undefined && providedSecret === null) {
		return c.json({ success: false, message: 'Invalid secret_key' }, 400);
	}
	if (!name || name.length > 255 || !permissions) {
		return c.json({ success: false, message: 'Invalid name or permissions' }, 400);
	}
	const secretKey = providedSecret ?? generateAdminApiKey();
	const id = crypto.randomUUID();
	const result = await withKeyScope(c, ['admin_keys.write', 'admin_keys.secrets.read'], null, permissions, (tx) => {
		const description = typeof body.description === 'string' ? body.description.trim() || null : null;
		tx.createKey(id, name, description, secretKey, JSON.stringify(permissions));
		return c.json({ success: true }, 201);
	});
	if (!result.ok) return result;
	const row = await c.get('repositories').adminAccess.getApiKeyById(id);
	return c.json({ success: true, data: { ...(row ? publicKey(row) : { id, name, permissions }), key: secretKey } }, 201, { 'Cache-Control': 'no-store' });
});

adminAccessKeysRoutes.get('/:id/secret', async (c) => {
	const id = c.req.param('id');
	return withKeyScope(c, ['admin_keys.secrets.read'], id, [], (_tx, target) =>
		c.json({ success: true, data: { id, key: target?.secret_key } }, 200, { 'Cache-Control': 'no-store' }));
});

adminAccessKeysRoutes.post('/:id/rotate', async (c) => {
	const secretKey = generateAdminApiKey();
	const id = c.req.param('id');
	return withKeyScope(c, ['admin_keys.write', 'admin_keys.secrets.read'], id, [], (tx, target) => {
		if (target?.status !== 'active') return c.json({ success: false, message: 'Active Admin API key not found' }, 404);
		tx.updateKey(id, { secret_key: secretKey, key_prefix: secretKey.slice(0, 12) });
		return c.json({ success: true, data: { id, key: secretKey } }, 200, { 'Cache-Control': 'no-store' });
	});
});

adminAccessKeysRoutes.post('/:id/revoke', async (c) => {
	const id = c.req.param('id');
	return withKeyScope(c, ['admin_keys.write'], id, [], (tx, target) => {
		if (target?.status !== 'active') return c.json({ success: false, message: 'Active Admin API key not found' }, 404);
		tx.updateKey(id, { status: 'revoked' });
		return c.json({ success: true });
	});
});

adminAccessKeysRoutes.get('/:id', async (c) => {
	const row = await c.get('repositories').adminAccess.getApiKeyById(c.req.param('id'));
	if (!row) return c.json({ success: false, message: 'Admin API key not found' }, 404);
	return c.json({ success: true, data: publicKey(row) });
});

adminAccessKeysRoutes.patch('/:id', async (c) => {
	let body: {
		name?: unknown;
		description?: unknown;
		permissions?: unknown;
		status?: unknown;
		secret_key?: unknown;
	};
	try {
		body = await c.req.json();
	} catch {
		return c.json({ success: false, message: 'Invalid JSON body' }, 400);
	}
	if (!body || typeof body !== 'object' || Array.isArray(body)) return c.json({ success: false, message: 'Invalid JSON body' }, 400);
	const patch: AdminIntegrationKeyPatch = {};
	if (body.name !== undefined) {
		if (typeof body.name !== 'string' || !body.name.trim() || body.name.trim().length > 255) {
			return c.json({ success: false, message: 'Invalid name' }, 400);
		}
		patch.name = body.name.trim();
	}
	if (body.description !== undefined) {
		if (body.description !== null && typeof body.description !== 'string') {
			return c.json({ success: false, message: 'Invalid description' }, 400);
		}
		patch.description = typeof body.description === 'string' ? body.description.trim() || null : null;
	}
	if (body.permissions !== undefined) {
		const permissions = parsePermissions(body.permissions);
		if (!permissions) return c.json({ success: false, message: 'Invalid permissions' }, 400);
		patch.permissions_json = JSON.stringify(permissions);
	}
	if (body.status !== undefined) {
		if (body.status !== 'active' && body.status !== 'revoked') {
			return c.json({ success: false, message: 'Invalid status' }, 400);
		}
		patch.status = body.status;
	}
	if (body.secret_key !== undefined) {
		const secretKey = parseOptionalSecret(body.secret_key);
		if (secretKey === null || secretKey === undefined) {
			return c.json({ success: false, message: 'Invalid secret_key' }, 400);
		}
		patch.secret_key = secretKey;
		patch.key_prefix = secretKey.slice(0, 12);
	}
	if (Object.keys(patch).length === 0) {
		return c.json({ success: false, message: 'No changes supplied' }, 400);
	}
	const id = c.req.param('id');
	const required: AdminPermission[] = ['admin_keys.write'];
	if (patch.secret_key !== undefined) required.push('admin_keys.secrets.read');
	const result = await withKeyScope(c, required, id, parseAdminPermissions(patch.permissions_json ?? '[]'), (tx) => {
		tx.updateKey(id, patch);
		return c.json({ success: true });
	});
	if (!result.ok) return result;
	const row = await c.get('repositories').adminAccess.getApiKeyById(id);
	if (!row) return c.json({ success: false, message: 'Admin API key not found' }, 404);
	const data = { ...publicKey(row), ...(patch.secret_key !== undefined ? { key: patch.secret_key } : {}) };
	return c.json({ success: true, data }, 200, { 'Cache-Control': 'no-store' });
});
