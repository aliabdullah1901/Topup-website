import {
  createCorrelationId,
  sanitizeHeaderValue,
} from '../security/ssrfAndAuth.ts';
import { redactCodesFromText } from '../services/codeVault.ts';

export const DEFAULT_HTTP_TIMEOUT_MS = 15_000;
export const MAX_QR_PREVIEW_BYTES = 512 * 1024; // 512 KB cap

const ALLOWED_QR_CONTENT_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
]);

export interface SafeHttpJsonResult {
  status: number;
  data: any;
  retryAfterMs: number;
  transportError: boolean;
  correlationId: string;
}

export interface SafeHttpImageResult {
  status: number;
  contentType: string;
  body: Buffer;
  errorCode?: string;
  correlationId: string;
}

/**
 * Parses Retry-After header (delta-seconds or HTTP-date) into bounded milliseconds.
 */
export function parseRetryAfterMs(headerVal: string | null | undefined, bodyRetryAfter?: unknown): number {
  const candidate = headerVal ?? (bodyRetryAfter !== undefined ? String(bodyRetryAfter) : '');
  const trimmed = String(candidate || '').trim();
  if (!trimmed) return 1_000;
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const secs = Number(trimmed);
    if (Number.isFinite(secs) && secs >= 0) {
      return Math.min(60_000, Math.max(500, Math.round(secs * 1000)));
    }
  }
  const parsedDate = Date.parse(trimmed);
  if (Number.isFinite(parsedDate)) {
    const delta = parsedDate - Date.now();
    return Math.min(60_000, Math.max(500, delta));
  }
  return 1_000;
}

/**
 * Sanitizes outbound HTTP headers (strips CR/LF/control chars) before every request.
 */
export function sanitizeOutgoingHeaders(
  headers?: HeadersInit
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  if (headers instanceof Headers) {
    headers.forEach((v, k) => {
      const ck = sanitizeHeaderValue(k, 128);
      if (ck) out[ck] = sanitizeHeaderValue(v, 512);
    });
    return out;
  }
  if (Array.isArray(headers)) {
    for (const [k, v] of headers) {
      const ck = sanitizeHeaderValue(k, 128);
      if (ck) out[ck] = sanitizeHeaderValue(v, 512);
    }
    return out;
  }
  for (const [k, v] of Object.entries(headers)) {
    if (v === undefined) continue;
    const ck = sanitizeHeaderValue(k, 128);
    if (ck) out[ck] = sanitizeHeaderValue(v, 512);
  }
  return out;
}

/**
 * Performs an outbound JSON HTTP call with header hygiene, AbortController timeout,
 * redirect blocking (prevents SSRF open redirects), and bounded Retry-After handling.
 */
export async function fetchJsonSafe(
  url: string,
  init: RequestInit = {},
  options: { timeoutMs?: number; retryOn429?: boolean; max429RetryMs?: number } = {}
): Promise<SafeHttpJsonResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS;
  const max429RetryMs = options.max429RetryMs ?? 4_000;
  const correlationId = createCorrelationId('http');
  const cleanHeaders = sanitizeOutgoingHeaders(init.headers);

  const attempt = async (): Promise<SafeHttpJsonResult> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        ...init,
        headers: cleanHeaders,
        redirect: 'manual',
        signal: controller.signal,
      });
      if (res.status >= 300 && res.status < 400) {
        return {
          status: res.status,
          data: { error: 'UPSTREAM_REDIRECT_BLOCKED' },
          retryAfterMs: 0,
          transportError: false,
          correlationId,
        };
      }
      const text = await res.text();
      let data: any = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = text ? { message: redactCodesFromText(text.slice(0, 240)) } : null;
      }
      const retryAfterMs = parseRetryAfterMs(res.headers.get('retry-after'), data?.retry_after);
      return {
        status: res.status,
        data,
        retryAfterMs,
        transportError: false,
        correlationId,
      };
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    const first = await attempt();
    if (options.retryOn429 && first.status === 429 && first.retryAfterMs <= max429RetryMs) {
      await new Promise((r) => setTimeout(r, first.retryAfterMs));
      return await attempt();
    }
    return first;
  } catch (err: any) {
    return {
      status: 0,
      data: {
        error: err?.name === 'AbortError' ? 'TIMEOUT' : 'TRANSPORT_ERROR',
        message: redactCodesFromText(err?.message || 'Upstream request failed'),
      },
      retryAfterMs: 1_000,
      transportError: true,
      correlationId,
    };
  }
}

/**
 * Fetches binary QR preview images securely:
 * - Blocks redirects
 * - Enforces allowed image content-types (JPEG/PNG)
 * - Caps payload size at MAX_QR_PREVIEW_BYTES (512 KB)
 */
export async function fetchQrImageSafe(
  url: string,
  headers: Record<string, string>,
  timeoutMs = 10_000
): Promise<SafeHttpImageResult> {
  const correlationId = createCorrelationId('qr');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: sanitizeOutgoingHeaders(headers),
      redirect: 'manual',
      signal: controller.signal,
    });
    if (res.status >= 300 && res.status < 400) {
      return {
        status: 502,
        contentType: 'application/json',
        body: Buffer.from(JSON.stringify({ error: 'QR_REDIRECT_BLOCKED', correlationId })),
        errorCode: 'QR_REDIRECT_BLOCKED',
        correlationId,
      };
    }
    if (!res.ok) {
      return {
        status: res.status === 404 ? 404 : 502,
        contentType: 'application/json',
        body: Buffer.from(JSON.stringify({ error: 'QR_PREVIEW_UNAVAILABLE', correlationId })),
        errorCode: 'QR_PREVIEW_UNAVAILABLE',
        correlationId,
      };
    }

    const rawType = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!ALLOWED_QR_CONTENT_TYPES.has(rawType)) {
      return {
        status: 502,
        contentType: 'application/json',
        body: Buffer.from(JSON.stringify({ error: 'INVALID_QR_CONTENT_TYPE', correlationId })),
        errorCode: 'INVALID_QR_CONTENT_TYPE',
        correlationId,
      };
    }

    const declaredLen = Number(res.headers.get('content-length') || '0');
    if (Number.isFinite(declaredLen) && declaredLen > MAX_QR_PREVIEW_BYTES) {
      return {
        status: 502,
        contentType: 'application/json',
        body: Buffer.from(JSON.stringify({ error: 'QR_PREVIEW_TOO_LARGE', correlationId })),
        errorCode: 'QR_PREVIEW_TOO_LARGE',
        correlationId,
      };
    }

    const arrBuf = await res.arrayBuffer();
    if (arrBuf.byteLength > MAX_QR_PREVIEW_BYTES || arrBuf.byteLength === 0) {
      return {
        status: 502,
        contentType: 'application/json',
        body: Buffer.from(JSON.stringify({ error: 'QR_PREVIEW_INVALID_SIZE', correlationId })),
        errorCode: 'QR_PREVIEW_INVALID_SIZE',
        correlationId,
      };
    }

    return {
      status: 200,
      contentType: rawType === 'image/jpg' ? 'image/jpeg' : rawType,
      body: Buffer.from(arrBuf),
      correlationId,
    };
  } catch {
    return {
      status: 504,
      contentType: 'application/json',
      body: Buffer.from(JSON.stringify({ error: 'QR_PREVIEW_TIMEOUT', correlationId })),
      errorCode: 'QR_PREVIEW_TIMEOUT',
      correlationId,
    };
  } finally {
    clearTimeout(timer);
  }
}
