import { useCallback, useEffect, useState } from 'react';
import {
  Plus,
  RefreshCw,
  RotateCcw,
  TrendingUp,
} from 'lucide-react';
import { apiFetch, ApiError } from '../../lib/api';
import type { ProfitSourceFilter, ProfitSummaryResponse } from '../../types/portal';
import { AdminApiSpendTab } from './AdminApiSpendTab';

interface AdminProfitProps {
  onNotify: (tone: 'success' | 'error', text: string) => void;
  onOpenDirectOrder: () => void;
}

type FinanceTab = 'profit' | 'api-spend';

function fmtPkr(val: number): string {
  return `Rs. ${Number(val || 0).toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  })}`;
}

function fmtShortDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '—';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

export function AdminProfit({ onNotify, onOpenDirectOrder }: AdminProfitProps) {
  const [tab, setTab] = useState<FinanceTab>('profit');
  const [source, setSource] = useState<ProfitSourceFilter>('all');
  const [profit, setProfit] = useState<ProfitSummaryResponse | null>(null);
  const [loading, setLoading] = useState(true);

  const [rateInput, setRateInput] = useState('292');
  const [savingRate, setSavingRate] = useState(false);

  const [confirmResetOpen, setConfirmResetOpen] = useState(false);
  const [resettingTracking, setResettingTracking] = useState(false);

  const loadProfit = useCallback(
    async (src: ProfitSourceFilter = source) => {
      setLoading(true);
      try {
        const profitRes = await apiFetch<ProfitSummaryResponse>(
          `/api/v1/admin/profit/summary?source=${src}`
        );
        setProfit(profitRes);
        setRateInput(String(profitRes.usdToPkrRate ?? 292));
      } catch (err) {
        onNotify('error', err instanceof ApiError ? err.message : 'Failed to load profit summary.');
      } finally {
        setLoading(false);
      }
    },
    [onNotify, source]
  );

  useEffect(() => {
    void loadProfit(source);
  }, [loadProfit, source]);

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
      await loadProfit(source);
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
      await loadProfit(source);
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Failed to reset profit tracking.');
    } finally {
      setResettingTracking(false);
    }
  }

  const activeRate = profit?.usdToPkrRate ?? 292;
  const rateDirty = Number(rateInput) !== activeRate && rateInput.trim() !== '';

  return (
    <div className="space-y-5 overflow-x-clip min-w-0">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[16px] font-semibold text-[#F4F4F5]">Profit &amp; API Spend</h2>
          <p className="text-[12px] text-[#8E929E] mt-0.5">
            Immutable per-order profit snapshots · Order-wise supplier API USD/USDT ledger
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => loadProfit(source)}
            className="h-9 px-3 text-[12px] text-[#A1A5B0] hover:text-[#F4F4F5] border border-[#22242A] bg-[#131417] rounded-[4px] flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={onOpenDirectOrder}
            className="h-9 px-3.5 text-[12px] font-medium bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-[4px] flex items-center gap-1.5"
          >
            <Plus className="w-3.5 h-3.5" />
            Place Direct Order
          </button>
        </div>
      </div>

      {/* Sub-navigation tabs */}
      <div className="flex items-center gap-5 border-b border-[#22242A]">
        <button
          type="button"
          onClick={() => setTab('profit')}
          className={`pb-2.5 text-[13px] font-medium border-b-2 transition-colors whitespace-nowrap ${
            tab === 'profit'
              ? 'border-[#2563EB] text-[#F4F4F5]'
              : 'border-transparent text-[#8E929E] hover:text-[#F4F4F5]'
          }`}
        >
          Simple Profit
        </button>
        <button
          type="button"
          onClick={() => setTab('api-spend')}
          className={`pb-2.5 text-[13px] font-medium border-b-2 transition-colors whitespace-nowrap ${
            tab === 'api-spend'
              ? 'border-[#2563EB] text-[#F4F4F5]'
              : 'border-transparent text-[#8E929E] hover:text-[#F4F4F5]'
          }`}
        >
          API Usage &amp; Diff ($)
        </button>
      </div>

      {tab === 'api-spend' ? (
        <AdminApiSpendTab onNotify={onNotify} />
      ) : (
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
                · Totals come strictly from stored order profit snapshots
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

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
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

            {/* USD / PKR rate for future orders only */}
            <div className="bg-[#131417] border border-[#22242A] rounded-[6px] p-4">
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
                      void handleSaveRate();
                    }
                  }}
                  className="w-full min-w-0 h-9 px-2.5 text-[14px] font-semibold font-mono tabular-nums bg-[#0B0C0E] border border-[#2A2D35] rounded-[4px] text-[#F4F4F5] focus:outline-none focus:border-[#2563EB]"
                />
                <button
                  type="button"
                  disabled={savingRate}
                  onClick={handleSaveRate}
                  className={`h-9 px-2.5 text-[11.5px] font-medium rounded-[4px] shrink-0 whitespace-nowrap disabled:opacity-50 ${
                    rateDirty
                      ? 'bg-[#2563EB] hover:bg-[#1D4ED8] text-white'
                      : 'bg-[#1D2026] hover:bg-[#272B33] text-[#E4E4E7] border border-[#2A2D35]'
                  }`}
                >
                  {savingRate ? 'Saving…' : 'Save'}
                </button>
              </div>
              <div className="text-[10.5px] text-[#71717A] mt-1.5">
                Applies to new orders only. Past snapshots stay locked.
              </div>
            </div>
          </div>

          {profit && profit.excludedLegacyCount > 0 && (
            <p className="text-[11.5px] text-[#71717A] px-1">
              {profit.excludedLegacyCount} older / zero-cost completed{' '}
              {profit.excludedLegacyCount === 1 ? 'order is' : 'orders are'} excluded so profit figures stay accurate.
            </p>
          )}

          {/* Per-Pack Breakdown */}
          <div className="bg-[#131417] border border-[#22242A] rounded-[6px] overflow-hidden">
            <div className="px-4 py-3 border-b border-[#22242A]">
              <h4 className="text-[13px] font-semibold text-[#F4F4F5]">Per-Pack Profit Breakdown</h4>
            </div>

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
      )}
    </div>
  );
}
