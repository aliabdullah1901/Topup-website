import {
  canonicalizeRecipientFields,
  sanitizeRecipientFields,
} from '../security/ssrfAndAuth.ts';
import { sanitizeDeliveryCodes } from '../utils/deliveryCodes.ts';
import { parseUsdToCents } from './ledgerService.ts';

export type EngineProvider = 'GORIB' | 'RAGNER' | 'TH_GAMER';

export interface GoribCatalogMeta {
  sku: string;
  available: boolean;
  minQuantity?: number;
  maxQuantity?: number;
  requiredFields?: Array<{ key: string; required?: boolean } | string>;
}

export interface RagnerCatalogMeta {
  productId: number;
  type?: string; // 'voucher' | 'topup' | etc.
  fulfillmentType?: string; // 'QR_LOGIN' | 'STANDARD' | ...
  regionalPricing?: boolean;
  inStock?: boolean;
  stockCount?: number | null;
  isSteamTopup?: boolean;
  maxPriceUsd?: number | null;
}

export interface ThCatalogMeta {
  pid: string;
  isKeyProduct: boolean;
  inStock: boolean;
  quantityMin?: number;
  quantityMax?: number;
}

export interface DispatchPlanError {
  ok: false;
  errorCode: string;
  message: string;
}

export interface GoribDispatchPlan {
  ok: true;
  chunks: Array<{
    sku: string;
    quantity: number;
    fields: Record<string, string>;
  }>;
}

export interface RagnerDispatchPlan {
  ok: true;
  qty: number;
  skipValidation: boolean;
  playerId?: string;
  quoteId?: string;
  maxPriceUsd?: number;
  sequentialRequired: boolean;
  isQrLogin: boolean;
}

export interface ThDispatchPlan {
  ok: true;
  includeQuantity: boolean;
  quantity?: number;
  sequentialRequired: boolean;
  fields: Record<string, string>;
}

export interface GoribPartialOutcome {
  doneCodes: string[];
  doneItemCount: number;
  errorItemCount: number;
  refundedUsdCents: number;
  balanceAfterUsdCents: number | null;
  noAutoRetry: boolean;
}

/**
 * Splits a requested quantity into valid chunks <= maxQuantity, each >= minQuantity.
 */
export function chunkQuantity(totalQty: number, minQty = 1, maxQty = 100): number[] {
  const safeMin = Math.max(1, Math.floor(minQty));
  const safeMax = Math.max(safeMin, Math.floor(maxQty));
  const remainingTotal = Math.max(0, Math.floor(totalQty));
  if (remainingTotal === 0) return [];
  const chunks: number[] = [];
  let rem = remainingTotal;
  while (rem > 0) {
    if (rem <= safeMax) {
      chunks.push(rem);
      break;
    }
    // Avoid leaving a trailing chunk smaller than minQty
    const nextChunk = rem - safeMax < safeMin && rem - safeMin >= safeMin ? rem - safeMin : safeMax;
    chunks.push(nextChunk);
    rem -= nextChunk;
  }
  return chunks;
}

export interface RawDispatchItem {
  provider: EngineProvider;
  sku: string;
  buyerId: string;
  fields: Record<string, unknown>;
  quantity?: number;
}

export interface ConsolidatedGoribGroup {
  sku: string;
  buyerId: string;
  fields: Record<string, string>;
  totalQuantity: number;
  sourceIndices: number[];
}

/**
 * Consolidates duplicate same-recipient GORIB items into quantity ONLY when keepDuplicates === true
 * AND items share the EXACT same (provider, sku, buyerId, canonical recipient fields).
 * Never mixes different PIDs, SKUs, or buyers.
 */
export function consolidateGoribSameRecipientItems(
  items: RawDispatchItem[],
  keepDuplicates: boolean
): ConsolidatedGoribGroup[] {
  const groups: ConsolidatedGoribGroup[] = [];
  const byKey = new Map<string, ConsolidatedGoribGroup>();

  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const cleanFields = sanitizeRecipientFields(it.fields);
    const qty = Math.max(1, Math.floor(it.quantity ?? 1));
    const canonical = `${it.provider}|${it.sku}|${it.buyerId}|${canonicalizeRecipientFields(cleanFields)}`;

    if (keepDuplicates && it.provider === 'GORIB') {
      const existing = byKey.get(canonical);
      if (existing) {
        existing.totalQuantity += qty;
        existing.sourceIndices.push(i);
        continue;
      }
      const created: ConsolidatedGoribGroup = {
        sku: it.sku,
        buyerId: it.buyerId,
        fields: cleanFields,
        totalQuantity: qty,
        sourceIndices: [i],
      };
      byKey.set(canonical, created);
      groups.push(created);
      continue;
    }

    groups.push({
      sku: it.sku,
      buyerId: it.buyerId,
      fields: cleanFields,
      totalQuantity: qty,
      sourceIndices: [i],
    });
  }

  return groups;
}

/**
 * Validates and plans GORIB POST /api/v2/orders payload(s), enforcing:
 * - available === true
 * - all required_fields present
 * - min_quantity..max_quantity chunking
 */
export function planGoribDispatch(
  meta: GoribCatalogMeta,
  requestedQty: number,
  rawFields: Record<string, unknown>
): GoribDispatchPlan | DispatchPlanError {
  if (!meta.available) {
    return { ok: false, errorCode: 'OUT_OF_STOCK', message: 'GORIB item is currently unavailable.' };
  }
  const fields = sanitizeRecipientFields(rawFields);
  const reqList = Array.isArray(meta.requiredFields) ? meta.requiredFields : [];
  for (const entry of reqList) {
    const key = typeof entry === 'string' ? entry : String(entry?.key || '').trim();
    const isRequired = typeof entry === 'string' ? true : entry?.required !== false;
    if (isRequired && key && !fields[key]) {
      return {
        ok: false,
        errorCode: 'MISSING_REQUIRED_FIELD',
        message: `Missing required GORIB field: ${key}`,
      };
    }
  }

  const minQ = Math.max(1, Math.floor(meta.minQuantity ?? 1));
  const maxQ = Math.max(minQ, Math.floor(meta.maxQuantity ?? 100));
  const qty = Math.floor(requestedQty);
  if (!Number.isFinite(qty) || qty < minQ) {
    return {
      ok: false,
      errorCode: 'INVALID_QUANTITY',
      message: `GORIB quantity must be at least ${minQ}.`,
    };
  }

  const chunks = chunkQuantity(qty, minQ, maxQ).map((q) => ({
    sku: meta.sku,
    quantity: q,
    fields,
  }));

  return { ok: true, chunks };
}

/**
 * Extracts strictly deliverable items from a GORIB "partial" response:
 * - Only items[].status === "done" codes are delivered.
 * - Records refunded_usd and balance_after_usd.
 * - Flags error items as noAutoRetry = true.
 */
export function extractGoribPartialOutcome(d: any): GoribPartialOutcome {
  const doneCodes: string[] = [];
  let doneItemCount = 0;
  let errorItemCount = 0;

  if (Array.isArray(d?.items)) {
    for (const item of d.items) {
      const st = String(item?.status || '').toLowerCase();
      if (st === 'done' || st === 'completed') {
        doneItemCount += 1;
        if (Array.isArray(item.codes)) doneCodes.push(...sanitizeDeliveryCodes(item.codes));
        else if (item.code || item.voucher || item.pin) {
          doneCodes.push(...sanitizeDeliveryCodes([item.code || item.voucher || item.pin]));
        }
      } else if (st === 'error' || st === 'failed') {
        errorItemCount += 1;
      }
    }
  } else {
    if (Array.isArray(d?.codes)) doneCodes.push(...sanitizeDeliveryCodes(d.codes));
    else if (d?.code || d?.voucher || d?.pin) {
      doneCodes.push(...sanitizeDeliveryCodes([d.code || d.voucher || d.pin]));
    }
  }

  const balanceAfterUsdCents =
    d?.balance_after_usd !== undefined && d?.balance_after_usd !== null && Number.isFinite(Number(d.balance_after_usd))
      ? parseUsdToCents(d.balance_after_usd)
      : null;

  return {
    doneCodes,
    doneItemCount,
    errorItemCount,
    refundedUsdCents: parseUsdToCents(d?.refunded_usd || 0),
    balanceAfterUsdCents,
    noAutoRetry: true,
  };
}

/**
 * Validates and plans Ragner POST /order capability rules:
 * - Top-ups & Smart Regional (regional_pricing === true): force qty = 1, skip /validate-player for Smart Regional
 * - Vouchers (type === 'voucher'): allow qty > 1 when explicitly requested and within stock
 * - QR_LOGIN: first field sent in player_id
 * - Steam Top-up: single-use quote_id unexpired (~120s)
 */
export function planRagnerDispatch(
  meta: RagnerCatalogMeta,
  input: {
    requestedQty: number;
    playerId?: string;
    recipientFields?: Record<string, unknown>;
    quoteId?: string | null;
    quoteExpiresAt?: string | null;
    quoteUsed?: boolean;
    expectedUnitPriceUsd?: number | null;
    allowVoucherMultiQty?: boolean;
    nowMs?: number;
  }
): RagnerDispatchPlan | DispatchPlanError {
  if (meta.inStock === false) {
    return { ok: false, errorCode: 'OUT_OF_STOCK', message: 'Ragner product is out of stock.' };
  }
  const nowMs = input.nowMs ?? Date.now();
  const fulfillment = String(meta.fulfillmentType || '').toUpperCase();
  const itemType = String(meta.type || '').toLowerCase();
  const isVoucher = itemType === 'voucher' || itemType === 'gift_card' || itemType === 'giftcard';
  const isQrLogin = fulfillment === 'QR_LOGIN';
  const isRegional = Boolean(meta.regionalPricing);

  // Steam quote guard (~120s single-use)
  if (meta.isSteamTopup) {
    if (!input.quoteId) {
      return { ok: false, errorCode: 'STEAM_QUOTE_REQUIRED', message: 'Fresh Steam quote_id is required.' };
    }
    if (input.quoteUsed) {
      return { ok: false, errorCode: 'STEAM_QUOTE_USED', message: 'Steam quote_id has already been used.' };
    }
    const expMs = input.quoteExpiresAt ? Date.parse(input.quoteExpiresAt) : Number.NaN;
    if (!Number.isFinite(expMs) || expMs <= nowMs) {
      return { ok: false, errorCode: 'STEAM_QUOTE_EXPIRED', message: 'Steam quote_id has expired.' };
    }
  }

  // Price-ceiling pre-check for Smart Regional orders
  if (isRegional && typeof meta.maxPriceUsd === 'number' && typeof input.expectedUnitPriceUsd === 'number') {
    if (input.expectedUnitPriceUsd > meta.maxPriceUsd) {
      return {
        ok: false,
        errorCode: 'PRICE_LOCK',
        message: 'Smart Regional price exceeds configured max_price ceiling.',
      };
    }
  }

  // Force qty = 1 for top-ups, Smart Regional, QR Login, and Steam
  let qty = 1;
  if (isVoucher && !isRegional && !isQrLogin && !meta.isSteamTopup && input.allowVoucherMultiQty !== false) {
    qty = Math.max(1, Math.floor(input.requestedQty || 1));
    if (typeof meta.stockCount === 'number' && meta.stockCount >= 0 && qty > meta.stockCount) {
      return { ok: false, errorCode: 'OUT_OF_STOCK', message: 'Requested voucher quantity exceeds stock.' };
    }
  }

  const cleanFields = sanitizeRecipientFields(input.recipientFields);
  const firstFieldValue = Object.values(cleanFields)[0] || '';
  const playerId = isQrLogin
    ? firstFieldValue || String(input.playerId || '').trim()
    : String(input.playerId || firstFieldValue || '').trim() || undefined;

  return {
    ok: true,
    qty,
    skipValidation: isRegional,
    playerId,
    quoteId: meta.isSteamTopup && input.quoteId ? input.quoteId : undefined,
    maxPriceUsd: isRegional && typeof meta.maxPriceUsd === 'number' ? meta.maxPriceUsd : undefined,
    sequentialRequired: !isVoucher || isRegional || isQrLogin || Boolean(meta.isSteamTopup),
    isQrLogin,
  };
}

/**
 * Verifies post-order Smart Regional settled price against configured max_price ceiling.
 */
export function verifyRagnerSettledPrice(
  settledPriceUsd: number | null | undefined,
  maxPriceUsd: number | null | undefined
): boolean {
  if (typeof maxPriceUsd !== 'number' || !Number.isFinite(maxPriceUsd) || maxPriceUsd <= 0) return true;
  if (typeof settledPriceUsd !== 'number' || !Number.isFinite(settledPriceUsd) || settledPriceUsd <= 0) return true;
  return settledPriceUsd <= maxPriceUsd;
}

/**
 * Validates and plans TH Gamers POST /orders rules:
 * - Game keys / gift cards: allow quantity (1-500, respecting quantityMin..quantityMax)
 * - Top-ups (PUBG, ML zoneId, WuWa/Identity V serverId, Once Human region+moreId, Valorant Name#TAG):
 *   omit quantity and dispatch duplicates sequentially with fresh trxid per order.
 */
export function planThGamersDispatch(
  meta: ThCatalogMeta,
  input: {
    requestedQty: number;
    fields: Record<string, unknown>;
  }
): ThDispatchPlan | DispatchPlanError {
  if (!meta.inStock) {
    return { ok: false, errorCode: 'OUT_OF_STOCK', message: 'TH Gamers item is out of stock.' };
  }
  const fields = sanitizeRecipientFields(input.fields);
  if (meta.isKeyProduct) {
    const minQ = Math.max(1, Math.floor(meta.quantityMin ?? 1));
    const maxQ = Math.min(500, Math.max(minQ, Math.floor(meta.quantityMax ?? 500)));
    const qty = Math.floor(input.requestedQty || 1);
    if (!Number.isFinite(qty) || qty < minQ || qty > maxQ) {
      return {
        ok: false,
        errorCode: 'INVALID_QUANTITY',
        message: `TH Gamers key quantity must be between ${minQ} and ${maxQ}.`,
      };
    }
    return {
      ok: true,
      includeQuantity: true,
      quantity: qty,
      sequentialRequired: false,
      fields,
    };
  }

  return {
    ok: true,
    includeQuantity: false,
    sequentialRequired: true,
    fields,
  };
}
