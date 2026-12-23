'use client';

/**
 * 根级鉴权壳：未登录时展示登录表单；已登录则渲染 `Sidebar` + 子页面。
 * 会话依赖 `/api/auth/check` 与 `admin_session` cookie。
 */
import { Button, Input, PasswordInput } from '@/components/ui/controls';
import { deferQuery } from '@/lib/defer-query';
import { useState, useEffect, useCallback, useRef, ReactNode } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { ADMIN_NAV_ROUTES, matchAdminNavRoute } from '@/lib/admin-nav';
import { AdminPageAccessContext, canOpenAdminPage, type AdminPageAccess } from '@/lib/admin-page-permissions';
import { useTranslations } from 'next-intl';
import { ArrowRightIcon, ArrowPathIcon, ExclamationCircleIcon, LockClosedIcon, UserIcon } from '@heroicons/react/24/outline';
import BrandExternalLinks from '@/components/layout/BrandExternalLinks';
import BrandMark from '@/components/brand-mark';
import LocaleSwitcher from '@/components/layout/LocaleSwitcher';
import { BusinessTimezoneProvider } from '@/components/BusinessTimezoneProvider';
import { ADMIN_SESSION_EXPIRED_EVENT_NAME } from '@/lib/admin-session-events';
import { readApiJson, readJson } from '@/lib/api-json';
import { adminAppVersion } from '@/lib/app-version';
import AdminShell from './AdminShell';
import LoginShowcase from './LoginShowcase';
import LoginLockoutDialog from './LoginLockoutDialog';

interface Props {
  children: ReactNode;
}

export default function AuthWrapper({ children }: Props) {
  const t = useTranslations('auth');
  const tBrand = useTranslations('brand');
  const tSidebar = useTranslations('sidebar');
  const tCommon = useTranslations('common');
  const router = useRouter();
  const pathname = usePathname();
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [access, setAccess] = useState<AdminPageAccess | null>(null);
  const [authUnavailable, setAuthUnavailable] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [loginFailure, setLoginFailure] = useState<{ message: string } | { key: 'loginBusy' | 'invalidCredentials' } | null>(null);
  const loginError = loginFailure && ('key' in loginFailure ? t(loginFailure.key) : loginFailure.message);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [lockDeadline, setLockDeadline] = useState<number | null>(null);
  const [lockRemaining, setLockRemaining] = useState(0);
  const [showLockDialog, setShowLockDialog] = useState(false);
  const authCheck = useRef<AbortController | null>(null);

  useEffect(() => {
    if (lockDeadline === null) return;
    const tick = () => {
      const remaining = Math.max(0, Math.ceil((lockDeadline - performance.now()) / 1000));
      setLockRemaining(remaining);
      if (remaining === 0) { setLockDeadline(null); setShowLockDialog(false); }
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [lockDeadline]);

  const checkAuth = useCallback(async () => {
    authCheck.current?.abort();
    const controller = new AbortController();
    authCheck.current = controller;
    const { signal } = controller;
    try {
      const response = await fetch('/api/auth/check', { signal });
      if (signal.aborted) return;
      setAuthUnavailable(response.status === 503);
      if (response.status === 503) {
        setAccess(null);
        return;
      }
      const data = await readJson<{ authenticated: boolean }>(response);
      if (signal.aborted) return;
      if (!data.authenticated) {
        setIsAuthenticated(false);
        setAccess(null);
        return;
      }
      const result = await readApiJson<AdminPageAccess>(await fetch('/api/admin/me/permissions', { signal }));
      if (signal.aborted) return;
      setIsAuthenticated(true);
      setAccess(result.success && result.data ? result.data : null);
    } catch (error) {
      if (signal.aborted) return;
      console.error('Auth check error:', error);
      setIsAuthenticated(false);
    } finally {
      if (!signal.aborted) setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    const cancel = deferQuery(checkAuth);
    return () => {
      cancel();
      authCheck.current?.abort();
    };
  }, [checkAuth]);

  useEffect(() => {
    const onSessionExpired = () => {
      authCheck.current?.abort();
      void fetch('/api/auth/logout', { method: 'POST' });
      setAccess(null);
      setAuthUnavailable(false);
      setIsAuthenticated(false);
      setIsLoading(false);
    };
    window.addEventListener(ADMIN_SESSION_EXPIRED_EVENT_NAME, onSessionExpired);
    return () => window.removeEventListener(ADMIN_SESSION_EXPIRED_EVENT_NAME, onSessionExpired);
  }, []);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        checkAuth();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    window.addEventListener('octafuse-admin-permission-denied', checkAuth);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
      window.removeEventListener('octafuse-admin-permission-denied', checkAuth);
    };
  }, [checkAuth]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting || lockDeadline !== null) return;
    setLoginFailure(null);
    setIsSubmitting(true);

    try {
      const response = await fetch('/api/auth/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ username, password }),
      });

      const data = await readApiJson(response) as Awaited<ReturnType<typeof readApiJson>> & {
        code?: string; retryAfterSeconds?: number;
      };

      if (data.success) {
        setPassword('');
        setShowPassword(false);
        await checkAuth();
        router.refresh();
      } else if (response.status === 429 && data.code === 'ADMIN_LOGIN_LOCKED') {
        const seconds = Number.isFinite(data.retryAfterSeconds) ? Math.max(1, Math.min(86400, Math.ceil(data.retryAfterSeconds!))) : 1;
        setLockRemaining(seconds);
        setLockDeadline(performance.now() + seconds * 1000);
        setShowLockDialog(true);
      } else if (response.status === 429 && data.code === 'ADMIN_LOGIN_BUSY') {
        setLoginFailure({ key: 'loginBusy' });
      } else if (data.code === 'ADMIN_LOGIN_INVALID_CREDENTIALS') {
        setLoginFailure({ key: 'invalidCredentials' });
      } else {
        setLoginFailure({ message: data.message || tCommon('loginFailed') });
      }
    } catch (error) {
      setLoginFailure({ message: tCommon('networkError') });
      console.error('Login error:', error);
    } finally {
      setIsSubmitting(false);
    }
  };

  const active = matchAdminNavRoute(pathname);
  const permitted = active ? canOpenAdminPage(access, active.nameKey) : true;
  const preferred = ADMIN_NAV_ROUTES.find((route) => canOpenAdminPage(access, route.nameKey));
  useEffect(() => {
    if (isAuthenticated && pathname === '/dashboard' && !permitted && preferred) router.replace(preferred.href);
  }, [isAuthenticated, pathname, permitted, preferred, router]);

  // Loading state - full screen
  if (isLoading && !isAuthenticated) {
    return (
      <div className="flex h-dvh items-center justify-center bg-gray-50">
        <div className="text-gray-600">{tCommon('loading')}</div>
      </div>
    );
  }

  // Not authenticated - show login page (no sidebar)
  if (!isAuthenticated) {
    if (authUnavailable) {
      return (
        <main className="flex min-h-dvh items-center justify-center bg-gray-50 p-6">
          <div className="space-y-3" role="alert">
            <p>{t('permissionUnavailable')}</p>
            <button type="button" className="underline" onClick={checkAuth}>{tCommon('reload')}</button>
          </div>
        </main>
      );
    }
    return (
      <main className="h-dvh overflow-y-auto bg-white">
        {showLockDialog && lockRemaining > 0 && <LoginLockoutDialog remainingSeconds={lockRemaining} onClose={() => setShowLockDialog(false)} />}
        <div className="grid min-h-full lg:grid-cols-2">
          <LoginShowcase />
          <div className="flex min-w-0 flex-col px-6 sm:px-10">
            <header className="flex min-h-20 items-center justify-between gap-2 lg:min-h-24 lg:justify-end">
              <div className="flex items-center gap-2 text-lg font-semibold tracking-tight lg:hidden">
                <BrandMark className="h-8 w-8" />
                {tBrand('wordmark')}
              </div>
              <LocaleSwitcher variant="login" />
            </header>
            <section aria-labelledby="login-title" className="mx-auto my-auto w-full max-w-[388px] py-8">
              <div className="mb-9 text-center">
                <h1 id="login-title" className="flex items-center justify-center gap-2 text-2xl font-semibold tracking-tight text-gray-950 sm:text-[26px]">
                  <BrandMark className="hidden h-10 w-10 lg:block" />
                  {t('title')}
                </h1>
                <p className="mt-3 text-sm leading-6 text-gray-500">{t('description')}</p>
              </div>
              <form onSubmit={handleLogin} aria-busy={isSubmitting} className="space-y-5">
                <div className="space-y-2">
                  <label htmlFor="username" className="block text-sm font-medium text-gray-700">
                    {t('username')}
                  </label>
                  <div className="relative">
                    <Input
                      controlSize="large"
                      className="rounded-xl border-gray-300 pl-11 sm:text-sm"
                      id="username"
                      name="username"
                      type="text"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      required
                      disabled={isSubmitting}
                      autoComplete="username"
                      autoCapitalize="none"
                      spellCheck={false}
                      aria-invalid={loginError ? true : undefined}
                      aria-describedby={loginError ? 'login-error' : undefined}
                    />
                    <UserIcon className="pointer-events-none absolute left-4 top-1/2 h-[18px] w-[18px] -translate-y-1/2 text-gray-500" aria-hidden />
                  </div>
                </div>
                <div className="space-y-2">
                  <label htmlFor="password" className="block text-sm font-medium text-gray-700">
                    {t('password')}
                  </label>
                  <div className="relative">
                    <PasswordInput
                      visible={showPassword} onVisibleChange={setShowPassword} showLabel={t('showPassword')} hideLabel={t('hidePassword')}
                      controlSize="large"
                      className="rounded-xl border-gray-300 pl-11 sm:text-sm"
                      id="password"
                      name="password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      required
                      disabled={isSubmitting}
                      autoComplete="current-password"
                      aria-invalid={loginError ? true : undefined}
                      aria-describedby={loginError ? 'login-error' : undefined}
                    />
                    <LockClosedIcon className="pointer-events-none absolute left-4 top-1/2 h-[18px] w-[18px] -translate-y-1/2 text-gray-500" aria-hidden />
                  </div>
                </div>
                {loginError && (
                  <div id="login-error" role="alert" className="flex items-start gap-2 rounded-lg border border-red-100 bg-red-50 p-3 text-sm leading-5 text-red-700">
                    <ExclamationCircleIcon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                    <span>{loginError}</span>
                  </div>
                )}
                <Button
                  type="submit"
                  disabled={isSubmitting || lockDeadline !== null}
                  aria-label={isSubmitting ? t('loggingIn') : t('login')}
                  tone="primary" controlSize="large" className="w-full rounded-xl text-sm shadow-sm disabled:cursor-wait"
                >
                  <span aria-live="polite">{isSubmitting ? t('loggingIn') : t('login')}</span>
                  {isSubmitting ? <ArrowPathIcon className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> : <ArrowRightIcon className="h-4 w-4" aria-hidden />}
                </Button>
              </form>
            </section>
            <footer className="flex min-h-20 flex-wrap items-center justify-center gap-x-3 gap-y-1 py-4 lg:min-h-24">
              <BrandExternalLinks variant="login" />
              <span className="border-l border-gray-200 pl-4 font-mono text-xs tabular-nums text-gray-500">
                {tSidebar('version', { version: adminAppVersion })}
              </span>
            </footer>
          </div>
        </div>
      </main>
    );
  }

  // Authenticated - show dashboard layout with sidebar
  return (
    <AdminPageAccessContext.Provider value={access}>
      <BusinessTimezoneProvider>
        <AdminShell>{access && permitted ? children : (
          <div className="space-y-3 p-6" role="alert">
            <p>{t('permissionUnavailable')}</p>
            <button type="button" className="underline" onClick={checkAuth}>{tCommon('reload')}</button>
          </div>
        )}</AdminShell>
      </BusinessTimezoneProvider>
    </AdminPageAccessContext.Provider>
  );
}
