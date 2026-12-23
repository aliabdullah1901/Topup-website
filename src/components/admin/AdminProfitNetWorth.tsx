import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  Plus,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  TrendingUp,
  Wallet,
  X,
} from 'lucide-react';
import { apiFetch, ApiError, formatTimestamp } from '../../lib/api';
import type {
  AdminPackage,
  NetWorthSummary,
  ProfitSourceFilter,
  ProfitSummaryResponse,
} from '../../types/portal';
import { PlaceDirectOrderModal } from './PlaceDirectOrderModal';

interface AdminProfitNetWorthProps {
  onNotify: (tone: 'success' | 'error', text: string) => void;
}

type WorthModal = 'closed' | 'baseline' | 'adjust';

function fmtPkr(val: number): string {
  return `Rs. ${Number(val || 0).toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  })}`;
}

function fmtUsdt(val: number): string {
  return `$${Number(val || 0).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function fmtShortDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '—';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

export function AdminProfitNetWorth({ onNotify }: AdminProfitNetWorthProps) {
  const [source, setSource] = useState<ProfitSourceFilter>('all');
  const [profit, setProfit] = useState<ProfitSummaryResponse | null>(null);
  const [netWorth, setNetWorth] = useState<NetWorthSummary | null>(null);
  const [packages, setPackages] = useState<AdminPackage[]>([]);
  const [loading, setLoading] = useState(true);

  // Inline USD/PKR rate editor
  const [rateInput, setRateInput] = useState('292');
  const [savingRate, setSavingRate] = useState(false);

  // Reset tracking confirmation
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);
  const [resettingTracking, setResettingTracking] = useState(false);

  const [directModalOpen, setDirectModalOpen] = useState(false);
  const [worthModal, setWorthModal] = useState<WorthModal>('closed');
  const [submitting, setSubmitting] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  // Cash Baseline form (no Binance USDT field — Supplier API USDT is live)
  const [baseCashPkr, setBaseCashPkr] = useState('');
  const [baseNote, setBaseNote] = useState('');

  // Adjust cash form
  const [adjDir, setAdjDir] = useState<'ADD' | 'SUBTRACT'>('ADD');
  const [adjAmount, setAdjAmount] = useState('');
  const [adjNote, setAdjNote] = useState('');
  const [adjOverride, setAdjOverride] = useState(false);

  const loadAll = useCallback(
    async (src: ProfitSourceFilter = source) => {
      setLoading(true);
      try {
        const [profitRes, worthRes, pkgRes] = await Promise.all([
          apiFetch<ProfitSummaryResponse>(`/api/v1/admin/profit/summary?source=${src}`),
          apiFetch<NetWorthSummary>('/api/v1/admin/net-worth'),
          apiFetch<{ packages: AdminPackage[] }>('/api/v1/admin/packages'),
        ]);
        setProfit(profitRes);
        setNetWorth(worthRes);
        setRateInput(String(worthRes.usdToPkrRate ?? profitRes.usdToPkrRate ?? 292));
        setPackages(pkgRes.packages || []);
      } catch (err) {
        onNotify('error', err instanceof ApiError ? err.message : 'Failed to load profit & net worth.');
      } finally {
        setLoading(false);
      }
    },
    [onNotify, source]
  );

  useEffect(() => {
    loadAll(source);
  }, [loadAll, source]);

  async function handleSaveRate() {
    const parsed = Number(rateInput);
    if (!Number.isFinite(parsed) || parsed < 1 || parsed > 5000) {
      onNotify('error', 'Enter a valid USD/PKR rate between 1 and 5000.');
      return;
    }
    setSavingRate(true);
    try {
      await apiFetch('/api/v1/admin/pricing/settings', {
        method: 'PATCH',
        body: JSON.stringify({ usdToPkrRate: Number(parsed.toFixed(2)) }),
      });
      onNotify('success', `Saved USD/PKR rate: ${Number(parsed.toFixed(2))}. Past order snapshots were not changed.`);
      await loadAll(source);
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Failed to save USD/PKR rate.');
    } finally {
      setSavingRate(false);
    }
  }

  async function handleResetTrackingFromNow() {
    setResettingTracking(true);
    try {
      await apiFetch('/api/v1/admin/pricing/settings', {
        method: 'PATCH',
        body: JSON.stringify({ resetProfitTrackingFromNow: true }),
      });
      setConfirmResetOpen(false);
      onNotify('success', 'Profit tracking reset to start fresh from now.');
      await loadAll(source);
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Failed to reset profit tracking.');
    } finally {
      setResettingTracking(false);
    }
  }

  function openBaselineModal() {
    setModalError(null);
    setBaseCashPkr(String(netWorth?.cashLedgerPkr ?? 0));
    setBaseNote('');
    setWorthModal('baseline');
  }

  function openAdjustModal() {
    setModalError(null);
    setAdjDir('ADD');
    setAdjAmount('');
    setAdjNote('');
    setAdjOverride(false);
    setWorthModal('adjust');
  }

  async function submitBaseline(e: FormEvent) {
    e.preventDefault();
    setModalError(null);
    const cashLedgerPkr = Number(baseCashPkr);
    if (!Number.isFinite(cashLedgerPkr) || cashLedgerPkr < 0) {
      setModalError('Enter a valid non-negative PKR cash amount.');
      return;
    }
    setSubmitting(true);
    try {
      await apiFetch<NetWorthSummary>('/api/v1/admin/net-worth/baseline', {
        method: 'POST',
        body: JSON.stringify({ cashLedgerPkr, otherPkr: 0, note: baseNote.trim() }),
      });
      setWorthModal('closed');
      onNotify('success', 'Starting cash baseline saved.');
      await loadAll(source);
    } catch (err) {
      setModalError(err instanceof ApiError ? err.message : 'Failed to save cash baseline.');
    } finally {
      setSubmitting(false);
    }
  }

  async function submitAdjust(e: FormEvent) {
    e.preventDefault();
    setModalError(null);
    const amountPkr = Number(adjAmount);
    if (!Number.isFinite(amountPkr) || amountPkr <= 0) {
      setModalError('Enter a positive PKR amount.');
      return;
    }
    if (adjNote.trim().length < 2) {
      setModalError('Enter a short reason for this cash adjustment.');
      return;
    }
    setSubmitting(true);
    try {
      await apiFetch<NetWorthSummary>('/api/v1/admin/net-worth/adjust', {
        method: 'POST',
        body: JSON.stringify({
          direction: adjDir,
          amountPkr,
          note: adjNote.trim(),
          allowOverride: adjOverride,
        }),
      });
      setWorthModal('closed');
      onNotify('success', 'Cash in hand adjusted.');
      await loadAll(source);
    } catch (err) {
      setModalError(err instanceof ApiError ? err.message : 'Failed to adjust cash.');
    } finally {
      setSubmitting(false);
    }
  }

  const activeRate = netWorth?.usdToPkrRate ?? profit?.usdToPkrRate ?? 292;
  const rateDirty = Number(rateInput) !== activeRate && rateInput.trim() !== '';
  const apiBreakdownParts: string[] = [];
  if (netWorth?.apiBalanceBreakdown) {
    if (netWorth.apiBalanceBreakdown.ragner !== null) {
      apiBreakdownParts.push(`Ragner $${netWorth.apiBalanceBreakdown.ragner.toFixed(2)}`);
    }
    if (netWorth.apiBalanceBreakdown.th !== null) {
      apiBreakdownParts.push(`TH $${netWorth.apiBalanceBreakdown.th.toFixed(2)}`);
    }
    if (netWorth.apiBalanceBreakdown.gorib !== null) {
      apiBreakdownParts.push(`GORIB $${netWorth.apiBalanceBreakdown.gorib.toFixed(2)}`);
    }
  }

  return (
    <div className="space-y-6 overflow-x-hidden">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[16px] font-semibold text-[#F4F4F5]">Profit &amp; Net Worth</h2>
          <p className="text-[12px] text-[#8E929E] mt-0.5">
            Live Supplier API balance + Cash in Hand · Tracked profit only
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => loadAll(source)}
            className="h-9 px-3 text-[12px] text-[#A1A5B0] hover:text-[#F4F4F5] border border-[#22242A] bg-[#131417] rounded-[4px] flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => setDirectModalOpen(true)}
            className="h-9 px-3.5 text-[12px] font-medium bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-[4px] flex items-center gap-1.5"
          >
            <Plus className="w-3.5 h-3.5" />
            Place Direct Order
          </button>
        </div>
      </div>

      {/* SIMPLIFIED 4-CARD NET WORTH OVERVIEW */}
      <section className="bg-[#131417] border border-[#22242A] rounded-[6px] overflow-hidden">
        <div className="px-4 py-3.5 border-b border-[#22242A] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Wallet className="w-4 h-4 text-[#60A5FA]" />
            <h3 className="text-[14px] font-semibold text-[#F4F4F5]">Net Worth Overview</h3>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={openBaselineModal}
              className="h-8 px-3 text-[12px] text-[#D4D6DC] hover:text-white border border-[#22242A] bg-[#0B0C0E] rounded-[4px]"
            >
              Set Cash Baseline
            </button>
            <button
              type="button"
              onClick={openAdjustModal}
              className="h-8 px-3 text-[12px] text-[#93C5FD] border border-[#2563EB]/45 bg-[#2563EB]/12 hover:bg-[#2563EB]/20 rounded-[4px] flex items-center gap-1.5"
            >
              <SlidersHorizontal className="w-3 h-3" />
              Adjust Cash
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-[#22242A]">
          {/* 1. Total Net Worth (PKR) */}
          <div className="p-4">
            <div className="text-[11px] font-medium text-[#8E929E] uppercase tracking-wider">
              Total Net Worth (PKR)
            </div>
            <div className="text-[22px] font-semibold text-[#F4F4F5] font-mono tabular-nums mt-1">
              {netWorth ? fmtPkr(netWorth.totalPkr) : '—'}
            </div>
            <div className="text-[11px] text-[#8E929E] font-mono tabular-nums mt-1">
              {netWorth ? `≈ ${fmtUsdt(netWorth.totalUsdtEquivalent)} total` : 'API USDT × Rate + Cash'}
            </div>
          </div>

          {/* 2. API USDT Balance (from Supplier APIs) */}
          <div className="p-4">
            <div className="text-[11px] font-medium text-[#8E929E] uppercase tracking-wider">
              API USDT Balance
            </div>
            <div className="text-[22px] font-semibold text-[#93C5FD] font-mono tabular-nums mt-1">
              {netWorth ? fmtUsdt(netWorth.apiUsdtBalance) : '—'}
            </div>
            <div className="text-[11px] text-[#8E929E] font-mono tabular-nums mt-1">
              ≈ {netWorth ? fmtPkr(netWorth.apiUsdtPkr) : '—'}
            </div>
            {apiBreakdownParts.length > 0 && (
              <div className="text-[10.5px] text-[#71717A] mt-1 break-words">
                {apiBreakdownParts.join(' · ')}
              </div>
            )}
          </div>

          {/* 3. Cash in Hand (PKR) */}
          <div className="p-4">
            <div className="text-[11px] font-medium text-[#8E929E] uppercase tracking-wider">
              Cash in Hand (PKR)
            </div>
            <div className="text-[22px] font-semibold text-[#4ADE80] font-mono tabular-nums mt-1">
              {netWorth ? fmtPkr(netWorth.cashLedgerPkr) : '—'}
            </div>
            <div className="text-[11px] text-[#8E929E] mt-1">
              Approved deposits &amp; external direct orders
            </div>
          </div>

          {/* 4. Inline USD / PKR Rate Editor */}
          <div className="p-4">
            <label
              htmlFor="inline-usd-pkr-rate"
              className="block text-[11px] font-medium text-[#8E929E] uppercase tracking-wider"
            >
              USD / PKR Rate
            </label>
            <div className="flex items-center gap-2 mt-1.5">
              <input
                id="inline-usd-pkr-rate"
                type="number"
                step="0.1"
                min="1"
                max="5000"
                value={rateInput}
                onChange={(e) => setRateInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleSaveRate();
                  }
                }}
                className="w-full min-w-0 h-9 px-2.5 text-[15px] font-semibold font-mono tabular-nums bg-[#0B0C0E] border border-[#2A2D35] rounded-[4px] text-[#F4F4F5] focus:outline-none focus:border-[#2563EB]"
              />
              <button
                type="button"
                disabled={savingRate}
                onClick={handleSaveRate}
                className={`h-9 px-3 text-[12px] font-medium rounded-[4px] shrink-0 whitespace-nowrap disabled:opacity-50 ${
                  rateDirty
                    ? 'bg-[#2563EB] hover:bg-[#1D4ED8] text-white'
                    : 'bg-[#1D2026] hover:bg-[#272B33] text-[#E4E4E7] border border-[#2A2D35]'
                }`}
              >
                {savingRate ? 'Saving…' : 'Save Rate'}
              </button>
            </div>
            <div className="text-[11px] text-[#71717A] mt-1.5">
              Updates live value &amp; suggestions only
            </div>
          </div>
        </div>

        {netWorth && netWorth.recentSnapshots.length > 0 && (
          <div className="border-t border-[#22242A] px-4 py-3 bg-[#0F1013]">
            <div className="text-[11px] font-medium text-[#8E929E] uppercase tracking-wider mb-2">
              Recent Cash Events
            </div>
            <div className="space-y-1.5 max-h-44 overflow-y-auto pr-1">
              {netWorth.recentSnapshots.slice(0, 8).map((snap) => (
                <div
                  key={snap.id}
                  className="flex flex-wrap items-center justify-between gap-2 text-[12px] py-1 border-b border-[#1D1F25] last:border-b-0"
                >
                  <div className="min-w-0 flex items-center gap-2">
                    <span className="font-mono text-[10.5px] text-[#A1A5B0]">
                      {snap.eventType.replace(/_/g, ' ')}
                    </span>
                    <span className="text-[#D4D6DC] truncate max-w-[280px]">{snap.note || '—'}</span>
                  </div>
                  <div className="flex items-center gap-3 font-mono tabular-nums shrink-0">
                    <span className={snap.deltaPkr >= 0 ? 'text-[#4ADE80]' : 'text-[#FCA5A5]'}>
                      {snap.deltaPkr >= 0 ? '+' : ''}
                      {fmtPkr(snap.deltaPkr)}
                    </span>
                    <span className="text-[11px] text-[#8E929E]">{formatTimestamp(snap.createdAt)}</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* PROFIT SUMMARY SECTION */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-[#4ADE80]" />
              <h3 className="text-[14px] font-semibold text-[#F4F4F5]">Profit Reports</h3>
            </div>
            <p className="text-[11.5px] text-[#8E929E] mt-0.5">
              Tracking since{' '}
              <span className="text-[#D4D6DC] font-medium">
                {fmtShortDate(profit?.profitTrackingStartAt)}
              </span>{' '}
              · Completed orders with tracked cost only
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {!confirmResetOpen ? (
              <button
                type="button"
                onClick={() => setConfirmResetOpen(true)}
                className="h-8 px-2.5 text-[11.5px] text-[#A1A5B0] hover:text-[#F4F4F5] border border-[#22242A] bg-[#131417] rounded-[4px] inline-flex items-center gap-1.5"
              >
                <RotateCcw className="w-3 h-3" />
                Start Fresh From Now
              </button>
            ) : (
              <div className="inline-flex items-center gap-1.5 bg-[#211A0E] border border-[#F59E0B]/40 rounded-[4px] px-2 py-1">
                <span className="text-[11px] text-[#FCD34D]">Reset cutoff to now?</span>
                <button
                  type="button"
                  disabled={resettingTracking}
                  onClick={handleResetTrackingFromNow}
                  className="h-6 px-2 text-[11px] font-medium bg-[#D97706] hover:bg-[#B45309] text-white rounded-[3px] disabled:opacity-50"
                >
                  {resettingTracking ? 'Resetting…' : 'Confirm'}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmResetOpen(false)}
                  className="h-6 px-2 text-[11px] text-[#A1A5B0] hover:text-white"
                >
                  Cancel
                </button>
              </div>
            )}

            <div className="inline-flex items-center bg-[#131417] border border-[#22242A] rounded-[4px] p-0.5 overflow-x-auto max-w-full">
              {(
                [
                  { id: 'all', label: 'All Orders' },
                  { id: 'user', label: 'Resellers' },
                  { id: 'direct', label: 'Direct' },
                ] as Array<{ id: ProfitSourceFilter; label: string }>
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setSource(opt.id)}
                  className={`px-3 py-1.5 text-[12px] font-medium rounded-[3px] whitespace-nowrap transition-colors ${
                    source === opt.id
                      ? 'bg-[#2563EB] text-white'
                      : 'text-[#A1A5B0] hover:text-[#F4F4F5]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {(
            [
              { label: 'Today', data: profit?.today },
              { label: 'Last 7 Days', data: profit?.last7Days },
              { label: 'This Month', data: profit?.thisMonth },
              { label: 'Since Tracking Start', data: profit?.allTime },
            ] as const
          ).map((card) => (
            <div key={card.label} className="bg-[#131417] border border-[#22242A] rounded-[6px] p-4">
              <div className="text-[11px] font-medium text-[#8E929E] uppercase tracking-wider">
                {card.label}
              </div>
              <div
                className={`text-[21px] font-semibold font-mono tabular-nums mt-1 ${
                  (card.data?.netProfitPkr ?? 0) >= 0 ? 'text-[#4ADE80]' : 'text-[#FCA5A5]'
                }`}
              >
                {card.data ? fmtPkr(card.data.netProfitPkr) : '—'}
              </div>
              <div className="text-[11px] text-[#8E929E] font-mono tabular-nums mt-1.5 space-y-0.5">
                <div>
                  Rev {card.data ? fmtPkr(card.data.totalRevenuePkr) : '—'} · Cost{' '}
                  {card.data ? fmtPkr(card.data.totalCostPkr) : '—'}
                </div>
                <div>{card.data?.orderCount ?? 0} tracked orders</div>
              </div>
            </div>
          ))}
        </div>

        {profit && profit.excludedLegacyCount > 0 && (
          <p className="text-[11.5px] text-[#71717A] px-1">
            {profit.excludedLegacyCount} older / zero-cost completed{' '}
            {profit.excludedLegacyCount === 1 ? 'order is' : 'orders are'} excluded so profit figures stay accurate.
          </p>
        )}

        {/* Per-Pack Breakdown (valid real products only — no Unknown Pack rows) */}
        <div className="bg-[#131417] border border-[#22242A] rounded-[6px] overflow-hidden">
          <div className="px-4 py-3 border-b border-[#22242A]">
            <h4 className="text-[13px] font-semibold text-[#F4F4F5]">Per-Pack Profit Breakdown</h4>
          </div>

          {/* Desktop Table */}
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#22242A] text-[11px] font-medium text-[#8E929E]">
                  <th className="py-2.5 px-4">Pack</th>
                  <th className="py-2.5 px-3 text-right">Units Sold</th>
                  <th className="py-2.5 px-3 text-right">Revenue (PKR)</th>
                  <th className="py-2.5 px-3 text-right">Cost (PKR)</th>
                  <th className="py-2.5 px-3 text-right">Total Profit</th>
                  <th className="py-2.5 px-4 text-right">Avg / Pack</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#22242A] text-[13px]">
                {loading && !profit ? (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-[#8E929E]">
                      Loading profit breakdown...
                    </td>
                  </tr>
                ) : !profit || profit.perPack.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-[#8E929E]">
                      No tracked pack orders since {fmtShortDate(profit?.profitTrackingStartAt)} yet.
                    </td>
                  </tr>
                ) : (
                  profit.perPack.map((row) => (
                    <tr key={row.packageId} className="hover:bg-[#1A1C21]">
                      <td className="py-2.5 px-4 font-medium text-[#F4F4F5]">{row.packageName}</td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#D4D6DC]">
                        {row.unitsSold}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#D4D6DC]">
                        {fmtPkr(row.totalRevenuePkr)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#8E929E]">
                        {fmtPkr(row.totalCostPkr)}
                      </td>
                      <td
                        className={`py-2.5 px-3 text-right font-mono tabular-nums font-medium ${
                          row.totalProfitPkr >= 0 ? 'text-[#4ADE80]' : 'text-[#FCA5A5]'
                        }`}
                      >
                        {fmtPkr(row.totalProfitPkr)}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums text-[#93C5FD]">
                        {fmtPkr(row.avgProfitPerPackPkr)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {/* Mobile Cards */}
          <div className="md:hidden divide-y divide-[#22242A]">
            {loading && !profit ? (
              <div className="py-8 text-center text-[13px] text-[#8E929E]">Loading profit breakdown...</div>
            ) : !profit || profit.perPack.length === 0 ? (
              <div className="py-8 text-center text-[13px] text-[#8E929E]">
                No tracked pack orders since {fmtShortDate(profit?.profitTrackingStartAt)} yet.
              </div>
            ) : (
              profit.perPack.map((row) => (
                <div key={row.packageId} className="p-3.5 space-y-1.5">
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-[13px] font-medium text-[#F4F4F5]">{row.packageName}</span>
                    <span
                      className={`text-[13px] font-mono tabular-nums font-semibold shrink-0 ${
                        row.totalProfitPkr >= 0 ? 'text-[#4ADE80]' : 'text-[#FCA5A5]'
                      }`}
                    >
                      {fmtPkr(row.totalProfitPkr)}
                    </span>
                  </div>
                  <div className="text-[11px] font-mono tabular-nums text-[#8E929E]">
                    {row.unitsSold} sold · Rev {fmtPkr(row.totalRevenuePkr)} · Cost {fmtPkr(row.totalCostPkr)} · Avg {fmtPkr(row.avgProfitPerPackPkr)}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </section>

      {/* Direct Order Modal */}
      <PlaceDirectOrderModal
        open={directModalOpen}
        packages={packages}
        onClose={() => setDirectModalOpen(false)}
        onSuccess={(msg) => {
          onNotify('success', msg);
          loadAll(source);
        }}
        onError={(msg) => onNotify('error', msg)}
      />

      {/* Net Worth Action Modals */}
      {worthModal !== 'closed' && (
        <div
          className="fixed inset-0 z-50 bg-black/75 flex items-end sm:items-center justify-center sm:p-4"
          onClick={() => setWorthModal('closed')}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-[440px] bg-[#131417] border border-[#22242A] rounded-t-[10px] sm:rounded-[8px] overflow-hidden"
          >
            <div className="px-4 py-3 border-b border-[#22242A] flex items-center justify-between">
              <h3 className="text-[14px] font-semibold text-[#F4F4F5]">
                {worthModal === 'baseline' ? 'Set Cash Baseline' : 'Adjust Cash in Hand'}
              </h3>
              <button
                type="button"
                onClick={() => setWorthModal('closed')}
                className="w-8 h-8 flex items-center justify-center text-[#8E929E] hover:text-[#F4F4F5]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {worthModal === 'baseline' && (
              <form onSubmit={submitBaseline} className="p-4 space-y-3">
                {modalError && (
                  <div className="px-3 py-2 text-[12px] text-[#FCA5A5] bg-[#261414]/70 border border-[#EF4444]/40 rounded-[4px]">
                    {modalError}
                  </div>
                )}
                <p className="text-[12px] text-[#8E929E]">
                  Your Supplier API USDT balance is pulled automatically. Set only your starting cash in hand below.
                </p>
                <div>
                  <label className="block text-[12px] text-[#A1A5B0] mb-1">Starting Cash in Hand (PKR)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={baseCashPkr}
                    onChange={(e) => setBaseCashPkr(e.target.value)}
                    className="w-full h-10 px-3 text-[13px] font-mono bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
                  />
                </div>
                <div>
                  <label className="block text-[12px] text-[#A1A5B0] mb-1">Note (optional)</label>
                  <input
                    type="text"
                    value={baseNote}
                    onChange={(e) => setBaseNote(e.target.value)}
                    placeholder="Opening cash balance"
                    className="w-full h-10 px-3 text-[13px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
                  />
                </div>
                <div className="pt-2 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setWorthModal('closed')}
                    className="h-9 px-3 text-[12px] text-[#A1A5B0] border border-[#22242A] rounded-[4px]"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={submitting}
                    className="h-9 px-4 text-[12px] font-medium bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-[4px] disabled:opacity-50"
                  >
                    {submitting ? 'Saving…' : 'Save Cash Baseline'}
                  </button>
                </div>
              </form>
            )}

            {worthModal === 'adjust' && (
              <form onSubmit={submitAdjust} className="p-4 space-y-3">
                {modalError && (
                  <div className="px-3 py-2 text-[12px] text-[#FCA5A5] bg-[#261414]/70 border border-[#EF4444]/40 rounded-[4px]">
                    {modalError}
                  </div>
                )}
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setAdjDir('ADD')}
                    className={`h-9 text-[12px] font-medium rounded-[4px] border ${
                      adjDir === 'ADD'
                        ? 'border-[#22C55E]/50 bg-[#22C55E]/15 text-[#4ADE80]'
                        : 'border-[#22242A] bg-[#0B0C0E] text-[#8E929E]'
                    }`}
                  >
                    + Add Cash
                  </button>
                  <button
                    type="button"
                    onClick={() => setAdjDir('SUBTRACT')}
                    className={`h-9 text-[12px] font-medium rounded-[4px] border ${
                      adjDir === 'SUBTRACT'
                        ? 'border-[#EF4444]/50 bg-[#EF4444]/15 text-[#FCA5A5]'
                        : 'border-[#22242A] bg-[#0B0C0E] text-[#8E929E]'
                    }`}
                  >
                    − Subtract Cash
                  </button>
                </div>
                <div>
                  <label className="block text-[12px] text-[#A1A5B0] mb-1">Amount (PKR)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="1"
                    value={adjAmount}
                    onChange={(e) => setAdjAmount(e.target.value)}
                    className="w-full h-10 px-3 text-[13px] font-mono bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
                  />
                </div>
                <div>
                  <label className="block text-[12px] text-[#A1A5B0] mb-1">Reason (required)</label>
                  <input
                    type="text"
                    value={adjNote}
                    onChange={(e) => setAdjNote(e.target.value)}
                    placeholder="e.g. Owner withdrawal / supplier top-up"
                    className="w-full h-10 px-3 text-[13px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
                  />
                </div>
                {adjDir === 'SUBTRACT' && (
                  <label className="flex items-center gap-2 text-[12px] text-[#8E929E]">
                    <input
                      type="checkbox"
                      checked={adjOverride}
                      onChange={(e) => setAdjOverride(e.target.checked)}
                      className="accent-[#2563EB]"
                    />
                    Allow override if amount exceeds current cash in hand
                  </label>
                )}
                <div className="pt-2 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setWorthModal('closed')}
                    className="h-9 px-3 text-[12px] text-[#A1A5B0] border border-[#22242A] rounded-[4px]"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={submitting}
                    className="h-9 px-4 text-[12px] font-medium bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-[4px] disabled:opacity-50"
                  >
                    {submitting ? 'Applying…' : 'Apply Adjustment'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
