import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, ChevronDown, ChevronUp, RefreshCw } from 'lucide-react';
import { apiUrl } from '../lib/api';
import type { RecentProofItem } from '../types/portal';

interface RecentDeliveriesFeedProps {
  /** Compact variant for wake-up screen. */
  compact?: boolean;
  /** Fill parent column height on desktop showcase layout. */
  fillDesktop?: boolean;
  /** Kept for backwards compatibility with older callers. */
  collapsibleMobile?: boolean;
}

const MOBILE_INITIAL_VISIBLE = 5;

function extractProofItems(payload: unknown): { items: RecentProofItem[] | null; shape: string } {
  if (Array.isArray(payload)) {
    return { items: payload as RecentProofItem[], shape: 'array' };
  }
  if (payload && typeof payload === 'object') {
    const obj = payload as Record<string, unknown>;
    if (Array.isArray(obj.items)) {
      return { items: obj.items as RecentProofItem[], shape: 'items' };
    }
    if (Array.isArray(obj.data)) {
      return { items: obj.data as RecentProofItem[], shape: 'data' };
    }
    if (Array.isArray(obj.orders)) {
      return { items: obj.orders as RecentProofItem[], shape: 'orders' };
    }
    if (Array.isArray(obj.proof)) {
      return { items: obj.proof as RecentProofItem[], shape: 'proof' };
    }
    return { items: null, shape: `object(${Object.keys(obj).join(',')})` };
  }
  return { items: null, shape: typeof payload };
}

export function RecentDeliveriesFeed({
  compact = false,
  fillDesktop = false,
}: RecentDeliveriesFeedProps) {
  const [items, setItems] = useState<RecentProofItem[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [showAllMobile, setShowAllMobile] = useState(false);
  const activeRef = useRef(true);
  const ctrlRef = useRef<AbortController | null>(null);
  const retryTimerRef = useRef<number | null>(null);
  const succeededRef = useRef(false);

  const loadProof = useCallback(
    async (attempt = 0, manual = false) => {
      if (!activeRef.current) return;
      ctrlRef.current?.abort();
      if (retryTimerRef.current !== null) {
        window.clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }

      const ctrl = new AbortController();
      ctrlRef.current = ctrl;
      const timeoutId = window.setTimeout(() => ctrl.abort(), 12000);
      const retryDelaysMs = [3000, 6000, 10000];
      const endpoints = ['/api/v1/public/recent-proof', '/api/public/recent-proof'];
      let gotItems = false;

      if (manual) {
        setSyncing(true);
      }

      try {
        for (let i = 0; i < endpoints.length; i++) {
          const ep = endpoints[i];
          const res = await fetch(apiUrl(ep), {
            method: 'GET',
            signal: ctrl.signal,
            cache: attempt > 0 || manual ? 'no-store' : 'no-cache',
            headers: { Accept: 'application/json' },
          });

          if (res.status === 404 && i < endpoints.length - 1) {
            continue;
          }
          if (!res.ok) {
            break;
          }

          const contentType = res.headers.get('content-type') || '';
          if (!contentType.includes('application/json')) {
            break;
          }

          const rawData: unknown = await res.json();
          const extracted = extractProofItems(rawData);
          if (!extracted.items) {
            break;
          }

          const normalized = extracted.items
            .filter((x) => x && typeof x === 'object' && (x.packageLabel || x.maskedPlayerId))
            .slice(0, compact ? 4 : 20);

          if (activeRef.current) {
            setItems(normalized);
            gotItems = normalized.length > 0;
            if (gotItems) succeededRef.current = true;
          }
          break;
        }
      } catch {
        // Silent retry handled below; card stays inside its shell
      } finally {
        window.clearTimeout(timeoutId);
        if (activeRef.current) {
          setLoaded(true);
          setSyncing(false);
          if (!gotItems && !succeededRef.current && attempt < retryDelaysMs.length) {
            retryTimerRef.current = window.setTimeout(() => {
              void loadProof(attempt + 1);
            }, retryDelaysMs[attempt]);
          }
        }
      }
    },
    [compact]
  );

  useEffect(() => {
    activeRef.current = true;
    succeededRef.current = false;
    void loadProof(0);

    const onFocus = () => {
      if (!succeededRef.current) {
        void loadProof(1);
      }
    };
    window.addEventListener('focus', onFocus);

    return () => {
      activeRef.current = false;
      if (retryTimerRef.current !== null) {
        window.clearTimeout(retryTimerRef.current);
      }
      window.removeEventListener('focus', onFocus);
      ctrlRef.current?.abort();
    };
  }, [loadProof]);

  const hasLiveItems = items.length > 0;
  const hasMoreThanMobileLimit = !compact && items.length > MOBILE_INITIAL_VISIBLE;
  const skeletonRows = compact ? 3 : 6;

  return (
    <section
      aria-label="Recent Deliveries"
      className={`bg-[#131417] border border-[#22242A] rounded-[6px] overflow-hidden flex flex-col w-full min-w-0 ${
        fillDesktop ? 'lg:h-full lg:min-h-[380px]' : compact ? '' : 'lg:min-h-[380px]'
      }`}
    >
      {/* Card Header */}
      <div className="px-4 sm:px-5 py-3.5 border-b border-[#22242A] flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <CheckCircle2 className="w-4 h-4 text-[#4ADE80] shrink-0" />
          <h2 className="text-[14px] font-semibold text-[#F4F4F5] truncate">
            Recent Deliveries
          </h2>
        </div>
        <div className="flex items-center gap-2 text-[11.5px] font-mono text-[#8E929E] shrink-0">
          <span>Masked IDs</span>
          <span aria-hidden="true" className="text-[#3F434D]">·</span>
          <span className="text-[#4ADE80]">Verified</span>
        </div>
      </div>

      {/* Card Body — always preserves frame height */}
      <div className="flex-1 flex flex-col min-h-0">
        {!loaded ? (
          <div className="divide-y divide-[#1D1F25] flex-1" aria-busy="true" aria-label="Loading recent deliveries">
            {Array.from({ length: skeletonRows }).map((_, i) => (
              <div
                key={i}
                className={`px-4 sm:px-5 py-3 flex items-center justify-between gap-3 motion-safe:animate-pulse ${
                  !compact && i >= 4 ? 'hidden lg:flex' : 'flex'
                }`}
              >
                <div className="space-y-1.5 min-w-0 flex-1">
                  <div className="h-3.5 w-32 sm:w-44 bg-[#22242A] rounded-[3px]" />
                  <div className="h-2.5 w-24 sm:w-32 bg-[#1B1D23] rounded-[3px]" />
                </div>
                <div className="h-3 w-12 bg-[#1B1D23] rounded-[3px] shrink-0" />
              </div>
            ))}
          </div>
        ) : !hasLiveItems ? (
          <div className="flex-1 flex flex-col items-center justify-center text-center px-6 py-10 sm:py-12 min-h-[190px]">
            <div className="w-9 h-9 rounded-[6px] border border-[#22242A] bg-[#0B0C0E] flex items-center justify-center mb-3">
              <RefreshCw
                className={`w-4 h-4 text-[#8E929E] ${
                  syncing ? 'animate-spin text-[#60A5FA]' : ''
                }`}
              />
            </div>
            <p className="text-[13.5px] font-medium text-[#E4E4E7]">
              Live deliveries syncing
            </p>
            <p className="text-[12px] text-[#8E929E] mt-1 max-w-[320px] leading-relaxed">
              Verified completions appear here automatically as orders are fulfilled. Player IDs stay masked for privacy.
            </p>
            <button
              type="button"
              onClick={() => void loadProof(0, true)}
              disabled={syncing}
              className="mt-4 h-9 px-4 text-[12px] font-medium text-[#D4D6DC] hover:text-[#FAFAFA] bg-[#0B0C0E] border border-[#22242A] hover:border-[#323640] disabled:opacity-50 rounded-[4px] inline-flex items-center gap-1.5 transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
              {syncing ? 'Syncing...' : 'Refresh'}
            </button>
          </div>
        ) : (
          <>
            <ul
              className={`divide-y divide-[#1D1F25] overflow-y-auto flex-1 ${
                compact ? 'max-h-48' : 'lg:max-h-[420px]'
              }`}
            >
              {items.map((item, idx) => {
                const hiddenOnMobile =
                  hasMoreThanMobileLimit && !showAllMobile && idx >= MOBILE_INITIAL_VISIBLE;
                const isGenericLabel =
                  item.maskedPlayerId === 'Voucher' ||
                  item.maskedPlayerId === 'Member' ||
                  item.maskedPlayerId === 'Verified';
                return (
                  <li
                    key={item.id || `${idx}-${item.maskedPlayerId}`}
                    className={`px-4 sm:px-5 py-3 items-center justify-between gap-3 hover:bg-[#181A20] transition-colors min-w-0 ${
                      hiddenOnMobile ? 'hidden lg:flex' : 'flex'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-[13px] font-medium text-[#F4F4F5] truncate">
                        {item.packageLabel}
                      </div>
                      <div className="text-[11.5px] font-mono text-[#8E929E] tabular-nums mt-0.5 flex flex-wrap items-center gap-x-1.5">
                        <span className="truncate">
                          {isGenericLabel ? item.maskedPlayerId : `ID ${item.maskedPlayerId}`}
                        </span>
                        <span aria-hidden="true" className="text-[#3F434D]">·</span>
                        <span className="text-[#4ADE80]">
                          {isGenericLabel ? 'Delivered' : 'Verified'}
                        </span>
                      </div>
                    </div>
                    <span className="text-[11.5px] font-mono text-[#A1A5B0] tabular-nums whitespace-nowrap shrink-0">
                      {item.relativeTime}
                    </span>
                  </li>
                );
              })}
            </ul>

            {hasMoreThanMobileLimit && (
              <div className="lg:hidden border-t border-[#22242A] px-4 py-2">
                <button
                  type="button"
                  onClick={() => setShowAllMobile((v) => !v)}
                  className="w-full h-9 text-[12px] font-medium text-[#A1A5B0] hover:text-[#FAFAFA] flex items-center justify-center gap-1.5 transition-colors"
                >
                  {showAllMobile ? (
                    <>
                      Show less
                      <ChevronUp className="w-3.5 h-3.5" />
                    </>
                  ) : (
                    <>
                      Show all ({items.length})
                      <ChevronDown className="w-3.5 h-3.5" />
                    </>
                  )}
                </button>
              </div>
            )}
          </>
        )}
      </div>

      {/* Quiet Footer Summary (non-compact only) */}
      {!compact && (
        <div className="px-4 sm:px-5 py-2.5 border-t border-[#22242A] bg-[#101114] flex items-center justify-between gap-2 text-[11px] text-[#71717A] shrink-0">
          <span className="truncate">Automated fulfillment · Zero customer details exposed</span>
          {hasLiveItems && (
            <span className="font-mono tabular-nums text-[#8E929E] shrink-0">
              {items.length} shown
            </span>
          )}
        </div>
      )}
    </section>
  );
}
