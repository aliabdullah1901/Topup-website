import { useCallback, useEffect, useState } from 'react';
import { AdminDashboard } from './components/AdminDashboard';
import { CustomerPortal } from './components/CustomerPortal';
import { HiddenAdminModal } from './components/HiddenAdminModal';
import { LoginGate } from './components/LoginGate';
import { apiFetch, setUnauthorizedHandler } from './lib/api';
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
  const [hiddenGateOpen, setHiddenGateOpen] = useState<boolean>(() => {
    try {
      return window.location.pathname === ADMIN_PATH;
    } catch {
      return false;
    }
  });

  const refreshSession = useCallback(async () => {
    try {
      const res = await apiFetch<AuthSession>('/api/v1/auth/me', { skipAuthReset: true });
      setSession(res);
    } catch {
      setSession(null);
    }
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setSession(null);
    });

    apiFetch<AuthSession>('/api/v1/auth/me', { skipAuthReset: true })
      .then((authRes) => {
        setSession(authRes);
      })
      .catch(() => {
        setSession(null);
      })
      .finally(() => setCheckingAuth(false));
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

  if (checkingAuth) {
    return (
      <div className="min-h-screen bg-[#0B0C0E] text-[#8E929E] flex items-center justify-center text-[13px]">
        Loading...
      </div>
    );
  }

  return (
    <>
      {!session ? (
        <LoginGate
          initialInviteToken={initialInvite || null}
          onAuthenticated={handleAuthenticated}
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
    </>
  );
}
