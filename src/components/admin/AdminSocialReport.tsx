import { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, Copy, RefreshCw, RotateCcw, Share2 } from 'lucide-react';
import { apiFetch, ApiError, formatTimestamp } from '../../lib/api';
import type { SocialReportResponse } from '../../types/portal';

interface AdminSocialReportProps {
  onNotify: (tone: 'success' | 'error', text: string) => void;
}

function buildSocialPostText(report: SocialReportResponse, includePacks: boolean): string {
  const lines: string[] = [];
  if (report.isFirstReport) {
    lines.push('Candy E Store — Completed Deliveries Report');
    lines.push(`Total Completed: ${report.cumulativeCompleted.toLocaleString()}`);
    if (includePacks && report.cumulativeByPack.length > 0) {
      lines.push('');
      lines.push('Pack Breakdown:');
      for (const p of report.cumulativeByPack) {
        lines.push(`• ${p.packLabel}: ${p.count.toLocaleString()}`);
      }
    }
  } else {
    const sinceLabel = report.lastReportAt ? report.lastReportAt.slice(0, 10) : 'previous report';
    lines.push(`Candy E Store — Delivery Update (since ${sinceLabel})`);
    lines.push(`New Completed: ${report.deltaCompleted.toLocaleString()}`);
    if (includePacks && report.deltaByPack.length > 0) {
      lines.push('New Pack Breakdown:');
      for (const p of report.deltaByPack) {
        lines.push(`• ${p.packLabel}: ${p.count.toLocaleString()}`);
      }
    }
    lines.push('');
    lines.push(`All-Time Completed: ${report.cumulativeCompleted.toLocaleString()}`);
  }
  return lines.join('\n');
}

export function AdminSocialReport({ onNotify }: AdminSocialReportProps) {
  const [report, setReport] = useState<SocialReportResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [showPacks, setShowPacks] = useState(true);
  const [confirmAdvance, setConfirmAdvance] = useState(false);
  const [overrideInput, setOverrideInput] = useState('');
  const [appliedOverrideIso, setAppliedOverrideIso] = useState<string | null>(null);

  const loadReport = useCallback(
    async (overrideIso?: string | null) => {
      setLoading(true);
      try {
        const activeOverride = overrideIso !== undefined ? overrideIso : appliedOverrideIso;
        const url = activeOverride
          ? `/api/v1/admin/social-report?lastReportedDate=${encodeURIComponent(activeOverride)}`
          : '/api/v1/admin/social-report';
        const data = await apiFetch<SocialReportResponse>(url);
        setReport(data);
      } catch (err) {
        onNotify('error', err instanceof ApiError ? err.message : 'Unable to load social report.');
      } finally {
        setLoading(false);
      }
    },
    [appliedOverrideIso, onNotify]
  );

  useEffect(() => {
    void loadReport();
  }, [loadReport]);

  function handleApplyOverride() {
    if (!overrideInput.trim()) {
      setAppliedOverrideIso(null);
      return;
    }
    const parsed = new Date(overrideInput);
    if (!Number.isFinite(parsed.getTime())) {
      onNotify('error', 'Enter a valid date and time for Last Reported Date.');
      return;
    }
    const iso = parsed.toISOString();
    setAppliedOverrideIso(iso);
    void loadReport(iso);
  }

  function handleClearOverride() {
    setOverrideInput('');
    setAppliedOverrideIso(null);
    void loadReport(null);
  }

  const postText = useMemo(
    () => (report ? buildSocialPostText(report, showPacks) : ''),
    [report, showPacks]
  );

  async function handleCopyPost() {
    if (!postText) return;
    try {
      await navigator.clipboard.writeText(postText);
      setCopied(true);
      onNotify('success', 'Social report text copied.');
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      onNotify('error', 'Could not copy automatically.');
    }
  }

  async function handleAdvance(customCheckpointAt?: string | null) {
    if (busy) return;
    setBusy(true);
    try {
      const body: Record<string, unknown> = { confirm: true };
      if (customCheckpointAt) body.checkpointAt = customCheckpointAt;
      const updated = await apiFetch<SocialReportResponse>('/api/v1/admin/social-report/advance', {
        method: 'POST',
        body: JSON.stringify(body),
      });
      setReport(updated);
      setConfirmAdvance(false);
      if (customCheckpointAt) {
        setOverrideInput('');
        setAppliedOverrideIso(null);
      }
      onNotify(
        'success',
        customCheckpointAt
          ? 'Checkpoint saved to the selected date.'
          : 'Checkpoint updated. Future reports will count new completions from now.'
      );
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Could not advance checkpoint.');
    } finally {
      setBusy(false);
    }
  }

  async function handleUndo() {
    if (busy) return;
    setBusy(true);
    try {
      const updated = await apiFetch<SocialReportResponse>('/api/v1/admin/social-report/undo', {
        method: 'POST',
      });
      setReport(updated);
      onNotify('success', 'Reverted to previous checkpoint.');
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Could not undo checkpoint.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="bg-[#131417] border border-[#22242A] rounded-[6px] overflow-x-clip min-w-0">
      <div className="p-4 border-b border-[#22242A] flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[14px] font-semibold text-[#F4F4F5] flex items-center gap-2">
            <Share2 className="w-4 h-4 text-[#60A5FA]" />
            Social Delivery Report
            {report?.usingOverride && (
              <span className="px-1.5 py-0.5 text-[10px] font-mono rounded-[3px] border border-[#F59E0B]/40 bg-[#F59E0B]/10 text-[#FBBF24]">
                Manual Override
              </span>
            )}
          </h2>
          <p className="text-[12px] text-[#8E929E] mt-0.5">
            {report
              ? report.isFirstReport
                ? 'First run: showing full completed history with daily & pack totals.'
                : `Window: ${report.effectiveFrom ? formatTimestamp(report.effectiveFrom) : 'Start'} → ${report.effectiveTo ? formatTimestamp(report.effectiveTo) : 'Now'}`
              : 'Zero-PII completed order summary ready for social posts.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadReport()}
            className="h-8 px-2.5 text-[12px] text-[#A1A5B0] hover:text-[#F4F4F5] border border-[#22242A] rounded-[4px] flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            disabled={!report || busy}
            onClick={handleCopyPost}
            className="h-8 px-3 text-[12px] font-medium bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-[4px] flex items-center gap-1.5 disabled:opacity-40"
          >
            {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
            {copied ? 'Copied' : 'Copy Social Post'}
          </button>
          {report?.canUndo && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleUndo()}
              className="h-8 px-2.5 text-[12px] text-[#FBBF24] border border-[#F59E0B]/40 hover:bg-[#F59E0B]/10 rounded-[4px] flex items-center gap-1.5 disabled:opacity-40"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Undo Checkpoint
            </button>
          )}
          <button
            type="button"
            disabled={!report || busy}
            onClick={() => setConfirmAdvance(true)}
            className="h-8 px-3 text-[12px] font-medium border border-[#22C55E]/45 text-[#4ADE80] hover:bg-[#22C55E]/10 rounded-[4px] disabled:opacity-40"
          >
            Advance Checkpoint
          </button>
        </div>
      </div>

      {/* Manual "Last Reported Date" Override Bar */}
      <div className="px-4 py-3 border-b border-[#22242A] bg-[#0F1013] flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap items-end gap-2">
          <div>
            <label className="block text-[10.5px] font-medium uppercase tracking-wider text-[#8E929E] mb-1">
              Last Reported Date (Manual Override)
            </label>
            <input
              type="datetime-local"
              value={overrideInput}
              onChange={(e) => setOverrideInput(e.target.value)}
              className="h-8 px-2.5 text-[12px] font-mono bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5] focus:outline-none focus:border-[#2563EB]"
            />
          </div>
          <button
            type="button"
            disabled={loading || !overrideInput}
            onClick={handleApplyOverride}
            className="h-8 px-3 text-[12px] font-medium bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-[4px] disabled:opacity-40"
          >
            Apply
          </button>
          {(appliedOverrideIso || overrideInput) && (
            <button
              type="button"
              disabled={loading}
              onClick={handleClearOverride}
              className="h-8 px-2.5 text-[12px] text-[#A1A5B0] hover:text-[#F4F4F5] border border-[#22242A] rounded-[4px]"
            >
              Reset
            </button>
          )}
          {appliedOverrideIso && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleAdvance(appliedOverrideIso)}
              className="h-8 px-2.5 text-[12px] font-medium border border-[#22C55E]/40 text-[#4ADE80] hover:bg-[#22C55E]/10 rounded-[4px] disabled:opacity-40"
            >
              Save as Checkpoint
            </button>
          )}
        </div>
        <div className="text-[11px] font-mono text-[#8E929E]">
          {report?.effectiveFrom
            ? `From ${formatTimestamp(report.effectiveFrom)}`
            : 'From Beginning'}
          {' → '}
          {report?.effectiveTo ? formatTimestamp(report.effectiveTo) : 'Now'}
          {report?.savedCheckpointAt && report.usingOverride && (
            <span className="ml-2 text-[#71717A]">
              (Saved: {formatTimestamp(report.savedCheckpointAt)})
            </span>
          )}
        </div>
      </div>

      {confirmAdvance && (
        <div className="px-4 py-3 bg-[#17201A] border-b border-[#22C55E]/35 flex flex-wrap items-center justify-between gap-2 text-[12px]">
          <span className="text-[#DCFCE7]">
            Mark current completed orders as reported? Next run will count only newly completed orders after right now.
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => setConfirmAdvance(false)}
              className="h-7 px-2.5 text-[#A1A5B0] border border-[#2A2D35] rounded-[4px]"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleAdvance()}
              className="h-7 px-3 font-medium bg-[#16A34A] hover:bg-[#15803D] text-white rounded-[4px]"
            >
              {busy ? 'Saving...' : 'Confirm Checkpoint'}
            </button>
          </div>
        </div>
      )}

      {loading && !report ? (
        <div className="p-8 text-center text-[13px] text-[#71717A]">Loading delivery totals...</div>
      ) : report ? (
        <div className="p-4 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="bg-[#0B0C0E] border border-[#22242A] rounded-[5px] p-3.5">
              <div className="text-[11px] uppercase tracking-wider text-[#71717A]">
                {report.isFirstReport ? 'Initial Full History' : 'New Since Checkpoint'}
              </div>
              <div className="text-[22px] font-mono font-semibold text-[#4ADE80] tabular-nums mt-1">
                {report.deltaCompleted.toLocaleString()}
              </div>
            </div>
            <div className="bg-[#0B0C0E] border border-[#22242A] rounded-[5px] p-3.5">
              <div className="text-[11px] uppercase tracking-wider text-[#71717A]">
                All-Time Completed
              </div>
              <div className="text-[22px] font-mono font-semibold text-[#FAFAFA] tabular-nums mt-1">
                {report.cumulativeCompleted.toLocaleString()}
              </div>
            </div>
            <div className="bg-[#0B0C0E] border border-[#22242A] rounded-[5px] p-3.5">
              <div className="text-[11px] uppercase tracking-wider text-[#71717A]">
                Saved Checkpoints
              </div>
              <div className="text-[22px] font-mono font-semibold text-[#60A5FA] tabular-nums mt-1">
                {report.historyCount}
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between">
            <h3 className="text-[12px] font-semibold text-[#D4D6DC]">Plain-Text Post Preview</h3>
            <label className="inline-flex items-center gap-1.5 text-[11.5px] text-[#A1A5B0] cursor-pointer">
              <input
                type="checkbox"
                checked={showPacks}
                onChange={(e) => setShowPacks(e.target.checked)}
                className="accent-[#2563EB]"
              />
              Show pack &amp; daily breakdown
            </label>
          </div>

          <pre className="bg-[#0B0C0E] border border-[#22242A] rounded-[5px] p-3.5 text-[12px] font-mono text-[#E4E4E7] whitespace-pre-wrap leading-relaxed">
            {postText}
          </pre>

          {showPacks && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="bg-[#0B0C0E] border border-[#22242A] rounded-[5px] p-3.5">
                <div className="text-[11.5px] font-semibold text-[#D4D6DC] mb-2">
                  {report.isFirstReport ? 'Pack Totals (All-Time)' : 'Pack Breakdown (New Since Checkpoint)'}
                </div>
                {(report.isFirstReport ? report.cumulativeByPack : report.deltaByPack).length === 0 ? (
                  <p className="text-[12px] text-[#71717A]">No completions in this window.</p>
                ) : (
                  <div className="space-y-1.5 text-[12px]">
                    {(report.isFirstReport ? report.cumulativeByPack : report.deltaByPack).map((p) => (
                      <div key={p.packKey} className="flex items-center justify-between">
                        <span className="text-[#A1A5B0] truncate pr-2">{p.packLabel}</span>
                        <span className="font-mono text-[#FAFAFA] tabular-nums">
                          {p.count.toLocaleString()}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="bg-[#0B0C0E] border border-[#22242A] rounded-[5px] p-3.5">
                <div className="text-[11.5px] font-semibold text-[#D4D6DC] mb-2">
                  Daily Completions (Asia/Karachi)
                </div>
                {report.dailyBreakdown.length === 0 ? (
                  <p className="text-[12px] text-[#71717A]">No completed orders recorded yet.</p>
                ) : (
                  <div className="space-y-1.5 text-[12px] max-h-[200px] overflow-y-auto pr-1">
                    {report.dailyBreakdown.map((d) => (
                      <div key={d.dateKey} className="flex items-center justify-between">
                        <span className="font-mono text-[#A1A5B0]">{d.dateKey}</span>
                        <span className="font-mono text-[#FAFAFA] tabular-nums">
                          {d.count.toLocaleString()}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      ) : null}
    </section>
  );
}
