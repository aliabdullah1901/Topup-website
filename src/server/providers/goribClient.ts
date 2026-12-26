import { getProviderKeys } from '../config/env.ts';
import { sanitizeHeaderValue, sanitizeIdempotencyKey } from '../security/ssrfAndAuth.ts';
import { fetchJsonSafe, type SafeHttpJsonResult } from './httpClient.ts';

function getGoribAuthHeaders(idempotencyKey?: string): Record<string, string> | null {
  const keys = getProviderKeys();
  const apiKey = sanitizeHeaderValue(keys.goribApiKey, 256);
  if (!apiKey) return null;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'X-API-Key': apiKey,
  };
  if (idempotencyKey) {
    headers['Idempotency-Key'] = sanitizeIdempotencyKey(idempotencyKey, 'GORIB');
  }
  return headers;
}

export async function goribCreateOrder(input: {
  sku: string;
  quantity: number;
  fields: Record<string, string>;
  idempotencyKey: string;
  timeoutMs: number;
}): Promise<SafeHttpJsonResult | { status: 0; data: null; missingKey: true }> {
  const keys = getProviderKeys();
  const headers = getGoribAuthHeaders(input.idempotencyKey);
  if (!headers) {
    return { status: 0, data: null, missingKey: true };
  }
  return fetchJsonSafe(
    `${keys.goribBaseUrl}/api/v2/orders`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        sku: input.sku,
        quantity: input.quantity,
        fields: input.fields,
      }),
    },
    { timeoutMs: input.timeoutMs, retryOn429: false }
  );
}

export async function goribGetOrder(
  providerOrderId: string,
  timeoutMs = 10_000
): Promise<SafeHttpJsonResult | null> {
  const keys = getProviderKeys();
  const headers = getGoribAuthHeaders();
  if (!headers) return null;
  return fetchJsonSafe(
    `${keys.goribBaseUrl}/api/v2/orders/${encodeURIComponent(providerOrderId)}`,
    { method: 'GET', headers: { Accept: 'application/json', 'X-API-Key': headers['X-API-Key'] } },
    { timeoutMs, retryOn429: false }
  );
}

/**
 * Triggers GORIB zero-downtime key rotation via POST /api/v2/api-key/rotate.
 * Never logs or returns the full raw secret outside the explicit caller response.
 */
export async function goribRotateApiKey(): Promise<{
  ok: boolean;
  status: number;
  newKeyHint?: string;
  message: string;
}> {
  const keys = getProviderKeys();
  const headers = getGoribAuthHeaders();
  if (!headers) {
    return { ok: false, status: 503, message: 'GORIB_API_KEY is not configured on the server.' };
  }
  const res = await fetchJsonSafe(
    `${keys.goribBaseUrl}/api/v2/api-key/rotate`,
    { method: 'POST', headers },
    { timeoutMs: 12_000, retryOn429: false }
  );
  if (res.status >= 200 && res.status < 300) {
    const rawNewKey = String(res.data?.api_key || res.data?.data?.api_key || res.data?.key || '').trim();
    const hint = rawNewKey.length >= 6 ? `••••${rawNewKey.slice(-4)}` : undefined;
    return {
      ok: true,
      status: res.status,
      newKeyHint: hint,
      message:
        'GORIB API key rotated upstream. Update GORIB_API_KEY in server secrets immediately and restart/reload workers (getProviderKeys re-reads .env automatically).',
    };
  }
  return {
    ok: false,
    status: res.status || 502,
    message: `GORIB key rotation failed (HTTP ${res.status || 'network'}).`,
  };
}
