import crypto from 'node:crypto';

export type ReceiptType = 'REDEEM_CART' | 'TRANSACTION_DETAILS_SG' | 'ORDER_CARD_SG';
export type ProductReceiptType = 'NONE' | ReceiptType;

export const PRODUCT_RECEIPT_TYPES: readonly ProductReceiptType[] = [
  'NONE',
  'REDEEM_CART',
  'TRANSACTION_DETAILS_SG',
  'ORDER_CARD_SG',
] as const;

const MIXED_ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const UPPER_ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function randomFromAlphabet(length: number, alphabet: string): string {
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

/**
 * Generates the exact Recipts1 order number format stamped with the order's
 * completion date (never the later receipt-view date).
 */
export function generateReceiptOrderNumber(
  type: ReceiptType,
  completedAt: Date | string
): string {
  const d = completedAt instanceof Date ? completedAt : new Date(completedAt);
  const safeDate = Number.isNaN(d.getTime()) ? new Date() : d;
  const year = safeDate.getFullYear();
  const month = pad2(safeDate.getMonth() + 1);
  const day = pad2(safeDate.getDate());

  if (type === 'REDEEM_CART') {
    return `CART1001-${year}${month}${day}-${randomFromAlphabet(12, MIXED_ALNUM)}`;
  }
  const yy = String(year).slice(-2);
  return `SG${yy}${month}${day}${randomFromAlphabet(14, UPPER_ALNUM)}`;
}

/**
 * Deterministic fallback order number for legacy orders completed before
 * receiptOrderNumber persistence was introduced, seeded from orderId + completedAt
 * so repeated clicks always return the exact same receipt ID.
 */
export function generateDeterministicLegacyReceiptOrderNumber(
  type: ReceiptType,
  orderId: string,
  completedAt: Date | string
): string {
  const d = completedAt instanceof Date ? completedAt : new Date(completedAt);
  const safeDate = Number.isNaN(d.getTime()) ? new Date() : d;
  const year = safeDate.getFullYear();
  const month = pad2(safeDate.getMonth() + 1);
  const day = pad2(safeDate.getDate());

  const alphabet = type === 'REDEEM_CART' ? MIXED_ALNUM : UPPER_ALNUM;
  const length = type === 'REDEEM_CART' ? 12 : 14;
  const digest = crypto
    .createHash('sha256')
    .update(`${type}:${orderId}:${safeDate.toISOString()}`)
    .digest();

  let suffix = '';
  for (let i = 0; i < length; i++) {
    suffix += alphabet[digest[i] % alphabet.length];
  }

  if (type === 'REDEEM_CART') {
    return `CART1001-${year}${month}${day}-${suffix}`;
  }
  const yy = String(year).slice(-2);
  return `SG${yy}${month}${day}${suffix}`;
}

/**
 * Strict guard: never allow null, blank, or "player not found"-like strings on a receipt.
 */
export function isValidReceiptPlayerName(name: string | null | undefined): name is string {
  if (typeof name !== 'string') return false;
  const trimmed = name.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  const rejectedExact = new Set([
    'null',
    'undefined',
    'n/a',
    'na',
    'none',
    'unknown',
    'error',
    'failed',
    'invalid',
    '-',
    '--',
  ]);
  if (rejectedExact.has(lower)) return false;
  if (
    lower.includes('player not found') ||
    lower.includes('nickname not found') ||
    lower.includes('user not found') ||
    lower.includes('account not found') ||
    lower.includes('not found') ||
    lower.includes('invalid player') ||
    lower.includes('invalid id') ||
    lower.includes('no player') ||
    lower.includes('unavailable')
  ) {
    return false;
  }
  return true;
}

/**
 * Derives base UC amount from a product's package name if admin didn't set receiptUcAmount explicitly.
 * Maps common PUBG total packs (e.g. 325 -> 300, 660 -> 600, 1800 -> 1500, 3850 -> 3000, 8100 -> 6000)
 * so the receipt's base UC + bonus matches the real in-game breakdown.
 */
export function parseUcAmountFromPackageName(packageName: string): number {
  const cleaned = String(packageName || '').trim();
  // Prefer "300+25" style base amount first
  const plusMatch = cleaned.match(/\b(\d{2,5})\s*\+\s*\d{1,5}\b/);
  if (plusMatch) {
    return Math.max(0, Number(plusMatch[1]));
  }
  const ucMatch = cleaned.match(/\b(\d{2,5})\s*(?:uc|unknown\s*cash)\b/i);
  const rawNum = ucMatch ? Number(ucMatch[1]) : Number((cleaned.match(/\b(\d{2,5})\b/) || [])[1] || 0);
  if (!Number.isFinite(rawNum) || rawNum <= 0) return 0;

  switch (rawNum) {
    case 325:
      return 300;
    case 660:
      return 600;
    case 1800:
      return 1500;
    case 3850:
      return 3000;
    case 8100:
      return 6000;
    default:
      return Math.floor(rawNum);
  }
}

export function normalizeProductReceiptType(value: unknown): ProductReceiptType {
  if (
    value === 'REDEEM_CART' ||
    value === 'TRANSACTION_DETAILS_SG' ||
    value === 'ORDER_CARD_SG'
  ) {
    return value;
  }
  return 'NONE';
}
