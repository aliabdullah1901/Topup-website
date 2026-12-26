import { useMemo, useState } from 'react';
import { AlertTriangle, Check, Copy, Trash2 } from 'lucide-react';
import {
  buildExtractionPreviewSummary,
  extractPlayerIds,
  type ExtractDedupeMode,
} from '../lib/playerIdExtractor';

interface PlayerIdExtractorPanelProps {
  rawText: string;
  onRawTextChange: (value: string) => void;
  onApplyIds: (ids: string[], dedupeMode: ExtractDedupeMode, totalAvailable: number) => void;
  dedupeMode: ExtractDedupeMode;
  onDedupeModeChange: (mode: ExtractDedupeMode) => void;
  allowKeepDuplicates?: boolean;
  maxIds?: number;
  existingCount?: number;
}

export function PlayerIdExtractorPanel({
  rawText,
  onRawTextChange,
  onApplyIds,
  dedupeMode,
  onDedupeModeChange,
  allowKeepDuplicates = true,
  maxIds = 100,
  existingCount = 0,
}: PlayerIdExtractorPanelProps) {
  const [copiedFormat, setCopiedFormat] = useState<'CSV' | 'LINES' | null>(null);

  const effectiveMode: ExtractDedupeMode = allowKeepDuplicates ? dedupeMode : 'UNIQUE';

  const extraction = useMemo(() => extractPlayerIds(rawText), [rawText]);
  const preview = useMemo(
    () => buildExtractionPreviewSummary(extraction, effectiveMode, maxIds),
    [extraction, effectiveMode, maxIds]
  );

  async function copyOutput(format: 'CSV' | 'LINES') {
    const text = format === 'CSV' ? preview.csvOutput : preview.linesOutput;
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedFormat(format);
      window.setTimeout(() => setCopiedFormat(null), 1500);
    } catch {
      // Fallback ignored if clipboard blocked
    }
  }

  const remainingCapacity = Math.max(0, maxIds - existingCount);
  const willTruncate = preview.appliedCount > remainingCapacity;

  return (
    <div className="space-y-2.5">
      <textarea
        rows={4}
        value={rawText}
        onChange={(e) => onRawTextChange(e.target.value)}
        placeholder={'Paste messy WhatsApp logs, names, commas, or one ID per line:\nAli 5123456789\nNo UC\n5987654321, 0300-1234567'}
        className="w-full p-2.5 text-[12px] font-mono bg-[#0B0C0E] border border-[#2A2D35] rounded-[4px] text-[#FAFAFA] placeholder:text-[#52525B] focus:outline-none focus:border-[#2563EB] leading-relaxed"
      />

      {allowKeepDuplicates && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
          <span className="text-[#8E929E]">Duplicate mode</span>
          <div className="inline-flex rounded-[4px] border border-[#2A2D35] bg-[#0B0C0E] overflow-hidden">
            <button
              type="button"
              onClick={() => onDedupeModeChange('UNIQUE')}
              className={`h-7 px-2.5 font-medium transition-colors ${
                effectiveMode === 'UNIQUE'
                  ? 'bg-[#2563EB]/20 text-[#93C5FD]'
                  : 'text-[#8E929E] hover:text-[#E4E4E7]'
              }`}
            >
              Unique Only
            </button>
            <button
              type="button"
              onClick={() => onDedupeModeChange('KEEP_DUPLICATES')}
              className={`h-7 px-2.5 font-medium border-l border-[#2A2D35] transition-colors ${
                effectiveMode === 'KEEP_DUPLICATES'
                  ? 'bg-[#2563EB]/20 text-[#93C5FD]'
                  : 'text-[#8E929E] hover:text-[#E4E4E7]'
              }`}
            >
              Keep Duplicates
            </button>
          </div>
        </div>
      )}

      {rawText.trim().length > 0 && (
        <div className="bg-[#0B0C0E] border border-[#22242A] rounded-[4px] p-2.5 space-y-2">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] font-mono tabular-nums">
            <span className="text-[#4ADE80]">
              Valid: {preview.uniqueCount}
              {effectiveMode === 'KEEP_DUPLICATES' && preview.duplicateCount > 0
                ? ` (${preview.validCount} total)`
                : ''}
            </span>
            <span className={preview.duplicateCount > 0 ? 'text-[#FBBF24]' : 'text-[#71717A]'}>
              Duplicates: {preview.duplicateCount}
            </span>
            <span className={preview.flaggedCount > 0 ? 'text-[#FCA5A5]' : 'text-[#71717A]'}>
              Flagged: {preview.flaggedCount}
            </span>
            {preview.maskedCount > 0 && (
              <span className="text-[#8E929E]">Filtered: {preview.maskedCount}</span>
            )}
          </div>

          {preview.appliedCount > 0 && (
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[11px] text-[#8E929E]">
                <span>Preview ({preview.appliedCount} ready to apply)</span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void copyOutput('CSV')}
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[3px] border border-[#2A2D35] text-[#A1A1AA] hover:text-[#FAFAFA]"
                  >
                    {copiedFormat === 'CSV' ? (
                      <Check className="w-3 h-3 text-[#4ADE80]" />
                    ) : (
                      <Copy className="w-3 h-3" />
                    )}
                    CSV
                  </button>
                  <button
                    type="button"
                    onClick={() => void copyOutput('LINES')}
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[3px] border border-[#2A2D35] text-[#A1A1AA] hover:text-[#FAFAFA]"
                  >
                    {copiedFormat === 'LINES' ? (
                      <Check className="w-3 h-3 text-[#4ADE80]" />
                    ) : (
                      <Copy className="w-3 h-3" />
                    )}
                    Lines
                  </button>
                </div>
              </div>
              <div className="max-h-[96px] overflow-y-auto px-2 py-1.5 bg-[#131417] border border-[#22242A] rounded-[3px] text-[11.5px] font-mono text-[#E4E4E7] break-all leading-relaxed">
                {preview.csvOutput}
              </div>
            </div>
          )}

          {extraction.flaggedItems.length > 0 && (
            <div className="rounded-[3px] border border-[#EF4444]/35 bg-[#261414]/60 p-2 space-y-1">
              <div className="text-[11px] font-medium text-[#FCA5A5] flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                Flagged items excluded automatically ({extraction.flaggedItems.length})
              </div>
              <div className="max-h-[84px] overflow-y-auto space-y-0.5 text-[11px] font-mono">
                {extraction.flaggedItems.map((item, idx) => (
                  <div key={`${item.value}-${idx}`} className="flex items-center justify-between gap-2 text-[#FECACA]">
                    <span className="truncate">{item.value}</span>
                    <span className="text-[10.5px] text-[#FCA5A5] font-sans shrink-0">
                      {item.note}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {willTruncate && preview.appliedCount > 0 && (
            <p className="text-[11px] text-[#FBBF24]">
              Only {remainingCapacity} slot{remainingCapacity === 1 ? '' : 's'} left in this order (max {maxIds} IDs).
            </p>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          disabled={!rawText}
          onClick={() => onRawTextChange('')}
          className="h-8 px-2.5 text-[11.5px] text-[#8E929E] hover:text-[#FAFAFA] border border-[#2A2D35] rounded-[4px] inline-flex items-center gap-1 disabled:opacity-40"
        >
          <Trash2 className="w-3 h-3" />
          Clear
        </button>
        <button
          type="button"
          disabled={preview.appliedCount === 0 || remainingCapacity === 0}
          onClick={() => onApplyIds(preview.idsToApply, effectiveMode, preview.appliedCount)}
          className="h-8 px-3 text-[11.5px] font-medium text-[#FAFAFA] bg-[#2563EB] hover:bg-[#1D4ED8] rounded-[4px] disabled:opacity-40 disabled:cursor-not-allowed"
        >
          {preview.appliedCount > 0
            ? `Apply to Order (${Math.min(preview.appliedCount, remainingCapacity)})`
            : 'Apply to Order'}
        </button>
      </div>
    </div>
  );
}
