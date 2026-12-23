import { useEffect, useState, type FormEvent } from 'react';
import { ShieldCheck } from 'lucide-react';
import { apiFetch, ApiError, apiUrl, clearAuthToken, setAuthToken } from '../lib/api';
import { getDeviceLabel, getOrCreateDeviceId } from '../lib/device';
import { fetchPublicManualNotices } from '../lib/noticeUtils';
import { ensureBackendAwake } from '../lib/wakeBackend';
import type { AuthSession, PublicManualNoticesResponse } from '../types/portal';
import { ManualNoticesBanner } from './ManualNoticesBanner';
import { RecentDeliveriesFeed } from './RecentDeliveriesFeed';

interface LoginGateProps {
  initialInviteToken: string | null;
  pendingDeviceSession?: { role: 'CUSTOMER'; user: AuthSession['user'] } | null;
  onAuthenticated: (session: AuthSession) => void;
  onSignOutPending?: () => void;
}

export function LoginGate({
  initialInviteToken,
  pendingDeviceSession,
  onAuthenticated,
  onSignOutPending,
}: LoginGateProps) {
  const [contact, setContact] = useState('');
  const [accessCode, setAccessCode] = useState('');
  const [inviteCode, setInviteCode] = useState(initialInviteToken || '');
  const [deviceStep, setDeviceStep] = useState<boolean>(Boolean(pendingDeviceSession));
  const [infoMessage, setInfoMessage] = useState<string | null>(
    pendingDeviceSession ? 'Enter your one-time invitation code to activate this device.' : null
  );
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [manualNotices, setManualNotices] = useState<PublicManualNoticesResponse | null>(null);

  useEffect(() => {
    let cancelled = false;
    const refreshNotices = () => {
      fetchPublicManualNotices().then((data) => {
        if (!cancelled) setManualNotices(data);
      });
    };
    refreshNotices();
    const onVisibility = () => {
      if (document.visibilityState === 'visible') refreshNotices();
    };
    window.addEventListener('focus', refreshNotices);
    document.addEventListener('visibilitychange', onVisibility);
    const intervalId = window.setInterval(refreshNotices, 60_000);
    return () => {
      cancelled = true;
      window.removeEventListener('focus', refreshNotices);
      document.removeEventListener('visibilitychange', onVisibility);
      window.clearInterval(intervalId);
    };
  }, []);

  const inDeviceActivation = Boolean(pendingDeviceSession) || deviceStep;

  async function handleLogin(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setInfoMessage(null);
    setSubmitting(true);

    try {
      const awake = await ensureBackendAwake();
      if (!awake) {
        setError('Server is still waking up. Please tap Retry in the banner above.');
        return;
      }

      const deviceId = getOrCreateDeviceId();
      const res = await fetch(apiUrl('/api/v1/auth/customer/login'), {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          'X-Device-Id': deviceId,
        },
        body: JSON.stringify({
          contact: contact.trim(),
          accessCode,
        }),
      });

      const text = await res.text();
      let data: any = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = null;
      }

      if (!res.ok) {
        throw new ApiError(
          res.status,
          data?.error || `HTTP_${res.status}`,
          data?.message || 'Sign-in failed. Please check your details.'
        );
      }

      if (data?.token) {
        setAuthToken(data.token);
      }

      if (data?.requiresDeviceRegistration) {
        setDeviceStep(true);
        setInfoMessage(
          data.message || 'First-time login on this device: enter an invitation code to activate it.'
        );
        return;
      }

      if (data?.role === 'CUSTOMER' && data?.user) {
        onAuthenticated({ role: 'CUSTOMER', user: data.user, requiresDeviceRegistration: false });
        return;
      }

      throw new ApiError(500, 'INVALID_RESPONSE', 'Unexpected response. Please try again.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Sign-in failed. Please try again.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleActivateDevice(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setInfoMessage(null);
    setSubmitting(true);

    try {
      const awake = await ensureBackendAwake();
      if (!awake) {
        setError('Server is still waking up. Please tap Retry in the banner above.');
        return;
      }

      const deviceId = getOrCreateDeviceId();
      const deviceLabel = getDeviceLabel();
      const res = await apiFetch<{
        ok: boolean;
        role: 'CUSTOMER';
        token?: string;
        user: any;
      }>('/api/v1/auth/device/register', {
        method: 'POST',
        skipAuthReset: true,
        body: JSON.stringify({
          inviteCode: inviteCode.trim(),
          deviceId,
          deviceLabel,
        }),
      });

      if (res?.token) {
        setAuthToken(res.token);
      }

      if (res?.role === 'CUSTOMER' && res?.user) {
        onAuthenticated({ role: 'CUSTOMER', user: res.user, requiresDeviceRegistration: false });
        return;
      }

      throw new ApiError(500, 'INVALID_RESPONSE', 'Device activation failed.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not activate device. Check your code.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#0B0C0E] text-[#FAFAFA] flex flex-col justify-center px-4 py-8 overflow-x-hidden">
      {manualNotices?.enabled && manualNotices.items.length > 0 && (
        <div className="w-full max-w-[820px] mx-auto mb-5">
          <ManualNoticesBanner items={manualNotices.items} />
        </div>
      )}

      <div className="w-full max-w-[820px] mx-auto grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Primary Login Form */}
        <div className="lg:col-span-7 w-full max-w-[420px] mx-auto lg:mx-0">
          <div className="mb-6">
            <div className="text-[20px] font-semibold tracking-tight text-[#FAFAFA]">Candy E Store</div>
            <p className="text-[13px] text-[#8E929E] mt-1">
              Private digital top-up store. Sign in with your account details.
            </p>
          </div>

          <div className="bg-[#131417] border border-[#22242A] rounded-[6px] p-5 sm:p-6">
            {!inDeviceActivation ? (
              <>
                <h1 className="text-[14px] font-semibold text-[#F4F4F5] mb-4">Customer Sign In</h1>

                <form onSubmit={handleLogin} className="space-y-4">
                  <div>
                    <label className="block text-[12px] font-medium text-[#A1A1AA] mb-1.5">
                      Phone or Email
                    </label>
                    <input
                      type="text"
                      required
                      value={contact}
                      onChange={(e) => setContact(e.target.value)}
                      placeholder="Enter your phone or email"
                      autoComplete="username"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      className="w-full h-11 px-3 text-[14px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#FAFAFA] placeholder:text-[#52525B] focus:outline-none focus:border-[#2563EB]"
                    />
                  </div>

                  <div>
                    <label className="block text-[12px] font-medium text-[#A1A1AA] mb-1.5">
                      Password
                    </label>
                    <input
                      type="password"
                      required
                      value={accessCode}
                      onChange={(e) => setAccessCode(e.target.value)}
                      placeholder="Enter your password"
                      autoComplete="current-password"
                      className="w-full h-11 px-3 text-[14px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#FAFAFA] placeholder:text-[#52525B] focus:outline-none focus:border-[#2563EB]"
                    />
                  </div>

                  {error && <p className="text-[12px] text-[#FCA5A5]">{error}</p>}

                  <button
                    type="submit"
                    disabled={submitting}
                    className="w-full h-11 text-[14px] font-medium bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white rounded-[4px] transition-colors"
                  >
                    {submitting ? 'Signing in...' : 'Sign In'}
                  </button>
                </form>
              </>
            ) : (
              <>
                <div className="flex items-center gap-2 mb-3">
                  <ShieldCheck className="w-4 h-4 text-[#FBBF24]" />
                  <h1 className="text-[14px] font-semibold text-[#F4F4F5]">Activate This Device</h1>
                </div>

                <p className="text-[12px] text-[#8E929E] mb-4">
                  New device detected (<span className="text-[#D4D6DC]">{getDeviceLabel()}</span>). Enter a valid invitation code once to authorize this browser.
                </p>

                <form onSubmit={handleActivateDevice} className="space-y-4">
                  <div>
                    <label className="block text-[12px] font-medium text-[#FBBF24] mb-1.5">
                      Device Invitation Code
                    </label>
                    <input
                      type="text"
                      required
                      autoFocus
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      autoComplete="one-time-code"
                      value={inviteCode}
                      onChange={(e) => setInviteCode(e.target.value)}
                      placeholder="Enter invitation code"
                      className="w-full h-11 px-3 text-[13px] font-mono bg-[#0B0C0E] border border-[#F59E0B]/50 rounded-[4px] text-[#FAFAFA] placeholder:text-[#52525B] focus:outline-none focus:border-[#F59E0B]"
                    />
                  </div>

                  {infoMessage && <p className="text-[12px] text-[#FBBF24]">{infoMessage}</p>}
                  {error && <p className="text-[12px] text-[#FCA5A5]">{error}</p>}

                  <button
                    type="submit"
                    disabled={submitting}
                    className="w-full h-11 text-[14px] font-medium bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white rounded-[4px] transition-colors"
                  >
                    {submitting ? 'Activating...' : 'Activate Device'}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      clearAuthToken();
                      setDeviceStep(false);
                      setError(null);
                      setInfoMessage(null);
                      if (onSignOutPending) onSignOutPending();
                    }}
                    className="w-full h-10 text-[12px] text-[#A1A1AA] hover:text-[#FAFAFA] bg-transparent border border-[#22242A] rounded-[4px] transition-colors"
                  >
                    Use another account
                  </button>
                </form>
              </>
            )}
          </div>
        </div>

        {/* Privacy-safe Recent Deliveries Trust Feed */}
        <div className="lg:col-span-5 w-full max-w-[420px] mx-auto lg:mx-0 lg:pt-[70px]">
          <RecentDeliveriesFeed collapsibleMobile />
        </div>
      </div>
    </div>
  );
}
