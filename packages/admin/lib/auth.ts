/**
 * Gateway Admin 后台会话与外部 Admin API Key 的安全工具。
 */
import type { GatewayRepositories } from '@octafuse/core';
import type { AdminPrincipal } from '@/lib/admin-principal';
import { AdminAuthorizationUnavailable } from './admin-rbac';
import { CONSOLE_ONLY_PERMISSIONS, parseAdminPermissions } from '@/lib/admin-principal';

type AdminAuthenticationRepositories = {
	adminAccess: Pick<
		GatewayRepositories['adminAccess'],
		'getActiveApiKeyBySecret' | 'touchApiKey' | 'getValidSession'
	>;
	adminRbac: Pick<GatewayRepositories['adminRbac'], 'employeeIdentity'>;
};

/** Throttle `last_used_at` writes per integration key to avoid turning concurrent GETs into row-locked UPDATEs. */
export const ADMIN_API_KEY_TOUCH_INTERVAL_MS = 60_000;
const inFlightApiKeyTouches = new Set<string>();

function parseAdminApiKeyLastUsedMs(lastUsedAt: string | Date | null | undefined): number {
	if (!lastUsedAt) return Number.NaN;
	if (lastUsedAt instanceof Date) return lastUsedAt.getTime();
	const trimmed = lastUsedAt.trim();
	if (!trimmed) return Number.NaN;
	// SQLite `datetime('now')` and MySQL dateStrings omit timezone info but store UTC.
	const hasTimezone = /(?:Z|[+-]\d{2}(?::?\d{2})?)$/i.test(trimmed);
	return Date.parse(hasTimezone ? trimmed : `${trimmed.replace(' ', 'T')}Z`);
}

function shouldTouchAdminApiKey(lastUsedAt: string | Date | null | undefined, nowMs: number = Date.now()): boolean {
	const parsed = parseAdminApiKeyLastUsedMs(lastUsedAt);
	if (!Number.isFinite(parsed)) return true;
	return nowMs - parsed >= ADMIN_API_KEY_TOUCH_INTERVAL_MS;
}

export type AdminIdentity = Exclude<AdminPrincipal, { type: 'employee' }> |
	{ type: 'employee'; id: `employee:${string}`; userId: string; username: string; sessionHash: string };

/** 生成 32 字节十六进制会话标识。 */
export function generateSessionToken(): string {
  const array = new Uint8Array(32);
  crypto.getRandomValues(array);
  return Array.from(array, byte => byte.toString(16).padStart(2, '0')).join('');
}

function bytesToHex(bytes: Uint8Array): string {
	return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function generateAdminApiKey(): string {
	const bytes = new Uint8Array(32);
	crypto.getRandomValues(bytes);
	return `sk-admin-${bytesToHex(bytes)}`;
}

export async function hashSessionToken(token: string): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
	return bytesToHex(new Uint8Array(digest));
}

/** Hash both values to a fixed length, then compare every byte without early exit. */
export async function timingSafeEqualSecret(left: string, right: string): Promise<boolean> {
	const encoder = new TextEncoder();
	const [leftHash, rightHash] = await Promise.all([
		crypto.subtle.digest('SHA-256', encoder.encode(left)),
		crypto.subtle.digest('SHA-256', encoder.encode(right)),
	]);
	const leftBytes = new Uint8Array(leftHash);
	const rightBytes = new Uint8Array(rightHash);
	let difference = 0;
	for (let index = 0; index < leftBytes.length; index += 1) {
		difference |= leftBytes[index] ^ rightBytes[index];
	}
	return difference === 0;
}

export function getSessionToken(request: Request): string | null {
	const cookieHeader = request.headers.get('cookie');
	if (!cookieHeader) return null;
	for (const part of cookieHeader.split(';')) {
		const [name, ...rest] = part.trim().split('=');
		if (name === 'admin_session') {
			try { return decodeURIComponent(rest.join('=')); }
			catch { return null; }
		}
	}
	return null;
}

export async function authenticateAdminRequest(
	request: Request,
	repositories: AdminAuthenticationRepositories,
	consoleUsername: string | undefined,
): Promise<AdminIdentity | null> {
	const authorization = request.headers.get('authorization');
	if (authorization) {
		if (!authorization.startsWith('Bearer ')) return null;
		const secret = authorization.slice(7).trim();
		if (!secret) return null;
		try {
			const row = await repositories.adminAccess.getActiveApiKeyBySecret(secret);
			if (!row) return null;
			const ownerAdminUserId = row.ownerAdminUserId ?? null;
			if (ownerAdminUserId !== null) {
				const employee = await repositories.adminRbac.employeeIdentity(ownerAdminUserId);
				if (employee?.status !== 'active') return null;
			}
			if (shouldTouchAdminApiKey(row.lastUsedAt) && !inFlightApiKeyTouches.has(row.id)) {
				inFlightApiKeyTouches.add(row.id);
				try {
					await repositories.adminAccess.touchApiKey(row.id);
				} finally {
					inFlightApiKeyTouches.delete(row.id);
				}
			}
			return {
				type: 'api_key', id: `admin_key:${row.id}`, keyId: row.id, ownerAdminUserId,
				permissions: parseAdminPermissions(row.permissionsJson).filter((permission) => !CONSOLE_ONLY_PERMISSIONS.has(permission)),
			};
		} catch (cause) {
			throw new AdminAuthorizationUnavailable('Unable to validate the integration key', { cause });
		}
	}

	const token = getSessionToken(request);
	return token ? authenticateAdminSession(await hashSessionToken(token), repositories, consoleUsername) : null;
}

export async function authenticateAdminSession(
	tokenHash: string,
	repositories: AdminAuthenticationRepositories,
	consoleUsername: string | undefined,
): Promise<Exclude<AdminIdentity, { type: 'api_key' }> | null> {
	try {
		const session = await repositories.adminAccess.getValidSession(tokenHash, new Date().toISOString());
		if (!session) return null;
		if (session.adminUserId === null) {
			return consoleUsername && session.username === consoleUsername
				? { type: 'console', id: `console:${session.username}`, username: session.username } : null;
		}
		if (!session.adminUserId) return null;
		const employee = await repositories.adminRbac.employeeIdentity(session.adminUserId);
		if (employee?.status !== 'active') return null;
		return { type: 'employee', id: `employee:${employee.id}`, userId: employee.id, username: employee.username, sessionHash: tokenHash };
	} catch (cause) {
		throw new AdminAuthorizationUnavailable('Unable to validate the session', { cause });
	}
}

/**
 * 是否为 `admin_session` 设置 `Secure`（可选加固，由 `ADMIN_COOKIE_SECURE` 控制）。
 * - 未设置或 `0`/`false`/`no`/`off` → false（默认；明文 HTTP 可登录）
 * - `1`/`true`/`yes`/`on` → true（已部署 HTTPS 时可选用，限制 Cookie 仅经 HTTPS 回传）
 */
export function resolveCookieSecure(): boolean {
  const raw = process.env.ADMIN_COOKIE_SECURE?.trim().toLowerCase();
  if (raw === '1' || raw === 'true' || raw === 'yes' || raw === 'on') {
    return true;
  }
  return false;
}
