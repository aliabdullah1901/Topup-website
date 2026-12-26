import crypto from 'node:crypto';
import net from 'node:net';
import type { Request } from 'express';

const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]+/g;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Generates a short, opaque correlation ID safe to return to clients and log.
 */
export function createCorrelationId(prefix = 'corr'): string {
  return `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
}

/**
 * Strips CR, LF, NUL, and ASCII control characters from HTTP header values / API keys / idempotency keys
 * to prevent header injection and transport failures.
 */
export function sanitizeHeaderValue(raw: unknown, maxLen = 512): string {
  const s = String(raw ?? '')
    .replace(CONTROL_CHARS_RE, '')
    .trim();
  return s.slice(0, maxLen);
}

/**
 * Sanitizes and validates idempotency keys per provider contract:
 * - GORIB: 8..100 chars, alphanumeric + hyphen only
 * - RAGNER: UUID / <=128 chars, alphanumeric + hyphen + underscore
 * - TH: unique trxid <=64 chars, alphanumeric + hyphen + underscore
 */
export function isValidGoribIdempotencyKey(key: string): boolean {
  return /^[A-Za-z0-9-]{8,100}$/.test(key);
}

export function isValidRagnerIdempotencyKey(key: string): boolean {
  return /^[A-Za-z0-9_-]{8,128}$/.test(key);
}

export function isValidThTrxId(key: string): boolean {
  return /^[A-Za-z0-9_-]{4,64}$/.test(key);
}

export function sanitizeIdempotencyKey(
  raw: unknown,
  provider: 'GORIB' | 'RAGNER' | 'TH_GAMER' | 'TH_GAMERS'
): string {
  const cleaned = sanitizeHeaderValue(raw, 128);
  if (provider === 'GORIB') {
    const base = cleaned
      .replace(/[^A-Za-z0-9-]/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 100);
    if (base.length >= 8) return base;
    const digest = crypto.createHash('sha256').update(cleaned || 'gorib').digest('hex').slice(0, 12);
    return (base ? `${base}-${digest}` : `gorib-${digest}`).slice(0, 100);
  }
  if (provider === 'RAGNER') {
    return cleaned.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 128);
  }
  return cleaned.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 64);
}

/**
 * Sanitizes recipient field bags (e.g. player_id, zoneId, serverId, region, moreId)
 * preventing NoSQL operator injection ($gt, dotted paths, etc.), prototype pollution, and log/control injection.
 */
export function sanitizeRecipientFields(
  input: Record<string, unknown> | null | undefined,
  maxFieldLen = 128
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return out;
  }
  const entries = Object.entries(input).slice(0, 20);
  for (const [rawKey, rawVal] of entries) {
    const key = String(rawKey || '').trim();
    if (!key || key.length > 48 || key.startsWith('$') || key.includes('.') || FORBIDDEN_KEYS.has(key)) {
      continue;
    }
    if (!/^[A-Za-z0-9_-]+$/.test(key)) {
      continue;
    }
    if (rawVal === null || rawVal === undefined || typeof rawVal === 'object') {
      continue;
    }
    const cleanVal = sanitizeHeaderValue(rawVal, maxFieldLen);
    if (cleanVal.length > 0) {
      out[key] = cleanVal;
    }
  }
  return out;
}

/**
 * Canonical JSON string for recipient fields so grouping/dedup keys are order-independent.
 */
export function canonicalizeRecipientFields(fields: Record<string, string>): string {
  const keys = Object.keys(fields).sort();
  const ordered: Record<string, string> = {};
  for (const k of keys) {
    ordered[k] = fields[k].trim().toLowerCase();
  }
  return JSON.stringify(ordered);
}

function isPrivateOrBlockedIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 192 && b === 168) return true; // RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a >= 224) return true; // multicast / reserved
  return false;
}

function isPrivateOrBlockedIpv6(ip: string): boolean {
  const norm = ip.toLowerCase();
  if (norm === '::' || norm === '::1') return true;
  if (norm.startsWith('fe80:') || norm.startsWith('fc') || norm.startsWith('fd')) return true;
  if (norm.startsWith('::ffff:')) {
    const mapped = norm.slice('::ffff:'.length);
    if (net.isIPv4(mapped)) return isPrivateOrBlockedIpv4(mapped);
  }
  return false;
}

export interface CallbackUrlValidation {
  ok: boolean;
  url?: string;
  reason?: string;
}

/**
 * Validates outbound webhook callback URLs against SSRF:
 * - Strictly HTTPS on port 443 (or implicit default)
 * - No userinfo credentials
 * - Blocks localhost, .local/.internal hosts, and private/loopback/link-local/metadata IP literals
 * - Optional host allowlist
 */
export function validateOutboundCallbackUrl(
  rawUrl: string | undefined | null,
  allowedHosts?: string[]
): CallbackUrlValidation {
  const candidate = sanitizeHeaderValue(rawUrl || '', 512);
  if (!candidate) {
    return { ok: false, reason: 'EMPTY_URL' };
  }
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return { ok: false, reason: 'MALFORMED_URL' };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, reason: 'HTTPS_REQUIRED' };
  }
  if (parsed.port && parsed.port !== '443') {
    return { ok: false, reason: 'PORT_443_ONLY' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'CREDENTIALS_DISALLOWED' };
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) {
    return { ok: false, reason: 'MISSING_HOST' };
  }
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal'
  ) {
    return { ok: false, reason: 'BLOCKED_INTERNAL_HOST' };
  }

  const ipVersion = net.isIP(host);
  if (ipVersion === 4 && isPrivateOrBlockedIpv4(host)) {
    return { ok: false, reason: 'BLOCKED_PRIVATE_IPV4' };
  }
  if (ipVersion === 6 && isPrivateOrBlockedIpv6(host)) {
    return { ok: false, reason: 'BLOCKED_PRIVATE_IPV6' };
  }

  if (Array.isArray(allowedHosts) && allowedHosts.length > 0) {
    const normalizedAllow = new Set(allowedHosts.map((h) => h.trim().toLowerCase()).filter(Boolean));
    if (!normalizedAllow.has(host)) {
      return { ok: false, reason: 'HOST_NOT_ALLOWED' };
    }
  }

  return { ok: true, url: parsed.toString() };
}

/**
 * Verifies raw-body HMAC signature using timing-safe comparison.
 * Supports optional "sha256=" prefix as used by X-GAMEX-Signature.
 */
export function verifyRagnerWebhookSignature(
  rawBody: Buffer,
  providedHeader: string | undefined | null,
  secret: string | undefined | null
): boolean {
  const cleanSecret = String(secret || '');
  const cleanHeader = sanitizeHeaderValue(providedHeader || '', 256);
  if (!cleanSecret || !cleanHeader || !Buffer.isBuffer(rawBody)) {
    return false;
  }
  const digestHex = crypto.createHmac('sha256', cleanSecret).update(rawBody).digest('hex');
  const expected = cleanHeader.startsWith('sha256=') ? `sha256=${digestHex}` : digestHex;
  const a = Buffer.from(cleanHeader, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Rejects stale or excessively future-dated webhook timestamps when the provider supplies one.
 */
export function isFreshWebhookTimestamp(
  rawTimestamp: string | undefined | null,
  maxSkewSeconds = 300,
  nowMs = Date.now()
): boolean {
  if (!rawTimestamp || !String(rawTimestamp).trim()) return true; // Optional header
  const cleaned = String(rawTimestamp).trim();
  let eventMs = Number.NaN;
  if (/^\d{10,13}$/.test(cleaned)) {
    const num = Number(cleaned);
    eventMs = cleaned.length === 10 ? num * 1000 : num;
  } else {
    eventMs = Date.parse(cleaned);
  }
  if (!Number.isFinite(eventMs)) return false;
  return Math.abs(nowMs - eventMs) <= maxSkewSeconds * 1000;
}

/**
 * Returns a sanitized upstream error envelope for API clients — never includes raw upstream bodies,
 * API keys, or voucher/game codes.
 */
export function sanitizeUpstreamErrorResponse(
  upstreamStatus: number,
  fallbackCode: string,
  fallbackMessage: string
): { error: string; message: string; correlationId: string } {
  const correlationId = createCorrelationId('err');
  let error = fallbackCode;
  if (upstreamStatus === 401 || upstreamStatus === 403) error = 'UPSTREAM_AUTH_FAILED';
  else if (upstreamStatus === 404) error = 'UPSTREAM_NOT_FOUND';
  else if (upstreamStatus === 409) error = 'UPSTREAM_CONFLICT';
  else if (upstreamStatus === 429) error = 'UPSTREAM_RATE_LIMITED';
  else if (upstreamStatus >= 500 || upstreamStatus === 0) error = 'UPSTREAM_UNAVAILABLE';
  return {
    error,
    message: `${fallbackMessage} (Ref: ${correlationId})`,
    correlationId,
  };
}

/**
 * Checks whether the authenticated caller owns the order or is an authenticated Admin.
 */
export function isOrderOwnedByCaller(
  req: Request,
  order: { customer_id?: string | null; customerId?: string | null } | null | undefined
): boolean {
  if (!order) return false;
  if (req.adminUser?.role === 'ADMIN') return true;
  const ownerId = String(order.customer_id ?? order.customerId ?? '');
  return Boolean(req.customerUser?.id && ownerId && req.customerUser.id === ownerId);
}
