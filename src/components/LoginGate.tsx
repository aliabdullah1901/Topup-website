import { useEffect, useState, type FormEvent } from 'react';
import { ShieldCheck, MessageCircle } from 'lucide-react';
import { apiFetch, ApiError, apiUrl, clearAuthToken, setAuthToken } from '../lib/api';
import { getDeviceLabel, getOrCreateDeviceId } from '../lib/device';
import { fetchPublicManualNotices } from '../lib/noticeUtils';
import { buildWhatsAppSupportUrl } from '../lib/supportPrefill';
import { ensureBackendAwake } from '../lib/wakeBackend';
import type {
  AuthSession,
  PublicDailyStatsResponse,
  PublicManualNoticesResponse,
} from '../types/portal';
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
  const [authTab, setAuthTab] = useState<'login' | 'signup'>('login');
  const [contact, setContact] = useState('');
  const [accessCode, setAccessCode] = useState('');
  const [regName, setRegName] = useState('');
  const [regWhatsapp, setRegWhatsapp] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [regWebsite, setRegWebsite] = useState('');
  const [inviteCode, setInviteCode] = useState(initialInviteToken || '');
  const [deviceStep, setDeviceStep] = useState<boolean>(Boolean(pendingDeviceSession));
  const [infoMessage, setInfoMessage] = useState<string | null>(
    pendingDeviceSession ? 'Enter your one-time invitation code to activate this device.' : null
  );
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [manualNotices, setManualNotices] = useState<PublicManualNoticesResponse | null>(null);
  const [dailyStats, setDailyStats] = useState<PublicDailyStatsResponse | null>(null);

  useEffect(() => {
    let cancelled = false;
    const refreshNotices = () => {
      fetchPublicManualNotices().then((data) => {
        if (!cancelled) setManualNotices(data);
      });
    };
    const refreshStats = () => {
      fetch(apiUrl('/api/v1/public/daily-stats'))
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (!cancelled && data && typeof data.completedToday === 'number') {
            setDailyStats(data);
          }
        })
        .catch(() => {});
    };
    refreshNotices();
    refreshStats();
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        refreshNotices();
        refreshStats();
      }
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

  async function handleRegister(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setInfoMessage(null);
    if (regPassword.length < 8) {
      setError('Password must be at least 8 characters long.');
      return;
    }
    setSubmitting(true);

    try {
      const awake = await ensureBackendAwake();
      if (!awake) {
        setError('Server is still waking up. Please tap Retry in the banner above.');
        return;
      }

      const deviceId = getOrCreateDeviceId();
      const deviceLabel = getDeviceLabel();
      const res = await fetch(apiUrl('/api/v1/auth/register'), {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          'X-Device-Id': deviceId,
        },
        body: JSON.stringify({
          name: regName.trim(),
          whatsapp: regWhatsapp.trim(),
          email: regEmail.trim(),
          password: regPassword,
          deviceId,
          deviceLabel,
          website: regWebsite,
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
          data?.message || 'Registration failed. Please check your details.'
        );
      }

      if (data?.token) {
        setAuthToken(data.token);
      }

      if (data?.role === 'CUSTOMER' && data?.user) {
        onAuthenticated({ role: 'CUSTOMER', user: data.user, requiresDeviceRegistration: false });
        return;
      }

      setAuthTab('login');
      setInfoMessage('Account created. Please sign in with your WhatsApp number.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Registration failed. Please try again.');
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

  const deviceSupportUrl = buildWhatsAppSupportUrl(
    import.meta.env.VITE_SUPPORT_WHATSAPP,
    { reason: 'DEVICE_CODE' }
  );

  return (
    <div className="min-h-screen bg-[#0B0C0E] text-[#FAFAFA] flex flex-col justify-center px-4 sm:px-6 py-6 sm:py-10 overflow-x-hidden">
      {manualNotices?.enabled && manualNotices.items.length > 0 && (
        <div className="w-full max-w-[1040px] mx-auto mb-5 sm:mb-6">
          <ManualNoticesBanner items={manualNotices.items} />
        </div>
      )}

      <div className="w-full max-w-[1040px] mx-auto grid grid-cols-1 lg:grid-cols-12 gap-5 lg:gap-7 items-start lg:items-stretch">
        {/* Left Showcase Column (Desktop 67%) — placed below Sign In on mobile */}
        <div className="order-2 lg:order-1 lg:col-span-8 w-full min-w-0 flex flex-col gap-3">
          {dailyStats && dailyStats.completedToday > 0 && (
            <div className="bg-[#131417] border border-[#22242A] rounded-[6px] px-4 py-3 flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex items-center gap-2.5">
                <span className="w-2 h-2 rounded-full bg-[#22C55E]" />
                <span className="text-[12.5px] font-medium text-[#E4E4E7]">
                  <span className="font-mono font-semibold text-[#FAFAFA] tabular-nums">
                    {dailyStats.completedToday.toLocaleString()}
                  </span>{' '}
                  delivered today
                </span>
              </div>
              {dailyStats.packsToday.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {dailyStats.packsToday.slice(0, 6).map((p) => (
                    <span
                      key={p.packKey}
                      className="text-[11px] font-mono px-2 py-0.5 rounded-[3px] bg-[#0B0C0E] border border-[#22242A] text-[#A1A1AA]"
                    >
                      {p.packLabel}: <span className="text-[#E4E4E7]">{p.count}</span>
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}
          <RecentDeliveriesFeed fillDesktop />
        </div>

        {/* Right Auth Column (Desktop 33%) — stays first on mobile for instant access */}
        <div className="order-1 lg:order-2 lg:col-span-4 w-full min-w-0 flex flex-col justify-center">
          <div className="mb-5">
            <div className="text-[22px] font-semibold tracking-tight text-[#FAFAFA]">Candy E Store</div>
            <p className="text-[13px] text-[#8E929E] mt-1 leading-relaxed">
              Self-serve digital top-up store. Sign in or create a free customer account.
            </p>
          </div>

          <div className="bg-[#131417] border border-[#22242A] rounded-[6px] p-5 sm:p-6">
            {!inDeviceActivation ? (
              <>
                <div className="grid grid-cols-2 gap-1 p-1 mb-4 rounded-[5px] bg-[#0B0C0E] border border-[#22242A]">
                  <button
                    type="button"
                    onClick={() => {
                      setAuthTab('login');
                      setError(null);
                      setInfoMessage(null);
                    }}
                    className={`h-8 text-[12.5px] font-medium rounded-[4px] transition-colors ${
                      authTab === 'login'
                        ? 'bg-[#2563EB] text-white'
                        : 'text-[#8E929E] hover:text-[#FAFAFA]'
                    }`}
                  >
                    Sign In
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAuthTab('signup');
                      setError(null);
                      setInfoMessage(null);
                    }}
                    className={`h-8 text-[12.5px] font-medium rounded-[4px] transition-colors ${
                      authTab === 'signup'
                        ? 'bg-[#2563EB] text-white'
                        : 'text-[#8E929E] hover:text-[#FAFAFA]'
                    }`}
                  >
                    Create Account
                  </button>
                </div>

                {authTab === 'login' ? (
                  <form onSubmit={handleLogin} className="space-y-4">
                    <div>
                      <label className="block text-[12px] font-medium text-[#A1A1AA] mb-1.5">
                        WhatsApp Number or Email
                      </label>
                      <input
                        type="text"
                        required
                        value={contact}
                        onChange={(e) => setContact(e.target.value)}
                        placeholder="03001234567 or email"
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

                    {infoMessage && <p className="text-[12px] text-[#4ADE80]">{infoMessage}</p>}
                    {error && <p className="text-[12px] text-[#FCA5A5]">{error}</p>}

                    <button
                      type="submit"
                      disabled={submitting}
                      className="w-full h-11 text-[14px] font-medium bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white rounded-[4px] transition-colors"
                    >
                      {submitting ? 'Signing in...' : 'Sign In'}
                    </button>
                  </form>
                ) : (
                  <form onSubmit={handleRegister} className="space-y-3.5">
                    <div>
                      <label className="block text-[12px] font-medium text-[#A1A1AA] mb-1">
                        Full Name
                      </label>
                      <input
                        type="text"
                        required
                        minLength={2}
                        maxLength={80}
                        value={regName}
                        onChange={(e) => setRegName(e.target.value)}
                        placeholder="Your name"
                        autoComplete="name"
                        className="w-full h-10 px-3 text-[13.5px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#FAFAFA] placeholder:text-[#52525B] focus:outline-none focus:border-[#2563EB]"
                      />
                    </div>

                    <div>
                      <label className="block text-[12px] font-medium text-[#A1A1AA] mb-1">
                        WhatsApp Number <span className="text-[#F87171]">*</span>
                      </label>
                      <input
                        type="tel"
                        required
                        minLength={10}
                        maxLength={20}
                        value={regWhatsapp}
                        onChange={(e) => setRegWhatsapp(e.target.value)}
                        placeholder="03001234567"
                        autoComplete="tel"
                        className="w-full h-10 px-3 text-[13.5px] font-mono bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#FAFAFA] placeholder:text-[#52525B] focus:outline-none focus:border-[#2563EB]"
                      />
                    </div>

                    <div>
                      <label className="block text-[12px] font-medium text-[#A1A1AA] mb-1">
                        Email <span className="text-[#52525B]">(optional)</span>
                      </label>
                      <input
                        type="email"
                        value={regEmail}
                        onChange={(e) => setRegEmail(e.target.value)}
                        placeholder="you@example.com"
                        autoComplete="email"
                        className="w-full h-10 px-3 text-[13.5px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#FAFAFA] placeholder:text-[#52525B] focus:outline-none focus:border-[#2563EB]"
                      />
                    </div>

                    <div>
                      <label className="block text-[12px] font-medium text-[#A1A1AA] mb-1">
                        Password <span className="text-[#52525B]">(min 8 chars)</span>
                      </label>
                      <input
                        type="password"
                        required
                        minLength={8}
                        value={regPassword}
                        onChange={(e) => setRegPassword(e.target.value)}
                        placeholder="Create a strong password"
                        autoComplete="new-password"
                        className="w-full h-10 px-3 text-[13.5px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#FAFAFA] placeholder:text-[#52525B] focus:outline-none focus:border-[#2563EB]"
                      />
                    </div>

                    {/* Honeypot field hidden from human users */}
                    <div className="hidden" aria-hidden="true">
                      <label htmlFor="website_hp">Website</label>
                      <input
                        id="website_hp"
                        type="text"
                        tabIndex={-1}
                        autoComplete="off"
                        value={regWebsite}
                        onChange={(e) => setRegWebsite(e.target.value)}
                      />
                    </div>

                    <p className="text-[11px] text-[#71717A] leading-relaxed">
                      This device will be automatically registered to your account. New devices require a one-time verification code from support.
                    </p>

                    {error && <p className="text-[12px] text-[#FCA5A5]">{error}</p>}

                    <button
                      type="submit"
                      disabled={submitting}
                      className="w-full h-10 text-[13.5px] font-medium bg-[#16A34A] hover:bg-[#15803D] disabled:opacity-50 text-white rounded-[4px] transition-colors"
                    >
                      {submitting ? 'Creating account...' : 'Create Account'}
                    </button>
                  </form>
                )}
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

                  {deviceSupportUrl && (
                    <a
                      href={deviceSupportUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="w-full h-9 px-3 text-[12px] font-medium text-[#4ADE80] border border-[#22C55E]/35 hover:bg-[#22C55E]/10 rounded-[4px] flex items-center justify-center gap-1.5 transition-colors"
                    >
                      <MessageCircle className="w-3.5 h-3.5" />
                      Request device code on WhatsApp
                    </a>
                  )}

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
      </div>
    </div>
  );
}
