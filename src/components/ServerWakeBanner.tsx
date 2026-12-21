import { Loader2, RefreshCw, AlertTriangle } from 'lucide-react';
import type { WakeSnapshot } from '../lib/wakeBackend';

interface ServerWakeBannerProps {
  wake: WakeSnapshot & { retry: () => Promise<boolean> };
  onRetried?: () => void;
}

export function ServerWakeBanner({ wake, onRetried }: ServerWakeBannerProps) {
  if (wake.status !== 'waking' && wake.status !== 'timeout') return null;

  const isTimeout = wake.status === 'timeout';

  return (
    <div
      role="status"
      aria-live="polite"
      className={`fixed top-3 left-1/2 -translate-x-1/2 z-50 w-[calc(100%-24px)] max-w-[520px] rounded-[6px] border px-4 py-2.5 text-[12px] flex items-center justify-between gap-3 shadow-lg ${
        isTimeout
          ? 'bg-[#1D1516] border-[#EF4444]/40 text-[#FCA5A5]'
          : 'bg-[#151821] border-[#2563EB]/40 text-[#BFDBFE]'
      }`}
    >
      <div className="flex items-center gap-2.5 min-w-0">
        {isTimeout ? (
          <AlertTriangle className="w-4 h-4 shrink-0 text-[#F87171]" />
        ) : (
          <Loader2 className="w-4 h-4 shrink-0 animate-spin text-[#60A5FA]" />
        )}
        <div className="min-w-0">
          <div className="font-medium">
            {isTimeout ? 'Server did not respond in time' : 'Server is waking up...'}
          </div>
          <div className="text-[11px] opacity-80 font-mono tabular-nums truncate">
            {isTimeout
              ? `Tried ${wake.attempt} times (${wake.elapsedSec}s). Your inputs are saved.`
              : `Attempt ${wake.attempt} · ${wake.elapsedSec}s / ${wake.maxWaitSec}s — please wait`}
          </div>
        </div>
      </div>

      {isTimeout && (
        <button
          type="button"
          onClick={async () => {
            const ok = await wake.retry();
            if (ok && onRetried) onRetried();
          }}
          className="h-7 px-3 shrink-0 rounded-[4px] bg-[#2563EB] hover:bg-[#1D4ED8] text-white font-medium flex items-center gap-1.5 transition-colors"
        >
          <RefreshCw className="w-3 h-3" />
          Retry
        </button>
      )}
    </div>
  );
}
