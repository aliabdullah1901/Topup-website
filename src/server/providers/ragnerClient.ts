import { getProviderKeys } from '../config/env.ts';
import {
  sanitizeHeaderValue,
  sanitizeIdempotencyKey,
  validateOutboundCallbackUrl,
} from '../security/ssrfAndAuth.ts';
import {
  fetchJsonSafe,
  fetchQrImageSafe,
  type SafeHttpImageResult,
  type SafeHttpJsonResult,
} from './httpClient.ts';

function getRagnerAuthHeaders(idempotencyKey?: string): Record<string, string> | null {
  const keys = getProviderKeys();
  const apiKey = sanitizeHeaderValue(keys.ragnerApiKey, 256);
  if (!apiKey) return null;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'X-API-KEY': apiKey,
  };
  if (idempotencyKey) {
    headers['X-Idempotency-Key'] = sanitizeIdempotencyKey(idempotencyKey, 'RAGNER');
  }
  return headers;
}

export async function ragnerCreateOrder(input: {
  productId: number;
  qty: number;
  playerId?: string;
  fields?: Record<string, string>;
  quoteId?: string;
  maxPrice?: number;
  callbackUrl?: string;
  idempotencyKey: string;
  timeoutMs: number;
}): Promise<SafeHttpJsonResult | { status: 0; data: null; missingKey: true }> {
  const keys = getProviderKeys();
  const headers = getRagnerAuthHeaders(input.idempotencyKey);
  if (!headers) {
    return { status: 0, data: null, missingKey: true };
  }

  const body: Record<string, unknown> = {
    product_id: input.productId,
    qty: input.qty,
  };
  if (input.playerId) body.player_id = input.playerId;
  if (input.quoteId) body.quote_id = input.quoteId;
  if (typeof input.maxPrice === 'number' && Number.isFinite(input.maxPrice) && input.maxPrice > 0) {
    body.max_price = input.maxPrice;
  }
  if (input.callbackUrl) {
    const validated = validateOutboundCallbackUrl(input.callbackUrl);
    if (validated.ok && validated.url) {
      body.callback_url = validated.url;
      body.callback_mode = 'events';
    }
  }

  return fetchJsonSafe(
    `${keys.ragnerBaseUrl}/order`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    },
    { timeoutMs: input.timeoutMs, retryOn429: false }
  );
}

export async function ragnerGetOrder(
  providerOrderId: string,
  timeoutMs = 10_000
): Promise<SafeHttpJsonResult | null> {
  const keys = getProviderKeys();
  const headers = getRagnerAuthHeaders();
  if (!headers) return null;
  return fetchJsonSafe(
    `${keys.ragnerBaseUrl}/order/${encodeURIComponent(providerOrderId)}`,
    { method: 'GET', headers: { Accept: 'application/json', 'X-API-KEY': headers['X-API-KEY'] } },
    { timeoutMs, retryOn429: false }
  );
}

export async function ragnerQrPreviewSafe(
  providerOrderId: string,
  version = '1'
): Promise<SafeHttpImageResult> {
  const keys = getProviderKeys();
  const apiKey = sanitizeHeaderValue(keys.ragnerApiKey, 256);
  if (!apiKey) {
    return {
      status: 503,
      contentType: 'application/json',
      body: Buffer.from(JSON.stringify({ error: 'PROVIDER_KEY_MISSING' })),
      errorCode: 'PROVIDER_KEY_MISSING',
      correlationId: 'qr_no_key',
    };
  }
  const safeVersion = encodeURIComponent(sanitizeHeaderValue(version, 16) || '1');
  const url = `${keys.ragnerBaseUrl}/order/${encodeURIComponent(providerOrderId)}/qr-login/preview?v=${safeVersion}`;
  return fetchQrImageSafe(url, { 'X-API-KEY': apiKey }, 10_000);
}

export async function ragnerQrJsonAction(
  providerOrderId: string,
  action: 'status' | 'scanned' | 'new-qr' | 'otp',
  otp?: string
): Promise<SafeHttpJsonResult | { status: 503; data: { error: string } }> {
  const keys = getProviderKeys();
  const headers = getRagnerAuthHeaders();
  if (!headers) {
    return { status: 503, data: { error: 'PROVIDER_KEY_MISSING' } };
  }
  const base = `${keys.ragnerBaseUrl}/order/${encodeURIComponent(providerOrderId)}/qr-login`;
  const endpoint =
    action === 'status'
      ? `${base}/status`
      : action === 'scanned'
        ? `${base}/scanned`
        : action === 'new-qr'
          ? `${base}/new-qr`
          : `${base}/otp`;
  return fetchJsonSafe(
    endpoint,
    {
      method: action === 'status' ? 'GET' : 'POST',
      headers,
      ...(action === 'otp' ? { body: JSON.stringify({ otp: sanitizeHeaderValue(otp || '', 16) }) } : {}),
    },
    { timeoutMs: 10_000, retryOn429: false }
  );
}
