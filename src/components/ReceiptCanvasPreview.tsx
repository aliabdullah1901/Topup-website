import { useEffect, useRef } from 'react';
import { ExportScale, ReceiptRenderData } from '../types/receipt';
import { drawReceiptToCanvas, ReceiptCanvasDimensions } from '../utils/receiptCanvas';

interface ReceiptCanvasPreviewProps {
  data: ReceiptRenderData;
  scale: ExportScale;
  onDimensionsChange?: (dims: ReceiptCanvasDimensions) => void;
  className?: string;
}

export function ReceiptCanvasPreview({
  data,
  scale,
  onDimensionsChange,
  className = '',
}: ReceiptCanvasPreviewProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    let active = true;
    const render = () => {
      if (!active || !canvasRef.current) return;
      const dims = drawReceiptToCanvas(canvasRef.current, data, scale);
      onDimensionsChange?.(dims);
    };
    render();
    if (typeof document !== 'undefined' && document.fonts?.ready) {
      document.fonts.ready.then(render);
    }
    return () => {
      active = false;
    };
  }, [data, scale, onDimensionsChange]);

  return (
    <canvas
      ref={canvasRef}
      aria-label={
        data.type === 'REDEEM_CART'
          ? 'Receipt preview for Redeem ORDER DETAILS'
          : data.type === 'ORDER_CARD_SG'
            ? 'Receipt preview for Card / Prime ORDER DETAILS'
            : 'Receipt preview for Transaction Details'
      }
      className={`block w-full h-auto rounded-lg shadow-[0_12px_36px_rgba(0,0,0,0.45)] ${className}`}
    />
  );
}
