/**
 * Client-side defense-in-depth filter ensuring internal status/halt sentinel strings
 * never render or get copied as redeem codes.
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

export function isSentinelRedeemCode(raw: string): boolean {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return true;
  const upper = trimmed.toUpperCase();
  if (SENTINEL_PREFIXES.some((prefix) => upper === prefix || upper.startsWith(prefix))) {
    return true;
  }
  if (/^[A-Z0-9]+_[A-Z0-9]+_[A-Z0-9_]+$/.test(trimmed)) {
    return true;
  }
  return false;
}

export function filterValidRedeemCodes(codes: unknown): string[] {
  if (!Array.isArray(codes)) return [];
  return codes
    .map((c) => String(c ?? '').trim())
    .filter((c) => Boolean(c) && !isSentinelRedeemCode(c));
}
