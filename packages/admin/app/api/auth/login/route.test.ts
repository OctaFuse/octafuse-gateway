import assert from 'node:assert/strict';
import test from 'node:test';
import { POST } from './route';
import { hashEmployeePassword } from '@/lib/admin-credentials';
import { createLoginGuardState, getLoginGuardState } from '@/lib/admin-login-guard';

function resetGuard(): void {
  const shared = getLoginGuardState();
  const fresh = createLoginGuardState();
  shared.failures = fresh.failures;
  shared.lockouts = fresh.lockouts;
  shared.cursor = null;
}

function request(body: string, ip = '203.0.113.50'): Request {
  return new Request('http://localhost/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-octafuse-peer-ip': ip },
    body,
  });
}

test('login route locks on fifth confirmed failure before parsing later bodies', async () => {
  resetGuard();
  const env: Record<string, string | undefined> = process.env;
  const oldUser = env.ADMIN_USERNAME;
  const oldPassword = env.ADMIN_PASSWORD;
  env.ADMIN_USERNAME = 'admin';
  env.ADMIN_PASSWORD = 'correct-password';
  try {
    for (let i = 0; i < 4; i++) {
      const response = await POST(request('{"username":"admin","password":"wrong"}'));
      assert.equal(response.status, 401);
      assert.equal((await response.json() as { code: string }).code, 'ADMIN_LOGIN_INVALID_CREDENTIALS');
      assert.equal(response.headers.get('Cache-Control'), 'no-store');
    }
    const fifth = await POST(request('{"username":"admin","password":"wrong"}'));
    assert.equal(fifth.status, 429);
    assert.equal((await fifth.json() as { code: string }).code, 'ADMIN_LOGIN_LOCKED');
    assert.ok(Number(fifth.headers.get('Retry-After')) > 0);
    const locked = await POST(request('{', '203.0.113.51'));
    assert.equal(locked.status, 429); // Global lock precedes invalid JSON parsing.
    assert.equal((await locked.json() as { code: string }).code, 'ADMIN_LOGIN_LOCKED');
  } finally {
    if (oldUser === undefined) delete env.ADMIN_USERNAME;
    else env.ADMIN_USERNAME = oldUser;
    if (oldPassword === undefined) delete env.ADMIN_PASSWORD;
    else env.ADMIN_PASSWORD = oldPassword;
    resetGuard();
  }
});

test('disabled employees, disabled roles and incorrect credentials return the same login response', async () => {
  resetGuard();
  const passwordHash = await hashEmployeePassword('employee-password');
  const disabledEmployee = {
    id: 'default', role_key: 'default', name: 'Default', is_builtin: true, can_manage_rbac: false,
    member_count: 1, perm_code: 'dashboard.read', role_status: 'active', role_version: 0,
    employee_id: 'disabled', username: 'staff', display_name: null, role_id: 'default',
    employee_status: 'disabled', employee_version: 0, password_hash: passwordHash,
  };
  const env = {
    ADMIN_USERNAME: 'admin', ADMIN_PASSWORD: 'console-password',
    DB: { prepare: (sql: string) => ({ bind: () => ({ all: async () => ({
      results: sql.includes('LEFT JOIN') ? [disabledEmployee] : sql.includes('SELECT id FROM admin_roles') ? [{ id: 'default' }] : [],
    }) }) }) },
  };
  const login = (password: string, username = 'staff') => POST(Object.assign(request(JSON.stringify({ username, password })), { env }));
  try {
    const expectInvalid = async (response: Response) => {
      assert.equal(response.status, 401);
      assert.equal(response.headers.get('set-cookie'), null);
      assert.deepEqual(await response.json(), {
        success: false, code: 'ADMIN_LOGIN_INVALID_CREDENTIALS', message: 'Incorrect username or password. Please try again.',
      });
    };
    await expectInvalid(await login('employee-password'));
    disabledEmployee.employee_status = 'active';
    disabledEmployee.role_status = 'disabled';
    await expectInvalid(await login('employee-password'));
    await expectInvalid(await login('wrong'));
    await expectInvalid(await login('wrong', 'unknown'));
    assert.equal(getLoginGuardState().failures.get('global:admin')?.failures, 4);
  } finally { resetGuard(); }
});

test('malformed and oversized bodies do not consume login quota', async () => {
  resetGuard();
  assert.equal((await POST(request('{'))).status, 400);
  assert.equal((await POST(request('x'.repeat(4097)))).status, 413);
  assert.equal(getLoginGuardState().lockouts.size, 0);
  assert.equal(getLoginGuardState().failures.get('global:admin')?.failures, 0);
});

test('corrupt guard state fails closed with 503 before credential parsing', async () => {
  resetGuard();
  const state = getLoginGuardState();
  state.failures.set('global:admin', {
    failures: Number.NaN, windowStartedAt: null, reservations: new Map(), updatedAt: 0,
  });
  try {
    const response = await POST(request('{'));
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.equal(state.lockouts.size, 0);
  } finally { resetGuard(); }
});

test('AUTH-11: credential changes after password verification prevent session issuance', async (t) => {
  const passwordHash = await hashEmployeePassword('employee-password');
  for (const mutation of ['employee-version', 'role-version', 'role-assignment', 'password', 'employee-disabled', 'role-disabled']) {
    await t.test(mutation, async () => {
      resetGuard();
      const row = {
        id: 'default', role_key: 'default', name: 'Default', is_builtin: true, can_manage_rbac: false,
        member_count: 1, perm_code: 'dashboard.read', role_status: 'active', role_version: 0,
        employee_id: 'login-race', username: 'staff', display_name: null, role_id: 'default',
        employee_status: 'active', employee_version: 0, password_hash: passwordHash,
      };
      let changed = false, sessionWrites = 0;
      const env = {
        ADMIN_USERNAME: 'admin', ADMIN_PASSWORD: 'console-password',
        DB: {
          prepare: (sql: string) => {
            const statement = {
              bind: (...values: unknown[]) => { void values; return statement; },
              all: async () => ({ results: sql.includes('LEFT JOIN') ? [{ ...row }] :
                sql.includes('SELECT id FROM admin_roles') ? [{ id: 'default' }] :
                sql.includes('SELECT revision') ? [{ revision: 0 }] : [] }),
              run: async () => {
                // deleteExpiredSessions runs after password verification and before the transaction snapshot.
                if (sql.includes('DELETE FROM admin_sessions') && sql.includes('expires_at')) {
                  changed = true;
                  if (mutation === 'employee-version') row.employee_version++;
                  if (mutation === 'role-version') row.role_version++;
                  if (mutation === 'role-assignment') row.role_id = 'changed-role';
                  if (mutation === 'password') row.password_hash = 'changed-password-hash';
                  if (mutation === 'employee-disabled') row.employee_status = 'disabled';
                  if (mutation === 'role-disabled') row.role_status = 'disabled';
                }
                if (sql.includes('INSERT INTO admin_sessions')) sessionWrites++;
                return { success: true, meta: { changes: 0 } };
              },
            };
            return statement;
          },
          batch: async () => { sessionWrites++; throw new Error('No session batch should be submitted after a credential race'); },
        },
      };
      try {
        const response = await POST(Object.assign(request(JSON.stringify({ username: 'staff', password: 'employee-password' })), { env }));
        assert.equal(changed, true, 'The race must occur after verification, not at the initial credential check');
        assert.equal(response.status, 401);
        assert.equal(response.headers.get('set-cookie'), null);
        assert.equal(sessionWrites, 0);
        const reply = await response.json() as { code?: string; message: string };
        if (mutation.endsWith('disabled')) assert.equal(reply.code, 'ADMIN_LOGIN_INVALID_CREDENTIALS');
        else assert.equal(reply.message, 'Credentials changed. Sign in again.');
      } finally { resetGuard(); }
    });
  }
});

test('AUTH-10: console username conflict with an employee refuses login before signing a session', async () => {
  resetGuard();
  let sessionWrites = 0;
  const env = {
    ADMIN_USERNAME: 'conflicting-name', ADMIN_PASSWORD: 'console-password',
    DB: {
      prepare: (sql: string) => {
        const statement = {
          bind: (...values: unknown[]) => { void values; return statement; },
          all: async () => ({ results: sql.includes('SELECT id FROM admin_roles') ? [{ id: 'default' }] :
            sql.includes('SELECT id FROM admin_users WHERE username') ? [{ id: 'existing-employee' }] : [] }),
          run: async () => {
            if (sql.includes('INSERT INTO admin_sessions')) sessionWrites++;
            return { success: true, meta: { changes: 0 } };
          },
        };
        return statement;
      },
    },
  };
  try {
    const response = await POST(Object.assign(request(JSON.stringify({ username: 'conflicting-name', password: 'console-password' })), { env }));
    assert.equal(response.status, 503);
    assert.equal((await response.json() as { code: string }).code, 'ADMIN_PERMISSION_UNAVAILABLE');
    assert.equal(response.headers.get('set-cookie'), null);
    assert.equal(sessionWrites, 0);
  } finally { resetGuard(); }
});
