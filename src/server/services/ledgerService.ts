import crypto from 'node:crypto';
import { v4 as uuidv4 } from 'uuid';
import { sanitizeIdempotencyKey } from '../security/ssrfAndAuth.ts';

export type LedgerProvider = 'GORIB' | 'RAGNER' | 'TH_GAMER';

export type CanonicalOrderState =
  | 'PENDING_PAYMENT'
  | 'QUEUED'
  | 'MANUAL_PROCESSING'
  | 'HELD_REVIEW'
  | 'COMPLETED'
  | 'CANCELLED';

const ALLOWED_STATE_TRANSITIONS: Record<CanonicalOrderState, ReadonlySet<CanonicalOrderState>> = {
  PENDING_PAYMENT: new Set(['PENDING_PAYMENT', 'QUEUED', 'MANUAL_PROCESSING', 'HELD_REVIEW', 'CANCELLED']),
  QUEUED: new Set(['QUEUED', 'MANUAL_PROCESSING', 'HELD_REVIEW', 'COMPLETED', 'CANCELLED']),
  MANUAL_PROCESSING: new Set(['MANUAL_PROCESSING', 'QUEUED', 'HELD_REVIEW', 'COMPLETED', 'CANCELLED']),
  HELD_REVIEW: new Set(['HELD_REVIEW', 'QUEUED', 'MANUAL_PROCESSING', 'COMPLETED', 'CANCELLED']),
  COMPLETED: new Set(['COMPLETED']), // Terminal: never regress
  CANCELLED: new Set(['CANCELLED']), // Terminal: never regress
};

/**
 * Enforces monotonic order state transitions so stale webhooks or delayed polls
 * cannot regress terminal COMPLETED or CANCELLED orders.
 */
export function canTransitionOrderState(
  fromRaw: string | null | undefined,
  toRaw: string | null | undefined
): boolean {
  const from = String(fromRaw || '').toUpperCase() as CanonicalOrderState;
  const to = String(toRaw || '').toUpperCase() as CanonicalOrderState;
  const allowed = ALLOWED_STATE_TRANSITIONS[from];
  if (!allowed) return false;
  return allowed.has(to);
}

/**
 * Generates a fresh, provider-compliant idempotency key / trxid for a new order dispatch.
 * - GORIB: 8-100 alphanumeric + hyphen chars
 * - RAGNER: UUID v4 (<= 128 chars)
 * - TH_GAMER: unique trxid per order (<= 64 chars)
 */
export function generateProviderIdempotencyKey(
  provider: LedgerProvider,
  orderCode: string,
  uniqueSeed?: string
): string {
  const seed = uniqueSeed || crypto.randomBytes(4).toString('hex');
  if (provider === 'RAGNER') {
    // Valid UUID v4 <= 128 chars
    return uuidv4();
  }
  if (provider === 'GORIB') {
    const cleanCode = sanitizeIdempotencyKey(orderCode, 'GORIB') || 'ord';
    const raw = `grb-${cleanCode}-${seed}`.toLowerCase();
    const cleaned = sanitizeIdempotencyKey(raw, 'GORIB');
    return cleaned.length >= 8 ? cleaned : `grb-${crypto.randomBytes(8).toString('hex')}`;
  }
  const cleanCode = sanitizeIdempotencyKey(orderCode, 'TH_GAMER');
  return cleanCode || `TH-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
}

/**
 * Determines which idempotency key to send for an order:
 * - If a stored key exists AND this is a transport-level uncertain retry (timeout/503) for the SAME order,
 *   reuse the EXACT stored key.
 * - Otherwise, return the existing pre-persisted key for first send or generate a fresh key when explicitly requested.
 */
export function resolveDispatchIdempotencyKey(input: {
  provider: LedgerProvider;
  orderCode: string;
  storedKey?: string | null;
  isTransportRetry?: boolean;
  payloadChanged?: boolean;
}): { key: string; reusedStored: boolean; shouldPersistBeforeCall: boolean } {
  const stored = input.storedKey ? sanitizeIdempotencyKey(input.storedKey, input.provider) : '';
  if (input.payloadChanged) {
    return {
      key: generateProviderIdempotencyKey(input.provider, input.orderCode),
      reusedStored: false,
      shouldPersistBeforeCall: true,
    };
  }
  if (stored && input.isTransportRetry) {
    return {
      key: stored,
      reusedStored: true,
      shouldPersistBeforeCall: false,
    };
  }
  if (stored) {
    return {
      key: stored,
      reusedStored: true,
      shouldPersistBeforeCall: false,
    };
  }
  return {
    key: generateProviderIdempotencyKey(input.provider, input.orderCode),
    reusedStored: false,
    shouldPersistBeforeCall: true,
  };
}

/**
 * Builds an idempotent ledger reference key for GORIB partial refunds.
 */
export function buildPartialRefundLedgerKey(orderId: string, providerOrderId?: string | null): string {
  const suffix = providerOrderId ? String(providerOrderId).trim().slice(0, 64) : 'initial';
  return `gorib:partial:${String(orderId).trim()}:${suffix}`;
}

export function parseUsdToCents(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.round((n + Number.EPSILON) * 100);
}
