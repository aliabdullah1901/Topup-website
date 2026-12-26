import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Copy, RefreshCw, ShieldAlert, ShieldCheck, X } from 'lucide-react';
import { apiFetch, ApiError, formatPkr } from '../../lib/api';
import type { CustomerRecord, WalletIntegritySummary } from '../../types/portal';

type ResealMode = 'SEAL_LIVE' | 'RESTORE_SNAPSHOT';

interface ResealPreview {
  customerId: string;
  customerType: 'REGULAR' | 'NON_REGULAR';
  mode: ResealMode;
  wouldChange: boolean;
  previousReason: string;
  beforeWalletMinor: number;
  afterWalletMinor: number;
  beforeUnpaidMinor: number;
  afterUnpaidMinor: number;
  beforeCreditLimitMinor: number;
  afterCreditLimitMinor: number;
  walletDriftMinor: number | null;
  unpaidGapMinor: number | null;
  beforeIntegrityVersion: number;
  afterIntegrityVersion: number;
  beforeWalletVersion: number;
  afterWalletVersion: number;
  expectedTargetMinor: number;
  targetField: 'unpaidLedgerBalance' | 'walletBalance';
  timestamp: string;
}

interface WalletIntegrityModalProps {
  customer: CustomerRecord;
  onClose: () => void;
  onNotify: (tone: 'success' | 'error', text: string) => void;
  onResealed: () => Promise<void> | void;
}

function formatSignedPkr(minor: number | null): string {
  if (minor === null || !Number.isFinite(minor)) return 'Unavailable';
  if (minor === 0) return formatPkr(0);
  const sign = minor > 0 ? '+' : '-';
  return `${sign}${formatPkr(Math.abs(minor))}`;
}

export function WalletIntegrityModal({
  customer,
  onClose,
  onNotify,
  onResealed,
}: WalletIntegrityModalProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [diagnostic, setDiagnostic] = useState<WalletIntegritySummary | null>(null);

  const [mode, setMode] = useState<ResealMode>('SEAL_LIVE');
  const [typedCustomerId, setTypedCustomerId] = useState('');
  const [expectedBalanceMinorStr, setExpectedBalanceMinorStr] = useState('');
  const [reason, setReason] = useState('');
  const [confirmed, setConfirmed] = useState(false);

  const [previewing, setPreviewing] = useState(false);
  const [preview, setPreview] = useState<ResealPreview | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const loadDiagnostic = useCallback(async () => {
    setLoading(true);
    setError(null);
    setPreview(null);
    setConfirmed(false);
    try {
      const res = await apiFetch<{ diagnostic: WalletIntegritySummary }>(
        `/api/v1/admin/wallets/${customer.id}/integrity`
      );
      setDiagnostic(res.diagnostic);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load wallet integrity diagnostic.');
    } finally {
      setLoading(false);
    }
  }, [customer.id]);

  useEffect(() => {
    loadDiagnostic();
  }, [loadDiagnostic]);

  const canRestoreSnapshot = Boolean(
    diagnostic &&
      diagnostic.hasSnapshot &&
      diagnostic.snapshotWalletMinor !== null &&
      diagnostic.snapshotUnpaidMinor !== null &&
      diagnostic.snapshotCreditLimitMinor !== null
  );

  const targetFieldLabel =
    diagnostic?.customerType === 'REGULAR' ? 'unpaidLedgerBalance' : 'walletBalance';

  const expectedTargetMinor = useMemo(() => {
    if (!diagnostic) return null;
    if (mode === 'RESTORE_SNAPSHOT') {
      if (!canRestoreSnapshot) return null;
      return diagnostic.customerType === 'REGULAR'
        ? diagnostic.snapshotUnpaidMinor
        : diagnostic.snapshotWalletMinor;
    }
    return diagnostic.customerType === 'REGULAR'
      ? diagnostic.liveUnpaidMinor
      : diagnostic.liveWalletMinor;
  }, [diagnostic, mode, canRestoreSnapshot]);

  const parsedExpectedMinor = useMemo(() => {
    const clean = expectedBalanceMinorStr.trim();
    if (!/^\d+$/.test(clean)) return null;
    const n = Number(clean);
    if (!Number.isSafeInteger(n) || n < 0) return null;
    return n;
  }, [expectedBalanceMinorStr]);

  const idMatches = typedCustomerId.trim() === customer.id;
  const expectedMatches =
    expectedTargetMinor !== null && parsedExpectedMinor === expectedTargetMinor;
  const reasonValid = reason.trim().length >= 10 && reason.trim().length <= 500;
  const canRunDryRun =
    Boolean(diagnostic && !diagnostic.isHealthy) &&
    idMatches &&
    expectedMatches &&
    reasonValid &&
    !previewing &&
    !submitting;
  const canCommit =
    canRunDryRun &&
    preview !== null &&
    preview.wouldChange &&
    preview.mode === mode &&
    preview.expectedTargetMinor === parsedExpectedMinor &&
    confirmed;

  function invalidatePreview() {
    setPreview(null);
    setConfirmed(false);
  }

  async function copyCustomerId() {
    try {
      await navigator.clipboard.writeText(customer.id);
      onNotify('success', 'Customer ID copied.');
    } catch {
      onNotify('error', 'Clipboard copy unavailable.');
    }
  }

  async function handleDryRun() {
    if (!canRunDryRun || parsedExpectedMinor === null) return;
    setPreviewing(true);
    setError(null);
    try {
      const res = await apiFetch<{ dryRun: true; preview: ResealPreview }>(
        `/api/v1/admin/wallets/${customer.id}/integrity/re-seal`,
        {
          method: 'POST',
          body: JSON.stringify({
            dryRun: true,
            targetCustomerId: typedCustomerId.trim(),
            expectedBalanceMinor: parsedExpectedMinor,
            mode,
            reason: reason.trim(),
          }),
        }
      );
      setPreview(res.preview);
      setConfirmed(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Dry-run preview failed.');
      setPreview(null);
    } finally {
      setPreviewing(false);
    }
  }

  async function handleConfirmReseal() {
    if (!canCommit || parsedExpectedMinor === null) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await apiFetch<{
        ok: true;
        dryRun: false;
        diagnostic: WalletIntegritySummary;
      }>(`/api/v1/admin/wallets/${customer.id}/integrity/re-seal`, {
        method: 'POST',
        body: JSON.stringify({
          dryRun: false,
          confirm: true,
          targetCustomerId: typedCustomerId.trim(),
          expectedBalanceMinor: parsedExpectedMinor,
          mode,
          reason: reason.trim(),
        }),
      });
      setDiagnostic(res.diagnostic);
      setPreview(null);
      setConfirmed(false);
      setTypedCustomerId('');
      setExpectedBalanceMinorStr('');
      setReason('');
      onNotify('success', `Wallet integrity re-sealed for ${customer.displayName}.`);
      await onResealed();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to re-seal wallet integrity.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4">
      <div className="w-full max-w-[560px] bg-[#131417] border border-[#22242A] rounded-[6px] p-5 max-h-[92vh] overflow-y-auto">
        <div className="flex items-start justify-between gap-3 mb-3">
          <div>
            <h3 className="text-[14px] font-semibold text-[#F4F4F5] flex items-center gap-2">
              {diagnostic?.isHealthy ? (
                <ShieldCheck className="w-4 h-4 text-[#4ADE80]" />
              ) : (
                <ShieldAlert className="w-4 h-4 text-[#F87171]" />
              )}
              Wallet Integrity Diagnostic & Re-Seal
            </h3>
            <p className="text-[12px] text-[#8E929E] mt-0.5">
              {customer.displayName} · {customer.customerType === 'REGULAR' ? 'Regular (Credit Ledger)' : 'Prepaid (Wallet)'}
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={loadDiagnostic}
              disabled={loading || submitting}
              className="h-7 px-2 text-[11px] text-[#A1A5B0] hover:text-[#F4F4F5] border border-[#22242A] rounded-[4px] inline-flex items-center gap-1"
            >
              <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            <button
              type="button"
              onClick={onClose}
              className="h-7 w-7 flex items-center justify-center text-[#8E929E] hover:text-[#F4F4F5]"
              aria-label="Close modal"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Scoped Customer ID */}
        <div className="mb-3 px-3 py-2 rounded-[4px] bg-[#0B0C0E] border border-[#22242A] flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-[10px] uppercase tracking-wider text-[#8E929E]">Scoped Customer ID</div>
            <div className="text-[12px] font-mono text-[#F4F4F5] truncate">{customer.id}</div>
          </div>
          <button
            type="button"
            onClick={copyCustomerId}
            className="h-7 px-2 text-[11px] text-[#A1A5B0] hover:text-[#F4F4F5] border border-[#22242A] rounded-[4px] inline-flex items-center gap-1 shrink-0"
          >
            <Copy className="w-3 h-3" />
            Copy ID
          </button>
        </div>

        {error && (
          <div className="mb-3 p-2.5 rounded-[4px] border border-[#EF4444]/40 bg-[#EF4444]/10 text-[12px] text-[#FCA5A5]">
            {error}
          </div>
        )}

        {loading ? (
          <div className="py-10 text-center text-[13px] text-[#8E929E]">Loading signed snapshot diagnostic...</div>
        ) : diagnostic ? (
          <div className="space-y-4">
            {/* 4 Key Metrics Grid */}
            <div className="grid grid-cols-2 gap-2.5">
              <div className="p-3 rounded-[4px] bg-[#0B0C0E] border border-[#22242A]">
                <div className="text-[11px] text-[#8E929E]">Live Unpaid</div>
                <div className="text-[15px] font-mono font-semibold text-[#F4F4F5] mt-0.5 tabular-nums">
                  {formatPkr(diagnostic.liveUnpaidMinor)}
                </div>
                <div className="text-[11px] font-mono text-[#6B7280] tabular-nums">
                  {diagnostic.liveUnpaidMinor} minor
                </div>
              </div>

              <div className="p-3 rounded-[4px] bg-[#0B0C0E] border border-[#22242A]">
                <div className="text-[11px] text-[#8E929E]">Signed Snapshot</div>
                <div className="text-[15px] font-mono font-semibold text-[#F4F4F5] mt-0.5 tabular-nums">
                  {diagnostic.snapshotUnpaidMinor !== null
                    ? formatPkr(diagnostic.snapshotUnpaidMinor)
                    : 'Missing'}
                </div>
                <div className="text-[11px] font-mono text-[#6B7280] tabular-nums">
                  {diagnostic.snapshotUnpaidMinor !== null
                    ? `${diagnostic.snapshotUnpaidMinor} minor`
                    : 'No readable snapshot'}
                </div>
              </div>

              <div
                className={`p-3 rounded-[4px] border ${
                  diagnostic.unpaidGapMinor !== 0
                    ? 'bg-[#EF4444]/10 border-[#EF4444]/40'
                    : 'bg-[#0B0C0E] border-[#22242A]'
                }`}
              >
                <div className="text-[11px] text-[#8E929E]">Gap (Live − Snapshot)</div>
                <div
                  className={`text-[15px] font-mono font-semibold mt-0.5 tabular-nums ${
                    diagnostic.unpaidGapMinor !== 0 ? 'text-[#F87171]' : 'text-[#4ADE80]'
                  }`}
                >
                  {formatSignedPkr(diagnostic.unpaidGapMinor)}
                </div>
                <div className="text-[11px] font-mono text-[#6B7280] tabular-nums">
                  {diagnostic.unpaidGapMinor !== null ? `${diagnostic.unpaidGapMinor} minor` : '—'}
                </div>
              </div>

              <div
                className={`p-3 rounded-[4px] border ${
                  diagnostic.walletDriftMinor !== 0
                    ? 'bg-[#EF4444]/10 border-[#EF4444]/40'
                    : 'bg-[#0B0C0E] border-[#22242A]'
                }`}
              >
                <div className="text-[11px] text-[#8E929E]">Wallet Drift</div>
                <div
                  className={`text-[15px] font-mono font-semibold mt-0.5 tabular-nums ${
                    diagnostic.walletDriftMinor !== 0 ? 'text-[#F87171]' : 'text-[#4ADE80]'
                  }`}
                >
                  {formatSignedPkr(diagnostic.walletDriftMinor)}
                </div>
                <div className="text-[11px] font-mono text-[#6B7280] tabular-nums">
                  Live {formatPkr(diagnostic.liveWalletMinor)}
                </div>
              </div>
            </div>

            {/* Metadata strip */}
            <div className="px-3 py-2 rounded-[4px] bg-[#0F1013] border border-[#22242A] grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] font-mono">
              <div>
                <span className="text-[#8E929E] block font-sans">Status</span>
                <span className={diagnostic.isHealthy ? 'text-[#4ADE80]' : 'text-[#F87171]'}>
                  {diagnostic.reason}
                </span>
              </div>
              <div>
                <span className="text-[#8E929E] block font-sans">HMAC</span>
                <span className={diagnostic.hmacValid ? 'text-[#4ADE80]' : 'text-[#F87171]'}>
                  {diagnostic.hmacValid ? 'VALID' : 'INVALID'}
                </span>
              </div>
              <div>
                <span className="text-[#8E929E] block font-sans">Integrity Ver</span>
                <span className="text-[#F4F4F5]">v{diagnostic.integrityVersion}</span>
              </div>
              <div>
                <span className="text-[#8E929E] block font-sans">Wallet Ver</span>
                <span className="text-[#F4F4F5]">v{diagnostic.walletVersion}</span>
              </div>
            </div>

            {diagnostic.isHealthy ? (
              <div className="p-3 rounded-[4px] border border-[#22C55E]/30 bg-[#22C55E]/10 flex items-center gap-2 text-[12px] text-[#86EFAC]">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                Wallet integrity is healthy and HMAC-verified. Normal payments and ledger settlement are unlocked.
              </div>
            ) : (
              <div className="space-y-3 pt-2 border-t border-[#22242A]">
                <div className="flex items-start gap-2 p-2.5 rounded-[4px] border border-[#F59E0B]/30 bg-[#F59E0B]/10 text-[12px] text-[#FDE68A]">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>
                    Confirm in Orders whether the disputed balance is real before re-sealing. This action is scoped strictly to this single customer and logged permanently.
                  </span>
                </div>

                {/* Mode selector */}
                <div>
                  <label className="block text-[12px] text-[#A1A5B0] mb-1.5">Resolution Mode</label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setMode('SEAL_LIVE');
                        invalidatePreview();
                      }}
                      className={`p-2.5 text-left rounded-[4px] border text-[12px] ${
                        mode === 'SEAL_LIVE'
                          ? 'border-[#2563EB] bg-[#2563EB]/15 text-[#F4F4F5]'
                          : 'border-[#22242A] bg-[#0B0C0E] text-[#8E929E]'
                      }`}
                    >
                      <div className="font-medium">Keep Live Balance & Re-Seal</div>
                      <div className="text-[11px] font-mono mt-0.5 opacity-80">
                        Target:{' '}
                        {formatPkr(
                          diagnostic.customerType === 'REGULAR'
                            ? diagnostic.liveUnpaidMinor
                            : diagnostic.liveWalletMinor
                        )}
                      </div>
                    </button>
                    <button
                      type="button"
                      disabled={!canRestoreSnapshot}
                      onClick={() => {
                        setMode('RESTORE_SNAPSHOT');
                        invalidatePreview();
                      }}
                      className={`p-2.5 text-left rounded-[4px] border text-[12px] disabled:opacity-40 disabled:cursor-not-allowed ${
                        mode === 'RESTORE_SNAPSHOT'
                          ? 'border-[#F59E0B] bg-[#F59E0B]/15 text-[#F4F4F5]'
                          : 'border-[#22242A] bg-[#0B0C0E] text-[#8E929E]'
                      }`}
                    >
                      <div className="font-medium">Restore Signed Snapshot</div>
                      <div className="text-[11px] font-mono mt-0.5 opacity-80">
                        {canRestoreSnapshot
                          ? `Target: ${formatPkr(
                              diagnostic.customerType === 'REGULAR'
                                ? diagnostic.snapshotUnpaidMinor!
                                : diagnostic.snapshotWalletMinor!
                            )}`
                          : 'Snapshot unavailable'}
                      </div>
                    </button>
                  </div>
                </div>

                {/* Confirmation Inputs */}
                <div>
                  <label className="block text-[12px] text-[#A1A5B0] mb-1">
                    Type exact Customer ID to confirm scope
                  </label>
                  <input
                    type="text"
                    value={typedCustomerId}
                    onChange={(e) => {
                      setTypedCustomerId(e.target.value);
                      invalidatePreview();
                    }}
                    placeholder={customer.id}
                    className={`w-full h-9 px-3 text-[12px] font-mono bg-[#0B0C0E] border rounded-[4px] text-[#F4F4F5] ${
                      typedCustomerId && !idMatches ? 'border-[#EF4444]' : 'border-[#22242A]'
                    }`}
                  />
                </div>

                <div>
                  <label className="block text-[12px] text-[#A1A5B0] mb-1">
                    Confirm exact target <span className="font-mono text-[#D4D6DC]">{targetFieldLabel}</span> in minor units
                    {expectedTargetMinor !== null && (
                      <span className="text-[#8E929E] font-mono">
                        {' '}
                        (expected: {expectedTargetMinor} = {formatPkr(expectedTargetMinor)})
                      </span>
                    )}
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={expectedBalanceMinorStr}
                    onChange={(e) => {
                      setExpectedBalanceMinorStr(e.target.value);
                      invalidatePreview();
                    }}
                    placeholder={expectedTargetMinor !== null ? String(expectedTargetMinor) : '0'}
                    className={`w-full h-9 px-3 text-[12px] font-mono bg-[#0B0C0E] border rounded-[4px] text-[#F4F4F5] ${
                      expectedBalanceMinorStr && !expectedMatches ? 'border-[#EF4444]' : 'border-[#22242A]'
                    }`}
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-[12px] text-[#A1A5B0]">
                      Audit Reason (mandatory, min 10 chars)
                    </label>
                    <span className={`text-[11px] font-mono ${reasonValid ? 'text-[#4ADE80]' : 'text-[#8E929E]'}`}>
                      {reason.trim().length}/500
                    </span>
                  </div>
                  <textarea
                    rows={2}
                    maxLength={500}
                    value={reason}
                    onChange={(e) => {
                      setReason(e.target.value);
                      invalidatePreview();
                    }}
                    placeholder="e.g. Verified 3rd 60 UC order delivered; sealing live PKR 2,380 unpaid balance."
                    className="w-full px-3 py-2 text-[12px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5] resize-none"
                  />
                  <p className="text-[11px] text-[#6B7280] mt-1">
                    Saved in the immutable audit log only. Free-text reason is never sent to Discord.
                  </p>
                </div>

                {/* Dry-run preview box */}
                {preview && (
                  <div className="p-3 rounded-[4px] border border-[#2563EB]/40 bg-[#2563EB]/10 text-[12px] space-y-1.5">
                    <div className="font-semibold text-[#93C5FD]">Dry-Run Preview (No Changes Written Yet)</div>
                    <div className="font-mono text-[11px] text-[#E4E4E7] grid grid-cols-1 sm:grid-cols-2 gap-1">
                      <div>Unpaid: {formatPkr(preview.beforeUnpaidMinor)} → {formatPkr(preview.afterUnpaidMinor)}</div>
                      <div>Wallet: {formatPkr(preview.beforeWalletMinor)} → {formatPkr(preview.afterWalletMinor)}</div>
                      <div>Integrity Ver: v{preview.beforeIntegrityVersion} → v{preview.afterIntegrityVersion}</div>
                      <div>Mode: {preview.mode}</div>
                    </div>
                    <label className="flex items-start gap-2 pt-1.5 text-[12px] text-[#E4E4E7] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={confirmed}
                        onChange={(e) => setConfirmed(e.target.checked)}
                        className="mt-0.5"
                      />
                      <span>
                        I verified this exact customer and confirm re-sealing wallet integrity with the previewed values.
                      </span>
                    </label>
                  </div>
                )}

                <div className="pt-2 flex flex-wrap justify-end gap-2">
                  <button
                    type="button"
                    onClick={onClose}
                    disabled={submitting}
                    className="h-8 px-3 text-[12px] text-[#A1A5B0] border border-[#22242A] rounded-[4px]"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={handleDryRun}
                    disabled={!canRunDryRun}
                    className="h-8 px-3 text-[12px] font-medium border border-[#2563EB]/50 text-[#93C5FD] hover:bg-[#2563EB]/10 rounded-[4px] disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    {previewing ? 'Previewing...' : 'Preview Dry-Run'}
                  </button>
                  <button
                    type="button"
                    onClick={handleConfirmReseal}
                    disabled={!canCommit}
                    className="h-8 px-4 text-[12px] font-medium bg-[#DC2626] hover:bg-[#B91C1C] text-white rounded-[4px] disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    {submitting ? 'Re-Sealing...' : 'Confirm & Re-Seal Integrity'}
                  </button>
                </div>
              </div>
            )}

            {diagnostic.isHealthy && (
              <div className="flex justify-end pt-1">
                <button
                  type="button"
                  onClick={onClose}
                  className="h-8 px-4 text-[12px] font-medium bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-[4px]"
                >
                  Close
                </button>
              </div>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}
