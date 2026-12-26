import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  PlusCircle,
  RefreshCw,
  Wallet,
  X,
} from 'lucide-react';
import { apiFetch, ApiError, formatTimestamp } from '../../lib/api';
import type {
  ApiSpendProvider,
  ApiSpendRange,
  ApiSpendSummaryResponse,
  ApiUsageSummaryResponse,
} from '../../types/portal';

interface AdminApiSpendTabProps {
  onNotify: (tone: 'success' | 'error', text: string) => void;
}

const PROVIDER_LABELS: Record<ApiSpendProvider, string> = {
  RAGNER: 'Ragner',
  GORIB: 'GORIB',
  TH_GAMERS: 'TH Gamers',
};

const RANGE_OPTIONS: Array<{ value: ApiSpendRange; label: string }> = [
  { value: 'today', label: 'Today' },
  { value: '7d', label: '7 Days' },
  { value: '30d', label: '30 Days' },
  { value: 'all', label: 'All' },
];

function fmtUsd(value: number | null | undefined, digits = 2): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  const sign = value < 0 ? '-' : '';
  return `${sign}$${Math.abs(value).toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: Math.max(digits, 4),
  })}`;
}

function fmtPkr(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return `Rs. ${Math.round(value).toLocaleString('en-US')}`;
}

function fmtRatePkr(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 'Global rate';
  return `Rs. ${value.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function AdminApiSpendTab({ onNotify }: AdminApiSpendTabProps) {
  const [range, setRange] = useState<ApiSpendRange>('today');
  const [selectedDate, setSelectedDate] = useState<string>('');
  const [providerFilter, setProviderFilter] = useState<ApiSpendProvider | 'ALL'>('ALL');
  const [usage, setUsage] = useState<ApiUsageSummaryResponse | null>(null);
  const [rateSummary, setRateSummary] = useState<ApiSpendSummaryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshingLive, setRefreshingLive] = useState(false);

  // Load USDT / Update Rate modal (weighted-average rate for future orders only)
  const [topUpOpen, setTopUpOpen] = useState(false);
  const [topUpProvider, setTopUpProvider] = useState<ApiSpendProvider>('RAGNER');
  const [topUpAmount, setTopUpAmount] = useState('');
  const [topUpRate, setTopUpRate] = useState('');
  const [topUpNote, setTopUpNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  const loadUsage = useCallback(
    async (opts?: { refresh?: boolean }) => {
      if (opts?.refresh) setRefreshingLive(true);
      else setLoading(true);
      try {
        const params = new URLSearchParams({ range, provider: providerFilter });
        if (selectedDate) params.set('date', selectedDate);
        if (opts?.refresh) params.set('refresh', '1');
        const res = await apiFetch<ApiUsageSummaryResponse>(
          `/api/v1/admin/api-spend/usage?${params.toString()}`
        );
        setUsage(res);
      } catch (err) {
        onNotify('error', err instanceof ApiError ? err.message : 'Failed to load API usage summary.');
      } finally {
        setLoading(false);
        setRefreshingLive(false);
      }
    },
    [range, providerFilter, selectedDate, onNotify]
  );

  useEffect(() => {
    void loadUsage();
  }, [loadUsage]);

  async function openTopUpModal(prov: ApiSpendProvider = 'RAGNER') {
    setModalError(null);
    setTopUpProvider(prov);
    setTopUpAmount('');
    setTopUpNote('');
    setTopUpOpen(true);
    try {
      const res = await apiFetch<ApiSpendSummaryResponse>('/api/v1/admin/api-spend/summary?range=30d&provider=ALL');
      setRateSummary(res);
      const snap = res.providers.find((p) => p.provider === prov);
      setTopUpRate(
        snap?.lastTopUpRatePkr && snap.lastTopUpRatePkr > 0
          ? String(snap.lastTopUpRatePkr)
          : snap?.avgRatePkrPerUsd && snap.avgRatePkrPerUsd > 0
            ? String(snap.avgRatePkrPerUsd)
            : ''
      );
    } catch {
      // Allow manual entry even if summary request fails
    }
  }

  async function submitTopUp(e: FormEvent) {
    e.preventDefault();
    setModalError(null);
    const amountUsd = Number(topUpAmount);
    const ratePkrPerUsd = Number(topUpRate);
    if (!Number.isFinite(amountUsd) || amountUsd <= 0) {
      setModalError('Enter a valid positive USDT amount.');
      return;
    }
    if (!Number.isFinite(ratePkrPerUsd) || ratePkrPerUsd < 1) {
      setModalError('Enter a valid PKR rate per 1 USDT (at least 1).');
      return;
    }
    setSubmitting(true);
    try {
      const res = await apiFetch<{
        providerState?: { avgRatePkrPerUsd: number | null };
      }>('/api/v1/admin/api-spend/top-up', {
        method: 'POST',
        body: JSON.stringify({
          provider: topUpProvider,
          amountUsd,
          ratePkrPerUsd,
          note: topUpNote.trim() || undefined,
        }),
      });
      setTopUpOpen(false);
      const avg = res.providerState?.avgRatePkrPerUsd;
      onNotify(
        'success',
        `Loaded ${fmtUsd(amountUsd, 2)} on ${PROVIDER_LABELS[topUpProvider]}${
          typeof avg === 'number' ? ` — avg rate ${fmtRatePkr(avg)}/USDT` : ''
        }`
      );
      await loadUsage({ refresh: true });
    } catch (err) {
      setModalError(err instanceof ApiError ? err.message : 'Failed to save USDT top-up.');
    } finally {
      setSubmitting(false);
    }
  }

  const selectedTopUpSnap = rateSummary?.providers.find((p) => p.provider === topUpProvider);
  const previewPrevBal = Math.max(
    0,
    selectedTopUpSnap?.trackedBalanceUsd && selectedTopUpSnap.trackedBalanceUsd > 0
      ? selectedTopUpSnap.trackedBalanceUsd
      : selectedTopUpSnap?.latestBalanceUsd ?? 0
  );
  const previewPrevRate =
    selectedTopUpSnap?.avgRatePkrPerUsd && selectedTopUpSnap.avgRatePkrPerUsd > 0
      ? selectedTopUpSnap.avgRatePkrPerUsd
      : 0;
  const previewAmt = Number(topUpAmount);
  const previewRate = Number(topUpRate);
  const previewValid =
    Number.isFinite(previewAmt) && previewAmt > 0 && Number.isFinite(previewRate) && previewRate >= 1;
  const previewNewAvg = previewValid
    ? previewPrevBal <= 0 || previewPrevRate <= 0
      ? previewRate
      : (previewPrevBal * previewPrevRate + previewAmt * previewRate) / (previewPrevBal + previewAmt)
    : null;
  const previewNewBal = previewValid ? previewPrevBal + previewAmt : null;

  const usdToPkrRate = usage?.usdToPkrRate ?? 292;
  const periodLabel = selectedDate
    ? `Date: ${selectedDate}`
    : range === 'today'
      ? 'Today (Asia/Karachi)'
      : range === '7d'
        ? 'Last 7 Days'
        : range === '30d'
          ? 'Last 30 Days'
          : 'All Time';

  return (
    <div className="space-y-5 min-w-0">
      {/* SEPARATE CARD 1: Available API Balances (Direct PKR Conversion) */}
      <section className="bg-[#131417] border border-[#22242A] rounded-[6px] overflow-x-clip min-w-0">
        <div className="px-4 py-3 border-b border-[#22242A] flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-[14px] font-semibold text-[#F4F4F5] flex items-center gap-2">
              <Wallet className="w-4 h-4 text-[#4ADE80] shrink-0" />
              Available API Balances (PKR)
            </h3>
            <p className="text-[11.5px] text-[#8E929E] mt-0.5">
              Live wallet balances converted at Rs. {usdToPkrRate.toFixed(2)} / USD. Separate from daily spend totals below.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <div className="text-right">
              <div className="text-[10px] uppercase tracking-wider text-[#8E929E]">
                Total Available
              </div>
              <div className="text-[15px] font-mono font-semibold tabular-nums text-[#4ADE80]">
                {usage ? fmtPkr(usage.totalAvailablePkr) : '—'}
              </div>
              <div className="text-[10.5px] font-mono tabular-nums text-[#8E929E]">
                {usage ? fmtUsd(usage.totalAvailableUsd, 2) : '—'} USD
              </div>
            </div>
            <button
              type="button"
              disabled={refreshingLive}
              onClick={() => void loadUsage({ refresh: true })}
              className="h-8 px-2.5 text-[12px] text-[#D4D6DC] hover:text-white border border-[#22242A] bg-[#0B0C0E] rounded-[4px] inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshingLive ? 'animate-spin' : ''}`} />
              Refresh Balances
            </button>
            <button
              type="button"
              onClick={() => void openTopUpModal(providerFilter === 'ALL' ? 'RAGNER' : providerFilter)}
              className="h-8 px-3 text-[12px] font-medium text-[#5EEAD4] hover:text-white border border-[#14B8A6]/40 bg-[#14B8A6]/10 hover:bg-[#14B8A6]/20 rounded-[4px] inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <PlusCircle className="w-3.5 h-3.5" />
              Load USDT / Rate
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 divide-y md:divide-y-0 md:divide-x divide-[#22242A]">
          {(usage?.balances || []).map((b) => {
            const isOk = b.configured && b.syncStatus === 'ok' && b.balanceUsd !== null;
            const isErr = b.configured && b.syncStatus === 'error';
            return (
              <div key={b.provider} className="p-4 space-y-2 min-w-0">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[13.5px] font-semibold text-[#F4F4F5] truncate">
                    {PROVIDER_LABELS[b.provider]}
                  </span>
                  {!b.configured ? (
                    <span className="px-1.5 py-0.5 text-[10px] font-mono rounded-[3px] border border-[#2A2D35] text-[#8E929E]">
                      Unset
                    </span>
                  ) : isOk ? (
                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-mono rounded-[3px] border border-[#22C55E]/35 bg-[#22C55E]/10 text-[#4ADE80]">
                      <CheckCircle2 className="w-2.5 h-2.5" />
                      Synced
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-mono rounded-[3px] border border-[#EF4444]/40 bg-[#EF4444]/10 text-[#FCA5A5]">
                      <AlertCircle className="w-2.5 h-2.5" />
                      Sync Error
                    </span>
                  )}
                </div>

                <div>
                  <div
                    className={`text-[24px] font-semibold font-mono tabular-nums ${
                      isErr ? 'text-[#FCA5A5]' : 'text-[#F4F4F5]'
                    }`}
                  >
                    {b.balancePkr !== null ? fmtPkr(b.balancePkr) : '—'}
                  </div>
                  <div className="text-[11.5px] font-mono tabular-nums text-[#93C5FD]">
                    Raw: {b.balanceUsd !== null ? fmtUsd(b.balanceUsd, 2) : '—'} {b.currency || 'USD'}
                  </div>
                </div>

                {isErr && b.lastError && (
                  <p className="text-[11px] text-[#F87171] break-words">{b.lastError}</p>
                )}
                {b.lastSyncedAt && (
                  <p className="text-[10px] font-mono text-[#71717A]">
                    Synced {formatTimestamp(b.lastSyncedAt)}
                  </p>
                )}
              </div>
            );
          })}
          {!usage && (
            <div className="md:col-span-3 p-6 text-center text-[12px] text-[#8E929E]">
              Loading live API balances…
            </div>
          )}
        </div>
      </section>

      {/* SEPARATE CARD 2: Total Spend of the Day & Pack Counts (NO balance-diff math) */}
      <section className="bg-[#131417] border border-[#22242A] rounded-[6px] overflow-x-clip min-w-0">
        <div className="p-4 border-b border-[#22242A] flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-[14px] font-semibold text-[#F4F4F5]">
              Total Spend of the Day &amp; Pack Usage
            </h3>
            <p className="text-[11.5px] text-[#8E929E] mt-0.5">
              Aggregated completed orders per API ({periodLabel}). Pure order totals &amp; pack counts — no balance comparisons.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center bg-[#0B0C0E] border border-[#22242A] rounded-[4px] p-0.5">
              {RANGE_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => {
                    setSelectedDate('');
                    setRange(opt.value);
                  }}
                  className={`px-2.5 py-1 text-[11.5px] font-medium rounded-[3px] whitespace-nowrap transition-colors ${
                    !selectedDate && range === opt.value
                      ? 'bg-[#2563EB] text-white'
                      : 'text-[#A1A5B0] hover:text-[#F4F4F5]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <input
              type="date"
              value={selectedDate}
              onChange={(e) => setSelectedDate(e.target.value)}
              aria-label="Filter by specific date"
              className="h-8 px-2 text-[11.5px] font-mono bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5] focus:outline-none focus:border-[#2563EB]"
            />
            {selectedDate && (
              <button
                type="button"
                onClick={() => setSelectedDate('')}
                className="h-8 px-2 text-[11px] text-[#A1A5B0] hover:text-[#F4F4F5] border border-[#22242A] rounded-[4px]"
              >
                Clear
              </button>
            )}

            <select
              value={providerFilter}
              onChange={(e) => setProviderFilter(e.target.value as ApiSpendProvider | 'ALL')}
              className="h-8 px-2.5 text-[12px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
            >
              <option value="ALL">All APIs</option>
              <option value="RAGNER">Ragner</option>
              <option value="GORIB">GORIB</option>
              <option value="TH_GAMERS">TH Gamers</option>
            </select>
          </div>
        </div>

        {/* Summary KPI Strip */}
        <div className="grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-[#22242A] border-b border-[#22242A] bg-[#0F1013]">
          <div className="px-4 py-3">
            <div className="text-[10.5px] uppercase tracking-wider text-[#8E929E]">Total Orders</div>
            <div className="text-[20px] font-mono font-semibold tabular-nums text-[#F4F4F5] mt-0.5">
              {usage ? usage.totalOrders.toLocaleString('en-US') : '—'}
            </div>
          </div>
          <div className="px-4 py-3">
            <div className="text-[10.5px] uppercase tracking-wider text-[#8E929E]">
              Total Spend (USD)
            </div>
            <div className="text-[20px] font-mono font-semibold tabular-nums text-[#93C5FD] mt-0.5">
              {usage ? fmtUsd(usage.totalSpendUsd, 2) : '—'}
            </div>
          </div>
          <div className="px-4 py-3">
            <div className="text-[10.5px] uppercase tracking-wider text-[#8E929E]">
              Total Spend (PKR)
            </div>
            <div className="text-[20px] font-mono font-semibold tabular-nums text-[#FBBF24] mt-0.5">
              {usage ? fmtPkr(usage.totalSpendPkr) : '—'}
            </div>
          </div>
        </div>

        {/* Per-API Pack Breakdown */}
        <div className="p-4">
          {loading && !usage ? (
            <div className="py-8 text-center text-[12px] text-[#8E929E]">
              Loading usage totals…
            </div>
          ) : !usage || usage.providers.length === 0 ? (
            <div className="py-8 text-center text-[12.5px] text-[#8E929E]">
              No completed API orders recorded for {periodLabel}.
            </div>
          ) : (
            <div className="space-y-4">
              {usage.providers.map((prov) => (
                <div
                  key={prov.provider}
                  className="bg-[#0B0C0E] border border-[#22242A] rounded-[5px] overflow-x-clip min-w-0"
                >
                  <div className="px-4 py-2.5 border-b border-[#22242A] flex flex-wrap items-center justify-between gap-2 bg-[#101216]">
                    <div className="flex items-center gap-2">
                      <span className="text-[13px] font-semibold text-[#F4F4F5]">
                        {PROVIDER_LABELS[prov.provider]}
                      </span>
                      <span className="text-[11px] font-mono text-[#8E929E] tabular-nums">
                        {prov.orderCount.toLocaleString('en-US')}{' '}
                        {prov.orderCount === 1 ? 'order' : 'orders'}
                      </span>
                    </div>
                    <div className="flex items-center gap-3 font-mono tabular-nums text-[12px]">
                      <span className="text-[#93C5FD]">{fmtUsd(prov.totalSpendUsd, 2)}</span>
                      <span className="text-[#FBBF24] font-semibold">
                        {fmtPkr(prov.totalSpendPkr)}
                      </span>
                    </div>
                  </div>

                  <div className="overflow-x-auto min-w-0">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-[#22242A] text-[10.5px] font-medium text-[#8E929E]">
                          <th className="py-2 px-4">Pack Summary</th>
                          <th className="py-2 px-3 text-right">Orders</th>
                          <th className="py-2 px-3 text-right">Spend (USD)</th>
                          <th className="py-2 px-4 text-right">Spend (PKR)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#1D1F25] text-[12.5px]">
                        {prov.packs.map((pack) => (
                          <tr key={pack.packageId} className="hover:bg-[#131417]">
                            <td className="py-2 px-4 text-[#E4E4E7]">
                              {pack.packageName} × {pack.orderCount}{' '}
                              <span className="text-[#8E929E] text-[11.5px]">
                                {pack.orderCount === 1 ? 'order' : 'orders'}
                              </span>
                            </td>
                            <td className="py-2 px-3 text-right font-mono tabular-nums text-[#A1A5B0]">
                              {pack.orderCount.toLocaleString('en-US')}
                            </td>
                            <td className="py-2 px-3 text-right font-mono tabular-nums text-[#93C5FD]">
                              {fmtUsd(pack.totalSpendUsd, 2)}
                            </td>
                            <td className="py-2 px-4 text-right font-mono tabular-nums text-[#F4F4F5]">
                              {fmtPkr(pack.totalSpendPkr)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Load USDT / Update Rate Modal */}
      {topUpOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/75 flex items-end sm:items-center justify-center sm:p-4"
          onClick={() => setTopUpOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-[440px] bg-[#131417] border border-[#22242A] rounded-t-[10px] sm:rounded-[8px] overflow-hidden"
          >
            <div className="px-4 py-3 border-b border-[#22242A] flex items-center justify-between">
              <h3 className="text-[14px] font-semibold text-[#F4F4F5]">Load USDT / Update Rate</h3>
              <button
                type="button"
                onClick={() => setTopUpOpen(false)}
                aria-label="Close modal"
                className="w-8 h-8 flex items-center justify-center text-[#8E929E] hover:text-[#F4F4F5]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={submitTopUp} className="p-4 space-y-3">
              {modalError && (
                <div className="px-3 py-2 text-[12px] text-[#FCA5A5] bg-[#261414]/70 border border-[#EF4444]/40 rounded-[4px]">
                  {modalError}
                </div>
              )}
              <p className="text-[12px] text-[#8E929E]">
                Updates this supplier’s weighted-average USDT rate in PKR for{' '}
                <strong className="text-[#D4D6DC]">future orders only</strong>. Past order snapshots remain untouched.
              </p>
              <div>
                <label className="block text-[12px] text-[#A1A5B0] mb-1">Supplier API</label>
                <select
                  value={topUpProvider}
                  onChange={(e) => setTopUpProvider(e.target.value as ApiSpendProvider)}
                  className="w-full h-10 px-3 text-[13px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
                >
                  <option value="RAGNER">Ragner</option>
                  <option value="GORIB">GORIB</option>
                  <option value="TH_GAMERS">TH Gamers</option>
                </select>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[12px] text-[#A1A5B0] mb-1">USDT Loaded</label>
                  <input
                    type="number"
                    step="0.0001"
                    min="0.0001"
                    required
                    value={topUpAmount}
                    onChange={(e) => setTopUpAmount(e.target.value)}
                    placeholder="e.g. 100"
                    className="w-full h-10 px-3 text-[13px] font-mono bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
                  />
                </div>
                <div>
                  <label className="block text-[12px] text-[#A1A5B0] mb-1">Rate (PKR / USDT)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="1"
                    required
                    value={topUpRate}
                    onChange={(e) => setTopUpRate(e.target.value)}
                    placeholder="e.g. 295.50"
                    className="w-full h-10 px-3 text-[13px] font-mono bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
                  />
                </div>
              </div>
              <div className="px-3 py-2.5 bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[11.5px] font-mono space-y-1">
                <div className="flex justify-between text-[#8E929E]">
                  <span>Current tracked</span>
                  <span>
                    {fmtUsd(previewPrevBal, 2)} ·{' '}
                    {previewPrevRate > 0 ? `${fmtRatePkr(previewPrevRate)}/$` : 'No rate yet'}
                  </span>
                </div>
                {previewValid && previewNewAvg !== null && previewNewBal !== null && (
                  <div className="flex justify-between text-[#5EEAD4] font-medium">
                    <span>After top-up</span>
                    <span>
                      {fmtUsd(previewNewBal, 2)} · Avg {fmtRatePkr(previewNewAvg)}/$
                    </span>
                  </div>
                )}
              </div>
              <div>
                <label className="block text-[12px] text-[#A1A5B0] mb-1">Note (optional)</label>
                <input
                  type="text"
                  value={topUpNote}
                  onChange={(e) => setTopUpNote(e.target.value)}
                  placeholder="e.g. Binance P2P USDT load"
                  className="w-full h-10 px-3 text-[13px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
                />
              </div>
              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setTopUpOpen(false)}
                  className="h-9 px-3 text-[12px] text-[#A1A5B0] border border-[#22242A] rounded-[4px]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="h-9 px-4 text-[12px] font-medium bg-[#0D9488] hover:bg-[#0F766E] text-white rounded-[4px] disabled:opacity-50"
                >
                  {submitting ? 'Saving…' : 'Save USDT Load'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
