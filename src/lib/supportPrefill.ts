/**
 * Builds sanitized, non-spoofable support prefill messages/links strictly from
 * allowlisted server-verified fields. Strips raw error codes, internal DB IDs, and PII.
 */

const ALLOWED_STATUS_LABELS: Record<string, string> = {
  QUEUED: 'Queued',
  PROCESSING: 'Processing',
  IN_FLIGHT: 'Processing',
  MANUAL_PROCESSING: 'Under Review',
  HELD_REVIEW: 'Under Review',
  PENDING_PAYMENT: 'Pending Payment',
  PENDING_VERIFICATION: 'Payment Check',
  COMPLETED: 'Completed',
  CANCELLED: 'Cancelled',
};

const SAFE_ORDER_CODE_RE = /^[A-Z0-9-]{3,24}$/;

export function sanitizeOrderCodeForSupport(raw: string | null | undefined): string | null {
  const upper = String(raw || '').trim().toUpperCase();
  return SAFE_ORDER_CODE_RE.test(upper) ? upper : null;
}

export function sanitizeStatusForSupport(raw: string | null | undefined): string {
  const key = String(raw || '').trim().toUpperCase();
  return ALLOWED_STATUS_LABELS[key] || 'Order Inquiry';
}

export function buildSupportMessage(input: {
  orderCode?: string | null;
  status?: string | null;
  reason?: 'DEVICE_CODE' | 'ORDER_HELP' | 'SIGNUP_HELP';
}): string {
  if (input.reason === 'DEVICE_CODE') {
    return 'Hi, I signed in from a new device on Candy E Store and need a Device Registration Code.';
  }
  const safeCode = sanitizeOrderCodeForSupport(input.orderCode);
  const safeStatus = sanitizeStatusForSupport(input.status);
  if (safeCode) {
    return `Hi, I need help with my Candy E Store order ${safeCode} (Status: ${safeStatus}).`;
  }
  return 'Hi, I need support with my Candy E Store account.';
}

export function buildWhatsAppSupportUrl(
  supportWhatsappDigits: string | null | undefined,
  input: Parameters<typeof buildSupportMessage>[0]
): string | null {
  const digits = String(supportWhatsappDigits || '').replace(/\D/g, '');
  if (digits.length < 10 || digits.length > 15) return null;
  const text = encodeURIComponent(buildSupportMessage(input));
  return `https://wa.me/${digits}?text=${text}`;
}
