import { RefreshCw } from 'lucide-react';
import { formatTimestamp, formatUsd } from '../../lib/api';
import type { ProviderBalances } from '../../types/portal';
import { StatusTag } from '../StatusTag';

interface AdminProvidersProps {
  providers: ProviderBalances | null;
  loading: boolean;
  onRefresh: () => Promise<void>;
}

export function AdminProviders({ providers, loading, onRefresh }: AdminProvidersProps) {
  const ragner = providers?.ragner;
  const th = providers?.th;
  const gorib = providers?.gorib;
  const warnThreshold = providers?.lowBalanceWarnCents ?? 2500;

  const cards = [
    {
      key: 'RAGNER',
      name: 'Ragner',
      configured: Boolean(ragner?.configured),
      balanceText: ragner?.configured && ragner.balance !== null ? `$${Number(ragner.balance).toFixed(2)}` : '—',
      lowBalance: Boolean(ragner?.lowBalance),
      error: ragner?.error || null,
      envHint: 'RAGNER_API_KEY',
      account: ragner?.username || '',
    },
    {
      key: 'TH_GAMER',
      name: 'TH Gamers',
      configured: Boolean(th?.configured),
      balanceText: th?.configured && th.balanceUsd !== null ? `$${th.balanceUsd.toFixed(2)}` : '—',
      lowBalance: Boolean(th?.lowBalance),
      error: th?.error || null,
      envHint: 'TH_API_KEY',
      account: '',
    },
    {
      key: 'GORIB',
      name: 'GORIB',
      configured: Boolean(gorib?.configured),
      balanceText: gorib?.configured && gorib.balanceUsd !== null ? `$${gorib.balanceUsd.toFixed(2)}` : '—',
      lowBalance: Boolean(gorib?.lowBalance),
      error: gorib?.error || null,
      envHint: 'GORIB_API_KEY',
      account: gorib?.accountName || '',
    },
  ];

  const totalUsdCents =
    (ragner?.configured && ragner.balanceCents ? ragner.balanceCents : 0) +
    (th?.configured && th.balanceCents ? th.balanceCents : 0) +
    (gorib?.configured && gorib.balanceCents ? gorib.balanceCents : 0);

  return (
    <div className="space-y-5">
      <section className="bg-[#131417] border border-[#22242A] rounded-[6px] overflow-hidden">
        <div className="p-4 border-b border-[#22242A] flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-[14px] font-semibold text-[#F4F4F5]">Balance Check</h2>
            <p className="text-[12px] text-[#8E929E] mt-0.5">
              Live supplier balances in USD. Low balance warning below {formatUsd(warnThreshold)} moves new orders to Manual Processing automatically.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <div className="text-right hidden sm:block">
              <div className="text-[11px] text-[#8E929E]">Combined Available (USD)</div>
              <div className="text-[14px] font-semibold font-mono tabular-nums text-[#F4F4F5]">
                {formatUsd(totalUsdCents)}
              </div>
            </div>
            <button
              type="button"
              disabled={loading}
              onClick={() => onRefresh()}
              className="h-8 px-3 text-[12px] font-medium text-[#F4F4F5] bg-[#0B0C0E] hover:bg-[#1A1C21] disabled:opacity-50 border border-[#22242A] rounded-[4px] flex items-center gap-1.5 transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              {loading ? 'Checking...' : 'Refresh'}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 divide-y md:divide-y-0 md:divide-x divide-[#22242A]">
          {cards.map((card) => {
            const statusLabel = !card.configured
              ? 'Not Connected'
              : card.error
                ? 'Unavailable'
                : card.lowBalance
                  ? 'Low Balance'
                  : 'Ready';
            const statusTone = !card.configured
              ? 'neutral'
              : card.error
                ? 'danger'
                : card.lowBalance
                  ? 'warning'
                  : 'success';

            return (
              <div key={card.key} className="p-6 flex flex-col justify-between gap-4">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="text-[15px] font-semibold text-[#F4F4F5]">{card.name}</h3>
                    {card.account && (
                      <div className="text-[12px] text-[#8E929E] mt-0.5">{card.account}</div>
                    )}
                  </div>
                  <StatusTag label={statusLabel} tone={statusTone} />
                </div>

                <div>
                  <div className="text-[11px] text-[#8E929E]">Available Balance (USD)</div>
                  <div
                    className={`text-[30px] font-semibold font-mono tabular-nums mt-1 ${
                      card.lowBalance ? 'text-[#FBBF24]' : 'text-[#F4F4F5]'
                    }`}
                  >
                    {card.balanceText}
                  </div>
                  {card.lowBalance && card.configured && !card.error && (
                    <p className="text-[12px] text-[#FBBF24] mt-2">
                      Balance is below {formatUsd(warnThreshold)}. New orders will route to manual review.
                    </p>
                  )}
                  {card.error && (
                    <p className="text-[12px] text-[#F87171] mt-2">{card.error}</p>
                  )}
                  {!card.configured && (
                    <p className="text-[12px] text-[#8E929E] mt-2">
                      Server secret <span className="font-mono text-[#D4D6DC]">{card.envHint}</span> is not set in this environment.
                    </p>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {providers?.checkedAt && (
          <div className="px-4 py-2.5 border-t border-[#22242A] bg-[#0F1013] text-[11px] text-[#8E929E] font-mono">
            Last checked {formatTimestamp(providers.checkedAt)}
          </div>
        )}
      </section>
    </div>
  );
}
