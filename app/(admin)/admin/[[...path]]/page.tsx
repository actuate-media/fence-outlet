'use client';

import { useState, useEffect } from 'react';
import { AdminRoot, cmsApi } from '@prenta/admin';
import type { CaptchaConfig } from '@prenta/admin';
import config from '../../../../prenta.config';
import { DEFAULT_SECTION_RENDERERS } from '@prenta/sections-react';
import { sectionRenderers as customSectionRenderers } from '../../../../src/sections/register';

type StatusResult =
  | { kind: 'ready'; setupRequired: boolean; user?: any; captcha?: CaptchaConfig }
  | { kind: 'busy'; captcha?: CaptchaConfig }
  | { kind: 'error'; title: string; message: string; captcha?: CaptchaConfig };

const SETUP_TITLE = "Setup can't continue yet";

/**
 * Ask the CMS whether it is set up and who is signed in.
 *
 * A 429 is reported as 'busy', not as a setup failure: the backend is up and
 * this network is over its request budget. The one case where waiting cannot
 * help is a production deploy whose rate limiter has no store, which refuses
 * every request; /health is exempt from the limit and says so.
 */
async function loadStatus(
  api: typeof cmsApi,
  isProduction: boolean,
): Promise<StatusResult> {
  const [setupRes, captchaRes] = await Promise.all([
    api<{ setupRequired: boolean; migrationsRequired?: boolean }>('/setup/status'),
    api<{ provider: string; siteKey: string | null }>('/captcha/config?for=login'),
  ]);
  const captcha = captchaRes.data ? (captchaRes.data as CaptchaConfig) : undefined;

  async function busy(): Promise<StatusResult> {
    if (isProduction) {
      const health = await api<{ rateLimitBackendReady?: boolean }>('/health');
      if (health.data?.rateLimitBackendReady === false) {
        return {
          kind: 'error',
          title: 'Rate limiter not configured',
          message:
            'In production the CMS refuses requests until its rate limiter has a store. Set UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN (or KV_REST_API_URL and KV_REST_API_TOKEN), then redeploy.',
          captcha,
        };
      }
    }
    return { kind: 'busy', captcha };
  }

  // Database is reachable but has no Prenta CMS tables yet — tell the
  // operator to run migrations instead of dropping them on the login screen.
  if (setupRes.data?.migrationsRequired) {
    return {
      kind: 'error',
      title: SETUP_TITLE,
      message:
        'Your database has no Prenta CMS tables yet. Run `npx prisma migrate deploy` against your database, then reload this page.',
      captcha,
    };
  }

  if (setupRes.status === 429) return busy();

  // The status check itself failed (e.g. the database is unreachable).
  if (setupRes.error) {
    return {
      kind: 'error',
      title: SETUP_TITLE,
      message: 'Could not reach the CMS backend: ' + setupRes.error,
      captcha,
    };
  }

  if (setupRes.data?.setupRequired) return { kind: 'ready', setupRequired: true, captcha };

  const meRes = await api<{ id: string; email: string; name: string; role: string }>('/auth/me');
  // Sign-in state shares a budget with saving, so it can be limited when the
  // status check was not. Treating its 429 as "signed out" would show the
  // login form to someone who is signed in.
  if (meRes.status === 429) return busy();
  return { kind: 'ready', setupRequired: false, user: meRes.data ?? undefined, captcha };
}

export default function AdminPage() {
  const [session, setSession] = useState<any>(null);
  const [setupRequired, setSetupRequired] = useState(false);
  const [loading, setLoading] = useState(true);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [statusTitle, setStatusTitle] = useState(SETUP_TITLE);
  const [busy, setBusy] = useState(false);
  const [captchaConfig, setCaptchaConfig] = useState<CaptchaConfig | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;

    async function checkAuth(attempt = 0) {
      const result = await loadStatus(cmsApi, process.env.NODE_ENV === 'production');
      // The page unmounted while the request was in flight (React runs effects
      // twice in development): do not set state or schedule another retry.
      if (cancelled) return;
      if (result.captcha) setCaptchaConfig(result.captcha);

      if (result.kind === 'busy') {
        // Retries span one 60-second limiter window, so a limit hit at the
        // start of a window has reset by the last attempt.
        if (attempt < 5) {
          setBusy(true);
          retryTimer = setTimeout(() => checkAuth(attempt + 1), 4000 * (attempt + 1));
          return;
        }
        setStatusTitle('Too many requests');
        setStatusError('This network has sent the CMS too many requests. Wait a minute, then reload this page.');
        setLoading(false);
        return;
      }

      if (result.kind === 'error') {
        setStatusTitle(result.title);
        setStatusError(result.message);
        setLoading(false);
        return;
      }

      if (result.setupRequired) setSetupRequired(true);
      else if (result.user) setSession({ user: result.user });
      setLoading(false);
    }

    checkAuth();
    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, []);

  const handleLogin = async (email: string, password: string, captchaToken?: string) => {
    const res = await cmsApi<{
      token?: string;
      user?: any;
      requiresTOTP?: boolean;
      mfaPendingToken?: string;
    }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password, captchaToken }),
    });
    if (res.error) return { success: false, error: res.error };
    // Account has MFA enabled — password verified, advance to the TOTP step.
    if (res.data?.requiresTOTP && res.data.mfaPendingToken) {
      return { success: false, requiresTOTP: true, mfaPendingToken: res.data.mfaPendingToken };
    }
    if (res.data?.user) {
      setSession({ user: res.data.user });
    }
    return { success: true };
  };

  const handleVerifyTotp = async (mfaPendingToken: string, code: string) => {
    const res = await cmsApi<{ token: string; user: any }>('/auth/totp/login', {
      method: 'POST',
      body: JSON.stringify({ mfaPendingToken, code }),
    });
    if (res.error) return { success: false, error: res.error };
    if (res.data?.user) {
      setSession({ user: res.data.user });
    }
    return { success: true };
  };

  const handleSetupComplete = async (data: { name: string; email: string; password: string }) => {
    const res = await cmsApi<any>('/setup/create-admin', {
      method: 'POST',
      body: JSON.stringify(data),
    });
    if (res.error) return { success: false, error: res.error };
    setSetupRequired(false);
    return handleLogin(data.email, data.password);
  };

  if (loading) {
    return (
      <div className="prenta-admin" style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center' }}>
        <div style={{ width: 24, height: 24, border: '3px solid #e5e7eb', borderTopColor: '#2563eb', borderRadius: '50%', animation: 'spin 1s linear infinite' }} />
        <p role="status" aria-live="polite" style={{ margin: '16px 0 0', minHeight: 20, color: '#6b7280', fontSize: 14 }}>{busy ? 'The CMS is busy. Retrying…' : ''}</p>
        <style>{`@keyframes spin { to { transform: rotate(360deg) } }`}</style>
      </div>
    );
  }

  if (statusError) {
    return (
      <div className="prenta-admin" style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}>
        <div style={{ maxWidth: 520, width: '100%', border: '1px solid #e5e7eb', borderRadius: 12, padding: '28px 32px', background: '#fff', color: '#111827' }}>
          <h1 style={{ fontSize: '1.25rem', fontWeight: 500, margin: '0 0 8px' }}>{statusTitle}</h1>
          <p style={{ margin: 0, color: '#6b7280', lineHeight: 1.5 }}>{statusError}</p>
        </div>
      </div>
    );
  }

  // Optional: themeChrome={{ header: ClientSiteHeader, footer: ClientSiteFooter }}
  // Client-safe only — never put React on prenta.config.ts. View site stays the pixel check.
  return (
    <AdminRoot
        config={config}
        session={session}
        basePath={process.env.PRENTA_ADMIN_PATH ?? '/admin'}
        initialPath="/"
        setupRequired={setupRequired}
        onSetupComplete={handleSetupComplete}
        onLogin={handleLogin}
        onVerifyTotp={handleVerifyTotp}
        onLogout={() => setSession(null)}
        captchaConfig={captchaConfig}
        sentryDsn={process.env.NEXT_PUBLIC_SENTRY_DSN}
        loginPath="/securelogin"
        sectionRenderers={{ ...DEFAULT_SECTION_RENDERERS, ...customSectionRenderers }}
      />
  );
}
