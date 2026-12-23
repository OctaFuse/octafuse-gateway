import { Hono, type Context } from 'hono';
import {
	RBAC_WRITE_CONFLICT,
	type AdminApiKeyRow,
	type AdminEmployee,
	type AdminRbacRepository,
	type AdminIntegrationKeyPatch,
} from '@octafuse/core';
import type { AdminEnv } from '@/lib/admin-env';
import {
	CONSOLE_ONLY_PERMISSIONS,
	hasFullConsoleAccess,
	hasAdminPermission,
	isAdminPermission,
	normalizeAdminPermissions,
	parseAdminPermissions,
	type AdminPermission,
} from '@/lib/admin-principal';
import { adminPermissionDenied } from '@/lib/admin-authorize';
import { authorizationUnavailable, employeePrincipal } from '@/lib/admin-rbac';
import { generateAdminApiKey } from '@/lib/auth';

export const adminAccessKeysRoutes = new Hono<AdminEnv>();

type Ctx = Context<AdminEnv>;
type KeyMutation = Parameters<Parameters<AdminRbacRepository['mutate']>[0]>[0];
type KeyAccessMode = 'create' | 'reveal' | 'status' | 'edit';
type OwnerEmployee = Pick<AdminEmployee, 'username' | 'display_name' | 'status'>;

type KeyOwnerInfo = {
	owner_type: 'console' | 'employee';
	owner_admin_user_id: string | null;
	owner_username: string | null;
	owner_display_name: string | null;
	owner_status: 'active' | 'disabled' | null;
};

async function withKeyScope(
	c: Ctx,
	mode: KeyAccessMode,
	required: AdminPermission[],
	id: string | null,
	grants: AdminPermission[],
	apply: (tx: KeyMutation, target: Awaited<ReturnType<KeyMutation['apiKeyScope']>>) => Response,
): Promise<Response> {
	const { adminRbac } = c.get('repositories');
	const actor = c.get('principal');
	if (actor.type === 'api_key') return adminPermissionDenied();
	try {
		return await adminRbac.mutate(async (tx) => {
			const target = id ? await tx.apiKeyScope(id) : null;
			if (id && !target) return c.json({ success: false, message: 'Admin API key not found' }, 404);
			if (actor.type === 'console') {
				// 环境变量超管对他人创建的密钥仅允许查看（含明文）与状态切换，禁止修改元数据、权限或轮换密钥。
				if (target && target.owner_admin_user_id !== null && mode === 'edit') {
					return adminPermissionDenied();
				}
			} else {
				if (target && target.owner_admin_user_id !== actor.userId) {
					return c.json({ success: false, message: 'Admin API key not found' }, 404);
				}
				const snapshot = await tx.employeeById(actor.userId);
				if (!snapshot || snapshot.employee.status !== 'active') return adminPermissionDenied();
				const current = employeePrincipal(snapshot);
				if (![...required, ...grants].every((permission) =>
					permission === '*' ? hasFullConsoleAccess(current) : hasAdminPermission(current, permission))) {
					return adminPermissionDenied();
				}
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

function buildOwnerInfo(row: AdminApiKeyRow, consoleUsername: string | undefined, employee: OwnerEmployee | null): KeyOwnerInfo {
	if (row.ownerAdminUserId === null) {
		return {
			owner_type: 'console',
			owner_admin_user_id: null,
			owner_username: consoleUsername ?? null,
			owner_display_name: null,
			owner_status: 'active',
		};
	}
	return {
		owner_type: 'employee',
		owner_admin_user_id: row.ownerAdminUserId,
		owner_username: employee?.username ?? null,
		owner_display_name: employee?.display_name ?? null,
		owner_status: employee?.status ?? null,
	};
}

async function resolveOwnerInfo(c: Ctx, row: AdminApiKeyRow): Promise<KeyOwnerInfo> {
	if (row.ownerAdminUserId === null) return buildOwnerInfo(row, c.env.ADMIN_USERNAME, null);
	const snapshot = await c.get('repositories').adminRbac.employeeById(row.ownerAdminUserId);
	return buildOwnerInfo(row, c.env.ADMIN_USERNAME, snapshot?.employee ?? null);
}

function publicKey(row: AdminApiKeyRow, owner: KeyOwnerInfo) {
	const safePrefix = row.keyPrefix.slice(0, Math.max(0, row.secretKey.length - 4));
	return {
		id: row.id,
		name: row.name,
		description: row.description,
		key: `${safePrefix}••••••••`,
		key_prefix: safePrefix,
		permissions: parseAdminPermissions(row.permissionsJson),
		status: row.status,
		...owner,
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
	const actor = c.get('principal');
	if (actor.type === 'api_key') return adminPermissionDenied();
	const { adminAccess, adminRbac } = c.get('repositories');
	if (actor.type === 'console') {
		const rows = await adminAccess.listApiKeys();
		const employees = rows.some((row) => row.ownerAdminUserId !== null)
			? await adminRbac.employees()
			: [];
		const employeeMap = new Map(employees.map((employee) => [employee.id, employee]));
		return c.json({
			success: true,
			data: rows.map((row) => publicKey(
				row,
				buildOwnerInfo(row, c.env.ADMIN_USERNAME, row.ownerAdminUserId ? employeeMap.get(row.ownerAdminUserId) ?? null : null),
			)),
		});
	}
	const rows = await adminAccess.listApiKeys(actor.userId);
	const snapshot = rows.length > 0 ? await adminRbac.employeeById(actor.userId) : null;
	const selfOwner: OwnerEmployee = snapshot?.employee ?? { username: actor.username, display_name: null, status: 'active' };
	return c.json({
		success: true,
		data: rows.map((row) => publicKey(row, buildOwnerInfo(row, c.env.ADMIN_USERNAME, selfOwner))),
	});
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
	const actor = c.get('principal');
	const ownerAdminUserId = actor.type === 'employee' ? actor.userId : null;
	const secretKey = providedSecret ?? generateAdminApiKey();
	const id = crypto.randomUUID();
	const result = await withKeyScope(c, 'create', ['admin_keys.write'], null, permissions, (tx) => {
		const description = typeof body.description === 'string' ? body.description.trim() || null : null;
		tx.createKey(id, name, description, secretKey, JSON.stringify(permissions), ownerAdminUserId);
		return c.json({ success: true }, 201);
	});
	if (!result.ok) return result;
	const row = await c.get('repositories').adminAccess.getApiKeyById(id);
	const owner = row ? await resolveOwnerInfo(c, row) : undefined;
	return c.json(
		{ success: true, data: { ...(row && owner ? publicKey(row, owner) : { id, name, permissions }), key: secretKey } },
		201,
		{ 'Cache-Control': 'no-store' },
	);
});

adminAccessKeysRoutes.get('/:id/secret', async (c) => {
	const id = c.req.param('id');
	return withKeyScope(c, 'reveal', ['admin_keys.read'], id, [], (_tx, target) =>
		c.json({ success: true, data: { id, key: target?.secret_key } }, 200, { 'Cache-Control': 'no-store' }));
});

adminAccessKeysRoutes.post('/:id/rotate', async (c) => {
	const secretKey = generateAdminApiKey();
	const id = c.req.param('id');
	return withKeyScope(c, 'edit', ['admin_keys.write'], id, [], (tx, target) => {
		if (target?.status !== 'active') return c.json({ success: false, message: 'Active Admin API key not found' }, 404);
		tx.updateKey(id, { secret_key: secretKey, key_prefix: secretKey.slice(0, 12) });
		return c.json({ success: true, data: { id, key: secretKey } }, 200, { 'Cache-Control': 'no-store' });
	});
});

adminAccessKeysRoutes.post('/:id/revoke', async (c) => {
	const id = c.req.param('id');
	return withKeyScope(c, 'status', ['admin_keys.write'], id, [], (tx, target) => {
		if (target?.status !== 'active') return c.json({ success: false, message: 'Active Admin API key not found' }, 404);
		tx.updateKey(id, { status: 'revoked' });
		return c.json({ success: true });
	});
});

adminAccessKeysRoutes.get('/:id', async (c) => {
	const actor = c.get('principal');
	if (actor.type === 'api_key') return adminPermissionDenied();
	const row = await c.get('repositories').adminAccess.getApiKeyById(c.req.param('id'));
	if (!row) return c.json({ success: false, message: 'Admin API key not found' }, 404);
	if (actor.type === 'employee' && row.ownerAdminUserId !== actor.userId) {
		return c.json({ success: false, message: 'Admin API key not found' }, 404);
	}
	const owner = await resolveOwnerInfo(c, row);
	return c.json({ success: true, data: publicKey(row, owner) });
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
	const patchKeys = Object.keys(patch);
	if (patchKeys.length === 0) {
		return c.json({ success: false, message: 'No changes supplied' }, 400);
	}
	const id = c.req.param('id');
	const isStatusOnly = patchKeys.length === 1 && patch.status !== undefined;
	const grants = patch.permissions_json !== undefined ? parseAdminPermissions(patch.permissions_json) : [];
	const result = await withKeyScope(c, isStatusOnly ? 'status' : 'edit', ['admin_keys.write'], id, grants, (tx) => {
		tx.updateKey(id, patch);
		return c.json({ success: true });
	});
	if (!result.ok) return result;
	const row = await c.get('repositories').adminAccess.getApiKeyById(id);
	if (!row) return c.json({ success: false, message: 'Admin API key not found' }, 404);
	const owner = await resolveOwnerInfo(c, row);
	const data = { ...publicKey(row, owner), ...(patch.secret_key !== undefined ? { key: patch.secret_key } : {}) };
	return c.json({ success: true, data }, 200, { 'Cache-Control': 'no-store' });
});
