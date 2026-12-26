import { getProviderKeys } from '../config/env.ts';
import { sanitizeHeaderValue, sanitizeIdempotencyKey } from '../security/ssrfAndAuth.ts';
import { thProxyService } from '../services/thProxyService.ts';

export interface ThOrderBodyInput {
  pid: string;
  trxid: string;
  userId?: string;
  quantity?: number;
  zoneId?: string;
  serverId?: string;
  region?: string;
  moreId?: string;
}

export async function thGamersCreateOrder(
  input: ThOrderBodyInput,
  timeoutMs: number
) {
  const keys = getProviderKeys();
  const apiKey = sanitizeHeaderValue(keys.thApiKey, 256);
  if (!apiKey) {
    return { missingKey: true as const, status: 0, data: null as any, errorCode: 'MISSING_API_KEY', transportError: false };
  }

  const body: Record<string, unknown> = {
    pid: sanitizeHeaderValue(input.pid, 120),
    trxid: sanitizeIdempotencyKey(input.trxid, 'TH_GAMER'),
  };
  if (input.userId) body.userId = sanitizeHeaderValue(input.userId, 128);
  if (input.zoneId) body.zoneId = sanitizeHeaderValue(input.zoneId, 64);
  if (input.serverId) body.serverId = sanitizeHeaderValue(input.serverId, 64);
  if (input.region) body.region = sanitizeHeaderValue(input.region, 64);
  if (input.moreId) body.moreId = sanitizeHeaderValue(input.moreId, 64);
  if (typeof input.quantity === 'number' && Number.isInteger(input.quantity) && input.quantity >= 1) {
    body.quantity = input.quantity;
  }

  const res = await thProxyService.thGamersRequestJson(
    '/orders',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-API-Key': apiKey,
      },
      body: JSON.stringify(body),
    },
    timeoutMs,
    { isOrderPlacement: true }
  );

  return { missingKey: false as const, ...res };
}

export async function thGamersGetOrder(
  providerOrderId: string,
  timeoutMs = 10_000
) {
  const keys = getProviderKeys();
  const apiKey = sanitizeHeaderValue(keys.thApiKey, 256);
  if (!apiKey) return null;
  return thProxyService.thGamersRequestJson(
    `/orders/${encodeURIComponent(providerOrderId)}`,
    { method: 'GET', headers: { 'X-API-Key': apiKey, Accept: 'application/json' } },
    timeoutMs,
    { allowWhenNeedsWhitelist: true }
  );
}
