import { formatPkr } from './api';
import { isSentinelRedeemCode } from './deliveryCodes';
import type { AdminOrder } from '../types/portal';

export type DiagnosticTone = 'warning' | 'danger' | 'neutral';

export interface DiagnosticSpec {
  label: string;
  summary: string;
  tone: DiagnosticTone;
}

/**
 * Strict allowlist mapping known internal dispatch/queue diagnostic codes
 * to clean, operator-friendly badges and 1-line summaries.
 * Raw DB diagnostic strings are never mutated; they stay in the collapsible drawer.
 */
const DIAGNOSTIC_ALLOWLIST: Record<string, DiagnosticSpec> = {
  TIMEOUT_NEEDS_VERIFY: {
    label: 'Timeout',
    summary: 'Supplier timed out — verify panel before retrying.',
    tone: 'danger',
  },
  PREVIOUS_STEP_NEEDS_REVIEW: {
    label: 'Batch Halted',
    summary: 'Paused because an earlier order in this batch needs review.',
    tone: 'warning',
  },
  HTTP_409_CONFLICT: {
    label: '409 Conflict',
    summary: 'Supplier returned a conflict — verify before retrying.',
    tone: 'warning',
  },
  HTTP_409_CONFLICT_UNVERIFIED: {
    label: '409 Conflict',
    summary: 'Supplier returned a conflict — verify before retrying.',
    tone: 'warning',
  },
  OUT_OF_STOCK: {
    label: 'Out of Stock',
    summary: 'Supplier reported insufficient stock.',
    tone: 'warning',
  },
  INSUFFICIENT_BALANCE: {
    label: 'Low Balance',
    summary: 'Supplier wallet balance was too low to dispatch.',
    tone: 'danger',
  },
  PRICE_LOCK_TRIGGERED: {
    label: 'Price Lock',
    summary: 'Held by profit/price lock — confirm cost before overriding.',
    tone: 'warning',
  },
};

const SYSTEM_NOTE_PREFIX_RE =
  /^\[(HTTP_409[A-Z0-9_]*|TIMEOUT_NEEDS_VERIFY|PREVIOUS_STEP_NEEDS_REVIEW|DISPATCH_[A-Z0-9_]*|OUT_OF_STOCK|INSUFFICIENT_BALANCE|PRICE_LOCK[A-Z0-9_]*|HELD_REVIEW[A-Z0-9_]*|NEEDS_REVIEW[A-Z0-9_]*)\]/i;

export function isSystemDiagnosticNote(note: string | null | undefined): boolean {
  const trimmed = String(note || '').trim();
  if (!trimmed) return false;
  return SYSTEM_NOTE_PREFIX_RE.test(trimmed);
}

function extractBracketedCode(note: string | null | undefined): string | null {
  const trimmed = String(note || '').trim();
  if (!trimmed) return null;
  const match = SYSTEM_NOTE_PREFIX_RE.exec(trimmed);
  return match?.[1] ? match[1].toUpperCase() : null;
}

export function lookupDiagnosticSpec(code: string | null | undefined): DiagnosticSpec | null {
  const normalized = String(code || '').trim().toUpperCase();
  if (!normalized) return null;
  if (Object.prototype.hasOwnProperty.call(DIAGNOSTIC_ALLOWLIST, normalized)) {
    return DIAGNOSTIC_ALLOWLIST[normalized];
  }
  if (normalized.startsWith('HTTP_409')) {
    return DIAGNOSTIC_ALLOWLIST.HTTP_409_CONFLICT;
  }
  if (normalized.startsWith('PREVIOUS_STEP_')) {
    return DIAGNOSTIC_ALLOWLIST.PREVIOUS_STEP_NEEDS_REVIEW;
  }
  if (normalized.startsWith('TIMEOUT_')) {
    return DIAGNOSTIC_ALLOWLIST.TIMEOUT_NEEDS_VERIFY;
  }
  if (normalized.startsWith('PRICE_LOCK')) {
    return DIAGNOSTIC_ALLOWLIST.PRICE_LOCK_TRIGGERED;
  }
  return {
    label: 'Needs Review',
    summary: 'Flagged for manual verification.',
    tone: 'warning',
  };
}

export interface ParsedOrderDiagnostics {
  effectiveCode: string | null;
  spec: DiagnosticSpec | null;
  rawErrorCode: string | null;
  rawReviewReason: string | null;
  rawSystemNote: string | null;
  humanNote: string | null;
  attemptsCount: number;
  legacyAttemptsCount: number;
  hasDetails: boolean;
}

export function parseOrderDiagnostics(order: AdminOrder): ParsedOrderDiagnostics {
  const rawErrorCode = String(order.dispatchErrorCode || '').trim() || null;
  const rawReviewReason = String(order.reviewReason || '').trim() || null;
  const rawAdminNote = String(order.adminNotes || '').trim();
  const isSysNote = isSystemDiagnosticNote(rawAdminNote);
  const bracketedCode = isSysNote ? extractBracketedCode(rawAdminNote) : null;
  const rawSystemNote = isSysNote ? rawAdminNote : null;
  const humanNote = !isSysNote && rawAdminNote ? rawAdminNote : null;

  const effectiveCode =
    rawErrorCode ||
    bracketedCode ||
    (order.orderStatus === 'HELD_REVIEW' && rawReviewReason ? 'PREVIOUS_STEP_NEEDS_REVIEW' : null);

  const spec =
    order.orderStatus !== 'COMPLETED'
      ? lookupDiagnosticSpec(effectiveCode) ||
        (rawReviewReason ? { label: 'Needs Review', summary: 'Check details before proceeding.', tone: 'warning' } : null)
      : null;

  const attemptsCount = Array.isArray(order.supplierAttempts) ? order.supplierAttempts.length : 0;
  const legacyAttemptsCount =
    attemptsCount === 0 && Array.isArray(order.failoverAttempts) ? order.failoverAttempts.length : 0;

  const hasDetails = Boolean(
    rawErrorCode ||
      rawReviewReason ||
      rawSystemNote ||
      attemptsCount > 0 ||
      legacyAttemptsCount > 0 ||
      order.dispatchState === 'IN_FLIGHT'
  );

  return {
    effectiveCode,
    spec,
    rawErrorCode,
    rawReviewReason,
    rawSystemNote,
    humanNote,
    attemptsCount,
    legacyAttemptsCount,
    hasDetails,
  };
}

export function isSafeSupplierRef(ref: string | null | undefined): ref is string {
  const trimmed = String(ref || '').trim();
  if (!trimmed) return false;
  if (isSentinelRedeemCode(trimmed)) return false;
  return true;
}

export type QueueFilterBucket = 'ACTION_NEEDED' | 'RESOLVED' | 'CANCELLED' | 'ALL';

export function getOrderQueueBucket(order: AdminOrder): Exclude<QueueFilterBucket, 'ALL'> {
  if (order.orderStatus === 'COMPLETED') return 'RESOLVED';
  if (order.orderStatus === 'CANCELLED') return 'CANCELLED';
  return 'ACTION_NEEDED';
}

export type StatusPillTone = 'neutral' | 'success' | 'warning' | 'danger' | 'accent';

export interface NormalizedOrderStatus {
  label: string;
  tone: StatusPillTone;
  sublabel?: string;
}

/**
 * Returns one coherent primary status pill per order row so contradictory stacks
 * (e.g. "Approved" + "Cancelled" + "Not Applicable") never appear.
 */
export function resolveNormalizedOrderStatus(
  order: AdminOrder,
  options: { isNeedsVerification: boolean; isThTimeoutMissingId: boolean }
): NormalizedOrderStatus {
  const isDirectOrder = order.orderSource === 'ADMIN_DIRECT' || order.customerId === 'ADMIN_DIRECT';
  const dispatchState = order.dispatchState || 'PENDING';

  if (order.orderStatus === 'CANCELLED') {
    if (order.skipWalletDeduction || isDirectOrder) {
      return { label: 'Cancelled', tone: 'danger' };
    }
    if (order.refundStatus === 'REFUNDED') {
      return {
        label: 'Cancelled · Refunded',
        tone: 'danger',
        sublabel: formatPkr(order.refundedUsd || order.unitPriceSnapshot),
      };
    }
    if (order.refundStatus === 'NEEDS_MANUAL_CHECK') {
      return {
        label: 'Cancelled · Pending Refund',
        tone: 'warning',
      };
    }
    return { label: 'Cancelled', tone: 'danger' };
  }

  if (order.orderStatus === 'COMPLETED') {
    let sublabel: string | undefined;
    if (order.completionSource === 'VERIFIED_VIA_SYNC') sublabel = 'Verified via Sync';
    else if (order.completionSource === 'AUTO_SYNC') sublabel = 'Auto-Synced';
    else if (order.completionSource === 'DIRECT_DISPATCH') sublabel = 'API';
    else if (order.completionSource === 'MANUAL_ADMIN') sublabel = 'Manual';

    return { label: 'Completed', tone: 'success', sublabel };
  }

  if (order.orderStatus === 'HELD_REVIEW' || options.isThTimeoutMissingId || options.isNeedsVerification) {
    return { label: 'Needs Review', tone: 'warning' };
  }

  if (order.paymentStatus === 'REJECTED') {
    return { label: 'Payment Rejected', tone: 'danger' };
  }

  if (order.orderStatus === 'PENDING_PAYMENT') {
    return {
      label: order.paymentStatus === 'PENDING_VERIFICATION' ? 'Pending Payment Check' : 'Pending Payment',
      tone: 'warning',
    };
  }

  if (order.orderStatus === 'MANUAL_PROCESSING') {
    return {
      label: order.dispatchErrorCode ? 'Needs Review' : 'Manual Processing',
      tone: 'warning',
    };
  }

  if (order.orderStatus === 'QUEUED') {
    if (dispatchState === 'IN_FLIGHT') {
      return {
        label: 'In Flight',
        tone: 'warning',
        sublabel: order.dispatchedSupplier || undefined,
      };
    }
    return { label: 'Queued', tone: 'accent' };
  }

  return { label: 'Needs Review', tone: 'warning' };
}
