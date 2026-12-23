import { useEffect, useState } from 'react';
import { CheckCircle2, ChevronDown, ChevronUp, ShieldCheck } from 'lucide-react';
import { apiUrl } from '../lib/api';
import type { PublicRecentProofResponse, RecentProofItem } from '../types/portal';

interface RecentDeliveriesFeedProps {
  /** On mobile, allow starting collapsed so login form stays primary. */
  collapsibleMobile?: boolean;
  /** Compact variant for wake-up screen. */
  compact?: boolean;
}

export function RecentDeliveriesFeed({
  collapsibleMobile = true,
  compact = false,
}: RecentDeliveriesFeedProps) {
  const [items, setItems] = useState<RecentProofItem[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [paused, setPaused] = useState(false);
  const [expandedMobile, setExpandedMobile] = useState(!collapsibleMobile);

  useEffect(() => {
    let active = true;
    let currentCtrl: AbortController | null = null;
    let retryTimer: number | null = null;
    let hasSucceededWithItems = false;

    const loadProof = async (isRetry = false) => {
      if (!active) return;
      currentCtrl?.abort();
      const ctrl = new AbortController();
      currentCtrl = ctrl;
      const timeoutId = window.setTimeout(() => ctrl.abort(), 8000);
      let gotItems = false;

      try {
        const res = await fetch(apiUrl('/api/v1/public/recent-proof'), {
          method: 'GET',
          signal: ctrl.signal,
          cache: isRetry ? 'no-cache' : 'default',
          headers: { Accept: 'application/json' },
        });
        if (!res.ok) {
          console.warn(`[recent-proof] Non-200 response: HTTP ${res.status}`);
        } else {
          const data = (await res.json()) as PublicRecentProofResponse;
          if (active && Array.isArray(data?.items)) {
            setItems(data.items.slice(0, compact ? 4 : 8));
            gotItems = data.items.length > 0;
            if (gotItems) hasSucceededWithItems = true;
          } else if (active) {
            console.warn('[recent-proof] Unexpected response shape (missing items array).');
          }
        }
      } catch (err) {
        if (active && !(err instanceof DOMException && err.name === 'AbortError' && currentCtrl !== ctrl)) {
          const reason = err instanceof Error ? err.name : 'network_error';
          console.warn(`[recent-proof] Unable to load recent deliveries (${reason}).`);
        }
      } finally {
        window.clearTimeout(timeoutId);
        if (active) {
          setLoaded(true);
          if (!gotItems && !isRetry && !hasSucceededWithItems) {
            retryTimer = window.setTimeout(() => {
              void loadProof(true);
            }, 4000);
          }
        }
      }
    };

    void loadProof(false);

    const onFocus = () => {
      if (!hasSucceededWithItems) {
        void loadProof(true);
      }
    };
    window.addEventListener('focus', onFocus);

    return () => {
      active = false;
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      window.removeEventListener('focus', onFocus);
      currentCtrl?.abort();
    };
  }, [compact]);

  const hasLiveItems = items.length > 0;

  // Static trust-strip fallback when no live records are returned or on error/timeout
  if (loaded && !hasLiveItems) {
    return (
      <div className="bg-[#131417] border border-[#22242A] rounded-[6px] p-4">
        <div className="flex items-center gap-2 text-[12px] font-medium text-[#D4D6DC]">
          <ShieldCheck className="w-4 h-4 text-[#4ADE80] shrink-0" />
          <span>Trusted Private Top-Up Desk</span>
        </div>
        <p className="text-[12px] text-[#8E929E] mt-1.5 leading-relaxed">
          Instant automated fulfillment · Verified order receipts · Protected member checkout
        </p>
      </div>
    );
  }

  return (
    <div
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      className="bg-[#131417] border border-[#22242A] rounded-[6px] overflow-hidden"
    >
      {/* Header (acts as toggle on mobile when collapsible) */}
      <button
        type="button"
        onClick={() => collapsibleMobile && setExpandedMobile((v) => !v)}
        className={`w-full px-4 py-3 flex items-center justify-between gap-2 text-left ${
          collapsibleMobile ? 'lg:cursor-default' : 'cursor-default'
        }`}
      >
        <div className="flex items-center gap-2 min-w-0">
          <CheckCircle2 className="w-4 h-4 text-[#4ADE80] shrink-0" />
          <span className="text-[13px] font-semibold text-[#F4F4F5] truncate">
            Recent Deliveries
          </span>
          {paused && hasLiveItems && (
            <span className="hidden lg:inline text-[10.5px] font-mono text-[#8E929E]">Paused</span>
          )}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <span className="text-[11px] font-mono text-[#8E929E]">Verified</span>
          {collapsibleMobile && (
            <span className="lg:hidden text-[#8E929E]">
              {expandedMobile ? (
                <ChevronUp className="w-4 h-4" />
              ) : (
                <ChevronDown className="w-4 h-4" />
              )}
            </span>
          )}
        </div>
      </button>

      <div
        className={`${
          collapsibleMobile && !expandedMobile ? 'hidden lg:block' : 'block'
        } border-t border-[#22242A]`}
      >
        {!loaded ? (
          <div className="p-3.5 space-y-2.5">
            {[0, 1, 2].map((i) => (
              <div
                key={i}
                className="flex items-center justify-between gap-3 py-1 opacity-50"
              >
                <div className="space-y-1.5 flex-1">
                  <div className="h-3 w-32 bg-[#22242A] rounded-[3px]" />
                  <div className="h-2.5 w-20 bg-[#1B1D23] rounded-[3px]" />
                </div>
                <div className="h-2.5 w-12 bg-[#1B1D23] rounded-[3px]" />
              </div>
            ))}
          </div>
        ) : (
          <ul className={`divide-y divide-[#1D1F25] ${compact ? 'max-h-48' : 'max-h-[340px]'} overflow-y-auto`}>
            {items.map((item) => (
              <li
                key={item.id}
                className="px-4 py-2.5 flex items-center justify-between gap-3 hover:bg-[#181A20] transition-colors"
              >
                <div className="min-w-0">
                  <div className="text-[12.5px] font-medium text-[#F4F4F5] truncate">
                    {item.packageLabel}
                  </div>
                  <div className="text-[11px] font-mono text-[#8E929E] tabular-nums mt-0.5">
                    {item.maskedPlayerId === 'Voucher' ||
                    item.maskedPlayerId === 'Member' ||
                    item.maskedPlayerId === 'Verified'
                      ? `${item.maskedPlayerId} · Delivered`
                      : `ID ${item.maskedPlayerId} · Verified`}
                  </div>
                </div>
                <span className="text-[11px] font-mono text-[#A1A5B0] tabular-nums whitespace-nowrap shrink-0">
                  {item.relativeTime}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
