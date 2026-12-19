import { useState, type FormEvent } from 'react';
import { apiFetch, ApiError, apiUrl } from '../lib/api';
import type { AuthSession } from '../types/portal';

interface LoginGateProps {
  initialInviteToken: string | null;
  onAuthenticated: (session: AuthSession) => void;
}

export function LoginGate({ initialInviteToken, onAuthenticated }: LoginGateProps) {
  const [contact, setContact] = useState('');
  const [accessCode, setAccessCode] = useState('');
  const [inviteToken, setInviteToken] = useState(initialInviteToken || '');
  const [inviteRequired, setInviteRequired] = useState(false);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setInfoMessage(null);
    setSubmitting(true);

    try {
      const payload: { contact: string; accessCode: string; inviteToken?: string } = {
        contact: contact.trim(),
        accessCode,
      };
      const cleanInvite = inviteToken.trim();
      if (cleanInvite) {
        payload.inviteToken = cleanInvite;
      }

      const res = await fetch(apiUrl('/api/v1/auth/customer/login'), {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: JSON.stringify(payload),
      });

      const text = await res.text();
      let data: any = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = null;
      }

      if (!res.ok) {
        if (data?.requiresInvite) {
          setInviteRequired(true);
        }
        throw new ApiError(
          res.status,
          data?.error || `HTTP_${res.status}`,
          data?.message || 'Sign-in failed. Please check your details.'
        );
      }

      if (data?.requiresInvite) {
        setInviteRequired(true);
        setInfoMessage(
          data.message || 'First-time sign in: enter the invitation code given by the store owner.'
        );
        return;
      }

      if (data?.role === 'CUSTOMER' && data?.user) {
        onAuthenticated({ role: 'CUSTOMER', user: data.user });
        return;
      }

      throw new ApiError(500, 'INVALID_RESPONSE', 'Unexpected response. Please try again.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Sign-in failed. Please try again.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#0B0C0E] text-[#FAFAFA] flex flex-col justify-center px-4 py-12">
      <div className="w-full max-w-[390px] mx-auto">
        <div className="mb-7">
          <div className="text-[19px] font-semibold tracking-tight text-[#FAFAFA]">TopUpStore</div>
          <p className="text-[13px] text-[#71717A] mt-1">
            Private digital top-up store. Sign in with your account details.
          </p>
        </div>

        <div className="bg-[#131417] border border-[#22242A] rounded-[6px] p-6">
          <h1 className="text-[14px] font-semibold text-[#F4F4F5] mb-4">Customer Sign In</h1>

          <form onSubmit={handleSubmit} className="space-y-4">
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
                className="w-full h-10 px-3 text-[14px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#FAFAFA] placeholder:text-[#52525B] focus:outline-none focus:border-[#2563EB]"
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
                className="w-full h-10 px-3 text-[14px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#FAFAFA] placeholder:text-[#52525B] focus:outline-none focus:border-[#2563EB]"
              />
            </div>

            {inviteRequired && (
              <div className="pt-1 border-t border-[#22242A]">
                <label className="block text-[12px] font-medium text-[#FBBF24] mb-1.5 mt-3">
                  One-Time Invitation Code
                </label>
                <input
                  type="text"
                  required
                  autoFocus
                  value={inviteToken}
                  onChange={(e) => setInviteToken(e.target.value)}
                  placeholder="Enter your invitation code"
                  className="w-full h-10 px-3 text-[13px] font-mono bg-[#0B0C0E] border border-[#F59E0B]/50 rounded-[4px] text-[#FAFAFA] placeholder:text-[#52525B] focus:outline-none focus:border-[#F59E0B]"
                />
                <p className="text-[11px] text-[#8E929E] mt-1.5">
                  Required only on your first sign-in. Future logins will only need your phone/email and password.
                </p>
              </div>
            )}

            {infoMessage && (
              <p className="text-[12px] text-[#FBBF24]">{infoMessage}</p>
            )}

            {error && (
              <p className="text-[12px] text-[#F87171]">{error}</p>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full h-10 text-[14px] font-medium bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white rounded-[4px] transition-colors"
            >
              {submitting
                ? 'Checking...'
                : inviteRequired
                  ? 'Verify & Sign In'
                  : 'Sign In'}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
