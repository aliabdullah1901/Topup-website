import { useEffect, useMemo, useState } from 'react';
import { AlertCircle, Check, Copy, Download, Loader2, Share2, X } from 'lucide-react';
import type { ReceiptOrderPayload } from '../types/receipt';
import { buildReceiptFileName, buildReceiptRenderData } from '../utils/receiptEngine';
import { renderReceiptToPngBlob } from '../utils/receiptCanvas';
import { ReceiptCanvasPreview } from './ReceiptCanvasPreview';

interface CustomerReceiptModalProps {
  open: boolean;
  loading: boolean;
  orderCode: string;
  receipt: ReceiptOrderPayload | null;
  errorMessage: string | null;
  onClose: () => void;
}

export function CustomerReceiptModal({
  open,
  loading,
  orderCode,
  receipt,
  errorMessage,
  onClose,
}: CustomerReceiptModalProps) {
  const [downloading, setDownloading] = useState(false);
  const [copied, setCopied] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    setActionError(null);
    setCopied(false);
  }, [open, orderCode]);

  const renderData = useMemo(
    () => (receipt ? buildReceiptRenderData(receipt) : null),
    [receipt]
  );

  if (!open) return null;

  const canShareFiles =
    typeof navigator !== 'undefined' &&
    typeof navigator.share === 'function' &&
    typeof File !== 'undefined';

  async function handleDownload() {
    if (!renderData || !receipt) return;
    setActionError(null);
    setDownloading(true);
    try {
      const { blob } = await renderReceiptToPngBlob(renderData, 2);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = buildReceiptFileName(receipt.orderNumber);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => URL.revokeObjectURL(url), 1500);
    } catch {
      setActionError('Could not download receipt image.');
    } finally {
      setDownloading(false);
    }
  }

  async function handleCopy() {
    if (!renderData) return;
    setActionError(null);
    try {
      const { blob } = await renderReceiptToPngBlob(renderData, 2);
      if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        setCopied(true);
        setTimeout(() => setCopied(false), 1800);
      } else {
        setActionError('Image copy is not supported on this browser. Please use Download PNG.');
      }
    } catch {
      setActionError('Could not copy receipt image. Please use Download PNG.');
    }
  }

  async function handleShare() {
    if (!renderData || !receipt || !canShareFiles) return;
    setActionError(null);
    setSharing(true);
    try {
      const { blob } = await renderReceiptToPngBlob(renderData, 2);
      const file = new File([blob], buildReceiptFileName(receipt.orderNumber), {
        type: 'image/png',
      });
      if (navigator.canShare && !navigator.canShare({ files: [file] })) {
        await handleDownload();
        return;
      }
      await navigator.share({
        title: `Receipt ${receipt.orderNumber}`,
        files: [file],
      });
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        setActionError('Could not share receipt. Try Download PNG instead.');
      }
    } finally {
      setSharing(false);
    }
  }

  return (
    <div className="fixed inset-0 z-[70] bg-black/80 flex items-center justify-center p-4">
      <div className="w-full max-w-[540px] bg-[#131417] border border-[#22242A] rounded-[8px] overflow-hidden max-h-[92vh] flex flex-col">
        <div className="px-4 py-3 border-b border-[#22242A] flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-[14px] font-semibold text-[#F4F4F5] truncate">Order Receipt</h3>
            <p className="text-[11px] font-mono text-[#8E929E] truncate">{orderCode}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close receipt modal"
            className="w-7 h-7 rounded-[4px] text-[#8E929E] hover:text-[#F4F4F5] hover:bg-[#1E2026] flex items-center justify-center"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 overflow-y-auto flex-1">
          {loading ? (
            <div className="py-12 flex flex-col items-center justify-center gap-3 text-[#A1A1AA]">
              <Loader2 className="w-6 h-6 animate-spin text-[#60A5FA]" />
              <div className="text-[13px]">Fetching player name & preparing receipt...</div>
            </div>
          ) : renderData && receipt ? (
            <div className="space-y-3">
              <div className="flex justify-center">
                <div className="w-full max-w-[460px]">
                  <ReceiptCanvasPreview data={renderData} scale={2} />
                </div>
              </div>
              {actionError && (
                <div className="text-[12px] text-[#F87171] bg-[#EF4444]/10 border border-[#EF4444]/30 rounded-[4px] px-3 py-2">
                  {actionError}
                </div>
              )}
              <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleCopy}
                  className="h-9 px-3 text-[12px] font-medium border border-[#2A2D35] hover:border-[#3B82F6] text-[#E4E4E7] rounded-[5px] inline-flex items-center gap-1.5"
                >
                  {copied ? <Check className="w-3.5 h-3.5 text-[#4ADE80]" /> : <Copy className="w-3.5 h-3.5" />}
                  {copied ? 'Copied' : 'Copy Image'}
                </button>
                {canShareFiles && (
                  <button
                    type="button"
                    disabled={sharing}
                    onClick={handleShare}
                    className="h-9 px-3 text-[12px] font-medium border border-[#2A2D35] hover:border-[#3B82F6] text-[#E4E4E7] rounded-[5px] inline-flex items-center gap-1.5 disabled:opacity-50"
                  >
                    <Share2 className="w-3.5 h-3.5" />
                    {sharing ? 'Sharing...' : 'Share'}
                  </button>
                )}
                <button
                  type="button"
                  disabled={downloading}
                  onClick={handleDownload}
                  className="h-9 px-4 text-[12px] font-medium bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-[5px] inline-flex items-center gap-1.5 disabled:opacity-50"
                >
                  <Download className="w-3.5 h-3.5" />
                  {downloading ? 'Preparing...' : 'Download PNG'}
                </button>
              </div>
            </div>
          ) : (
            <div className="py-10 px-4 flex flex-col items-center text-center gap-2.5">
              <div className="w-10 h-10 rounded-full bg-[#EF4444]/10 border border-[#EF4444]/30 flex items-center justify-center">
                <AlertCircle className="w-5 h-5 text-[#F87171]" />
              </div>
              <div className="text-[14px] font-semibold text-[#F4F4F5]">Receipt not available</div>
              <p className="text-[12px] text-[#8E929E] max-w-[340px]">
                {errorMessage || 'We could not verify the player name for this order, so a receipt cannot be generated right now.'}
              </p>
              <button
                type="button"
                onClick={onClose}
                className="mt-2 h-8 px-4 text-[12px] font-medium border border-[#2A2D35] hover:border-[#3F434E] text-[#E4E4E7] rounded-[5px]"
              >
                Close
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
