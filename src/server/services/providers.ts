import { v4 as uuidv4 } from 'uuid';
import { env, getDispatchConfig, getProviderKeys } from '../config/env.ts';
import { store, type CandidateMapping } from '../db/store.ts';
import { logAudit } from '../utils/audit.ts';
import { encrypt, safeDecrypt } from '../utils/crypto.ts';
import { sanitizeDeliveryCodes } from '../utils/deliveryCodes.ts';
import type { ProviderCode } from '../utils/routing.ts';
import { notifyAdmins } from './adminPush.ts';
import {
  logApiSpendFireAndForget,
  normalizeSpendProvider,
  type LiveProviderBalanceHint,
} from './apiSpend.ts';
import {
  QUEUE_PROVIDERS,
  claimNextQueuedForProvider,
  completeQueueEntry,
  enqueueOrderForDispatch,
  markDispatchAttempted,
  markQueueNeedsReview,
  normalizeQueueProvider,
  recoverExpiredDispatchLeases,
  shouldHaltBatchSiblings,
  type QueueProvider,
} from './dispatchQueue.ts';
import { thProxyService } from './thProxyService.ts';
import { redactCodesFromText, sealDeliveryCodes } from './codeVault.ts';
import {
  extractGoribPartialOutcome,
  verifyRagnerSettledPrice,
} from './dispatchEngine.ts';
import { parseRetryAfterMs, sanitizeOutgoingHeaders } from '../providers/httpClient.ts';
import { ragnerQrJsonAction, ragnerQrPreviewSafe } from '../providers/ragnerClient.ts';
import { sanitizeIdempotencyKey, validateOutboundCallbackUrl } from '../security/ssrfAndAuth.ts';

export interface NormalizedProviderItem {
  provider: ProviderCode;
  externalSkuOrPid: string;
  title: string;
  categorySlug: string;
  priceUsdCents: number;
  effectiveCostUsdCents: number;
  costExactUsd: string;
  inStock: boolean;
  stockCount: number | null;
  fulfillmentType: string;
  regionalPricing: boolean;
  requiredFields: Array<{ key: string; label: string; required: boolean }>;
  rawUpdatedAt: string;
}

async function fetchJsonWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = 15000,
  retryOn429 = false
): Promise<{ status: number; data: any; rawText?: string; retryAfterMs?: number }> {
  const cleanHeaders = sanitizeOutgoingHeaders(init.headers);
  const attempt = async (): Promise<{ status: number; data: any; retryAfterMs: number }> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, { ...init, headers: cleanHeaders, redirect: 'manual', signal: controller.signal });
      if (res.status >= 300 && res.status < 400) {
        return { status: res.status, data: { error: 'UPSTREAM_REDIRECT_BLOCKED' }, retryAfterMs: 0 };
      }
      const text = await res.text();
      let data: any = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = { raw: redactCodesFromText(text.slice(0, 240)) };
      }
      const retryAfterMs = Math.min(4000, parseRetryAfterMs(res.headers.get('retry-after'), data?.retry_after));
      return { status: res.status, data, retryAfterMs };
    } finally {
      clearTimeout(timer);
    }
  };

  const first = await attempt();
  if (retryOn429 && first.status === 429) {
    await new Promise((r) => setTimeout(r, first.retryAfterMs));
    const second = await attempt();
    return { status: second.status, data: second.data, retryAfterMs: second.retryAfterMs };
  }
  return { status: first.status, data: first.data, retryAfterMs: first.retryAfterMs };
}

function toCents(val: unknown): number {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.round((n + Number.EPSILON) * 100);
}

function toExactUsdString(val: unknown): string {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return '0.00';
  const raw = typeof val === 'string' ? val.trim() : '';
  if (/^\d+(\.\d+)?$/.test(raw)) {
    const [whole, dec = ''] = raw.split('.');
    if (dec.length <= 2) return `${whole}.${dec.padEnd(2, '0')}`;
    const trimmedDec = dec.slice(0, 6).replace(/0+$/, '');
    return `${whole}.${trimmedDec.length < 2 ? trimmedDec.padEnd(2, '0') : trimmedDec}`;
  }
  const fixed = n.toFixed(6).replace(/0+$/, '');
  const [whole, dec = ''] = fixed.split('.');
  return `${whole}.${dec.length < 2 ? dec.padEnd(2, '0') : dec}`;
}

// ---------------------------------------------------------------------------
// 1. SUPPLIER BALANCES & GUARD
// ---------------------------------------------------------------------------
function parseFiniteNonNegBalance(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'boolean') return null;
  const n = Number(String(raw).trim());
  if (!Number.isFinite(n) || n < 0) return null;
  return n;
}

export async function getProviderBalances() {
  const keys = getProviderKeys();
  const checkedAt = new Date().toISOString();
  const ragner = {
    configured: Boolean(keys.ragnerApiKey),
    balance: null as string | null,
    balanceUsd: null as number | null,
    balanceCents: null as number | null,
    balancePkr: null as number | null,
    lowBalance: false,
    currency: 'USD',
    username: null as string | null,
    userId: null as number | null,
    webhookSecretExists: false,
    syncStatus: 'error' as 'ok' | 'error',
    lastSyncedAt: null as string | null,
    lastError: null as string | null,
    error: null as string | null,
  };

  const th = {
    configured: Boolean(keys.thApiKey),
    balanceUsd: null as number | null,
    balanceCents: null as number | null,
    balancePkr: null as number | null,
    lowBalance: false,
    currency: 'USD',
    ip: null as string | null,
    syncStatus: 'error' as 'ok' | 'error',
    lastSyncedAt: null as string | null,
    lastError: null as string | null,
    error: null as string | null,
  };

  const gorib = {
    configured: Boolean(keys.goribApiKey),
    balanceUsd: null as number | null,
    balanceCents: null as number | null,
    balancePkr: null as number | null,
    lowBalance: false,
    currency: 'USD',
    accountName: null as string | null,
    apiKeyHint: null as string | null,
    syncStatus: 'error' as 'ok' | 'error',
    lastSyncedAt: null as string | null,
    lastError: null as string | null,
    error: null as string | null,
  };

  const tasks: Array<Promise<void>> = [];

  if (keys.ragnerApiKey) {
    tasks.push(
      (async () => {
        try {
          const r = await fetchJsonWithTimeout(
            `${keys.ragnerBaseUrl}/getMe`,
            {
              method: 'GET',
              headers: { 'X-API-KEY': keys.ragnerApiKey, Accept: 'application/json' },
            },
            8000
          );
          if (r.status === 200 && r.data?.success) {
            const parsedBal = parseFiniteNonNegBalance(r.data.data?.balance);
            if (parsedBal === null) {
              ragner.error = 'Ragner returned missing or invalid balance';
              ragner.lastError = ragner.error;
              ragner.syncStatus = 'error';
            } else {
              ragner.balance = parsedBal.toFixed(4).replace(/\.?0+$/, '') || '0';
              ragner.balanceUsd = parsedBal;
              ragner.balanceCents = toCents(parsedBal);
              ragner.lowBalance = ragner.balanceCents < env.lowBalanceWarnCents;
              ragner.currency = r.data.data?.currency || 'USD';
              ragner.username = r.data.data?.username ? String(r.data.data.username) : null;
              ragner.userId = typeof r.data.data?.user_id === 'number' ? r.data.data.user_id : null;
              ragner.webhookSecretExists = Boolean(r.data.data?.webhook_secret_exists);
              ragner.syncStatus = 'ok';
              ragner.lastSyncedAt = new Date().toISOString();
              ragner.lastError = null;
            }
          } else {
            ragner.error = r.data?.error?.message || `HTTP ${r.status}`;
            ragner.lastError = ragner.error;
            ragner.syncStatus = 'error';
          }
        } catch (err: any) {
          ragner.error = err?.message || 'Connection failed';
          ragner.lastError = ragner.error;
          ragner.syncStatus = 'error';
        }
      })()
    );
  } else {
    ragner.lastError = 'API key not configured';
  }

  if (keys.thApiKey) {
    tasks.push(
      (async () => {
        try {
          const [balRes, ipRes] = await Promise.all([
            thProxyService.thGamersRequestJson(
              '/balance',
              {
                method: 'GET',
                headers: { 'X-API-Key': keys.thApiKey, Accept: 'application/json' },
              },
              8000,
              { allowWhenNeedsWhitelist: true }
            ),
            thProxyService.thGamersRequestJson(
              '/my-ip',
              {
                method: 'GET',
                headers: { 'X-API-Key': keys.thApiKey, Accept: 'application/json' },
              },
              8000,
              { allowWhenNeedsWhitelist: true }
            ).catch(() => null),
          ]);

          if (balRes.status === 200 && balRes.data?.success) {
            const parsedBal = parseFiniteNonNegBalance(
              balRes.data.balanceUsd ?? balRes.data.balance_usd ?? balRes.data.balance
            );
            if (parsedBal === null) {
              th.error = 'TH Gamers returned missing or invalid balance';
              th.lastError = th.error;
              th.syncStatus = 'error';
            } else {
              th.balanceUsd = parsedBal;
              th.balanceCents = toCents(parsedBal);
              th.lowBalance = th.balanceCents < env.lowBalanceWarnCents;
              th.currency = balRes.data.currency || 'USD';
              th.syncStatus = 'ok';
              th.lastSyncedAt = new Date().toISOString();
              th.lastError = null;
            }
          } else {
            th.error = balRes.data?.error || `HTTP ${balRes.status}`;
            th.lastError = th.error;
            th.syncStatus = 'error';
          }

          if (ipRes && ipRes.status === 200 && ipRes.data?.ip) {
            th.ip = String(ipRes.data.ip);
          }
        } catch (err: any) {
          th.error = err?.message || 'Connection failed';
          th.lastError = th.error;
          th.syncStatus = 'error';
        }
      })()
    );
  } else {
    th.lastError = 'API key not configured';
  }

  if (keys.goribApiKey) {
    tasks.push(
      (async () => {
        try {
          const r = await fetchJsonWithTimeout(
            `${keys.goribBaseUrl}/api/v2/profile`,
            {
              method: 'GET',
              headers: { 'X-API-Key': keys.goribApiKey, Accept: 'application/json' },
            },
            8000
          );
          if (r.status === 200 && r.data) {
            const d = r.data.data || r.data;
            const parsedBal = parseFiniteNonNegBalance(d.balance_usd ?? d.balanceUsd ?? d.balance);
            if (parsedBal === null) {
              gorib.error = 'GORIB returned missing or invalid balance';
              gorib.lastError = gorib.error;
              gorib.syncStatus = 'error';
            } else {
              gorib.balanceUsd = parsedBal;
              gorib.balanceCents = toCents(parsedBal);
              gorib.lowBalance = gorib.balanceCents < env.lowBalanceWarnCents;
              gorib.currency = d.currency || 'USD';
              gorib.accountName = d.username || d.name || null;
              gorib.apiKeyHint = d.api_key_hint || null;
              gorib.syncStatus = 'ok';
              gorib.lastSyncedAt = new Date().toISOString();
              gorib.lastError = null;
            }
          } else {
            gorib.error = r.data?.error?.message || r.data?.message || `HTTP ${r.status}`;
            gorib.lastError = gorib.error;
            gorib.syncStatus = 'error';
          }
        } catch (err: any) {
          gorib.error = err?.message || 'Connection failed';
          gorib.lastError = gorib.error;
          gorib.syncStatus = 'error';
        }
      })()
    );
  } else {
    gorib.lastError = 'API key not configured';
  }

  await Promise.all(tasks);

  const [syncRows, pricing] = await Promise.all([
    store.listProviderSyncStatus(),
    store.getPricingSettings().catch(() => ({ usdToPkrRate: 292 })),
  ]);
  const usdToPkrRate =
    typeof pricing?.usdToPkrRate === 'number' && Number.isFinite(pricing.usdToPkrRate) && pricing.usdToPkrRate > 0
      ? pricing.usdToPkrRate
      : 292;

  if (ragner.balanceUsd !== null) {
    ragner.balancePkr = Math.round(ragner.balanceUsd * usdToPkrRate * 100) / 100;
  }
  if (th.balanceUsd !== null) {
    th.balancePkr = Math.round(th.balanceUsd * usdToPkrRate * 100) / 100;
  }
  if (gorib.balanceUsd !== null) {
    gorib.balancePkr = Math.round(gorib.balanceUsd * usdToPkrRate * 100) / 100;
  }

  const totalAvailableUsd =
    Math.round(
      ((ragner.balanceUsd ?? 0) + (th.balanceUsd ?? 0) + (gorib.balanceUsd ?? 0)) * 10000
    ) / 10000;
  const totalAvailablePkr = Math.round(totalAvailableUsd * usdToPkrRate * 100) / 100;

  const syncStatus: Record<string, any> = {};
  for (const row of syncRows) {
    syncStatus[row.provider] = {
      lastSyncAt: row.last_sync_at,
      lastSuccessAt: row.last_success_at,
      itemCount: row.item_count,
      lastError: row.last_error,
    };
  }

  return {
    ragner,
    th,
    gorib,
    usdToPkrRate,
    totalAvailableUsd,
    totalAvailablePkr,
    lowBalanceWarnCents: env.lowBalanceWarnCents,
    syncStatus,
    checkedAt,
  };
}

// ---------------------------------------------------------------------------
// 2. CATALOG FETCHERS & UNIFIED ADAPTER
// ---------------------------------------------------------------------------
function isPubgRelated(text: string): boolean {
  const s = text.toLowerCase();
  if (s.includes('amazon prime') || s.includes('prime video') || s.includes('prime gaming')) return false;
  return (
    /\bpubg\b/i.test(s) ||
    s.includes('pubgm') ||
    s.includes('pubgcncn') ||
    s.includes('pubguc') ||
    s.includes('pubgsubscription') ||
    s.includes('gamekeypubg') ||
    s.includes('playerunknown') ||
    s.includes('unknown cash')
  );
}

async function fetchRagnerPubgCatalog(): Promise<NormalizedProviderItem[]> {
  const keys = getProviderKeys();
  if (!keys.ragnerApiKey) throw new Error('Supplier key is not set on the server');
  const items: NormalizedProviderItem[] = [];
  const now = new Date().toISOString();

  for (let page = 1; page <= 5; page++) {
    const r = await fetchJsonWithTimeout(
      `${keys.ragnerBaseUrl}/products?per_page=100&page=${page}`,
      {
        method: 'GET',
        headers: { 'X-API-KEY': keys.ragnerApiKey, Accept: 'application/json' },
      },
      15000
    );
    if (r.status !== 200 || !r.data?.success) {
      throw new Error(r.data?.error?.message || `Ragner HTTP ${r.status}`);
    }

    const list: any[] = Array.isArray(r.data.data) ? r.data.data : [];
    for (const p of list) {
      const combined = `${p.game || ''} ${p.category || ''} ${p.name || ''}`;
      if (!isPubgRelated(combined)) continue;

      const regional = Boolean(p.regional_pricing);
      const rawBase = p.price;
      const rawEffective = regional ? (p.max_price ?? p.regional_price ?? p.price) : rawBase;
      const basePrice = toCents(rawBase);
      const effectiveCost = toCents(rawEffective);
      const costExactUsd = toExactUsdString(rawEffective);
      const inStock =
        p.stock_status === 'INFINITE' ||
        (typeof p.stock_count === 'number' ? p.stock_count > 0 : true);

      items.push({
        provider: 'RAGNER',
        externalSkuOrPid: String(p.id),
        title: String(p.name || `Ragner #${p.id}`),
        categorySlug: String(p.category || p.game || 'pubg')
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '_'),
        priceUsdCents: basePrice,
        effectiveCostUsdCents: effectiveCost,
        costExactUsd,
        inStock,
        stockCount: typeof p.stock_count === 'number' ? p.stock_count : null,
        fulfillmentType:
          String(p.type || '').toUpperCase() === 'VOUCHER'
            ? 'VOUCHER'
            : String(p.fulfillment_type || p.type || 'STANDARD').toUpperCase(),
        regionalPricing: regional,
        requiredFields: Array.isArray(p.fields) ? p.fields : [],
        rawUpdatedAt: now,
      });
    }

    const lastPage = Number(r.data.meta?.last_page || 1);
    if (page >= lastPage || list.length === 0) break;
  }

  return items;
}

async function fetchThPubgCatalog(): Promise<NormalizedProviderItem[]> {
  const keys = getProviderKeys();
  if (!keys.thApiKey) throw new Error('Supplier key is not set on the server');
  const now = new Date().toISOString();
  const r = await thProxyService.thGamersRequestJson(
    '/products',
    {
      method: 'GET',
      headers: { 'X-API-Key': keys.thApiKey, Accept: 'application/json' },
    },
    15000,
    { allowWhenNeedsWhitelist: true }
  );

  if (r.status !== 200) {
    throw new Error(r.data?.error || `TH Gamers HTTP ${r.status}`);
  }

  const list: any[] = Array.isArray(r.data?.products)
    ? r.data.products
    : Array.isArray(r.data)
      ? r.data
      : [];

  const items: NormalizedProviderItem[] = [];
  for (const p of list) {
    const slug = String(p.slug || '');
    const gameName = String(p.gameName || '');
    const serviceName = String(p.serviceName || '');
    const combined = `${slug} ${gameName} ${serviceName} ${p.id || ''}`;
    if (!isPubgRelated(combined)) continue;

    const statusStr = String(p.status || 'active').toLowerCase();
    const inStock =
      p.inStock !== undefined
        ? Boolean(p.inStock)
        : statusStr !== 'disabled' && statusStr !== 'out_of_stock' && statusStr !== 'inactive';
    const priceCents = toCents(p.price);
    const costExactUsd = toExactUsdString(p.price);

    items.push({
      provider: 'TH_GAMER',
      externalSkuOrPid: String(p.id),
      title: serviceName || `${gameName} ${p.id}`.trim(),
      categorySlug: slug || 'pubg',
      priceUsdCents: priceCents,
      effectiveCostUsdCents: priceCents,
      costExactUsd,
      inStock,
      stockCount: typeof p.quantity === 'number' ? p.quantity : null,
      fulfillmentType: slug.includes('gamekey') ? 'GAMEKEY' : 'STANDARD',
      regionalPricing: false,
      requiredFields: [{ key: 'userId', label: 'Player ID', required: true }],
      rawUpdatedAt: now,
    });
  }

  return items;
}

async function fetchGoribPubgCatalog(): Promise<NormalizedProviderItem[]> {
  const keys = getProviderKeys();
  if (!keys.goribApiKey) throw new Error('Supplier key is not set on the server');
  const now = new Date().toISOString();
  const r = await fetchJsonWithTimeout(
    `${keys.goribBaseUrl}/api/v2/catalog`,
    {
      method: 'GET',
      headers: { 'X-API-Key': keys.goribApiKey, Accept: 'application/json' },
    },
    15000
  );

  if (r.status !== 200) {
    throw new Error(r.data?.error?.message || r.data?.message || `GORIB HTTP ${r.status}`);
  }

  const list: any[] = Array.isArray(r.data)
    ? r.data
    : Array.isArray(r.data?.items)
      ? r.data.items
      : Array.isArray(r.data?.data)
        ? r.data.data
        : Array.isArray(r.data?.products)
          ? r.data.products
          : [];

  const items: NormalizedProviderItem[] = [];
  for (const p of list) {
    const title = String(p.name || p.title || p.sku || '');
    const cat = String(p.category || p.category_slug || p.game || 'pubg');
    if (!isPubgRelated(`${title} ${cat} ${p.sku || ''}`)) continue;

    const rawCost = p.price_usd ?? p.priceUsd ?? p.price ?? 0;
    const costCents = toCents(rawCost);
    const costExactUsd = toExactUsdString(rawCost);
    const inStock =
      p.available !== undefined
        ? Boolean(p.available) && (p.stock === null || p.stock === undefined || Number(p.stock) > 0)
        : p.in_stock !== undefined
          ? Boolean(p.in_stock)
          : p.stock === undefined || Number(p.stock) > 0;

    const rawFields: any[] = Array.isArray(p.required_fields) ? p.required_fields : ['player_id'];
    const normalizedFields = rawFields.map((f) =>
      typeof f === 'string' ? { key: f, label: f.replace(/_/g, ' '), required: true } : f
    );

    items.push({
      provider: 'GORIB',
      externalSkuOrPid: String(p.sku || p.pid || p.id),
      title,
      categorySlug: cat.toLowerCase().replace(/[^a-z0-9]+/g, '_'),
      priceUsdCents: costCents,
      effectiveCostUsdCents: costCents,
      costExactUsd,
      inStock,
      stockCount: typeof p.stock === 'number' ? p.stock : typeof p.stock_count === 'number' ? p.stock_count : null,
      fulfillmentType: String(p.fulfillment || p.fulfillment_type || p.type || 'automatic'),
      regionalPricing: false,
      requiredFields: normalizedFields,
      rawUpdatedAt: String(p.updated_at || now),
    });
  }

  return items;
}

export async function syncAllProviderCatalogs(triggeredBy = 'SYSTEM'): Promise<{
  results: Record<ProviderCode, { ok: boolean; count: number; error: string | null }>;
}> {
  const now = new Date().toISOString();
  const providers: Array<{ code: ProviderCode; fn: () => Promise<NormalizedProviderItem[]> }> = [
    { code: 'RAGNER', fn: fetchRagnerPubgCatalog },
    { code: 'TH_GAMER', fn: fetchThPubgCatalog },
    { code: 'GORIB', fn: fetchGoribPubgCatalog },
  ];

  const settled = await Promise.allSettled(providers.map((p) => p.fn()));
  const results = {} as Record<ProviderCode, { ok: boolean; count: number; error: string | null }>;

  for (let i = 0; i < providers.length; i++) {
    const code = providers[i].code;
    const outcome = settled[i];
    if (outcome.status === 'fulfilled') {
      const items = outcome.value;
      await store.saveProviderSyncSuccess(code, items, now);
      results[code] = { ok: true, count: items.length, error: null };
    } else {
      const errMsg = outcome.reason?.message || 'Sync failed';
      await store.saveProviderSyncFailure(code, errMsg, now);
      results[code] = { ok: false, count: 0, error: errMsg };
    }
  }

  await logAudit({
    actorType: triggeredBy === 'SYSTEM' ? 'SYSTEM' : 'ADMIN',
    actorId: triggeredBy,
    action: 'PROVIDER_CATALOG_SYNCED',
    entityType: 'ProviderSync',
    entityId: 'ALL',
    metadata: results,
  });

  return { results };
}

let syncTimer: NodeJS.Timeout | null = null;
export function startPeriodicCatalogSync(): void {
  if (syncTimer) return;
  const intervalMs = env.syncIntervalMinutes * 60 * 1000;
  const hasAny = () => {
    const k = getProviderKeys();
    return Boolean(k.ragnerApiKey || k.thApiKey || k.goribApiKey);
  };
  if (hasAny()) {
    setTimeout(() => {
      syncAllProviderCatalogs('SYSTEM').catch(() => {});
    }, 5000);
  }
  syncTimer = setInterval(() => {
    if (hasAny()) {
      syncAllProviderCatalogs('SYSTEM').catch(() => {});
    }
  }, intervalMs);
  if (typeof syncTimer.unref === 'function') {
    syncTimer.unref();
  }
}

let orderSyncTimer: NodeJS.Timeout | null = null;
let orderSyncRunning = false;
let orderSyncRequestedAgain = false;

const SUPPLIER_ORDER_MIN_INTERVAL_MS = 1200; // ~50 orders/min per supplier max to avoid 429 rate limits
const SUPPLIER_SYNC_MIN_INTERVAL_MS = 350;
const BALANCE_CACHE_TTL_MS = 20_000;

const lastSupplierOrderAt = new Map<ProviderCode, number>();
let cachedBalances: Awaited<ReturnType<typeof getProviderBalances>> | null = null;
let cachedBalancesAt = 0;
let cachedBalancesInFlight: Promise<Awaited<ReturnType<typeof getProviderBalances>>> | null = null;

function sleepMs(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForSupplierOrderSlot(provider: ProviderCode): Promise<void> {
  const prev = lastSupplierOrderAt.get(provider) || 0;
  const elapsed = Date.now() - prev;
  const wait = SUPPLIER_ORDER_MIN_INTERVAL_MS - elapsed;
  if (wait > 0) {
    await sleepMs(wait);
  }
  lastSupplierOrderAt.set(provider, Date.now());
}

export async function getProviderBalancesCached(): Promise<Awaited<ReturnType<typeof getProviderBalances>> | null> {
  const now = Date.now();
  if (cachedBalances && now - cachedBalancesAt < BALANCE_CACHE_TTL_MS) {
    return cachedBalances;
  }
  if (cachedBalancesInFlight) {
    return cachedBalancesInFlight.catch(() => null);
  }
  cachedBalancesInFlight = getProviderBalances()
    .then((res) => {
      cachedBalances = res;
      cachedBalancesAt = Date.now();
      return res;
    })
    .finally(() => {
      cachedBalancesInFlight = null;
    });
  return cachedBalancesInFlight.catch(() => null);
}

function getCachedBalanceUsdForProvider(provider: ProviderCode): number | null {
  if (!cachedBalances) return null;
  if (provider === 'RAGNER') {
    if (cachedBalances.ragner.balanceCents !== null) {
      return Math.round(cachedBalances.ragner.balanceCents) / 100;
    }
    const raw = cachedBalances.ragner.balance;
    return raw !== null && Number.isFinite(Number(raw)) ? Number(raw) : null;
  }
  if (provider === 'TH_GAMER') {
    if (typeof cachedBalances.th.balanceUsd === 'number' && Number.isFinite(cachedBalances.th.balanceUsd)) {
      return cachedBalances.th.balanceUsd;
    }
    return cachedBalances.th.balanceCents !== null ? Math.round(cachedBalances.th.balanceCents) / 100 : null;
  }
  if (typeof cachedBalances.gorib.balanceUsd === 'number' && Number.isFinite(cachedBalances.gorib.balanceUsd)) {
    return cachedBalances.gorib.balanceUsd;
  }
  return cachedBalances.gorib.balanceCents !== null ? Math.round(cachedBalances.gorib.balanceCents) / 100 : null;
}

export async function getProviderBalanceHints(allowFetch = false): Promise<LiveProviderBalanceHint[]> {
  if (allowFetch && (!cachedBalances || Date.now() - cachedBalancesAt >= BALANCE_CACHE_TTL_MS)) {
    await getProviderBalancesCached();
  }
  const checkedAt = cachedBalancesAt > 0 ? new Date(cachedBalancesAt).toISOString() : null;
  return [
    {
      provider: 'RAGNER',
      balanceUsd: getCachedBalanceUsdForProvider('RAGNER'),
      lastCheckedAt: cachedBalances?.ragner.lastSyncedAt || checkedAt,
      syncStatus: cachedBalances?.ragner.syncStatus || 'error',
      lastError: cachedBalances?.ragner.lastError || cachedBalances?.ragner.error || null,
      currency: cachedBalances?.ragner.currency || 'USD',
      configured: Boolean(cachedBalances?.ragner.configured),
    },
    {
      provider: 'TH_GAMERS',
      balanceUsd: getCachedBalanceUsdForProvider('TH_GAMER'),
      lastCheckedAt: cachedBalances?.th.lastSyncedAt || checkedAt,
      syncStatus: cachedBalances?.th.syncStatus || 'error',
      lastError: cachedBalances?.th.lastError || cachedBalances?.th.error || null,
      currency: cachedBalances?.th.currency || 'USD',
      configured: Boolean(cachedBalances?.th.configured),
    },
    {
      provider: 'GORIB',
      balanceUsd: getCachedBalanceUsdForProvider('GORIB'),
      lastCheckedAt: cachedBalances?.gorib.lastSyncedAt || checkedAt,
      syncStatus: cachedBalances?.gorib.syncStatus || 'error',
      lastError: cachedBalances?.gorib.lastError || cachedBalances?.gorib.error || null,
      currency: cachedBalances?.gorib.currency || 'USD',
      configured: Boolean(cachedBalances?.gorib.configured),
    },
  ];
}

function deductCachedSupplierBalance(provider: ProviderCode, costCents: number): void {
  if (!cachedBalances || !Number.isFinite(costCents) || costCents <= 0) return;
  if (provider === 'RAGNER' && cachedBalances.ragner.balanceCents !== null) {
    cachedBalances.ragner.balanceCents = Math.max(0, cachedBalances.ragner.balanceCents - costCents);
  } else if (provider === 'TH_GAMER' && cachedBalances.th.balanceCents !== null) {
    cachedBalances.th.balanceCents = Math.max(0, cachedBalances.th.balanceCents - costCents);
    if (typeof cachedBalances.th.balanceUsd === 'number') {
      cachedBalances.th.balanceUsd = Math.max(0, Number((cachedBalances.th.balanceUsd - costCents / 100).toFixed(4)));
    }
  } else if (provider === 'GORIB' && cachedBalances.gorib.balanceCents !== null) {
    cachedBalances.gorib.balanceCents = Math.max(0, cachedBalances.gorib.balanceCents - costCents);
    if (typeof cachedBalances.gorib.balanceUsd === 'number') {
      cachedBalances.gorib.balanceUsd = Math.max(0, Number((cachedBalances.gorib.balanceUsd - costCents / 100).toFixed(4)));
    }
  }
}

export function kickAutomatedOrderCycle(): void {
  if (orderSyncRunning) {
    orderSyncRequestedAgain = true;
    return;
  }
  setTimeout(() => {
    runAutomatedOrderCycle().catch(() => {});
  }, 50);
}

async function runAutomatedOrderCycle(): Promise<void> {
  if (orderSyncRunning) {
    orderSyncRequestedAgain = true;
    return;
  }
  orderSyncRunning = true;
  try {
    do {
      orderSyncRequestedAgain = false;

      // 0. Crash / lease recovery strictly honoring dispatchAttempted
      await recoverExpiredDispatchLeases().catch((err) => {
        console.warn('[dispatch-queue] lease recovery error:', err?.message || err);
      });

      // 1. Promote any legacy approved QUEUED orders not yet present in DispatchQueueModel
      const pendingDispatch = await store.listPendingAutoDispatchOrders();
      for (const item of pendingDispatch) {
        const ord = await store.findOrderById(item.id);
        if (!ord || ord.queue_state) continue;
        const resolvedProvider = await resolvePrimaryProviderForOrder(ord);
        if (!resolvedProvider) {
          await dispatchOrderToProvider(ord.id, 'SYSTEM_AUTO', false).catch((err) => {
            console.warn('[dispatch-queue] unmapped order check error:', item.id, err?.message || err);
          });
          continue;
        }
        await enqueueOrderForDispatch({
          orderId: ord.id,
          orderCode: ord.order_code,
          idempotencyKey: String(ord.order_code || ord.client_request_id || ord.id),
          provider: resolvedProvider,
          playerId: safeDecrypt(ord.player_id_enc),
          batchId: ord.queue_batch_id || null,
          batchStepIndex: typeof ord.queue_batch_step_index === 'number' ? ord.queue_batch_step_index : 0,
        }).catch((err) => {
          console.warn('[dispatch-queue] legacy enqueue error:', item.id, err?.message || err);
        });
      }

      // 2. Strict single-flight FIFO drain per provider (one-by-one, zero 409 races, zero auto-retry)
      const MAX_DRAIN_PER_PROVIDER = 20;
      for (const provider of QUEUE_PROVIDERS) {
        for (let step = 0; step < MAX_DRAIN_PER_PROVIDER; step++) {
          const entry = await claimNextQueuedForProvider(provider);
          if (!entry) break;
          try {
            const res = await dispatchOrderToProvider(entry.orderId, 'SYSTEM_AUTO', false);
            if (!res.ok && !res.movedToManual) {
              const ord = await store.findOrderById(entry.orderId);
              if (ord?.provider_order_id) {
                await completeQueueEntry(entry.orderId);
              } else {
                await markQueueNeedsReview({
                  orderId: entry.orderId,
                  errorCode: res.errorCode || 'DISPATCH_ABORTED',
                  haltBatch: shouldHaltBatchSiblings({
                    errorCode: res.errorCode,
                    dispatchAttempted: Boolean(ord?.dispatch_attempted),
                    movedToManual: false,
                  }),
                });
              }
            }
          } catch (err: any) {
            console.warn('[dispatch-queue] drain error for order', entry.orderId, err?.message || err);
            await markQueueNeedsReview({
              orderId: entry.orderId,
              errorCode: 'DRAIN_EXCEPTION',
              haltBatch: true,
            });
          }
        }
      }

      // 3. Auto-sync status for active dispatched orders (bounded batch + nextSyncAfter backoff)
      const activeOrders = await store.listActiveDispatchedOrders(25);
      for (const item of activeOrders) {
        await syncProviderOrderStatus(item.id, 'SYSTEM_AUTO_SYNC').catch((err) => {
          console.warn('[auto-sync] failed for order', item.id, err?.message || err);
        });
        await sleepMs(SUPPLIER_SYNC_MIN_INTERVAL_MS);
      }

      // 4. Read-only verification for TIMEOUT_NEEDS_VERIFY manual-queue orders (bounded + backoff; never HTTP_409)
      const timeoutVerifyOrders = await store.listTimeoutNeedsVerifyOrders(10);
      for (const item of timeoutVerifyOrders) {
        await verifyTimeoutManualOrder(item.id, 'SYSTEM_AUTO_SYNC').catch((err) => {
          console.warn('[timeout-verify] failed for order', item.id, err?.message || err);
        });
        await sleepMs(SUPPLIER_SYNC_MIN_INTERVAL_MS);
      }
    } while (orderSyncRequestedAgain);
  } finally {
    orderSyncRunning = false;
  }
}

export function startPeriodicOrderStatusSync(): void {
  if (orderSyncTimer) return;
  const hasAny = () => {
    const k = getProviderKeys();
    return Boolean(k.ragnerApiKey || k.thApiKey || k.goribApiKey);
  };
  if (hasAny()) {
    setTimeout(() => {
      runAutomatedOrderCycle().catch(() => {});
    }, 3000);
  }
  orderSyncTimer = setInterval(() => {
    if (hasAny()) {
      runAutomatedOrderCycle().catch(() => {});
    }
  }, 20_000);
  if (typeof orderSyncTimer.unref === 'function') {
    orderSyncTimer.unref();
  }
}

// ---------------------------------------------------------------------------
// 3. PLAYER NICKNAME VALIDATION (Any non-regional Ragner PID, retry-once, rate-limited)
// ---------------------------------------------------------------------------
const MIN_RAGNER_VALIDATE_INTERVAL_MS = 2500;
const VALIDATE_CACHE_HIT_TTL_MS = 5 * 60 * 1000;
const VALIDATE_CACHE_MISS_TTL_MS = 60 * 1000;
const FALLBACK_PID_CACHE_TTL_MS = 30 * 60 * 1000;

export interface PlayerValidationResult {
  supported: boolean;
  validationOptional: boolean;
  nickname?: string;
  verified?: boolean;
  retried?: boolean;
  cached?: boolean;
  message: string;
}

let ragnerValidateQueue: Promise<void> = Promise.resolve();
let lastRagnerValidateAt = 0;
let cachedFallbackValidatePids: { pids: number[]; expiresAt: number } | null = null;
let lastKnownGoodValidatePid: number | null = null;
const nonValidatingPids = new Set<number>();
const playerValidationCache = new Map<string, { result: PlayerValidationResult; expiresAt: number }>();
const playerValidationInFlight = new Map<string, Promise<PlayerValidationResult>>();
const activeDispatchLocks = new Set<string>();

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractRagnerNickname(payload: any): string {
  const candidates = [
    payload?.data?.nickname,
    payload?.data?.player_name,
    payload?.data?.user_name,
    payload?.data?.username,
    payload?.data?.ign,
    payload?.data?.name,
    payload?.data?.player?.nickname,
    payload?.data?.player?.name,
    payload?.data?.account?.nickname,
    payload?.data?.account?.name,
    payload?.data?.result?.nickname,
    payload?.result?.nickname,
    payload?.nickname,
    payload?.player_name,
    payload?.username,
  ];
  for (const raw of candidates) {
    if (raw === null || raw === undefined) continue;
    const trimmed = String(raw).trim();
    if (!trimmed) continue;
    const lower = trimmed.toLowerCase();
    if (lower === 'null' || lower === 'undefined' || lower === 'n/a' || lower === 'none') continue;
    return trimmed;
  }
  return '';
}

async function runWithRagnerValidateRateLimit<T>(fn: () => Promise<T>): Promise<T> {
  const prev = ragnerValidateQueue;
  let release!: () => void;
  ragnerValidateQueue = new Promise<void>((resolve) => {
    release = resolve;
  });
  await prev;
  try {
    const elapsed = Date.now() - lastRagnerValidateAt;
    if (elapsed < MIN_RAGNER_VALIDATE_INTERVAL_MS) {
      await sleep(MIN_RAGNER_VALIDATE_INTERVAL_MS - elapsed);
    }
    lastRagnerValidateAt = Date.now();
    return await fn();
  } finally {
    release();
  }
}

async function resolveValidationProductIds(packageId?: string): Promise<number[]> {
  const ordered: number[] = [];
  const push = (val: unknown) => {
    const pid = Number(val);
    if (!Number.isInteger(pid) || pid <= 0) return;
    if (nonValidatingPids.has(pid)) return;
    if (!ordered.includes(pid)) ordered.push(pid);
  };

  // 1. Prefer the package's own non-regional numeric STANDARD TOPUP Ragner mapping if present
  if (packageId) {
    const mapping = await store.getRagnerMappingForPackage(packageId);
    if (
      mapping &&
      !mapping.regionalPricing &&
      mapping.fulfillmentType !== 'QR_LOGIN' &&
      mapping.fulfillmentType !== 'VOUCHER'
    ) {
      push(mapping.externalSkuOrPid);
    }
    const pkg = await store.findPackageById(packageId);
    if (
      pkg?.providerRef &&
      (pkg.preferredProvider === 'RAGNER' ||
        pkg.routingMode === 'RAGNER_QUEUE' ||
        pkg.routingMode === 'PRICE_CHECK_DEFAULT_RAGNER') &&
      !mapping?.regionalPricing &&
      mapping?.fulfillmentType !== 'QR_LOGIN' &&
      mapping?.fulfillmentType !== 'VOUCHER'
    ) {
      push(pkg.providerRef);
    }
  }

  // 2. Previously confirmed working validating PID (fast path when a product's own PID fails)
  if (lastKnownGoodValidatePid) {
    push(lastKnownGoodValidatePid);
  }

  // 3. Prioritized non-regional STANDARD TOPUP PUBG PIDs from synced catalog
  const catalogPids = await store.findRagnerValidationProductIds();
  for (const pid of catalogPids) push(pid);

  // 4. Optional explicit env override
  if (process.env.RAGNER_VALIDATE_PRODUCT_ID) {
    push(process.env.RAGNER_VALIDATE_PRODUCT_ID);
  }

  if (ordered.length >= 3) return ordered;

  // 4. Cached live fetch from Ragner topup products list (skipping QR_LOGIN & VOUCHER)
  if (cachedFallbackValidatePids && cachedFallbackValidatePids.expiresAt > Date.now()) {
    for (const pid of cachedFallbackValidatePids.pids) push(pid);
    if (ordered.length > 0) return ordered;
  }

  const keys = getProviderKeys();
  if (!keys.ragnerApiKey) return ordered;

  const r = await fetchJsonWithTimeout(
    `${keys.ragnerBaseUrl}/products?type=topup&per_page=100`,
    {
      method: 'GET',
      headers: { 'X-API-KEY': keys.ragnerApiKey, Accept: 'application/json' },
    },
    10000
  );
  if (r.status === 200 && Array.isArray(r.data?.data)) {
    const eligible = r.data.data.filter((item: any) => {
      const id = Number(item?.id);
      if (!Number.isInteger(id) || id <= 0) return false;
      if (item?.regional_pricing) return false;
      const t = String(item?.type || '').toUpperCase();
      const ft = String(item?.fulfillment_type || '').toUpperCase();
      if (t === 'VOUCHER' || ft === 'QR_LOGIN') return false;
      return true;
    });
    const pubgItems = eligible.filter((item: any) =>
      `${item?.game || ''} ${item?.category || ''} ${item?.name || item?.title || ''}`
        .toLowerCase()
        .includes('pubg')
    );
    const otherItems = eligible.filter(
      (item: any) =>
        !`${item?.game || ''} ${item?.category || ''} ${item?.name || item?.title || ''}`
          .toLowerCase()
          .includes('pubg')
    );
    const fetchedPids = [...pubgItems, ...otherItems].map((x: any) => Number(x.id));
    cachedFallbackValidatePids = {
      pids: fetchedPids,
      expiresAt: Date.now() + FALLBACK_PID_CACHE_TTL_MS,
    };
    for (const pid of fetchedPids) push(pid);
  }

  return ordered;
}

async function callRagnerValidatePlayerOnce(
  ragnerBaseUrl: string,
  ragnerApiKey: string,
  productId: number,
  playerId: string,
  serverId?: string
) {
  return runWithRagnerValidateRateLimit(() =>
    fetchJsonWithTimeout(
      `${ragnerBaseUrl}/validate-player`,
      {
        method: 'POST',
        headers: {
          'X-API-KEY': ragnerApiKey,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          product_id: productId,
          player_id: playerId,
          ...(serverId ? { server_id: serverId } : {}),
        }),
      },
      10000
    )
  );
}

export async function validatePlayerDirect(
  playerId: string,
  packageId?: string,
  serverId?: string,
  options?: { ignoreDisabledFlag?: boolean }
): Promise<PlayerValidationResult> {
  const cleanPlayerId = playerId.trim();
  const cleanServerId = serverId?.trim() || '';
  if (!cleanPlayerId) {
    return {
      supported: false,
      validationOptional: false,
      verified: false,
      message: 'Player ID is required.',
    };
  }

  if (packageId && !options?.ignoreDisabledFlag) {
    const pkg = await store.findPackageById(packageId);
    if (pkg && pkg.enableNameVerification === false) {
      return {
        supported: false,
        validationOptional: true,
        message: 'Name verification is disabled for this product.',
      };
    }
  }

  const keys = getProviderKeys();
  if (!keys.ragnerApiKey) {
    return {
      supported: false,
      validationOptional: true,
      message: 'Player check is unavailable right now.',
    };
  }

  const cacheKey = `${cleanPlayerId}:${cleanServerId}`;
  const cached = playerValidationCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return { ...cached.result, cached: true };
  }

  const pending = playerValidationInFlight.get(cacheKey);
  if (pending) {
    return pending;
  }

  const job = (async (): Promise<PlayerValidationResult> => {
    const candidatePids = await resolveValidationProductIds(packageId);
    if (candidatePids.length === 0) {
      return {
        supported: false,
        validationOptional: true,
        message: 'No top-up product ID available for player check.',
      };
    }

    const maxAttempts = Math.min(3, candidatePids.length);
    let lastRes: any = null;
    let retried = false;
    let nickname = '';
    let lastOptional = false;
    let rateLimited = false;
    let networkTimedOut = false;

    for (let i = 0; i < maxAttempts; i++) {
      const pid = candidatePids[i];
      if (i > 0) retried = true;
      const r = await callRagnerValidatePlayerOnce(
        keys.ragnerBaseUrl,
        keys.ragnerApiKey,
        pid,
        cleanPlayerId,
        cleanServerId || undefined
      );
      lastRes = r;

      if (r.status === 429) {
        rateLimited = true;
        break;
      }
      if (r.status === 0 || r.status === 502 || r.status === 503 || r.status === 504) {
        networkTimedOut = true;
        break;
      }

      if (r.status === 200 && r.data?.success) {
        const found = extractRagnerNickname(r.data);
        if (found) {
          nickname = found;
          lastKnownGoodValidatePid = pid;
          lastOptional = Boolean(r.data?.data?.validation_optional);
          break;
        }
        lastOptional = Boolean(r.data?.data?.validation_optional);
        if (lastOptional) {
          // Remember PIDs that skip validation so future checks jump straight to a real validating product
          nonValidatingPids.add(pid);
        }
        // Try next distinct PID (even if validation_optional wasn't set)
        continue;
      }

      // If this specific PID rejected validation (e.g., Card/Prime/non-validating product PID),
      // remember it only on clear product-level rejection and try the next candidate PID.
      const errText = String(r.data?.error?.message || r.data?.message || '').toLowerCase();
      if (
        r.status === 400 ||
        r.status === 404 ||
        r.status === 422 ||
        errText.includes('product') ||
        errText.includes('not support')
      ) {
        if (!errText.includes('player') && !errText.includes('invalid id')) {
          nonValidatingPids.add(pid);
        }
        continue;
      }
    }

    if (nickname) {
      const result: PlayerValidationResult = {
        supported: true,
        validationOptional: lastOptional,
        nickname,
        verified: true,
        retried,
        message: nickname,
      };
      playerValidationCache.set(cacheKey, {
        result,
        expiresAt: Date.now() + VALIDATE_CACHE_HIT_TTL_MS,
      });
      return result;
    }

    if (rateLimited) {
      return {
        supported: true,
        validationOptional: false,
        verified: false,
        retried,
        message: 'Player verification is temporarily busy. Please try again in a few seconds.',
      };
    }

    if (networkTimedOut) {
      return {
        supported: true,
        validationOptional: false,
        verified: false,
        retried,
        message: 'Player verification timed out. Please try again in a moment.',
      };
    }

    if (lastRes && lastRes.status === 200 && lastRes.data?.success) {
      const result: PlayerValidationResult = {
        supported: true,
        validationOptional: lastOptional,
        verified: false,
        retried,
        message: lastOptional
          ? 'Nickname unavailable for this product.'
          : 'Player nickname not found.',
      };
      playerValidationCache.set(cacheKey, {
        result,
        expiresAt: Date.now() + Math.min(VALIDATE_CACHE_MISS_TTL_MS, 15_000),
      });
      return result;
    }

    const errResult: PlayerValidationResult = {
      supported: true,
      validationOptional: false,
      verified: false,
      retried,
      message: lastRes?.data?.error?.message || lastRes?.data?.message || 'Unable to verify Player ID.',
    };
    return errResult;
  })().finally(() => {
    playerValidationInFlight.delete(cacheKey);
  });

  playerValidationInFlight.set(cacheKey, job);
  return job;
}

export async function validatePlayerForPackage(
  packageId: string,
  playerId: string,
  serverId?: string
): Promise<PlayerValidationResult> {
  return validatePlayerDirect(playerId, packageId, serverId);
}

// ---------------------------------------------------------------------------
// 4. STRICT SINGLE-SUPPLIER ORDER DISPATCH (ZERO AUTO-FALLBACK, ATOMIC LOCK)
// ---------------------------------------------------------------------------
function isAmbiguousNetworkError(err: any): boolean {
  const code = String(err?.code || err?.cause?.code || '').toUpperCase();
  const name = String(err?.name || '').toUpperCase();
  const msg = String(err?.message || '').toUpperCase();
  return (
    name === 'ABORTERROR' ||
    code === 'ETIMEDOUT' ||
    code === 'ESOCKETTIMEDOUT' ||
    code === 'ECONNRESET' ||
    code === 'ECONNREFUSED' ||
    code === 'EPIPE' ||
    code === 'EHOSTUNREACH' ||
    code === 'ENOTFOUND' ||
    code === 'EAI_AGAIN' ||
    code.startsWith('UND_ERR_') ||
    msg.includes('ABORT') ||
    msg.includes('TIMEOUT') ||
    msg.includes('ECONNRESET') ||
    msg.includes('FETCH FAILED') ||
    msg.includes('NETWORK')
  );
}

async function getPrimaryCandidate(order: any): Promise<CandidateMapping | null> {
  const candidates = await store.getDispatchCandidates(order.package_id);

  if (candidates.length === 0 && order.provider_ref) {
    const inferredProvider: ProviderCode =
      order.preferred_provider ||
      (order.routing_target === 'TH_GAMER_QUEUE'
        ? 'TH_GAMER'
        : order.routing_target === 'GORIB'
          ? 'GORIB'
          : 'RAGNER');
    return {
      provider: inferredProvider,
      externalSkuOrPid: String(order.provider_ref),
      priority: 1,
      costCents: 0,
      inStock: true,
      regionalPricing: false,
    };
  }

  if (candidates.length === 0) return null;

  const mode = String(order.routing_target || order.routing_mode || '');

  // Strictly pick ONE assigned primary supplier. Never fall back to a second supplier.
  if (mode === 'AUTO_PROVIDER' && order.preferred_provider) {
    return candidates.find((c) => c.provider === order.preferred_provider) || null;
  }

  if (mode === 'TH_GAMER_QUEUE') {
    return candidates.find((c) => c.provider === 'TH_GAMER') || null;
  }

  if (mode === 'RAGNER_QUEUE' || mode === 'PRICE_CHECK_DEFAULT_RAGNER') {
    return candidates.find((c) => c.provider === 'RAGNER') || null;
  }

  if (mode === 'AUTO_BEST_PRICE') {
    // Select the single primary best-price supplier only (never retry on a second supplier if it fails).
    const sorted = [...candidates].sort(
      (a, b) => Number(b.inStock) - Number(a.inStock) || a.costCents - b.costCents || a.priority - b.priority
    );
    return sorted[0] || null;
  }

  const sorted = [...candidates].sort((a, b) => a.priority - b.priority || a.costCents - b.costCents);
  return sorted[0] || null;
}

/**
 * Resolves the server-derived queue provider for an order strictly from package mappings.
 * Never trusts client-supplied provider/queue fields.
 */
export async function resolvePrimaryProviderForOrder(order: any): Promise<QueueProvider | null> {
  const candidate = await getPrimaryCandidate(order);
  if (candidate) return normalizeQueueProvider(candidate.provider);
  return normalizeQueueProvider(order.preferred_provider || order.routing_target);
}

interface SingleDispatchOutcome {
  ok: boolean;
  attemptStatus: 'SUCCESS' | 'FAILED' | 'UNKNOWN_TIMEOUT' | 'PRECHECK_FAILED';
  errorCode?: string;
  isConflict409?: boolean;
  providerOrderId?: string;
  providerStatus?: string;
  nextOrderStatus?: 'QUEUED' | 'COMPLETED';
  costCents?: number;
  refundedCents?: number;
  balanceAfterUsdCents?: number | null;
  retryAfterMs?: number;
  deliveryCodes?: string[];
  errorMessage?: string;
}

interface ExistingOrderLookupResult {
  found: boolean;
  inconclusive: boolean;
  conflictReason?: string;
  providerOrderId?: string;
  providerStatus?: string;
  nextOrderStatus?: 'QUEUED' | 'COMPLETED' | 'CANCELLED';
  costCents?: number;
  refundedCents?: number;
  deliveryCodes?: string[];
}

function computeNextSyncAfterIso(
  nowMs: number,
  attempts: number,
  mode: 'ACTIVE' | 'TIMEOUT_VERIFY'
): string | null {
  if (mode === 'TIMEOUT_VERIFY') {
    if (attempts >= 24) return null; // Stop auto-polling after ~1h; admin can still click Verify
    const delayMs = attempts < 5 ? 15_000 : attempts < 12 ? 45_000 : 180_000;
    return new Date(nowMs + delayMs).toISOString();
  }
  const delayMs = attempts < 3 ? 15_000 : attempts < 8 ? 30_000 : attempts < 15 ? 60_000 : 180_000;
  return new Date(nowMs + delayMs).toISOString();
}

function extractSafeErrorDetail(data: any, fallback: string): string {
  if (!data) return fallback;
  if (typeof data === 'string') return redactCodesFromText(data.trim().slice(0, 240)) || fallback;
  const parts: string[] = [];
  const code = data?.error?.code || data?.code;
  const msg = data?.error?.message || data?.message || (typeof data?.error === 'string' ? data.error : '');
  const detail = data?.detail || data?.reason || '';
  if (code) parts.push(redactCodesFromText(String(code)));
  if (msg && String(msg) !== String(code)) parts.push(redactCodesFromText(String(msg)));
  if (detail && !parts.includes(String(detail))) parts.push(redactCodesFromText(String(detail)));
  if (parts.length > 0) return parts.join(' — ').slice(0, 240);
  try {
    const raw = redactCodesFromText(JSON.stringify(data));
    return raw && raw !== '{}' ? `${fallback}: ${raw.slice(0, 180)}` : fallback;
  } catch {
    return fallback;
  }
}

function extractGoribCodes(d: any, gStatus: string): string[] {
  if (gStatus === 'partial') {
    return extractGoribPartialOutcome(d).doneCodes;
  }
  const codes: string[] = [];
  if (Array.isArray(d?.codes)) {
    codes.push(...d.codes.map(String).filter(Boolean));
  } else if (d?.code || d?.voucher || d?.pin) {
    codes.push(String(d.code || d.voucher || d.pin));
  }
  return sanitizeDeliveryCodes(codes);
}

function extractGenericCodes(d: any): string[] {
  const codes: string[] = [];
  if (Array.isArray(d?.delivery)) codes.push(...d.delivery.map(String).filter(Boolean));
  else if (Array.isArray(d?.codes)) codes.push(...d.codes.map(String).filter(Boolean));
  else if (Array.isArray(d?.serials)) codes.push(...d.serials.map(String).filter(Boolean));
  else if (d?.code || d?.pin || d?.voucher) codes.push(String(d.code || d.pin || d.voucher));
  return codes;
}

/**
 * STRICTLY READ-ONLY lookup on the SAME supplier only.
 * Never calls POST /order(s), never switches suppliers, never guess-matches by player_id.
 */
function extractSupplierOrderId(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null;
  const root = payload as Record<string, any>;
  const candidates: unknown[] = [
    root.orderId,
    root.order_id,
    root.id,
    root.trx_id,
    root.trxId,
    root.reference,
    root.data?.orderId,
    root.data?.order_id,
    root.data?.id,
    root.data?.trx_id,
    root.data?.trxId,
    root.data?.reference,
    root.order?.orderId,
    root.order?.order_id,
    root.order?.id,
    root.result?.orderId,
    root.result?.order_id,
    root.result?.id,
  ];
  for (const val of candidates) {
    if (typeof val === 'string' || typeof val === 'number') {
      const clean = String(val).trim();
      if (clean && clean.toLowerCase() !== 'null' && clean.toLowerCase() !== 'undefined') {
        return clean;
      }
    }
  }
  return null;
}

async function lookupExistingSupplierOrder(
  provider: ProviderCode,
  order: any,
  idempotencyKey: string,
  expectedSku: string
): Promise<ExistingOrderLookupResult> {
  const keys = getProviderKeys();
  const orderCode = String(order.order_code || '').trim();
  const existingProviderOrderId = String(order.provider_order_id || '').trim();
  const normExpectedSku = String(expectedSku || '').trim().toLowerCase();

  try {
    if (provider === 'GORIB') {
      if (!keys.goribApiKey) return { found: false, inconclusive: true, conflictReason: 'GORIB API key missing' };
      const headers = { 'X-API-Key': keys.goribApiKey, Accept: 'application/json' };

      const evaluateGoribRecord = (d: any, matchedByIdOrKey: boolean): ExistingOrderLookupResult | null => {
        if (!d || typeof d !== 'object') return null;
        const oid = d.order_id || d.id;
        if (!oid) return null;
        const itemKey = String(d.idempotency_key || d.idempotencyKey || '').trim();
        const extRef = String(d.external_id || d.client_ref || d.reference || d.trxid || '').trim();
        const exactMatch =
          matchedByIdOrKey ||
          (existingProviderOrderId && String(oid) === existingProviderOrderId) ||
          (itemKey && (itemKey === idempotencyKey || itemKey === orderCode)) ||
          (extRef && extRef === orderCode);
        if (!exactMatch) return null;

        const returnedSku = String(d.sku || d.product_sku || d.items?.[0]?.sku || '').trim().toLowerCase();
        if (normExpectedSku && returnedSku && returnedSku !== normExpectedSku) {
          return {
            found: false,
            inconclusive: false,
            conflictReason: `Supplier SKU mismatch (expected ${expectedSku}, got ${returnedSku})`,
          };
        }

        const gStatus = String(d.status || 'processing').toLowerCase();
        const nextOrderStatus: 'QUEUED' | 'COMPLETED' | 'CANCELLED' =
          gStatus === 'completed' || gStatus === 'done' || gStatus === 'partial'
            ? 'COMPLETED'
            : gStatus === 'failed' || gStatus === 'cancelled'
              ? 'CANCELLED'
              : 'QUEUED';
        return {
          found: true,
          inconclusive: false,
          providerOrderId: String(oid),
          providerStatus: gStatus,
          nextOrderStatus,
          costCents: d.total_price_usd != null || d.unit_price_usd != null ? toCents(d.total_price_usd ?? d.unit_price_usd) : undefined,
          refundedCents: toCents(d.refunded_usd || 0),
          deliveryCodes: extractGoribCodes(d, gStatus),
        };
      };

      // 1. Direct lookup if providerOrderId already known
      if (existingProviderOrderId) {
        const direct = await fetchJsonWithTimeout(
          `${keys.goribBaseUrl}/api/v2/orders/${encodeURIComponent(existingProviderOrderId)}`,
          { method: 'GET', headers },
          10000
        );
        if (direct.status === 200 && direct.data) {
          const parsed = evaluateGoribRecord(direct.data.data || direct.data, true);
          if (parsed) return parsed;
        }
      }

      // 2. Read-only list query matching strictly on idempotency_key / external_id / order_code
      const listRes = await fetchJsonWithTimeout(
        `${keys.goribBaseUrl}/api/v2/orders?limit=25`,
        { method: 'GET', headers },
        10000
      );
      if (listRes.status === 200 && listRes.data) {
        const rawList =
          Array.isArray(listRes.data?.data)
            ? listRes.data.data
            : Array.isArray(listRes.data?.orders)
              ? listRes.data.orders
              : Array.isArray(listRes.data)
                ? listRes.data
                : [];
        const matches: ExistingOrderLookupResult[] = [];
        for (const rec of rawList) {
          const m = evaluateGoribRecord(rec, false);
          if (m) {
            if (m.conflictReason) return m;
            matches.push(m);
          }
        }
        if (matches.length === 1) return matches[0];
        if (matches.length > 1) {
          return {
            found: false,
            inconclusive: false,
            conflictReason: `Multiple matching orders (${matches.length}) found on GORIB for ${orderCode}`,
          };
        }
        return {
          found: false,
          inconclusive: true,
          conflictReason: 'GORIB order lookup returned no exact idempotency-key match (may be a conflicting order).',
        };
      }
      return {
        found: false,
        inconclusive: true,
        conflictReason: `GORIB read-only lookup unavailable (HTTP ${listRes.status}).`,
      };
    }

    if (provider === 'TH_GAMER') {
      if (!keys.thApiKey) return { found: false, inconclusive: true, conflictReason: 'TH Gamers API key missing' };

      const evaluateThRecord = (d: any, matchedById: boolean): ExistingOrderLookupResult | null => {
        if (!d || typeof d !== 'object') return null;
        const oid = extractSupplierOrderId(d);
        if (!oid) return null;
        const itemTrx = String(d.trxid || d.trxId || d.external_id || d.client_ref || '').trim();
        const exactMatch =
          matchedById ||
          (existingProviderOrderId && String(oid) === existingProviderOrderId) ||
          (itemTrx && itemTrx === orderCode);
        if (!exactMatch) return null;

        const returnedPid = String(d.pid || d.productId || d.sku || '').trim().toLowerCase();
        if (normExpectedSku && returnedPid && returnedPid !== normExpectedSku) {
          return {
            found: false,
            inconclusive: false,
            conflictReason: `TH Gamers PID mismatch (expected ${expectedSku}, got ${returnedPid})`,
          };
        }

        const pStatus = String(d.status || 'processing').toLowerCase();
        const nextOrderStatus: 'QUEUED' | 'COMPLETED' | 'CANCELLED' =
          pStatus === 'completed' || pStatus === 'done'
            ? 'COMPLETED'
            : pStatus === 'cancelled' || pStatus === 'failed'
              ? 'CANCELLED'
              : 'QUEUED';
        return {
          found: true,
          inconclusive: false,
          providerOrderId: String(oid),
          providerStatus: pStatus,
          nextOrderStatus,
          costCents: d.amountUsd != null ? toCents(d.amountUsd) : undefined,
          deliveryCodes: extractGenericCodes(d),
        };
      };

      if (existingProviderOrderId) {
        const direct = await thProxyService.thGamersRequestJson(
          `/orders/${encodeURIComponent(existingProviderOrderId)}`,
          { method: 'GET', headers: { 'X-API-Key': keys.thApiKey, Accept: 'application/json' } },
          10000,
          { allowWhenNeedsWhitelist: true }
        );
        if (direct.status === 200 && direct.data) {
          const parsed = evaluateThRecord(direct.data.data || direct.data, true);
          if (parsed) return parsed;
        }
      }

      if (orderCode) {
        const byTrx = await thProxyService.thGamersRequestJson(
          `/orders?trxid=${encodeURIComponent(orderCode)}`,
          { method: 'GET', headers: { 'X-API-Key': keys.thApiKey, Accept: 'application/json' } },
          10000,
          { allowWhenNeedsWhitelist: true }
        );
        if (byTrx.status === 200 && byTrx.data) {
          const body = byTrx.data;
          const rawList = Array.isArray(body.orders)
            ? body.orders
            : Array.isArray(body.data)
              ? body.data
              : Array.isArray(body)
                ? body
                : extractSupplierOrderId(body)
                  ? [body]
                  : [];
          const matches: ExistingOrderLookupResult[] = [];
          for (const rec of rawList) {
            const m = evaluateThRecord(rec, false);
            if (m) {
              if (m.conflictReason) return m;
              matches.push(m);
            }
          }
          if (matches.length === 1) return matches[0];
          if (matches.length > 1) {
            return {
              found: false,
              inconclusive: false,
              conflictReason: `Multiple TH Gamers orders (${matches.length}) matched trxid ${orderCode}`,
            };
          }
          return {
            found: false,
            inconclusive: true,
            conflictReason: `No exact TH Gamers order matched trxid ${orderCode}.`,
          };
        }
        return {
          found: false,
          inconclusive: true,
          conflictReason: `TH Gamers lookup failed (${byTrx.errorCode || `HTTP ${byTrx.status}`}).`,
        };
      }
      return { found: false, inconclusive: true, conflictReason: 'Missing orderCode for TH Gamers lookup.' };
    }

    // RAGNER (Direct, no proxy)
    if (!keys.ragnerApiKey) return { found: false, inconclusive: true, conflictReason: 'Ragner API key missing' };
    const headers = { 'X-API-KEY': keys.ragnerApiKey, Accept: 'application/json' };

    const evaluateRagnerRecord = (d: any, matchedById: boolean): ExistingOrderLookupResult | null => {
      if (!d || typeof d !== 'object') return null;
      const oid = d.order_id || d.id;
      if (!oid) return null;
      const itemKey = String(d.idempotency_key || d.client_ref || '').trim();
      const exactMatch =
        matchedById ||
        (existingProviderOrderId && String(oid) === existingProviderOrderId) ||
        (itemKey && (itemKey === idempotencyKey || itemKey === orderCode));
      if (!exactMatch) return null;

      const returnedPid = String(d.product_id || d.sku || '').trim().toLowerCase();
      if (normExpectedSku && returnedPid && returnedPid !== normExpectedSku) {
        return {
          found: false,
          inconclusive: false,
          conflictReason: `Ragner product_id mismatch (expected ${expectedSku}, got ${returnedPid})`,
        };
      }

      const pStatus = String(d.status || 'PENDING');
      const upper = pStatus.toUpperCase();
      const nextOrderStatus: 'QUEUED' | 'COMPLETED' | 'CANCELLED' =
        upper === 'COMPLETED'
          ? 'COMPLETED'
          : upper === 'FAILED' || upper === 'CANCELED' || upper === 'CANCELLED'
            ? 'CANCELLED'
            : 'QUEUED';
      return {
        found: true,
        inconclusive: false,
        providerOrderId: String(oid),
        providerStatus: pStatus,
        nextOrderStatus,
        costCents: d.price != null ? toCents(d.price) : undefined,
        deliveryCodes: extractGenericCodes(d),
      };
    };

    if (existingProviderOrderId) {
      const direct = await fetchJsonWithTimeout(
        `${keys.ragnerBaseUrl}/order/${encodeURIComponent(existingProviderOrderId)}`,
        { method: 'GET', headers },
        10000
      );
      if (direct.status === 200 && direct.data?.success && direct.data?.data) {
        const parsed = evaluateRagnerRecord(direct.data.data, true);
        if (parsed) return parsed;
      }
    }

    const listRes = await fetchJsonWithTimeout(
      `${keys.ragnerBaseUrl}/orders?per_page=25`,
      { method: 'GET', headers },
      10000
    );
    if (listRes.status === 200 && listRes.data) {
      const rawList = Array.isArray(listRes.data?.data?.orders)
        ? listRes.data.data.orders
        : Array.isArray(listRes.data?.data)
          ? listRes.data.data
          : Array.isArray(listRes.data?.orders)
            ? listRes.data.orders
            : [];
      const matches: ExistingOrderLookupResult[] = [];
      for (const rec of rawList) {
        const m = evaluateRagnerRecord(rec, false);
        if (m) {
          if (m.conflictReason) return m;
          matches.push(m);
        }
      }
      if (matches.length === 1) return matches[0];
      if (matches.length > 1) {
        return {
          found: false,
          inconclusive: false,
          conflictReason: `Multiple matching orders (${matches.length}) found on Ragner`,
        };
      }
    }
    return {
      found: false,
      inconclusive: true,
      conflictReason: 'Ragner read-only lookup returned no exact idempotency-key match.',
    };
  } catch (err: any) {
    return {
      found: false,
      inconclusive: true,
      conflictReason: `Read-only lookup failed: ${err?.message || String(err)}`.slice(0, 200),
    };
  }
}

async function attemptSingleProviderDispatch(
  candidate: CandidateMapping,
  order: any,
  playerId: string,
  idempotencyKey: string
): Promise<SingleDispatchOutcome> {
  const keys = getProviderKeys();
  const isRedeemOrder = playerId === 'REDEEM_CODE' || order.requires_player_id === false;

  try {
    if (candidate.provider === 'TH_GAMER') {
      if (!keys.thApiKey) {
        return {
          ok: false,
          attemptStatus: 'PRECHECK_FAILED',
          errorCode: 'MISSING_API_KEY',
          errorMessage: 'TH Gamers key is not set on server.',
        };
      }
      const thBody: Record<string, unknown> = {
        pid: candidate.externalSkuOrPid,
        trxid: order.order_code,
      };
      if (!isRedeemOrder) thBody.userId = playerId;

      // Persist dispatchAttempted strictly BEFORE outbound supplier request
      await markDispatchAttempted(order.id);
      const { supplierHttpTimeoutMs } = getDispatchConfig();
      const r = await thProxyService.thGamersRequestJson(
        '/orders',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-API-Key': keys.thApiKey },
          body: JSON.stringify(thBody),
        },
        supplierHttpTimeoutMs,
        { isOrderPlacement: true }
      );
      const b = r.data || {};
      const extractedThId = extractSupplierOrderId(b);
      const thData = b && typeof b.data === 'object' && b.data ? b.data : b;
      const thCreated = Boolean(b.orderCreated || b.data?.orderCreated || (b.success === true && extractedThId));
      const topKeys = b && typeof b === 'object' ? Object.keys(b).slice(0, 12) : [];

      if (thCreated && extractedThId) {
        const codes: string[] = [];
        const rawCodes = Array.isArray(b.codes) ? b.codes : Array.isArray(thData.codes) ? thData.codes : null;
        if (rawCodes) codes.push(...rawCodes.map(String).filter(Boolean));
        else if (b.code || b.pin || b.voucher || thData.code || thData.pin || thData.voucher) {
          codes.push(String(b.code || b.pin || b.voucher || thData.code || thData.pin || thData.voucher));
        }
        const rawStatus = String(b.status || thData.status || 'processing');
        const rawAmount = b.amountUsd ?? thData.amountUsd ?? candidate.costCents / 100;
        return {
          ok: true,
          attemptStatus: 'SUCCESS',
          providerOrderId: extractedThId,
          providerStatus: rawStatus,
          nextOrderStatus: rawStatus.toLowerCase() === 'completed' ? 'COMPLETED' : 'QUEUED',
          costCents: toCents(rawAmount),
          deliveryCodes: codes,
        };
      }

      const isGatewayOrTimeout =
        Boolean(r.transportError) ||
        r.status === 0 ||
        r.status === 502 ||
        r.status === 503 ||
        r.status === 504;
      const errText = extractSafeErrorDetail(b, `TH HTTP ${r.status}`);
      const isProxyHold =
        r.errorCode === 'NEEDS_WHITELIST' ||
        r.errorCode === 'DEGRADED_NO_PROXY' ||
        r.errorCode === 'PENDING_PROXY';

      if ((thCreated || (r.status >= 200 && r.status < 300)) && !extractedThId && !isProxyHold) {
        console.warn('[th-gamers] Order response missing supplier order ID', {
          orderCode: order.order_code,
          status: r.status,
          orderCreated: thCreated,
          topKeys,
        });
        return {
          ok: false,
          attemptStatus: 'UNKNOWN_TIMEOUT',
          errorCode: 'TIMEOUT_NEEDS_VERIFY',
          errorMessage: `TH Gamers returned HTTP ${r.status} without a supplier order ID. Check TH Gamers panel before retrying (possible duplicate).`,
        };
      }

      if (isGatewayOrTimeout && !isProxyHold) {
        console.warn('[th-gamers] Order request timed out via proxy/network', {
          orderCode: order.order_code,
          status: r.status,
          errorCode: r.errorCode || `HTTP_${r.status}`,
          transportError: Boolean(r.transportError),
        });
        return {
          ok: false,
          attemptStatus: 'UNKNOWN_TIMEOUT',
          errorCode: 'TIMEOUT_NEEDS_VERIFY',
          errorMessage: `Timed out via proxy — check TH Gamers panel before retrying (possible duplicate). [${r.errorCode || `HTTP_${r.status}`}]`,
        };
      }

      if (isProxyHold) {
        await thProxyService.enqueueManualOrderIfNeeded({
          orderId: order.id,
          orderCode: order.order_code,
          idempotencyKey,
          reasonCode: r.errorCode || `HTTP_${r.status}`,
        });
        return {
          ok: false,
          attemptStatus: 'PRECHECK_FAILED',
          errorCode: r.errorCode || 'TH_PROXY_HOLD',
          errorMessage: errText,
        };
      }

      if (r.status === 409) {
        return {
          ok: false,
          attemptStatus: 'FAILED',
          isConflict409: true,
          errorCode: 'HTTP_409',
          errorMessage: errText,
        };
      }

      const derivedCode =
        errText.toUpperCase().includes('STOCK')
          ? 'OUT_OF_STOCK'
          : errText.toUpperCase().includes('BALANCE')
            ? 'INSUFFICIENT_BALANCE'
            : !r.data
              ? 'EMPTY_RESPONSE'
              : `HTTP_${r.status}`;
      return {
        ok: false,
        attemptStatus: 'FAILED',
        errorCode: derivedCode,
        errorMessage: errText,
      };
    }

    if (candidate.provider === 'GORIB') {
      if (!keys.goribApiKey) {
        return {
          ok: false,
          attemptStatus: 'PRECHECK_FAILED',
          errorCode: 'MISSING_API_KEY',
          errorMessage: 'GORIB key is not set on server.',
        };
      }
      // Persist dispatchAttempted strictly BEFORE outbound supplier request
      await markDispatchAttempted(order.id);
      const { supplierHttpTimeoutMs: goribTimeoutMs } = getDispatchConfig();
      const goribKey = sanitizeIdempotencyKey(idempotencyKey, 'GORIB') || `grb-${Date.now()}`;
      const r = await fetchJsonWithTimeout(
        `${keys.goribBaseUrl}/api/v2/orders`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'X-API-Key': keys.goribApiKey,
            'Idempotency-Key': goribKey,
          },
          body: JSON.stringify({
            sku: candidate.externalSkuOrPid,
            quantity: 1,
            fields: isRedeemOrder ? {} : { player_id: playerId },
          }),
        },
        goribTimeoutMs
      );
      const d = r.data?.data || r.data || {};
      const resolvedId = d.order_id || d.id;
      if (r.status >= 200 && r.status < 300 && resolvedId) {
        const gStatus = String(d.status || 'processing').toLowerCase();
        const partial = gStatus === 'partial' ? extractGoribPartialOutcome(d) : null;
        const codes = partial ? partial.doneCodes : extractGoribCodes(d, gStatus);
        const refundedCents = partial ? partial.refundedUsdCents : toCents(d.refunded_usd || 0);
        const balanceAfterUsdCents =
          partial?.balanceAfterUsdCents ??
          (d.balance_after_usd !== undefined && d.balance_after_usd !== null && Number.isFinite(Number(d.balance_after_usd))
            ? toCents(d.balance_after_usd)
            : null);
        return {
          ok: true,
          attemptStatus: 'SUCCESS',
          providerOrderId: String(resolvedId),
          providerStatus: gStatus,
          nextOrderStatus:
            gStatus === 'completed' || gStatus === 'done' || gStatus === 'partial' ? 'COMPLETED' : 'QUEUED',
          costCents: toCents(d.total_price_usd ?? d.unit_price_usd ?? candidate.costCents / 100),
          refundedCents,
          balanceAfterUsdCents,
          deliveryCodes: codes,
        };
      }

      if (r.status === 502 || r.status === 503 || r.status === 504) {
        return {
          ok: false,
          attemptStatus: 'UNKNOWN_TIMEOUT',
          errorCode: 'TIMEOUT_NEEDS_VERIFY',
          errorMessage: `GORIB returned HTTP ${r.status}. Order may have been created — verify before fulfilling manually.`,
        };
      }

      const codeStr = extractSafeErrorDetail(r.data, `GORIB HTTP ${r.status}`);
      if (r.status === 409) {
        return {
          ok: false,
          attemptStatus: 'FAILED',
          isConflict409: true,
          errorCode: 'HTTP_409',
          errorMessage: codeStr,
        };
      }
      const derivedCode = !r.data
        ? 'EMPTY_RESPONSE'
        : codeStr.toUpperCase().includes('OUT_OF_STOCK')
          ? 'OUT_OF_STOCK'
          : codeStr.toUpperCase().includes('INSUFFICIENT') || r.status === 402
            ? 'INSUFFICIENT_BALANCE'
            : r.data?.error?.code
              ? String(r.data.error.code).toUpperCase().slice(0, 48)
              : `HTTP_${r.status}`;
      return {
        ok: false,
        attemptStatus: 'FAILED',
        errorCode: derivedCode,
        errorMessage: codeStr,
      };
    }

    // RAGNER
    if (!keys.ragnerApiKey) {
      return {
        ok: false,
        attemptStatus: 'PRECHECK_FAILED',
        errorCode: 'MISSING_API_KEY',
        errorMessage: 'Ragner key is not set on server.',
      };
    }
    const numericPid = Number(candidate.externalSkuOrPid);
    if (!Number.isInteger(numericPid) || numericPid <= 0) {
      return {
        ok: false,
        attemptStatus: 'PRECHECK_FAILED',
        errorCode: 'INVALID_SKU',
        errorMessage: 'Invalid numeric Ragner product_id.',
      };
    }

    const callbackCheck = validateOutboundCallbackUrl(`${env.appUrl}/api/v1/webhooks/ragner`);
    const callbackUrl = callbackCheck.ok ? callbackCheck.url : undefined;
    const ragnerKey = sanitizeIdempotencyKey(idempotencyKey, 'RAGNER') || uuidv4();
    // Persist dispatchAttempted strictly BEFORE outbound supplier request
    await markDispatchAttempted(order.id);
    const { supplierHttpTimeoutMs: ragnerTimeoutMs } = getDispatchConfig();
    const r = await fetchJsonWithTimeout(
      `${keys.ragnerBaseUrl}/order`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-API-KEY': keys.ragnerApiKey,
          'X-Idempotency-Key': ragnerKey,
        },
        body: JSON.stringify({
          product_id: numericPid,
          qty: 1,
          ...(isRedeemOrder ? {} : { player_id: playerId }),
          ...(callbackUrl ? { callback_url: callbackUrl, callback_mode: 'events' } : {}),
        }),
      },
      ragnerTimeoutMs
    );

    if (r.status >= 200 && r.status < 300 && r.data?.success && r.data?.data?.order_id) {
      const rd = r.data.data || {};
      const settledPriceUsd = rd.price !== undefined ? Number(rd.price) : null;
      const maxPriceUsd = candidate.costCents > 0 ? Number(((candidate.costCents * 1.15) / 100).toFixed(4)) : null;
      if (!verifyRagnerSettledPrice(settledPriceUsd, maxPriceUsd)) {
        console.warn('[ragner] Post-order price exceeded expected ceiling', {
          orderCode: order.order_code,
          providerOrderId: String(rd.order_id),
          settledPriceUsd,
          maxPriceUsd,
        });
      }
      const codes = extractGenericCodes(rd);
      return {
        ok: true,
        attemptStatus: 'SUCCESS',
        providerOrderId: String(rd.order_id),
        providerStatus: String(rd.status || 'PENDING'),
        nextOrderStatus: rd.status === 'COMPLETED' ? 'COMPLETED' : 'QUEUED',
        costCents: toCents(rd.price ?? candidate.costCents / 100),
        deliveryCodes: sanitizeDeliveryCodes(codes),
      };
    }

    if (r.status === 502 || r.status === 503 || r.status === 504) {
      return {
        ok: false,
        attemptStatus: 'UNKNOWN_TIMEOUT',
        errorCode: 'TIMEOUT_NEEDS_VERIFY',
        errorMessage: `Ragner returned HTTP ${r.status}. Order may have been created — verify before fulfilling manually.`,
      };
    }

    const ragnerErrDetail = extractSafeErrorDetail(r.data, `Ragner HTTP ${r.status}`);
    if (r.status === 409) {
      return {
        ok: false,
        attemptStatus: 'FAILED',
        isConflict409: true,
        errorCode: 'HTTP_409',
        errorMessage: ragnerErrDetail,
      };
    }
    const rawErrCode = String(r.data?.error?.code || '').toUpperCase();
    const derivedCode = !r.data
      ? 'EMPTY_RESPONSE'
      : rawErrCode
        ? rawErrCode.slice(0, 48)
        : `HTTP_${r.status}`;
    return {
      ok: false,
      attemptStatus: 'FAILED',
      errorCode: derivedCode,
      errorMessage: ragnerErrDetail,
    };
  } catch (err: any) {
    const errText = err?.message || String(err || 'Unknown dispatch error');
    if (isAmbiguousNetworkError(err)) {
      return {
        ok: false,
        attemptStatus: 'UNKNOWN_TIMEOUT',
        errorCode: 'TIMEOUT_NEEDS_VERIFY',
        errorMessage: `${candidate.provider} network/timeout error (${err?.code || err?.name || 'TIMEOUT'}). Order status is UNKNOWN — verify on supplier dashboard before fulfilling manually. (${errText})`,
      };
    }
    return {
      ok: false,
      attemptStatus: 'FAILED',
      errorCode: 'DISPATCH_EXCEPTION',
      errorMessage: errText,
    };
  }
}

export async function dispatchOrderToProvider(
  orderId: string,
  adminId: string,
  forceOverride = false
): Promise<{
  ok: boolean;
  provider?: ProviderCode;
  providerOrderId?: string;
  providerStatus?: string;
  movedToManual?: boolean;
  priceLocked?: boolean;
  errorCode?: string;
  message: string;
}> {
  if (activeDispatchLocks.has(orderId)) {
    return { ok: false, errorCode: 'IN_FLIGHT', message: 'Order dispatch is already in progress.' };
  }
  activeDispatchLocks.add(orderId);
  try {
    const result = await _dispatchOrderToProviderUnlocked(orderId, adminId, forceOverride);
    if (result.ok) {
      await completeQueueEntry(orderId);
    } else if (result.movedToManual) {
      const ord = await store.findOrderById(orderId);
      await markQueueNeedsReview({
        orderId,
        errorCode: result.errorCode || 'MOVED_TO_MANUAL',
        haltBatch: shouldHaltBatchSiblings({
          errorCode: result.errorCode,
          dispatchAttempted: Boolean(ord?.dispatch_attempted),
          movedToManual: true,
        }),
      });
    }
    return result;
  } finally {
    activeDispatchLocks.delete(orderId);
  }
}

async function moveOrderToManualStrict(input: {
  order: any;
  adminId: string;
  provider: string;
  sku: string;
  idempotencyKey: string;
  attemptStatus: 'FAILED' | 'UNKNOWN_TIMEOUT' | 'PRECHECK_FAILED';
  errorCode: string;
  reason: string;
  auditAction: string;
  priceLocked?: boolean;
}) {
  const now = new Date().toISOString();
  const attemptRecord = {
    supplier: input.provider,
    sku: input.sku,
    idempotencyKey: input.idempotencyKey,
    status: input.attemptStatus,
    supplierOrderId: null,
    errorCode: input.errorCode,
    errorMessage: input.reason,
    attemptedAt: now,
  };
  const legacyAttempts = [{ provider: input.provider, sku: input.sku, error: `[${input.errorCode}] ${input.reason}` }];

  await store.recordOrderDispatchManual({
    orderId: input.order.id,
    orderCode: input.order.order_code,
    idempotencyKey: input.idempotencyKey,
    provider: input.provider,
    errorCode: input.errorCode,
    attemptsJson: JSON.stringify(legacyAttempts),
    adminNotesEnc: encrypt(
      input.attemptStatus === 'UNKNOWN_TIMEOUT'
        ? `[${input.errorCode}] VERIFY ON ${input.provider} BEFORE MANUAL FULFILLMENT: ${input.reason}`
        : `[${input.errorCode}] Manual processing required (${input.provider}): ${input.reason}`
    ),
    attempt: attemptRecord,
    now,
  });

  // Customer-safe message (zero supplier/API jargon)
  await store.createOrderMessage({
    id: uuidv4(),
    orderId: input.order.id,
    senderRole: 'SYSTEM',
    senderId: 'SYSTEM',
    message: 'Your order has been queued for manual processing by our team. We will send updates here shortly.',
    now,
  });

  await logAudit({
    actorType: input.adminId.startsWith('SYSTEM_') ? 'SYSTEM' : 'ADMIN',
    actorId: input.adminId,
    action: input.auditAction,
    entityType: 'Order',
    entityId: input.order.id,
    metadata: {
      orderCode: input.order.order_code,
      supplier: input.provider,
      sku: input.sku,
      idempotencyKey: input.idempotencyKey,
      errorCode: input.errorCode,
      attemptStatus: input.attemptStatus,
      reason: input.reason,
    },
  });

  // Zero-PII Discord & Web Push alert for timeout / 409 conflicts (no player ID, email, phone, IP, or raw payload)
  if (
    input.attemptStatus === 'UNKNOWN_TIMEOUT' ||
    String(input.errorCode || '').startsWith('HTTP_409') ||
    input.errorCode === 'TIMEOUT_NEEDS_VERIFY'
  ) {
    void notifyAdmins({
      title: `Dispatch Review · ${input.provider}`,
      body: `Order ${input.order.order_code} moved to manual review (${input.errorCode}). Verify before re-dispatching.`,
      url: '/_ops-gate?section=queues',
      tag: `dispatch-review:${input.order.order_code}:${input.errorCode}`,
    });
  }

  return {
    ok: false as const,
    movedToManual: true,
    priceLocked: Boolean(input.priceLocked),
    errorCode: input.errorCode,
    message: `Moved to Manual Processing [${input.errorCode}]: ${input.reason}`,
  };
}

async function _dispatchOrderToProviderUnlocked(
  orderId: string,
  adminId: string,
  forceOverride = false
): Promise<{
  ok: boolean;
  provider?: ProviderCode;
  providerOrderId?: string;
  providerStatus?: string;
  movedToManual?: boolean;
  priceLocked?: boolean;
  errorCode?: string;
  message: string;
}> {
  const order = await store.findOrderById(orderId);

  if (!order) {
    return { ok: false, errorCode: 'NOT_FOUND', message: 'Order not found.' };
  }
  if (order.payment_status !== 'APPROVED') {
    return { ok: false, errorCode: 'PAYMENT_NOT_APPROVED', message: 'Order payment must be approved before dispatch.' };
  }
  if (order.provider_order_id) {
    return {
      ok: true,
      provider: order.provider_used || undefined,
      providerOrderId: order.provider_order_id,
      providerStatus: order.provider_status || undefined,
      message: `Order already dispatched (${order.provider_order_id}).`,
    };
  }
  const existingState = String(order.dispatch_state || 'PENDING');
  if (
    existingState === 'IN_FLIGHT' ||
    existingState === 'COMPLETED' ||
    existingState === 'DISPATCHED' ||
    existingState === 'PENDING_MANUAL_PROCESSING' ||
    order.order_status === 'MANUAL_PROCESSING' ||
    order.routing_target === 'MANUAL_DASHBOARD'
  ) {
    return {
      ok: false,
      errorCode: existingState,
      message: `Dispatch aborted: order state is ${existingState}. No supplier API call was made.`,
    };
  }

  // Select strictly ONE primary assigned supplier (ZERO group fallback)
  const candidate = await getPrimaryCandidate(order);
  const idempotencyKey = String(order.order_code || order.client_request_id || order.id);

  if (!candidate) {
    return moveOrderToManualStrict({
      order,
      adminId,
      provider: 'NONE',
      sku: '',
      idempotencyKey,
      attemptStatus: 'PRECHECK_FAILED',
      errorCode: 'NO_SUPPLIER_MAPPED',
      reason: 'No primary supplier linked for this product.',
      auditAction: 'DISPATCH_MANUAL_NO_SUPPLIER',
    });
  }

  // Atomically claim dispatch lock (PENDING -> IN_FLIGHT) in MongoDB BEFORE any supplier call
  const claimed = await store.claimOrderForDispatch(order.id, candidate.provider);
  if (!claimed) {
    return {
      ok: false,
      errorCode: 'LOCK_ALREADY_CLAIMED',
      message: 'This order is already IN_FLIGHT, COMPLETED, or PENDING_MANUAL_PROCESSING. Dispatch aborted.',
    };
  }

  try {
    // 1. Out-of-stock pre-check -> straight to Manual Processing (no fallback)
    if (!forceOverride && !candidate.inStock) {
      return await moveOrderToManualStrict({
        order,
        adminId,
        provider: candidate.provider,
        sku: candidate.externalSkuOrPid,
        idempotencyKey,
        attemptStatus: 'PRECHECK_FAILED',
        errorCode: 'OUT_OF_STOCK',
        reason: `Primary supplier ${candidate.provider} item is out of stock.`,
        auditAction: 'OUT_OF_STOCK_MANUAL_QUEUE',
      });
    }

    // 2. Profit lock ceiling pre-check -> straight to Manual Processing (no fallback)
    const minMargin = Number(order.min_margin_cents || 0);
    if (!forceOverride && candidate.costCents > 0 && candidate.costCents > order.unit_price_snapshot - minMargin) {
      return await moveOrderToManualStrict({
        order,
        adminId,
        provider: candidate.provider,
        sku: candidate.externalSkuOrPid,
        idempotencyKey,
        attemptStatus: 'PRECHECK_FAILED',
        errorCode: 'PRICE_LOCK',
        reason: `Cost $${(candidate.costCents / 100).toFixed(2)} exceeds selling limit $${((order.unit_price_snapshot - minMargin) / 100).toFixed(2)}.`,
        auditAction: 'PRICE_LOCK_TRIGGERED',
        priceLocked: true,
      });
    }

    // 3. Live balance pre-check (cached 20s to avoid burning supplier API rate limits on bulk batches)
    if (!forceOverride) {
      const liveBalances = await getProviderBalancesCached();
      const balanceCents =
        candidate.provider === 'RAGNER'
          ? liveBalances?.ragner.balanceCents ?? null
          : candidate.provider === 'TH_GAMER'
            ? liveBalances?.th.balanceCents ?? null
            : liveBalances?.gorib.balanceCents ?? null;
      const cannotAfford =
        balanceCents !== null &&
        ((candidate.costCents > 0 && balanceCents < candidate.costCents) ||
          (candidate.costCents <= 0 && balanceCents <= 0));
      if (cannotAfford) {
        const costNote = candidate.costCents > 0 ? ` < $${(candidate.costCents / 100).toFixed(2)} cost` : '';
        return await moveOrderToManualStrict({
          order,
          adminId,
          provider: candidate.provider,
          sku: candidate.externalSkuOrPid,
          idempotencyKey,
          attemptStatus: 'PRECHECK_FAILED',
          errorCode: 'INSUFFICIENT_BALANCE',
          reason: `Insufficient ${candidate.provider} balance ($${(balanceCents! / 100).toFixed(2)}${costNote}).`,
          auditAction: 'LOW_BALANCE_MANUAL_QUEUE',
        });
      }
    }

    // 4. Pace per-supplier order calls (~50/min max) and execute SINGLE HTTP dispatch (NO retries, NO switching)
    await waitForSupplierOrderSlot(candidate.provider);
    const playerId = safeDecrypt(order.player_id_enc);
    const res = await attemptSingleProviderDispatch(candidate, order, playerId, idempotencyKey);
    const now = new Date().toISOString();

    if (res.ok && res.providerOrderId) {
      const balBefore = getCachedBalanceUsdForProvider(candidate.provider);
      const effectiveCostCents = res.costCents ?? candidate.costCents;
      const spendUsd =
        typeof effectiveCostCents === 'number' && Number.isFinite(effectiveCostCents) && effectiveCostCents > 0
          ? Number((effectiveCostCents / 100).toFixed(4))
          : typeof order.cost_price_usd === 'number' && Number.isFinite(order.cost_price_usd) && order.cost_price_usd > 0
            ? Number(order.cost_price_usd.toFixed(4))
            : 0;
      const costSource = res.costCents != null ? 'supplier_response' : 'pack_snapshot';
      deductCachedSupplierBalance(candidate.provider, effectiveCostCents);
      const balAfter = getCachedBalanceUsdForProvider(candidate.provider);

      const safeCodes = sanitizeDeliveryCodes(res.deliveryCodes);
      const deliveryEnc = sealDeliveryCodes(safeCodes);
      const refunded = res.refundedCents || 0;

      logApiSpendFireAndForget({
        provider: normalizeSpendProvider(candidate.provider),
        orderId: order.id,
        orderRef: String(order.order_code || res.providerOrderId),
        idempotencyKey: `spend:dispatch:${order.id}:${idempotencyKey}`,
        kind: 'DISPATCH',
        costSource,
        amountUsd: spendUsd,
        balanceBeforeUsd: balBefore,
        balanceAfterUsd: balAfter,
        note: `${order.package_name || 'Top-up'} (${res.providerOrderId})`,
        actorId: adminId,
        createdAt: now,
      });
      if (refunded > 0) {
        logApiSpendFireAndForget({
          provider: normalizeSpendProvider(candidate.provider),
          orderId: order.id,
          orderRef: String(order.order_code || res.providerOrderId),
          idempotencyKey: `spend:refund:${order.id}:${idempotencyKey}`,
          kind: 'REFUND',
          costSource: 'supplier_response',
          amountUsd: -Number((refunded / 100).toFixed(4)),
          note: `Partial supplier refund (${res.providerOrderId})`,
          actorId: adminId,
          createdAt: now,
        });
      }

      await store.recordOrderDispatchSuccess({
        orderId: order.id,
        providerUsed: candidate.provider,
        providerOrderId: res.providerOrderId,
        providerStatus: res.providerStatus || null,
        providerCostUsd: res.costCents ?? candidate.costCents,
        refundedUsd: refunded,
        providerBalanceAfterUsd: res.balanceAfterUsdCents ?? null,
        providerIdempotencyKey: idempotencyKey,
        orderStatus: res.nextOrderStatus || 'QUEUED',
        deliveryCodesEnc: deliveryEnc,
        failoverAttemptsJson: null,
        attempt: {
          supplier: candidate.provider,
          sku: candidate.externalSkuOrPid,
          idempotencyKey,
          status: 'SUCCESS',
          supplierOrderId: res.providerOrderId,
          errorCode: null,
          errorMessage: null,
          attemptedAt: now,
        },
        now,
      });

      if (refunded > 0) {
        await store.applyPartialRefund(order, refunded, adminId);
      }

      await logAudit({
        actorType: adminId.startsWith('SYSTEM_') ? 'SYSTEM' : 'ADMIN',
        actorId: adminId,
        action: `ORDER_DISPATCHED_${candidate.provider}`,
        entityType: 'Order',
        entityId: order.id,
        metadata: {
          orderCode: order.order_code,
          provider: candidate.provider,
          providerOrderId: res.providerOrderId,
          idempotencyKey,
          status: res.providerStatus,
          refundedCents: refunded,
        },
      });

      return {
        ok: true,
        provider: candidate.provider,
        providerOrderId: res.providerOrderId,
        providerStatus: res.providerStatus,
        message: `Order sent to ${candidate.provider} (${res.providerOrderId}).`,
      };
    }

    // Smart HTTP_409 Reconciliation: read-only lookup on the SAME supplier BEFORE manual queue
    if (res.isConflict409) {
      console.warn('[dispatch] HTTP 409 conflict', {
        provider: candidate.provider,
        sku: candidate.externalSkuOrPid,
        idempotencyKey,
        orderCode: order.order_code,
        errorCode: res.errorCode || 'HTTP_409',
      });
      const lookup = await lookupExistingSupplierOrder(
        candidate.provider,
        order,
        idempotencyKey,
        candidate.externalSkuOrPid
      );
      if (
        lookup.found &&
        lookup.providerOrderId &&
        (lookup.nextOrderStatus === 'QUEUED' || lookup.nextOrderStatus === 'COMPLETED')
      ) {
        const deliveryEnc = sealDeliveryCodes(lookup.deliveryCodes);
        const refunded = lookup.refundedCents || 0;
        const costCents = lookup.costCents ?? candidate.costCents;
        await store.linkReconciledSupplierOrder({
          orderId: order.id,
          providerUsed: candidate.provider,
          sku: candidate.externalSkuOrPid,
          idempotencyKey,
          providerOrderId: lookup.providerOrderId,
          providerStatus: lookup.providerStatus || 'processing',
          orderStatus: lookup.nextOrderStatus,
          providerCostUsd: costCents,
          refundedUsd: refunded,
          deliveryCodesEnc: deliveryEnc,
          previousErrorCode: 'HTTP_409',
          now,
        });
        const balBefore409 = getCachedBalanceUsdForProvider(candidate.provider);
        deductCachedSupplierBalance(candidate.provider, costCents);
        const balAfter409 = getCachedBalanceUsdForProvider(candidate.provider);
        const spendUsd409 =
          typeof costCents === 'number' && Number.isFinite(costCents) && costCents > 0
            ? Number((costCents / 100).toFixed(4))
            : typeof order.cost_price_usd === 'number' && Number.isFinite(order.cost_price_usd) && order.cost_price_usd > 0
              ? Number(order.cost_price_usd.toFixed(4))
              : 0;
        logApiSpendFireAndForget({
          provider: normalizeSpendProvider(candidate.provider),
          orderId: order.id,
          orderRef: String(order.order_code || lookup.providerOrderId),
          idempotencyKey: `spend:dispatch:${order.id}:${idempotencyKey}`,
          kind: 'DISPATCH',
          costSource: lookup.costCents != null ? 'supplier_response' : 'pack_snapshot',
          amountUsd: spendUsd409,
          balanceBeforeUsd: balBefore409,
          balanceAfterUsd: balAfter409,
          note: `Reconciled HTTP 409 (${lookup.providerOrderId})`,
          actorId: adminId,
          createdAt: now,
        });
        if (refunded > 0) {
          logApiSpendFireAndForget({
            provider: normalizeSpendProvider(candidate.provider),
            orderId: order.id,
            orderRef: String(order.order_code || lookup.providerOrderId),
            idempotencyKey: `spend:refund:${order.id}:${idempotencyKey}`,
            kind: 'REFUND',
            costSource: 'supplier_response',
            amountUsd: -Number((refunded / 100).toFixed(4)),
            note: `Partial supplier refund (${lookup.providerOrderId})`,
            actorId: adminId,
            createdAt: now,
          });
          await store.applyPartialRefund(order, refunded, adminId);
        }
        await logAudit({
          actorType: adminId.startsWith('SYSTEM_') ? 'SYSTEM' : 'ADMIN',
          actorId: adminId,
          action: 'HTTP_409_RECONCILED',
          entityType: 'Order',
          entityId: order.id,
          metadata: {
            orderCode: order.order_code,
            supplier: candidate.provider,
            providerOrderId: lookup.providerOrderId,
            providerStatus: lookup.providerStatus,
            orderStatus: lookup.nextOrderStatus,
            idempotencyKey,
            previousErrorCode: 'HTTP_409',
          },
        });
        return {
          ok: true,
          provider: candidate.provider,
          providerOrderId: lookup.providerOrderId,
          providerStatus: lookup.providerStatus,
          message: `HTTP 409 reconciled cleanly with existing ${candidate.provider} order (${lookup.providerOrderId}).`,
        };
      }

      const unverifiedReason = `${res.errorMessage || `${candidate.provider} HTTP 409`} | Lookup: ${lookup.conflictReason || 'no unambiguous match'}`;
      return await moveOrderToManualStrict({
        order,
        adminId,
        provider: candidate.provider,
        sku: candidate.externalSkuOrPid,
        idempotencyKey,
        attemptStatus: 'FAILED',
        errorCode: 'HTTP_409_CONFLICT_UNVERIFIED',
        reason: unverifiedReason,
        auditAction: 'DISPATCH_FAILED_MANUAL_QUEUE',
      });
    }

    // Any error, empty response, or timeout -> straight to Manual Processing. Never retry, never fallback.
    const errorCode = res.errorCode || 'DISPATCH_FAILED';
    const isUnknownTimeout = res.attemptStatus === 'UNKNOWN_TIMEOUT';
    return await moveOrderToManualStrict({
      order,
      adminId,
      provider: candidate.provider,
      sku: candidate.externalSkuOrPid,
      idempotencyKey,
      attemptStatus: res.attemptStatus === 'SUCCESS' ? 'UNKNOWN_TIMEOUT' : res.attemptStatus,
      errorCode,
      reason: res.errorMessage || 'Primary supplier dispatch failed.',
      auditAction: isUnknownTimeout ? 'DISPATCH_TIMEOUT_NEEDS_VERIFY' : 'DISPATCH_FAILED_MANUAL_QUEUE',
    });
  } catch (unexpectedErr: any) {
    // Safety net: NEVER release IN_FLIGHT back to PENDING after claiming.
    const msg = unexpectedErr?.message || String(unexpectedErr || 'Unexpected error during dispatch');
    return await moveOrderToManualStrict({
      order,
      adminId,
      provider: candidate.provider,
      sku: candidate.externalSkuOrPid,
      idempotencyKey,
      attemptStatus: 'UNKNOWN_TIMEOUT',
      errorCode: 'TIMEOUT_NEEDS_VERIFY',
      reason: `Dispatch interrupted (${msg}). Verify on ${candidate.provider} before manual fulfillment.`,
      auditAction: 'DISPATCH_EXCEPTION_NEEDS_VERIFY',
    });
  }
}

export async function verifyTimeoutManualOrder(
  orderId: string,
  actorId: string
): Promise<{
  ok: boolean;
  resolved?: boolean;
  status?: string;
  code?: string;
  canAutoVerify?: boolean;
  message: string;
}> {
  const order = await store.findOrderById(orderId);
  if (!order) return { ok: false, message: 'Order not found.' };

  // Strict safety boundary: auto-verification only resolves TIMEOUT_NEEDS_VERIFY
  // (never auto-completes HTTP_409_CONFLICT_UNVERIFIED or other hard conflicts).
  const isTimeoutVerify =
    order.dispatch_state === 'PENDING_MANUAL_PROCESSING' &&
    order.dispatch_error_code === 'TIMEOUT_NEEDS_VERIFY' &&
    order.order_status === 'MANUAL_PROCESSING';
  const isManualAdminCheck = !actorId.startsWith('SYSTEM_');
  const isConflictCheck =
    isManualAdminCheck &&
    order.order_status === 'MANUAL_PROCESSING' &&
    String(order.dispatch_error_code || '').startsWith('HTTP_409');

  if (!isTimeoutVerify && !isConflictCheck) {
    return { ok: false, message: 'Order is not eligible for read-only verification.' };
  }

  const attempts = Array.isArray(order.supplier_attempts) ? order.supplier_attempts : [];
  const lastAttempt = attempts.length > 0 ? attempts[attempts.length - 1] : null;
  const rawSupplier = String(
    order.dispatched_supplier || order.provider_used || lastAttempt?.supplier || ''
  ).toUpperCase();
  const provider: ProviderCode | null =
    rawSupplier === 'TH_GAMER' || rawSupplier === 'GORIB' || rawSupplier === 'RAGNER'
      ? (rawSupplier as ProviderCode)
      : order.routing_target === 'TH_GAMER_QUEUE'
        ? 'TH_GAMER'
        : order.routing_target === 'RAGNER_QUEUE'
          ? 'RAGNER'
          : null;
  if (!provider) {
    return { ok: false, message: 'Cannot determine original supplier for read-only verification.' };
  }

  const now = new Date().toISOString();
  const nowMs = Date.parse(now);
  const nextAttempts = Number(order.sync_attempts || 0) + 1;
  const idempotencyKey = String(lastAttempt?.idempotencyKey || order.order_code || order.id);
  const expectedSku = String(lastAttempt?.sku || '');

  // Guard: TH Gamers timeout orders missing a supplier order ID cannot be safely auto-verified blindly.
  if (provider === 'TH_GAMER' && !order.provider_order_id && isTimeoutVerify) {
    console.warn('[th-gamers] Auto-verify skipped: missing providerOrderId', {
      orderCode: order.order_code,
      dispatchState: order.dispatch_state,
      errorCode: order.dispatch_error_code,
    });
    if (!isManualAdminCheck) {
      await store.recordOrderSyncBackoff({
        orderId: order.id,
        syncAttempts: nextAttempts,
        nextSyncAfter: computeNextSyncAfterIso(nowMs, nextAttempts, 'TIMEOUT_VERIFY'),
        now,
      });
    }
    return {
      ok: false,
      code: 'MISSING_PROVIDER_ORDER_ID',
      canAutoVerify: false,
      message:
        'Timed out via proxy without a TH Gamers order ID. Auto-verify is disabled — check the TH Gamers panel, then Attach Supplier ID & Mark Completed or Confirm Not Placed.',
    };
  }

  const lookup = await lookupExistingSupplierOrder(provider, order, idempotencyKey, expectedSku);

  if (lookup.found && lookup.providerOrderId) {
    const deliveryEnc = sealDeliveryCodes(lookup.deliveryCodes);

    if (isTimeoutVerify && lookup.nextOrderStatus === 'COMPLETED') {
      const resolved = await store.resolveOrderViaVerifiedSync({
        orderId: order.id,
        providerUsed: provider,
        providerOrderId: lookup.providerOrderId,
        providerStatus: lookup.providerStatus || 'completed',
        deliveryCodesEnc: deliveryEnc,
        providerCostUsd: lookup.costCents,
        refundedUsd: lookup.refundedCents,
        now,
      });
      if (resolved) {
        await logAudit({
          actorType: actorId.startsWith('SYSTEM_') ? 'SYSTEM' : 'ADMIN',
          actorId,
          action: 'VERIFIED_VIA_SYNC',
          entityType: 'Order',
          entityId: order.id,
          metadata: {
            orderCode: order.order_code,
            provider,
            providerOrderId: lookup.providerOrderId,
            providerStatus: lookup.providerStatus,
            previousErrorCode: 'TIMEOUT_NEEDS_VERIFY',
          },
        });
        return {
          ok: true,
          resolved: true,
          status: 'COMPLETED',
          message: `Verified completed via ${provider} (${lookup.providerOrderId}). Manual queue resolved.`,
        };
      }
    }

    if (isTimeoutVerify && lookup.nextOrderStatus === 'QUEUED') {
      await store.linkReconciledSupplierOrder({
        orderId: order.id,
        providerUsed: provider,
        sku: expectedSku,
        idempotencyKey,
        providerOrderId: lookup.providerOrderId,
        providerStatus: lookup.providerStatus || 'processing',
        orderStatus: 'QUEUED',
        providerCostUsd: lookup.costCents,
        refundedUsd: lookup.refundedCents,
        deliveryCodesEnc: deliveryEnc,
        previousErrorCode: 'TIMEOUT_NEEDS_VERIFY',
        now,
      });
      await logAudit({
        actorType: actorId.startsWith('SYSTEM_') ? 'SYSTEM' : 'ADMIN',
        actorId,
        action: 'TIMEOUT_ORDER_LINKED',
        entityType: 'Order',
        entityId: order.id,
        metadata: {
          orderCode: order.order_code,
          provider,
          providerOrderId: lookup.providerOrderId,
          providerStatus: lookup.providerStatus,
          previousErrorCode: 'TIMEOUT_NEEDS_VERIFY',
        },
      });
      return {
        ok: true,
        resolved: true,
        status: 'QUEUED',
        message: `Found active ${provider} order (${lookup.providerOrderId}, ${lookup.providerStatus}). Linked for auto-sync.`,
      };
    }

    // For manual admin check on HTTP_409_CONFLICT_UNVERIFIED: report finding without auto-completing
    return {
      ok: true,
      resolved: false,
      status: lookup.nextOrderStatus,
      message: `Found matching ${provider} order ${lookup.providerOrderId} (status: ${lookup.providerStatus}). Review and confirm manually.`,
    };
  }

  // Not found / inconclusive: bump backoff silently (no audit spam)
  if (isTimeoutVerify) {
    await store.recordOrderSyncBackoff({
      orderId: order.id,
      syncAttempts: nextAttempts,
      nextSyncAfter: computeNextSyncAfterIso(nowMs, nextAttempts, 'TIMEOUT_VERIFY'),
      now,
    });
  }
  return {
    ok: false,
    message: lookup.conflictReason || `No confirmed match found on ${provider} yet.`,
  };
}

export async function syncProviderOrderStatus(orderId: string, adminId: string): Promise<{
  ok: boolean;
  status?: string;
  code?: string;
  canAutoVerify?: boolean;
  message: string;
}> {
  const order = await store.findOrderById(orderId);
  if (!order) {
    return { ok: false, message: 'Order not found.' };
  }

  const isSystem = adminId.startsWith('SYSTEM_');

  if (!order.provider_order_id) {
    if (
      order.order_status === 'MANUAL_PROCESSING' &&
      (order.dispatch_error_code === 'TIMEOUT_NEEDS_VERIFY' ||
        (!isSystem && String(order.dispatch_error_code || '').startsWith('HTTP_409')))
    ) {
      return verifyTimeoutManualOrder(orderId, adminId);
    }
    return { ok: false, message: 'Order has not been dispatched to an upstream provider yet.' };
  }

  const provider: ProviderCode =
    order.provider_used || (order.routing_target === 'TH_GAMER_QUEUE' ? 'TH_GAMER' : 'RAGNER');
  const now = new Date().toISOString();
  const nowMs = Date.parse(now);
  const nextAttempts = Number(order.sync_attempts || 0) + 1;
  const nextSyncAfter = computeNextSyncAfterIso(nowMs, nextAttempts, 'ACTIVE');
  const prevProviderStatus = String(order.provider_status || '');
  const prevOrderStatus = String(order.order_status || '');
  const prevRefunded = Number(order.refunded_usd || 0);

  const keys = getProviderKeys();
  if (provider === 'TH_GAMER') {
    if (!keys.thApiKey) return { ok: false, message: 'TH Gamers key is not set on server.' };
    const r = await thProxyService.thGamersRequestJson(
      `/orders/${encodeURIComponent(order.provider_order_id)}`,
      { method: 'GET', headers: { 'X-API-Key': keys.thApiKey, Accept: 'application/json' } },
      10000,
      { allowWhenNeedsWhitelist: true }
    );
    if (r.status === 200 && r.data?.status) {
      const pStatus = String(r.data.status);
      const nextOrderStatus = pStatus === 'completed' ? 'COMPLETED' : pStatus === 'cancelled' ? 'CANCELLED' : 'QUEUED';
      const thCodes: string[] = [];
      if (Array.isArray(r.data.codes)) thCodes.push(...r.data.codes.map(String).filter(Boolean));
      else if (r.data.code || r.data.pin || r.data.voucher) {
        thCodes.push(String(r.data.code || r.data.pin || r.data.voucher));
      }
      const deliveryEnc = sealDeliveryCodes(thCodes);
      const changed =
        pStatus !== prevProviderStatus ||
        nextOrderStatus !== prevOrderStatus ||
        Boolean(deliveryEnc && !order.delivery_codes_enc);

      if (nextOrderStatus === 'CANCELLED' && order.order_status !== 'CANCELLED' && order.order_status !== 'COMPLETED') {
        await store.recordOrderSyncUpdate({
          orderId: order.id,
          providerStatus: pStatus,
          orderStatus: order.order_status,
          deliveryCodesEnc: deliveryEnc,
          syncAttempts: nextAttempts,
          nextSyncAfter: null,
          now,
        });
        await store.updateOrderStatusAtomic(
          order.id,
          'CANCELLED',
          `Cancelled by TH Gamers sync (${pStatus})`,
          adminId,
          undefined,
          { source: 'provider', reason: `TH Gamers reported status: ${pStatus}` }
        );
      } else if (changed || nextOrderStatus === 'COMPLETED') {
        await store.recordOrderSyncUpdate({
          orderId: order.id,
          providerStatus: pStatus,
          orderStatus: nextOrderStatus,
          deliveryCodesEnc: deliveryEnc,
          syncAttempts: nextAttempts,
          nextSyncAfter: nextOrderStatus === 'COMPLETED' ? null : nextSyncAfter,
          now,
        });
      } else {
        await store.recordOrderSyncBackoff({
          orderId: order.id,
          syncAttempts: nextAttempts,
          nextSyncAfter,
          now,
        });
      }

      if (changed || !isSystem) {
        await logAudit({
          actorType: isSystem ? 'SYSTEM' : 'ADMIN',
          actorId: adminId,
          action: 'ORDER_PROVIDER_SYNCED',
          entityType: 'Order',
          entityId: order.id,
          metadata: { provider, providerStatus: pStatus, orderStatus: nextOrderStatus },
        });
      }
      return { ok: true, status: nextOrderStatus, message: `TH Gamers status: ${pStatus}` };
    }
    if (isSystem) {
      await store.recordOrderSyncBackoff({
        orderId: order.id,
        syncAttempts: nextAttempts,
        nextSyncAfter,
        now,
      });
    }
    return { ok: false, message: r.data?.error || `HTTP ${r.status}` };
  }

  if (provider === 'GORIB') {
    if (!keys.goribApiKey) return { ok: false, message: 'GORIB key is not set on server.' };
    const r = await fetchJsonWithTimeout(
      `${keys.goribBaseUrl}/api/v2/orders/${encodeURIComponent(order.provider_order_id)}`,
      { method: 'GET', headers: { 'X-API-Key': keys.goribApiKey, Accept: 'application/json' } },
      10000
    );
    if (r.status === 200 && r.data) {
      const d = r.data.data || r.data;
      const gStatus = String(d.status || 'processing').toLowerCase();
      const codes = extractGoribCodes(d, gStatus);
      const nextOrderStatus =
        gStatus === 'completed' || gStatus === 'done' || gStatus === 'partial'
          ? 'COMPLETED'
          : gStatus === 'failed' || gStatus === 'cancelled'
            ? 'CANCELLED'
            : 'QUEUED';
      const refunded = toCents(d.refunded_usd || 0);
      const deliveryEnc = sealDeliveryCodes(codes);
      const changed =
        gStatus !== prevProviderStatus ||
        nextOrderStatus !== prevOrderStatus ||
        refunded > prevRefunded ||
        Boolean(deliveryEnc && !order.delivery_codes_enc);

      if (nextOrderStatus === 'CANCELLED' && order.order_status !== 'CANCELLED' && order.order_status !== 'COMPLETED') {
        await store.recordOrderSyncUpdate({
          orderId: order.id,
          providerStatus: gStatus,
          orderStatus: order.order_status,
          deliveryCodesEnc: deliveryEnc,
          syncAttempts: nextAttempts,
          nextSyncAfter: null,
          now,
        });
        await store.updateOrderStatusAtomic(
          order.id,
          'CANCELLED',
          `Cancelled by GORIB sync (${gStatus})`,
          adminId,
          undefined,
          { source: 'provider', reason: `GORIB reported status: ${gStatus}` }
        );
      } else if (changed || nextOrderStatus === 'COMPLETED') {
        await store.recordOrderSyncUpdate({
          orderId: order.id,
          providerStatus: gStatus,
          orderStatus: nextOrderStatus,
          refundedUsd: refunded,
          deliveryCodesEnc: deliveryEnc,
          syncAttempts: nextAttempts,
          nextSyncAfter: nextOrderStatus === 'COMPLETED' ? null : nextSyncAfter,
          now,
        });

        if (refunded > 0 && order.refunded_usd === 0) {
          await store.applyPartialRefund(order, refunded, adminId);
        }
      } else {
        await store.recordOrderSyncBackoff({
          orderId: order.id,
          syncAttempts: nextAttempts,
          nextSyncAfter,
          now,
        });
      }

      if (changed || !isSystem) {
        await logAudit({
          actorType: isSystem ? 'SYSTEM' : 'ADMIN',
          actorId: adminId,
          action: 'ORDER_PROVIDER_SYNCED',
          entityType: 'Order',
          entityId: order.id,
          metadata: { provider, providerStatus: gStatus, orderStatus: nextOrderStatus, refundedCents: refunded },
        });
      }
      return { ok: true, status: nextOrderStatus, message: `GORIB status: ${gStatus}` };
    }
    if (isSystem) {
      await store.recordOrderSyncBackoff({
        orderId: order.id,
        syncAttempts: nextAttempts,
        nextSyncAfter,
        now,
      });
    }
    return { ok: false, message: r.data?.message || `HTTP ${r.status}` };
  }

  // RAGNER
  if (!keys.ragnerApiKey) return { ok: false, message: 'Ragner key is not set on server.' };
  const r = await fetchJsonWithTimeout(
    `${keys.ragnerBaseUrl}/order/${encodeURIComponent(order.provider_order_id)}`,
    { method: 'GET', headers: { 'X-API-KEY': keys.ragnerApiKey, Accept: 'application/json' } },
    10000
  );
  if (r.status === 200 && r.data?.success) {
    const pStatus = String(r.data.data?.status || 'PENDING');
    const nextOrderStatus =
      pStatus === 'COMPLETED' ? 'COMPLETED' : pStatus === 'FAILED' || pStatus === 'CANCELED' ? 'CANCELLED' : 'QUEUED';
    const ragnerCodes = extractGenericCodes(r.data.data || {});
    const deliveryEnc = sealDeliveryCodes(ragnerCodes);
    const changed =
      pStatus !== prevProviderStatus ||
      nextOrderStatus !== prevOrderStatus ||
      Boolean(deliveryEnc && !order.delivery_codes_enc);

    if (nextOrderStatus === 'CANCELLED' && order.order_status !== 'CANCELLED' && order.order_status !== 'COMPLETED') {
      await store.recordOrderSyncUpdate({
        orderId: order.id,
        providerStatus: pStatus,
        orderStatus: order.order_status,
        deliveryCodesEnc: deliveryEnc,
        syncAttempts: nextAttempts,
        nextSyncAfter: null,
        now,
      });
      await store.updateOrderStatusAtomic(
        order.id,
        'CANCELLED',
        `Cancelled by Ragner sync (${pStatus})`,
        adminId,
        undefined,
        { source: 'provider', reason: `Ragner reported status: ${pStatus}` }
      );
    } else if (changed || nextOrderStatus === 'COMPLETED') {
      await store.recordOrderSyncUpdate({
        orderId: order.id,
        providerStatus: pStatus,
        orderStatus: nextOrderStatus,
        deliveryCodesEnc: deliveryEnc,
        syncAttempts: nextAttempts,
        nextSyncAfter: nextOrderStatus === 'COMPLETED' ? null : nextSyncAfter,
        now,
      });
    } else {
      await store.recordOrderSyncBackoff({
        orderId: order.id,
        syncAttempts: nextAttempts,
        nextSyncAfter,
        now,
      });
    }

    if (changed || !isSystem) {
      await logAudit({
        actorType: isSystem ? 'SYSTEM' : 'ADMIN',
        actorId: adminId,
        action: 'ORDER_PROVIDER_SYNCED',
        entityType: 'Order',
        entityId: order.id,
        metadata: { provider: 'RAGNER', providerStatus: pStatus, orderStatus: nextOrderStatus },
      });
    }
    return { ok: true, status: nextOrderStatus, message: `Ragner status: ${pStatus}` };
  }
  if (isSystem) {
    await store.recordOrderSyncBackoff({
      orderId: order.id,
      syncAttempts: nextAttempts,
      nextSyncAfter,
      now,
    });
  }
  return { ok: false, message: r.data?.error?.message || `HTTP ${r.status}` };
}

// ---------------------------------------------------------------------------
// 5. RAGNER QR LOGIN PROXY HELPERS
// ---------------------------------------------------------------------------
export async function proxyRagnerQrAction(
  providerOrderId: string,
  action: 'status' | 'preview' | 'scanned' | 'new-qr' | 'otp',
  opts: { version?: string; otp?: string } = {}
): Promise<{ status: number; contentType?: string; body: any }> {
  if (action === 'preview') {
    const img = await ragnerQrPreviewSafe(providerOrderId, opts.version || '1');
    return { status: img.status, contentType: img.contentType, body: img.body };
  }
  const out = await ragnerQrJsonAction(providerOrderId, action, opts.otp);
  return { status: out.status, body: out.data };
}
