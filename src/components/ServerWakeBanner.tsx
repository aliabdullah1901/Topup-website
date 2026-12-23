import { AlertTriangle, Loader2, RefreshCw } from 'lucide-react';
import type { WakeSnapshot } from '../lib/wakeBackend';
import { RecentDeliveriesFeed } from './RecentDeliveriesFeed';

interface ServerWakeBannerProps {
  wake: WakeSnapshot & { retry: () => Promise<boolean> };
  onRetried?: () => void;
}

export function getWakeStageLabel(elapsedSec: number): string {
  if (elapsedSec < 8) return 'Connecting to store…';
  if (elapsedSec < 22) return 'Syncing queue…';
  return 'Almost ready…';
}

export function ServerWakeBanner({ wake, onRetried }: ServerWakeBannerProps) {
  if (wake.status !== 'waking' && wake.status !== 'timeout') return null;

  const isTimeout = wake.status === 'timeout';
  const stageLabel = isTimeout
    ? 'Store took longer than expected'
    : getWakeStageLabel(wake.elapsedSec);

  return (
    <div
      role="status"
      aria-live="polite"
      className={`fixed top-3 left-1/2 -translate-x-1/2 z-50 w-[calc(100%-24px)] max-w-[460px] rounded-[6px] border px-3.5 py-2.5 text-[12px] flex items-center justify-between gap-3 shadow-lg ${
        isTimeout
          ? 'bg-[#1D1516] border-[#EF4444]/40 text-[#FCA5A5]'
          : 'bg-[#13161E] border-[#2563EB]/40 text-[#BFDBFE]'
      }`}
    >
      <div className="flex items-center gap-2.5 min-w-0">
        {isTimeout ? (
          <AlertTriangle className="w-4 h-4 shrink-0 text-[#F87171]" />
        ) : (
          <Loader2 className="w-4 h-4 shrink-0 animate-spin text-[#60A5FA]" />
        )}
        <div className="min-w-0">
          <div className="font-medium truncate">{stageLabel}</div>
          <div className="text-[11px] opacity-80 truncate">
            {isTimeout ? 'Your inputs are safe. Tap to reconnect.' : 'Free-tier server is waking up.'}
          </div>
        </div>
      </div>

      <button
        type="button"
        onClick={async () => {
          const ok = await wake.retry();
          if (ok && onRetried) onRetried();
        }}
        className="h-8 px-3 shrink-0 rounded-[4px] bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-[12px] font-medium flex items-center gap-1.5 transition-colors"
      >
        <RefreshCw className="w-3 h-3" />
        Retry now
      </button>
    </div>
  );
}

export function BrandedWakeScreen({ wake, onRetried }: ServerWakeBannerProps) {
  const isTimeout = wake.status === 'timeout';
  const stageLabel = isTimeout
    ? 'Connection timed out'
    : wake.status === 'waking'
      ? getWakeStageLabel(wake.elapsedSec)
      : 'Connecting to store…';

  const progressPct = isTimeout
    ? 100
    : Math.min(92, Math.max(12, Math.round((wake.elapsedSec / Math.max(wake.maxWaitSec || 45, 30)) * 100)));

  return (
    <div className="min-h-screen bg-[#0B0C0E] text-[#F4F4F5] flex flex-col justify-center px-4 py-10 overflow-x-hidden">
      <div className="w-full max-w-[460px] mx-auto space-y-5">
        <div className="text-center space-y-1.5">
          <div className="text-[20px] font-semibold tracking-tight text-[#F4F4F5]">
            Candy E Store
          </div>
          <p className="text-[13px] text-[#93C5FD] flex items-center justify-center gap-2">
            {isTimeout ? (
              <AlertTriangle className="w-4 h-4 text-[#F87171]" />
            ) : (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-[#60A5FA]" />
            )}
            <span>{stageLabel}</span>
          </p>
        </div>

        {/* Progress Bar */}
        <div className="bg-[#131417] border border-[#22242A] rounded-[6px] p-4 space-y-3">
          <div className="h-1.5 w-full bg-[#1E2129] rounded-full overflow-hidden">
            <div
              className={`h-full transition-all duration-500 ${
                isTimeout ? 'bg-[#EF4444]' : 'bg-[#2563EB]'
              }`}
              style={{ width: `${progressPct}%` }}
            />
          </div>

          <div className="flex items-center justify-between gap-3 text-[12px] text-[#8E929E]">
            <span>
              {isTimeout
                ? 'Could not reach the store yet.'
                : 'Just a moment while the store warms up.'}
            </span>
            <button
              type="button"
              onClick={async () => {
                const ok = await wake.retry();
                if (ok && onRetried) onRetried();
              }}
              className="h-8 px-3 shrink-0 rounded-[4px] bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-[12px] font-medium flex items-center gap-1.5"
            >
              <RefreshCw className="w-3 h-3" />
              Retry now
            </button>
          </div>

          {/* Low-opacity skeleton cards */}
          <div className="grid grid-cols-2 gap-2.5 pt-1 opacity-45">
            {[0, 1].map((i) => (
              <div
                key={i}
                className="p-3 rounded-[5px] border border-[#22242A] bg-[#0B0C0E] space-y-2"
              >
                <div className="h-3 w-20 bg-[#22242A] rounded-[3px]" />
                <div className="h-4 w-14 bg-[#1E2129] rounded-[3px]" />
              </div>
            ))}
          </div>
        </div>

        {/* Optional compact masked Recent Deliveries preview with static fallback */}
        <RecentDeliveriesFeed collapsibleMobile={false} compact />
      </div>
    </div>
  );
}
