/**
 * Guards voucher/redeem code fields against internal error/review sentinel strings
 * so status codes like PREVIOUS_STEP_NEEDS_REVIEW never appear in redeem codes or copy buffers.
 */
const SENTINEL_PREFIXES = [
  'PREVIOUS_STEP_',
  'TIMEOUT_NEEDS_VERIFY',
  'HTTP_409',
  'HTTP_5',
  'HTTP_4',
  'LEASE_EXPIRED',
  'DISPATCH_',
  'IN_FLIGHT_',
  'OUT_OF_STOCK',
  'INSUFFICIENT_BALANCE',
  'PRICE_LOCK',
  'NO_SUPPLIER_MAPPED',
  'EMPTY_RESPONSE',
  'MISSING_API_KEY',
  'INVALID_SKU',
  'HELD_REVIEW',
  'NEEDS_REVIEW',
  'DRAIN_EXCEPTION',
  'MOVED_TO_MANUAL',
  'LOCK_ALREADY_CLAIMED',
];

export function isSentinelCode(raw: string): boolean {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return true;
  const upper = trimmed.toUpperCase();
  if (SENTINEL_PREFIXES.some((prefix) => upper === prefix || upper.startsWith(prefix))) {
    return true;
  }
  // Reject all-caps underscore system status markers with >= 3 segments (e.g., FOO_BAR_BAZ)
  if (/^[A-Z0-9]+_[A-Z0-9]+_[A-Z0-9_]+$/.test(trimmed)) {
    return true;
  }
  return false;
}

export function sanitizeDeliveryCodes(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    const clean = String(item ?? '').trim();
    if (!clean || isSentinelCode(clean)) continue;
    out.push(clean);
  }
  return out;
}
