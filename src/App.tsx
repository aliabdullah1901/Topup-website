import { useCallback, useEffect, useState } from 'react';
import { AdminDashboard } from './components/AdminDashboard';
import { CustomerPortal } from './components/CustomerPortal';
import { HiddenAdminModal } from './components/HiddenAdminModal';
import { LoginGate } from './components/LoginGate';
import { BrandedWakeScreen, ServerWakeBanner } from './components/ServerWakeBanner';
import { apiFetch, clearAuthToken, setUnauthorizedHandler } from './lib/api';
import { clearAllRecentPlayers } from './lib/recentPlayers';
import { ensureBackendAwake, useBackendWake } from './lib/wakeBackend';
import type { AuthSession } from './types/portal';

const ADMIN_PATH = (import.meta.env.VITE_ADMIN_PATH || '/_ops-gate').trim();
const ADMIN_SHORTCUT = (import.meta.env.VITE_ADMIN_SHORTCUT || 'ctrl+alt+shift+k').trim().toLowerCase();

function extractInviteFromUrl(): string {
  try {
    const params = new URLSearchParams(window.location.search);
    const token = params.get('invite') || '';
    if (token) {
      const cleanUrl = window.location.pathname;
      window.history.replaceState({}, document.title, cleanUrl);
    }
    return token;
  } catch {
    return '';
  }
}

function matchesShortcut(e: KeyboardEvent, shortcutExpr: string): boolean {
  const parts = shortcutExpr
    .split('+')
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  if (parts.length === 0) return false;

  const keyPart = parts[parts.length - 1];
  const needsCtrlOrMeta = parts.includes('ctrl') || parts.includes('cmd') || parts.includes('meta');
  const needsAlt = parts.includes('alt') || parts.includes('option');
  const needsShift = parts.includes('shift');

  if (needsCtrlOrMeta && !(e.ctrlKey || e.metaKey)) return false;
  if (needsAlt && !e.altKey) return false;
  if (needsShift && !e.shiftKey) return false;

  return e.key.toLowerCase() === keyPart;
}

export default function App() {
  const [session, setSession] = useState<AuthSession | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [initialInvite] = useState<string>(() => extractInviteFromUrl());
  const wake = useBackendWake();
  const [hiddenGateOpen, setHiddenGateOpen] = useState<boolean>(() => {
    try {
      return window.location.pathname === ADMIN_PATH;
    } catch {
      return false;
    }
  });

  const refreshSession = useCallback(async () => {
    const awake = await ensureBackendAwake();
    if (!awake) return;
    try {
      const res = await apiFetch<AuthSession>('/api/v1/auth/me', { skipAuthReset: true });
      setSession(res);
    } catch {
      setSession(null);
    }
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      clearAuthToken();
      setSession(null);
    });

    let active = true;
    (async () => {
      const awake = await ensureBackendAwake();
      if (!active) return;
      if (!awake) {
        setCheckingAuth(false);
        return;
      }
      try {
        const authRes = await apiFetch<AuthSession>('/api/v1/auth/me', { skipAuthReset: true });
        if (active) setSession(authRes);
      } catch {
        if (active) setSession(null);
      } finally {
        if (active) setCheckingAuth(false);
      }
    })();

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (session?.role === 'ADMIN') return;
      if (matchesShortcut(e, ADMIN_SHORTCUT)) {
        e.preventDefault();
        setHiddenGateOpen(true);
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [session?.role]);

  const handleLogout = useCallback(async () => {
    try {
      await apiFetch('/api/v1/auth/logout', { method: 'POST', skipAuthReset: true });
    } catch {
      // ignore
    } finally {
      clearAuthToken();
      clearAllRecentPlayers();
      try {
        const cartKeys: string[] = [];
        for (let i = 0; i < window.localStorage.length; i += 1) {
          const k = window.localStorage.key(i);
          if (k && k.startsWith('topupstore_cart_')) cartKeys.push(k);
        }
        for (const k of cartKeys) window.localStorage.removeItem(k);
      } catch {
        // ignore storage errors
      }
      setSession(null);
      if (window.location.pathname === ADMIN_PATH) {
        window.history.replaceState({}, document.title, '/');
      }
    }
  }, []);

  const handleAuthenticated = useCallback((nextSession: AuthSession) => {
    setSession(nextSession);
    if (nextSession.role === 'ADMIN') {
      if (window.location.pathname === ADMIN_PATH) {
        window.history.replaceState({}, document.title, '/');
      }
    }
  }, []);

  const needsDeviceActivation =
    session?.role === 'CUSTOMER' && Boolean(session.requiresDeviceRegistration);

  if (checkingAuth) {
    return <BrandedWakeScreen wake={wake} onRetried={refreshSession} />;
  }

  return (
    <div className="overflow-x-hidden min-h-screen bg-[#0B0C0E]">
      <ServerWakeBanner wake={wake} onRetried={refreshSession} />

      {!session || needsDeviceActivation ? (
        <LoginGate
          initialInviteToken={initialInvite || null}
          pendingDeviceSession={
            needsDeviceActivation && session?.role === 'CUSTOMER'
              ? { role: 'CUSTOMER', user: session.user }
              : null
          }
          onAuthenticated={handleAuthenticated}
          onSignOutPending={handleLogout}
        />
      ) : session.role === 'ADMIN' ? (
        <AdminDashboard user={session.user} onLogout={handleLogout} />
      ) : (
        <CustomerPortal
          user={session.user}
          onRefreshSession={refreshSession}
          onLogout={handleLogout}
        />
      )}

      {session?.role !== 'ADMIN' && (
        <HiddenAdminModal
          open={hiddenGateOpen}
          onClose={() => {
            setHiddenGateOpen(false);
            if (window.location.pathname === ADMIN_PATH) {
              window.history.replaceState({}, document.title, '/');
            }
          }}
          onAuthenticated={handleAuthenticated}
        />
      )}
    </div>
  );
}
