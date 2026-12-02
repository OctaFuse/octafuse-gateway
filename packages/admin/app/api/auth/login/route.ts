/**
 * 后台登录：`POST` 校验独立超级管理员或员工凭据后写入 `admin_session`（httpOnly）。
 * `DELETE` 与 `/api/auth/logout` 类似，用于清除会话（兼容旧客户端可一并保留）。
 */
import { generateSessionToken, hashSessionToken, resolveCookieSecure, timingSafeEqualSecret } from '@/lib/auth';
import { RBAC_WRITE_CONFLICT } from '@octafuse/core';
import { getCloudflareEnv } from '@/lib/cloudflare';
import { verifyEmployeePassword } from '@/lib/admin-credentials';
import { adminRbacRevision, authorizationUnavailable, cacheEmployeePermissions, employeePrincipal, initializeAdminRbacPresets } from '@/lib/admin-rbac';
import { cookies } from 'next/headers';
import { resolveAdminRequestRuntime } from '@/lib/admin-request-runtime';
import { logAdminAuthEvent } from '@/lib/security-log';
import {
  checkLoginLockout, reserveLogin, commitLoginFailure, commitLoginSuccess,
  rollbackLogin, getLoginGuardState, guardNow,
  type GuardDecision, type Reservation,
} from '@/lib/admin-login-guard';

export const dynamic = 'force-dynamic';

interface LoginRequest {
  username: string;
  password: string;
}

const MAX_BODY_BYTES = 4096;

async function readLoginBody(request: Request): Promise<LoginRequest | Response> {
  const reader = request.body?.getReader();
  if (!reader) return Response.json({ success: false, message: 'Invalid JSON body' }, { status: 400 });
  const chunks: Uint8Array[] = [];
  let size = 0;
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    void reader.cancel().catch(() => {});
  }, 10_000);
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) {
        void reader.cancel().catch(() => {});
        return Response.json({ success: false, message: 'Request body too large' }, { status: 413 });
      }
      chunks.push(value);
    }
    if (timedOut) return Response.json({ success: false, message: 'Request timed out' }, { status: 408 });
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
        typeof (parsed as LoginRequest).username !== 'string' ||
        typeof (parsed as LoginRequest).password !== 'string') throw new Error('invalid shape');
    return parsed as LoginRequest;
  } catch {
    if (timedOut) return Response.json({ success: false, message: 'Request timed out' }, { status: 408 });
    return Response.json({ success: false, message: 'Invalid JSON body' }, { status: 400 });
  } finally { clearTimeout(timeout); reader.releaseLock(); }
}

function guardResponse(decision: GuardDecision): Response | null {
  if (decision.kind === 'reserved') return null;
  if (decision.kind === 'busy') return Response.json(
    { success: false, code: 'ADMIN_LOGIN_BUSY', message: 'Login is busy. Try again shortly.' },
    { status: 429, headers: { 'Retry-After': '1' } },
  );
  return Response.json(
    { success: false, code: 'ADMIN_LOGIN_LOCKED', message: 'Too many failed attempts. Try again later.', retryAfterSeconds: decision.retryAfterSeconds },
    { status: 429, headers: { 'Retry-After': String(decision.retryAfterSeconds) } },
  );
}

function guardFailure(request: Request, error: unknown): Response {
  logAdminAuthEvent('admin.auth.guard_degraded', request);
  void error;
  return Response.json({ success: false, message: 'Login temporarily unavailable' }, { status: 503 });
}

function invalidCredentials(): Response {
  return Response.json(
    { success: false, code: 'ADMIN_LOGIN_INVALID_CREDENTIALS', message: 'Incorrect username or password. Please try again.' },
    { status: 401 },
  );
}

async function postLogin(request: Request) {
  let reservation: Reservation | null = null;
  let guardState: ReturnType<typeof getLoginGuardState>;
  try {
    try { guardState = getLoginGuardState(); }
    catch (error) { return guardFailure(request, error); }
    const ip = request.headers.get('cf-connecting-ip') || request.headers.get('x-octafuse-peer-ip') || '';
    try {
      const locked = checkLoginLockout(guardState, ip, guardNow());
      if (locked) {
        logAdminAuthEvent('admin.auth.login_locked', request, { guardKey: locked.key });
        return guardResponse(locked)!;
      }
    } catch (error) { return guardFailure(request, error); }
    const parsed = await readLoginBody(request);
    if (parsed instanceof Response) return parsed;
    const body = parsed;
    const { username, password } = body;

    try {
      const decision = reserveLogin(guardState, ip, guardNow());
      const refused = guardResponse(decision);
      if (refused) return refused;
      reservation = decision.kind === 'reserved' ? decision.reservation : null;
    } catch (error) { return guardFailure(request, error); }

    const env = getCloudflareEnv(request);
    const adminUsername = env?.ADMIN_USERNAME;
    const adminPassword = env?.ADMIN_PASSWORD;

    if (!adminUsername || !adminPassword) {
      console.error('Admin credentials not configured');
      throw new Error('Admin credentials not configured');
    }

    const runtime = username === adminUsername ? undefined : await resolveAdminRequestRuntime(request);
    const employeeRepos = runtime?.storage.repositories;
    const revision = employeeRepos ? adminRbacRevision(employeeRepos) : 0;
    const employee = employeeRepos ? await employeeRepos.adminRbac.employeeByUsername(username) : null;
    const passwordMatches = username === adminUsername
      ? await timingSafeEqualSecret(password, adminPassword)
      : await verifyEmployeePassword(password, employee?.passwordHash);
    if (!passwordMatches || (username !== adminUsername && (employee?.employee.username !== username ||
        employee.employee.status !== 'active' || employee.role?.status !== 'active'))) {
      logAdminAuthEvent('admin.auth.login_failed', request, { username: String(username ?? '') });
      let locked: GuardDecision | null;
      try {
        locked = commitLoginFailure(guardState, reservation!, guardNow());
        reservation = null;
      } catch (error) { return guardFailure(request, error); }
      if (locked) {
        if (locked.kind === 'locked') logAdminAuthEvent('admin.auth.login_lockout_triggered', request, { guardKey: locked.key });
        return guardResponse(locked)!;
      }
      await new Promise(resolve => setTimeout(resolve, 1000));
      return invalidCredentials();
    }

    if (reservation && guardNow() >= reservation.deadline) {
      throw new Error('Login attempt expired');
    }
    const sessionToken = generateSessionToken();
    const expiresAt = new Date();
    expiresAt.setHours(expiresAt.getHours() + 24);
    const { storage, bindings } = runtime ?? await resolveAdminRequestRuntime(request);
    const now = new Date().toISOString();
    await storage.repositories.adminAccess.deleteExpiredSessions(now);
    const tokenHash = await hashSessionToken(sessionToken);
    const session = { tokenHash, username, adminUserId: null, createdAt: now, expiresAt: expiresAt.toISOString() };
    if (employee) {
      const principal = employeePrincipal(employee, bindings.ADMIN_RBAC_PRESETS_JSON);
      let result: 'inserted' | 'inactive' | 'changed' = 'changed';
      try {
        result = await storage.repositories.adminRbac.mutate(async (tx) => {
          const current = await tx.employeeById(employee.employee.id);
          if (!current || current.employee.username !== username || current.passwordHash !== employee.passwordHash) return 'changed';
          if (current.employee.status !== 'active' || current.role?.status !== 'active') return 'inactive';
          if (current.employee.version !== employee.employee.version || current.employee.role_id !== employee.employee.role_id ||
              current.role.version !== employee.role?.version) return 'changed';
          tx.insertSession({ ...session, employeeId: employee.employee.id });
          return 'inserted';
        });
      } catch (error) {
        if (!String(error).includes(RBAC_WRITE_CONFLICT)) throw error;
      }
      if (result !== 'inserted') {
        rollbackLogin(guardState, reservation!);
        reservation = null;
        if (result === 'inactive') return invalidCredentials();
        return Response.json({ success: false, message: 'Credentials changed. Sign in again.' }, { status: 401 });
      }
      cacheEmployeePermissions(storage.repositories, principal, revision);
    } else {
      await initializeAdminRbacPresets(storage.repositories, bindings.ADMIN_RBAC_PRESETS_JSON);
      if (await storage.repositories.adminRbac.employeeIdentityByUsername(username)) {
        throw new Error('Super administrator username conflicts with an employee');
      }
      await storage.repositories.adminAccess.insertSession(session);
    }

    try {
      commitLoginSuccess(guardState, reservation!);
      reservation = null;
      const cookieStore = await cookies();
      cookieStore.set('admin_session', sessionToken, {
        httpOnly: true,
        secure: resolveCookieSecure(),
        sameSite: 'strict',
        expires: expiresAt,
        path: '/',
      });
    } catch (error) {
      try { await storage.repositories.adminAccess.deleteSession(tokenHash); }
      catch { /* Orphaned session expires under the existing session policy. */ }
      return guardFailure(request, error);
    }

    logAdminAuthEvent('admin.auth.login', request, { username });
    return Response.json({
      success: true,
      message: 'Login successful',
    });

  } catch {
    logAdminAuthEvent('admin.auth.login_unavailable', request);
    if (reservation) {
      try { rollbackLogin(guardState!, reservation); }
      catch (guardError) { return guardFailure(request, guardError); }
    }
    return authorizationUnavailable();
  }
}

export async function POST(request: Request): Promise<Response> {
  const response = await postLogin(request);
  response.headers.set('Cache-Control', 'no-store');
  return response;
}

export async function DELETE(request: Request) {
  try {
    const cookieStore = await cookies();
    const token = cookieStore.get('admin_session')?.value;
    if (token) {
      const { storage } = await resolveAdminRequestRuntime();
      await storage.repositories.adminAccess.deleteSession(await hashSessionToken(token));
    }
    cookieStore.delete('admin_session');

    logAdminAuthEvent('admin.auth.logout', request);

    return Response.json({
      success: true,
      message: 'Logout successful',
    });
  } catch (error) {
    console.error('Logout API error:', error);
    return Response.json(
      { success: false, message: 'Internal server error' },
      { status: 500 }
    );
  }
}
