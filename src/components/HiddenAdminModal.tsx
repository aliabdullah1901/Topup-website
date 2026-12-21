import { useState, type FormEvent } from 'react';
import { X } from 'lucide-react';
import { apiFetch, ApiError, setAuthToken } from '../lib/api';
import type { AuthSession } from '../types/portal';

interface HiddenAdminModalProps {
  open: boolean;
  onClose: () => void;
  onAuthenticated: (session: AuthSession) => void;
}

export function HiddenAdminModal({ open, onClose, onAuthenticated }: HiddenAdminModalProps) {
  const [identifier, setIdentifier] = useState('');
  const [passkey, setPasskey] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  if (!open) return null;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const session = await apiFetch<AuthSession & { token?: string }>('/api/v1/auth/admin/login', {
        method: 'POST',
        body: JSON.stringify({
          username: identifier.trim(),
          password: passkey,
        }),
        skipAuthReset: true,
      });
      if (session.token) {
        setAuthToken(session.token);
      }
      setIdentifier('');
      setPasskey('');
      onAuthenticated(session);
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Verification failed.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Restricted Access"
    >
      <div className="w-full max-w-[360px] bg-[#131417] border border-[#22242A] rounded-[6px] p-5">
        <div className="flex items-center justify-between pb-3 mb-4 border-b border-[#22242A]">
          <div>
            <h2 className="text-[14px] font-semibold text-[#F4F4F5]">Restricted Access</h2>
            <p className="text-[11px] text-[#8E929E] mt-0.5">Protected Console Gate</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="w-7 h-7 rounded-[4px] border border-[#22242A] text-[#A1A5B0] hover:text-[#F4F4F5] flex items-center justify-center"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        {error && (
          <div className="mb-3 px-3 py-2 rounded-[4px] border border-[#EF4444]/40 bg-[#EF4444]/10 text-[12px] text-[#F87171]">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-3.5">
          <div>
            <label className="block text-[12px] font-medium text-[#A1A5B0] mb-1">Identifier</label>
            <input
              type="text"
              required
              minLength={3}
              autoFocus
              autoComplete="username"
              value={identifier}
              onChange={(e) => setIdentifier(e.target.value)}
              placeholder="Enter identifier"
              className="w-full h-9 px-3 text-[13px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5] placeholder:text-[#5E626E] focus:outline-none focus:border-[#2563EB]"
            />
          </div>

          <div>
            <label className="block text-[12px] font-medium text-[#A1A5B0] mb-1">Passkey</label>
            <input
              type="password"
              required
              minLength={1}
              autoComplete="current-password"
              value={passkey}
              onChange={(e) => setPasskey(e.target.value)}
              placeholder="Enter passkey"
              className="w-full h-9 px-3 text-[13px] font-mono bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5] placeholder:text-[#5E626E] focus:outline-none focus:border-[#2563EB]"
            />
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full h-9 bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white text-[13px] font-medium rounded-[4px] transition-colors"
          >
            {loading ? 'Verifying...' : 'Continue'}
          </button>
        </form>
      </div>
    </div>
  );
}
