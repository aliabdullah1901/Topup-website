import { ExportScale, ReceiptRenderData, ReceiptType } from '../types/receipt';

const FONT_BODY = '"DM Sans", system-ui, -apple-system, "Segoe UI", sans-serif';
const FONT_DISPLAY = '"Plus Jakarta Sans", "DM Sans", system-ui, -apple-system, sans-serif';

const COLORS = {
  redeemBg: '#14182B',
  txBg: '#181D30',
  redeemDivider: '#232842',
  txDivider: '#282D42',
  label: '#9498A6',
  value: '#F2F4FA',
  rewardOrange: '#D65A35',
  feedbackBlue: '#3478F6',
  coinHighlight: '#EAF0F8',
  coinMid: '#B5BDC6',
  coinShadow: '#5D7290',
} as const;

export interface ReceiptCanvasDimensions {
  logicalWidth: number;
  logicalHeight: number;
  pixelWidth: number;
  pixelHeight: number;
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  if (!text) return [''];
  if (ctx.measureText(text).width <= maxWidth) return [text];

  const words = text.split(/\s+/);
  const lines: string[] = [];
  let current = '';

  const pushLongWord = (word: string) => {
    let chunk = '';
    for (const ch of word) {
      if (ctx.measureText(chunk + ch).width > maxWidth && chunk.length > 0) {
        lines.push(chunk);
        chunk = ch;
      } else {
        chunk += ch;
      }
    }
    if (chunk) current = chunk;
  };

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      if (current) {
        lines.push(current);
        current = '';
      }
      if (ctx.measureText(word).width > maxWidth) {
        pushLongWord(word);
      } else {
        current = word;
      }
    }
  }

  if (current) lines.push(current);
  return lines.length ? lines : [''];
}

function drawVipCoin(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  diameter: number
): void {
  const r = diameter / 2;
  ctx.save();
  const grad = ctx.createRadialGradient(
    cx - r * 0.28,
    cy - r * 0.28,
    r * 0.08,
    cx,
    cy,
    r * 1.1
  );
  grad.addColorStop(0, COLORS.coinHighlight);
  grad.addColorStop(0.55, COLORS.coinMid);
  grad.addColorStop(1, COLORS.coinShadow);
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = grad;
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(cx, cy - r * 0.42);
  ctx.lineTo(cx + r * 0.36, cy + r * 0.18);
  ctx.lineTo(cx, cy - r * 0.02);
  ctx.lineTo(cx - r * 0.36, cy + r * 0.18);
  ctx.closePath();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
  ctx.lineWidth = Math.max(1, diameter * 0.08);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.stroke();
  ctx.restore();
}

function drawCloseIcon(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  size: number,
  color: string
): void {
  const half = size / 2;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.6;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(cx - half, cy - half);
  ctx.lineTo(cx + half, cy + half);
  ctx.moveTo(cx + half, cy - half);
  ctx.lineTo(cx - half, cy + half);
  ctx.stroke();
  ctx.restore();
}

export function getReceiptLayoutMetrics(
  ctx: CanvasRenderingContext2D,
  data: ReceiptRenderData
): {
  width: number;
  height: number;
  orderLines: string[];
  paymentLines: string[];
  productLines: string[];
  rewardsLines: string[];
  accountLine1: string[];
  hasReward: boolean;
} {
  const isRedeem = data.type === ReceiptType.REDEEM_CART;
  const isCard = data.type === ReceiptType.ORDER_CARD_SG;
  const isOrderDetails = isRedeem || isCard;
  const width = isOrderDetails ? 600 : 440;
  const padX = isOrderDetails ? 44 : 30;
  const labelWidth = isOrderDetails ? 148 : 146;
  const valueMaxWidth = width - padX * 2 - labelWidth;
  const lineH = 21;
  const rowGap = isOrderDetails ? 12 : 14;
  const hasReward = isCard
    ? (data.rewardsText ?? '').trim() !== ''
    : data.ucReward.trim() !== '' && data.ucReward.trim() !== '0';

  ctx.font = `400 13.5px ${FONT_BODY}`;
  const orderLines = wrapTextLines(ctx, data.orderNumber || '-', valueMaxWidth);
  const paymentLines = wrapTextLines(ctx, data.paymentMethod || '-', valueMaxWidth);
  const productLines = wrapTextLines(ctx, data.productLabel || '-', valueMaxWidth);
  const rewardsLines = isCard
    ? wrapTextLines(ctx, data.rewardsText || 'No Rewards', valueMaxWidth)
    : [''];
  const accountRaw = `${data.accountId} (${data.username})`;
  const accountLine1 = wrapTextLines(ctx, accountRaw, valueMaxWidth);

  let y = isOrderDetails ? 32 : 28;
  y += isOrderDetails ? 54 : 50;
  y += orderLines.length * lineH + rowGap;
  y += lineH + rowGap;
  y += paymentLines.length * lineH + rowGap;
  y += lineH;
  y += 22 + 20;
  y += productLines.length * lineH + rowGap;
  if (hasReward) {
    y += (isCard ? rewardsLines.length : 1) * lineH + rowGap;
  }
  const hasVipPoints = !isCard || data.vipPoints.trim() !== '';
  if (hasVipPoints) {
    y += lineH + rowGap;
  }
  y += accountLine1.length * lineH + 4 + lineH;
  if (isRedeem) {
    y += 22 + 20;
    y += 22;
    y += 22 + 18;
    y += 20;
    y += 26;
  } else {
    y += isCard ? 28 : 30;
  }

  return {
    width,
    height: Math.ceil(y),
    orderLines,
    paymentLines,
    productLines,
    rewardsLines,
    accountLine1,
    hasReward,
  };
}

export function drawReceiptToCanvas(
  canvas: HTMLCanvasElement,
  data: ReceiptRenderData,
  scale: ExportScale = 2
): ReceiptCanvasDimensions {
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return { logicalWidth: 600, logicalHeight: 400, pixelWidth: 600 * scale, pixelHeight: 400 * scale };
  }

  const isRedeem = data.type === ReceiptType.REDEEM_CART;
  const isCard = data.type === ReceiptType.ORDER_CARD_SG;
  const isOrderDetails = isRedeem || isCard;
  const {
    width,
    height,
    orderLines,
    paymentLines,
    productLines,
    rewardsLines,
    accountLine1,
    hasReward,
  } = getReceiptLayoutMetrics(ctx, data);

  const pixelWidth = Math.round(width * scale);
  const pixelHeight = Math.round(height * scale);
  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
  }

  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.textBaseline = 'top';
  ctx.direction = 'ltr';
  ctx.clearRect(0, 0, width, height);

  ctx.fillStyle = isOrderDetails ? COLORS.redeemBg : COLORS.txBg;
  ctx.fillRect(0, 0, width, height);

  const padX = isOrderDetails ? 44 : 30;
  const labelWidth = isOrderDetails ? 148 : 146;
  const valueX = padX + labelWidth;
  const dividerColor = isOrderDetails ? COLORS.redeemDivider : COLORS.txDivider;
  const lineH = 21;
  const rowGap = isOrderDetails ? 12 : 14;
  let y = isOrderDetails ? 32 : 28;

  ctx.save();
  if (isOrderDetails) {
    ctx.font = `700 18px ${FONT_DISPLAY}`;
    ctx.fillStyle = COLORS.value;
    ctx.shadowColor = 'rgba(255, 255, 255, 0.28)';
    ctx.shadowBlur = 12;
    ctx.fillText('ORDER DETAILS', padX, y);
  } else {
    ctx.font = `600 18px ${FONT_BODY}`;
    ctx.fillStyle = COLORS.value;
    ctx.fillText('Transaction Details', padX, y);
  }
  ctx.restore();

  if (isRedeem) {
    drawCloseIcon(ctx, width - padX - 6, y + 9, 11, COLORS.label);
  }
  y += isOrderDetails ? 54 : 50;

  const drawRow = (
    label: string,
    drawValue: (x: number, rowY: number) => void,
    linesCount = 1
  ) => {
    ctx.font = `400 13.5px ${FONT_BODY}`;
    ctx.fillStyle = COLORS.label;
    ctx.fillText(label, padX, y);
    drawValue(valueX, y);
    y += linesCount * lineH + rowGap;
  };

  const drawDivider = (spaceBefore = 22, spaceAfter = 20) => {
    y -= rowGap;
    y += spaceBefore;
    ctx.fillStyle = dividerColor;
    ctx.fillRect(padX, Math.round(y), width - padX * 2, 1);
    y += spaceAfter;
  };

  const valueWeight = 400;
  const useSpaceBeforeColon = isOrderDetails;

  drawRow(
    useSpaceBeforeColon ? 'Order Number :' : 'Order Number:',
    (x, ry) => {
      ctx.font = `${valueWeight} 13.5px ${FONT_BODY}`;
      ctx.fillStyle = COLORS.value;
      orderLines.forEach((line, idx) => {
        ctx.fillText(line, x, ry + idx * lineH);
      });
    },
    orderLines.length
  );

  drawRow(useSpaceBeforeColon ? 'Time :' : 'Time:', (x, ry) => {
    ctx.font = `${valueWeight} 13.5px ${FONT_BODY}`;
    ctx.fillStyle = COLORS.value;
    ctx.fillText(data.formattedTime, x, ry);
  });

  drawRow(
    useSpaceBeforeColon ? 'Payment :' : 'Payment:',
    (x, ry) => {
      ctx.font = `500 13.5px ${FONT_BODY}`;
      ctx.fillStyle = COLORS.value;
      paymentLines.forEach((line, idx) => {
        ctx.fillText(line, x, ry + idx * lineH);
      });
    },
    paymentLines.length
  );

  drawRow(useSpaceBeforeColon ? 'Status :' : 'Status:', (x, ry) => {
    ctx.font = `500 13.5px ${FONT_BODY}`;
    ctx.fillStyle = COLORS.value;
    ctx.fillText(data.status, x, ry);
  });

  drawDivider(22, 20);

  drawRow(
    useSpaceBeforeColon ? 'Product :' : 'Product:',
    (x, ry) => {
      ctx.font = `${valueWeight} 13.5px ${FONT_BODY}`;
      ctx.fillStyle = COLORS.value;
      productLines.forEach((line, idx) => {
        ctx.fillText(line, x, ry + idx * lineH);
      });
    },
    productLines.length
  );

  if (hasReward) {
    if (isCard) {
      drawRow(
        'Rewards :',
        (x, ry) => {
          ctx.font = `400 13.5px ${FONT_BODY}`;
          ctx.fillStyle = COLORS.value;
          rewardsLines.forEach((line, idx) => {
            ctx.fillText(line, x, ry + idx * lineH);
          });
        },
        rewardsLines.length
      );
    } else {
      drawRow(isRedeem ? 'Rewards :' : 'Rewards:', (x, ry) => {
        ctx.font = `400 13.5px ${FONT_BODY}`;
        ctx.fillStyle = COLORS.value;
        ctx.fillText('UC', x, ry);
        const ucWidth = ctx.measureText('UC').width;
        const suffix = isRedeem ? `* ${data.ucReward.trim()}` : `*${data.ucReward.trim()}`;
        ctx.font = `500 13.5px ${FONT_BODY}`;
        ctx.fillStyle = COLORS.rewardOrange;
        ctx.fillText(suffix, x + ucWidth, ry);
      });
    }
  }

  if (!isCard || data.vipPoints.trim() !== '') {
    drawRow(isRedeem || isCard ? 'VIP Points :' : 'VIP Points:', (x, ry) => {
      drawVipCoin(ctx, x + 7.5, ry + 8, 15);
      ctx.font = isRedeem || isCard ? `600 13.5px ${FONT_BODY}` : `500 13.5px ${FONT_BODY}`;
      ctx.fillStyle = COLORS.value;
      ctx.fillText(data.vipPoints, x + 22, ry);
    });
  }

  ctx.font = `400 13.5px ${FONT_BODY}`;
  ctx.fillStyle = COLORS.label;
  ctx.fillText(isRedeem || isCard ? 'Account:' : 'Recharge Account:', padX, y);
  ctx.font = `${valueWeight} 13.5px ${FONT_BODY}`;
  ctx.fillStyle = COLORS.value;
  accountLine1.forEach((line, idx) => {
    ctx.fillText(line, valueX, y + idx * lineH);
  });
  const gameY = y + accountLine1.length * lineH + 4;
  ctx.fillText(data.gameTitle, valueX, gameY);
  y = gameY + lineH;

  if (isRedeem) {
    y += 22;
    ctx.fillStyle = dividerColor;
    ctx.fillRect(padX, Math.round(y), width - padX * 2, 1);
    y += 20;
    ctx.font = `400 13.5px ${FONT_BODY}`;
    ctx.fillStyle = COLORS.label;
    ctx.fillText('Price :', padX, y);
    ctx.font = `700 14.5px ${FONT_BODY}`;
    ctx.fillStyle = COLORS.value;
    ctx.fillText(data.redeemPrice, valueX, y - 0.5);
    y += 22 + 22;
    ctx.fillStyle = dividerColor;
    ctx.fillRect(padX, Math.round(y), width - padX * 2, 1);
    y += 18;
    ctx.save();
    ctx.font = `500 12.5px ${FONT_BODY}`;
    ctx.fillStyle = COLORS.feedbackBlue;
    ctx.textAlign = 'center';
    ctx.fillText('Feedback Problem', width / 2, y);
    ctx.restore();
  }

  return { logicalWidth: width, logicalHeight: height, pixelWidth, pixelHeight };
}

export async function renderReceiptToPngBlob(
  data: ReceiptRenderData,
  scale: ExportScale = 2
): Promise<{ blob: Blob; dimensions: ReceiptCanvasDimensions }> {
  if (typeof document !== 'undefined' && document.fonts?.ready) {
    await document.fonts.ready;
  }
  const offscreen = document.createElement('canvas');
  const dimensions = drawReceiptToCanvas(offscreen, data, scale);
  const blob = await new Promise<Blob>((resolve, reject) => {
    offscreen.toBlob((result) => {
      if (result) {
        resolve(result);
      } else {
        reject(new Error('Could not encode PNG in browser.'));
      }
    }, 'image/png');
  });
  offscreen.width = 0;
  offscreen.height = 0;
  return { blob, dimensions };
}
