import { v4 as uuidv4 } from 'uuid';
import { env, getProviderKeys } from '../config/env.ts';
import { store, type CandidateMapping } from '../db/store.ts';
import { logAudit } from '../utils/audit.ts';
import { encrypt, safeDecrypt } from '../utils/crypto.ts';
import type { ProviderCode } from '../utils/routing.ts';
import { thProxyService } from './thProxyService.ts';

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
): Promise<{ status: number; data: any; rawText?: string }> {
  const attempt = async (): Promise<{ status: number; data: any; retryAfterMs: number }> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, { ...init, signal: controller.signal });
      const text = await res.text();
      let data: any = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = { raw: text };
      }
      const retryHeader = Number(res.headers.get('retry-after') || data?.retry_after || 1);
      const retryAfterMs = Math.min(4000, Math.max(500, (Number.isFinite(retryHeader) ? retryHeader : 1) * 1000));
      return { status: res.status, data, retryAfterMs };
    } finally {
      clearTimeout(timer);
    }
  };

  const first = await attempt();
  if (retryOn429 && first.status === 429) {
    await new Promise((r) => setTimeout(r, first.retryAfterMs));
    const second = await attempt();
    return { status: second.status, data: second.data };
  }
  return { status: first.status, data: first.data };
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
export async function getProviderBalances() {
  const keys = getProviderKeys();
  const ragner = {
    configured: Boolean(keys.ragnerApiKey),
    balance: null as string | null,
    balanceCents: null as number | null,
    lowBalance: false,
    currency: 'USD',
    username: null as string | null,
    userId: null as number | null,
    webhookSecretExists: false,
    error: null as string | null,
  };

  const th = {
    configured: Boolean(keys.thApiKey),
    balanceUsd: null as number | null,
    balanceCents: null as number | null,
    lowBalance: false,
    currency: 'USD',
    ip: null as string | null,
    error: null as string | null,
  };

  const gorib = {
    configured: Boolean(keys.goribApiKey),
    balanceUsd: null as number | null,
    balanceCents: null as number | null,
    lowBalance: false,
    currency: 'USD',
    accountName: null as string | null,
    apiKeyHint: null as string | null,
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
            ragner.balance = String(r.data.data?.balance ?? '0.00');
            ragner.balanceCents = toCents(ragner.balance);
            ragner.lowBalance = ragner.balanceCents < env.lowBalanceWarnCents;
            ragner.currency = r.data.data?.currency || 'USD';
            ragner.username = r.data.data?.username ? String(r.data.data.username) : null;
            ragner.userId = typeof r.data.data?.user_id === 'number' ? r.data.data.user_id : null;
            ragner.webhookSecretExists = Boolean(r.data.data?.webhook_secret_exists);
          } else {
            ragner.error = r.data?.error?.message || `HTTP ${r.status}`;
          }
        } catch (err: any) {
          ragner.error = err?.message || 'Connection failed';
        }
      })()
    );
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
            th.balanceUsd = Number(balRes.data.balanceUsd ?? 0);
            th.balanceCents = toCents(th.balanceUsd);
            th.lowBalance = th.balanceCents < env.lowBalanceWarnCents;
            th.currency = balRes.data.currency || 'USD';
          } else {
            th.error = balRes.data?.error || `HTTP ${balRes.status}`;
          }

          if (ipRes && ipRes.status === 200 && ipRes.data?.ip) {
            th.ip = String(ipRes.data.ip);
          }
        } catch (err: any) {
          th.error = err?.message || 'Connection failed';
        }
      })()
    );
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
            const bal = d.balance_usd ?? d.balanceUsd ?? d.balance ?? 0;
            gorib.balanceUsd = Number(bal);
            gorib.balanceCents = toCents(bal);
            gorib.lowBalance = gorib.balanceCents < env.lowBalanceWarnCents;
            gorib.currency = d.currency || 'USD';
            gorib.accountName = d.username || d.name || null;
            gorib.apiKeyHint = d.api_key_hint || null;
          } else {
            gorib.error = r.data?.error?.message || r.data?.message || `HTTP ${r.status}`;
          }
        } catch (err: any) {
          gorib.error = err?.message || 'Connection failed';
        }
      })()
    );
  }

  await Promise.all(tasks);

  const syncRows = await store.listProviderSyncStatus();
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
    lowBalanceWarnCents: env.lowBalanceWarnCents,
    syncStatus,
    checkedAt: new Date().toISOString(),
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

async function runAutomatedOrderCycle(): Promise<void> {
  if (orderSyncRunning) return;
  orderSyncRunning = true;
  try {
    // 1. Auto-dispatch any approved QUEUED non-manual orders that haven't been sent to a supplier yet
    const pendingDispatch = await store.listPendingAutoDispatchOrders();
    for (const item of pendingDispatch) {
      await dispatchOrderToProvider(item.id, 'SYSTEM_AUTO', false).catch((err) => {
        console.warn('[auto-dispatch] failed for order', item.id, err?.message || err);
      });
    }

    // 2. Auto-sync status for all active dispatched orders (completes & refunds automatically)
    const activeOrders = await store.listActiveDispatchedOrders();
    for (const item of activeOrders) {
      await syncProviderOrderStatus(item.id, 'SYSTEM_AUTO_SYNC').catch((err) => {
        console.warn('[auto-sync] failed for order', item.id, err?.message || err);
      });
    }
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
    payload?.data?.username,
    payload?.data?.ign,
    payload?.data?.name,
    payload?.nickname,
    payload?.player_name,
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

  // 2. Prioritized non-regional STANDARD TOPUP PUBG PIDs from synced catalog
  const catalogPids = await store.findRagnerValidationProductIds();
  for (const pid of catalogPids) push(pid);

  // 3. Optional explicit env override
  if (process.env.RAGNER_VALIDATE_PRODUCT_ID) {
    push(process.env.RAGNER_VALIDATE_PRODUCT_ID);
  }

  if (ordered.length >= 2) return ordered;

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
  serverId?: string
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

  if (packageId) {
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

    const firstPid = candidatePids[0];
    let r = await callRagnerValidatePlayerOnce(
      keys.ragnerBaseUrl,
      keys.ragnerApiKey,
      firstPid,
      cleanPlayerId,
      cleanServerId || undefined
    );

    let retried = false;
    let nickname = r.status === 200 && r.data?.success ? extractRagnerNickname(r.data) : '';
    const firstOptional = Boolean(r.data?.data?.validation_optional);

    if (r.status === 200 && r.data?.success && !nickname && firstOptional) {
      // Remember PIDs that skip validation so future checks jump straight to a real validating product
      nonValidatingPids.add(firstPid);
    }

    // If Ragner returns null/empty nickname (or a validation_optional PID), retry exactly one more time after minimum cooldown
    if (r.status === 200 && r.data?.success && !nickname) {
      retried = true;
      const retryPid = firstOptional && candidatePids.length > 1 ? candidatePids[1] : firstPid;
      r = await callRagnerValidatePlayerOnce(
        keys.ragnerBaseUrl,
        keys.ragnerApiKey,
        retryPid,
        cleanPlayerId,
        cleanServerId || undefined
      );
      if (r.status === 200 && r.data?.success) {
        nickname = extractRagnerNickname(r.data);
        if (!nickname && Boolean(r.data?.data?.validation_optional)) {
          nonValidatingPids.add(retryPid);
        }
      }
    }

    if (r.status === 200 && r.data?.success) {
      const validationOptional = Boolean(r.data?.data?.validation_optional);
      const result: PlayerValidationResult = {
        supported: true,
        validationOptional,
        nickname: nickname || undefined,
        verified: Boolean(nickname),
        retried,
        message: nickname
          ? nickname
          : validationOptional
            ? 'Nickname unavailable for this product.'
            : 'Player nickname not found.',
      };
      if (nickname) {
        playerValidationCache.set(cacheKey, {
          result,
          expiresAt: Date.now() + VALIDATE_CACHE_HIT_TTL_MS,
        });
      } else {
        playerValidationCache.set(cacheKey, {
          result,
          expiresAt: Date.now() + Math.min(VALIDATE_CACHE_MISS_TTL_MS, 15_000),
        });
      }
      return result;
    }

    const errResult: PlayerValidationResult = {
      supported: true,
      validationOptional: false,
      verified: false,
      retried,
      message: r.data?.error?.message || 'Unable to verify Player ID.',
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
// 4. ORDER DISPATCH WITH PROFIT LOCK & AUTO-FAILOVER
// ---------------------------------------------------------------------------
async function getOrderedCandidates(order: any): Promise<CandidateMapping[]> {
  const candidates = await store.getDispatchCandidates(order.package_id);

  if (candidates.length === 0 && order.provider_ref) {
    const inferredProvider: ProviderCode =
      order.preferred_provider ||
      (order.routing_target === 'TH_GAMER_QUEUE'
        ? 'TH_GAMER'
        : order.routing_target === 'GORIB'
          ? 'GORIB'
          : 'RAGNER');
    candidates.push({
      provider: inferredProvider,
      externalSkuOrPid: String(order.provider_ref),
      priority: 1,
      costCents: 0,
      inStock: true,
      regionalPricing: false,
    });
  }

  const mode = String(order.routing_target || order.routing_mode || '');
  if (mode === 'AUTO_BEST_PRICE') {
    return candidates
      .filter((c) => c.inStock)
      .sort((a, b) => a.costCents - b.costCents || a.priority - b.priority);
  }

  if (mode === 'AUTO_PROVIDER' && order.preferred_provider) {
    return candidates.filter((c) => c.provider === order.preferred_provider);
  }

  if (mode === 'TH_GAMER_QUEUE') {
    return candidates.filter((c) => c.provider === 'TH_GAMER');
  }

  if (mode === 'RAGNER_QUEUE' || mode === 'PRICE_CHECK_DEFAULT_RAGNER') {
    return candidates.filter((c) => c.provider === 'RAGNER');
  }

  return candidates;
}

async function attemptSingleProviderDispatch(
  candidate: CandidateMapping,
  order: any,
  playerId: string
): Promise<{
  ok: boolean;
  failoverEligible: boolean;
  providerOrderId?: string;
  providerStatus?: string;
  nextOrderStatus?: 'QUEUED' | 'COMPLETED';
  costCents?: number;
  refundedCents?: number;
  deliveryCodes?: string[];
  errorMessage?: string;
}> {
  const keys = getProviderKeys();
  const isRedeemOrder = playerId === 'REDEEM_CODE' || order.requires_player_id === false;
  if (candidate.provider === 'TH_GAMER') {
    if (!keys.thApiKey) {
      return { ok: false, failoverEligible: true, errorMessage: 'TH Gamers key is not set on server.' };
    }
    const thBody: Record<string, unknown> = {
      pid: candidate.externalSkuOrPid,
      trxid: order.order_code,
    };
    if (!isRedeemOrder) thBody.userId = playerId;

    const r = await thProxyService.thGamersRequestJson(
      '/orders',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-API-Key': keys.thApiKey },
        body: JSON.stringify(thBody),
      },
      15000,
      { isOrderPlacement: true }
    );
    const b = r.data || {};
    if (b.orderCreated) {
      const codes: string[] = [];
      if (Array.isArray(b.codes)) codes.push(...b.codes.map(String).filter(Boolean));
      else if (b.code || b.pin || b.voucher) codes.push(String(b.code || b.pin || b.voucher));
      return {
        ok: true,
        failoverEligible: false,
        providerOrderId: String(b.orderId),
        providerStatus: String(b.status || 'processing'),
        nextOrderStatus: b.status === 'completed' ? 'COMPLETED' : 'QUEUED',
        costCents: toCents(b.amountUsd ?? candidate.costCents / 100),
        deliveryCodes: codes,
      };
    }
    const errText = String(b.error || b.message || `TH HTTP ${r.status}`);
    const isProxyHold =
      r.errorCode === 'NEEDS_WHITELIST' ||
      r.errorCode === 'DEGRADED_NO_PROXY' ||
      r.errorCode === 'PENDING_PROXY' ||
      Boolean(r.transportError);
    if (isProxyHold) {
      await thProxyService.enqueueManualOrderIfNeeded({
        orderId: order.id,
        orderCode: order.order_code,
        idempotencyKey: order.client_request_id || `${order.id}:TH_GAMER`,
        reasonCode: r.errorCode || `HTTP_${r.status}`,
      });
    }
    const failoverEligible =
      isProxyHold ||
      r.status === 409 ||
      errText.includes('STOCK') ||
      errText.includes('DISABLED') ||
      errText.includes('BALANCE');
    return { ok: false, failoverEligible, errorMessage: errText };
  }

  if (candidate.provider === 'GORIB') {
    if (!keys.goribApiKey) {
      return { ok: false, failoverEligible: true, errorMessage: 'GORIB key is not set on server.' };
    }
    const r = await fetchJsonWithTimeout(
      `${keys.goribBaseUrl}/api/v2/orders`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-API-Key': keys.goribApiKey,
          'Idempotency-Key': order.order_code,
        },
        body: JSON.stringify({
          sku: candidate.externalSkuOrPid,
          quantity: 1,
          fields: isRedeemOrder ? {} : { player_id: playerId },
        }),
      },
      15000
    );
    const d = r.data?.data || r.data || {};
    if (r.status >= 200 && r.status < 300 && (d.order_id || d.id || r.data?.success)) {
      const gStatus = String(d.status || 'processing').toLowerCase();
      const codes: string[] = [];
      if (gStatus === 'partial' && Array.isArray(d.items)) {
        for (const it of d.items) {
          if (String(it.status).toLowerCase() === 'done') {
            if (Array.isArray(it.codes)) codes.push(...it.codes.map(String).filter(Boolean));
            else if (it.code || it.voucher || it.pin) codes.push(String(it.code || it.voucher || it.pin));
          }
        }
      } else if (Array.isArray(d.codes)) {
        codes.push(...d.codes.map(String).filter(Boolean));
      } else if (d.code || d.voucher || d.pin) {
        codes.push(String(d.code || d.voucher || d.pin));
      }
      const refundedCents = toCents(d.refunded_usd || 0);
      return {
        ok: true,
        failoverEligible: false,
        providerOrderId: String(d.order_id || d.id),
        providerStatus: gStatus,
        nextOrderStatus:
          gStatus === 'completed' || gStatus === 'done' || gStatus === 'partial' ? 'COMPLETED' : 'QUEUED',
        costCents: toCents(d.total_price_usd ?? d.unit_price_usd ?? candidate.costCents / 100),
        refundedCents,
        deliveryCodes: codes,
      };
    }
    const codeStr = String(r.data?.error?.code || r.data?.message || `GORIB HTTP ${r.status}`);
    const failoverEligible =
      r.status === 409 ||
      r.status === 402 ||
      codeStr.includes('OUT_OF_STOCK') ||
      codeStr.includes('INSUFFICIENT') ||
      codeStr.includes('UNAVAILABLE');
    return { ok: false, failoverEligible, errorMessage: codeStr };
  }

  // RAGNER
  if (!keys.ragnerApiKey) {
    return { ok: false, failoverEligible: true, errorMessage: 'Ragner key is not set on server.' };
  }
  const numericPid = Number(candidate.externalSkuOrPid);
  if (!Number.isInteger(numericPid) || numericPid <= 0) {
    return { ok: false, failoverEligible: false, errorMessage: 'Invalid numeric Ragner product_id.' };
  }

  const callbackUrl = env.appUrl.startsWith('https://') ? `${env.appUrl}/api/v1/webhooks/ragner` : undefined;
  const r = await fetchJsonWithTimeout(
    `${keys.ragnerBaseUrl}/order`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-API-KEY': keys.ragnerApiKey,
        'X-Idempotency-Key': order.order_code,
      },
      body: JSON.stringify({
        product_id: numericPid,
        qty: 1,
        ...(isRedeemOrder ? {} : { player_id: playerId }),
        ...(callbackUrl ? { callback_url: callbackUrl, callback_mode: 'events' } : {}),
      }),
    },
    15000
  );

  if (r.status >= 200 && r.status < 300 && r.data?.success) {
    const rd = r.data.data || {};
    const codes: string[] = [];
    if (Array.isArray(rd.codes)) codes.push(...rd.codes.map(String).filter(Boolean));
    else if (Array.isArray(rd.serials)) codes.push(...rd.serials.map(String).filter(Boolean));
    else if (rd.code || rd.pin || rd.voucher) codes.push(String(rd.code || rd.pin || rd.voucher));
    return {
      ok: true,
      failoverEligible: false,
      providerOrderId: String(rd.order_id),
      providerStatus: String(rd.status || 'PENDING'),
      nextOrderStatus: rd.status === 'COMPLETED' ? 'COMPLETED' : 'QUEUED',
      costCents: toCents(rd.price ?? candidate.costCents / 100),
      deliveryCodes: codes,
    };
  }

  const errCode = String(r.data?.error?.code || '');
  const failoverEligible =
    r.status === 409 ||
    errCode === 'OUT_OF_STOCK' ||
    errCode === 'INSUFFICIENT_FUNDS' ||
    errCode === 'REGION_NOT_AVAILABLE';
  return {
    ok: false,
    failoverEligible,
    errorMessage: r.data?.error?.message || `Ragner HTTP ${r.status}`,
  };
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
  message: string;
}> {
  if (activeDispatchLocks.has(orderId)) {
    return { ok: false, message: 'Order dispatch is already in progress.' };
  }
  activeDispatchLocks.add(orderId);
  try {
    return await _dispatchOrderToProviderUnlocked(orderId, adminId, forceOverride);
  } finally {
    activeDispatchLocks.delete(orderId);
  }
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
  message: string;
}> {
  const order = await store.findOrderById(orderId);

  if (!order) {
    return { ok: false, message: 'Order not found.' };
  }
  if (order.payment_status !== 'APPROVED') {
    return { ok: false, message: 'Order payment must be approved before dispatch.' };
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

  // Atomically claim this order before calling any upstream supplier API so concurrent clicks cannot double-dispatch
  const claimed = await store.claimOrderForDispatch(order.id);
  if (!claimed) {
    return {
      ok: false,
      message: 'This order is already being dispatched or is no longer eligible for dispatch.',
    };
  }

  let recordedProviderOrder = false;
  try {
    const candidates = await getOrderedCandidates(order);
  if (candidates.length === 0) {
    const now = new Date().toISOString();
    await store.recordOrderMoveToManual(
      order.id,
      JSON.stringify([]),
      encrypt('No supplier linked — routed to manual processing.'),
      now
    );
    await store.createOrderMessage({
      id: uuidv4(),
      orderId: order.id,
      senderRole: 'SYSTEM',
      senderId: 'SYSTEM',
      message: 'Your order is being handled manually by our team. We will update you shortly.',
      now,
    });
    return {
      ok: false,
      movedToManual: true,
      message: 'No supplier linked for this item — moved to Manual Processing.',
    };
  }

  // Check live balances once before automatic dispatch to enforce low-balance fallback
  const liveBalances = await getProviderBalances().catch(() => null);
  const balanceMap: Record<ProviderCode, { balanceCents: number | null; lowBalance: boolean }> = {
    RAGNER: {
      balanceCents: liveBalances?.ragner.balanceCents ?? null,
      lowBalance: Boolean(liveBalances?.ragner.lowBalance),
    },
    TH_GAMER: {
      balanceCents: liveBalances?.th.balanceCents ?? null,
      lowBalance: Boolean(liveBalances?.th.lowBalance),
    },
    GORIB: {
      balanceCents: liveBalances?.gorib.balanceCents ?? null,
      lowBalance: Boolean(liveBalances?.gorib.lowBalance),
    },
  };

  const playerId = safeDecrypt(order.player_id_enc);
  const attempts: Array<{ provider: string; sku: string; error: string }> = [];
  let sawPriceLock = false;
  let sawOutOfStock = false;
  let sawLowBalance = false;

  for (const candidate of candidates) {
    // 1. Auto-fallback if item went out of stock after order
    if (!forceOverride && !candidate.inStock) {
      sawOutOfStock = true;
      attempts.push({
        provider: candidate.provider,
        sku: candidate.externalSkuOrPid,
        error: 'Item out of stock — falling back to next supplier or manual processing.',
      });
      continue;
    }

    // 2. Auto-fallback ONLY if supplier balance cannot actually cover this item cost
    // (lowBalance is a dashboard warning threshold and must NOT block affordable orders like $1.46 >= $0.88)
    const balInfo = balanceMap[candidate.provider];
    const cannotAfford =
      balInfo.balanceCents !== null &&
      ((candidate.costCents > 0 && balInfo.balanceCents < candidate.costCents) ||
        (candidate.costCents <= 0 && balInfo.balanceCents <= 0));
    if (!forceOverride && cannotAfford) {
      sawLowBalance = true;
      const costNote = candidate.costCents > 0 ? ` < $${(candidate.costCents / 100).toFixed(2)} cost` : '';
      attempts.push({
        provider: candidate.provider,
        sku: candidate.externalSkuOrPid,
        error: `Insufficient supplier balance ($${(balInfo.balanceCents! / 100).toFixed(2)}${costNote}) — falling back.`,
      });
      continue;
    }

    // 3. Profit lock safety ceiling
    const minMargin = Number(order.min_margin_cents || 0);
    if (!forceOverride && candidate.costCents > 0 && candidate.costCents > order.unit_price_snapshot - minMargin) {
      sawPriceLock = true;
      attempts.push({
        provider: candidate.provider,
        sku: candidate.externalSkuOrPid,
        error: `Cost $${(candidate.costCents / 100).toFixed(2)} exceeds selling limit $${((order.unit_price_snapshot - minMargin) / 100).toFixed(2)}`,
      });
      continue;
    }

    const res = await attemptSingleProviderDispatch(candidate, order, playerId);
    const now = new Date().toISOString();

    if (res.ok) {
      const deliveryEnc =
        res.deliveryCodes && res.deliveryCodes.length > 0 ? encrypt(JSON.stringify(res.deliveryCodes)) : null;
      const refunded = res.refundedCents || 0;

      await store.recordOrderDispatchSuccess({
        orderId: order.id,
        providerUsed: candidate.provider,
        providerOrderId: res.providerOrderId || null,
        providerStatus: res.providerStatus || null,
        providerCostUsd: res.costCents ?? candidate.costCents,
        refundedUsd: refunded,
        orderStatus: res.nextOrderStatus || 'QUEUED',
        deliveryCodesEnc: deliveryEnc,
        failoverAttemptsJson: attempts.length > 0 ? JSON.stringify(attempts) : null,
        now,
      });
      recordedProviderOrder = true;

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
          status: res.providerStatus,
          refundedCents: refunded,
          failoverCount: attempts.length,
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

    if ((res.errorMessage || '').toUpperCase().includes('STOCK')) sawOutOfStock = true;
    if ((res.errorMessage || '').toUpperCase().includes('BALANCE') || (res.errorMessage || '').toUpperCase().includes('FUND')) {
      sawLowBalance = true;
    }

    attempts.push({
      provider: candidate.provider,
      sku: candidate.externalSkuOrPid,
      error: res.errorMessage || 'Dispatch rejected',
    });

    if (!res.failoverEligible) {
      break;
    }
  }

  // Fallback to MANUAL_DASHBOARD if all candidates failed, went out of stock, low balance, or hit price lock
  const now = new Date().toISOString();
  const reason = attempts.map((a) => `${a.provider}: ${a.error}`).join(' | ');
  await store.recordOrderMoveToManual(
    order.id,
    JSON.stringify(attempts),
    encrypt(`Auto fallback to manual: ${reason}`),
    now
  );

  // Customer-safe system message (zero supplier/API jargon)
  await store.createOrderMessage({
    id: uuidv4(),
    orderId: order.id,
    senderRole: 'SYSTEM',
    senderId: 'SYSTEM',
    message: 'Your order has been queued for manual processing by our team. We will send updates here shortly.',
    now,
  });

  await logAudit({
    actorType: 'SYSTEM',
    actorId: adminId,
    action: sawLowBalance
      ? 'LOW_BALANCE_FALLBACK_MANUAL'
      : sawOutOfStock
        ? 'OUT_OF_STOCK_FALLBACK_MANUAL'
        : sawPriceLock
          ? 'PRICE_LOCK_TRIGGERED'
          : 'AUTO_FAILOVER_TO_MANUAL',
    entityType: 'Order',
    entityId: order.id,
    metadata: { attempts },
  });

  return {
    ok: false,
    movedToManual: true,
    priceLocked: sawPriceLock,
    message: `Moved to Manual Processing: ${reason}`,
  };
  } finally {
    if (!recordedProviderOrder) {
      await store.releaseOrderDispatchClaim(order.id).catch(() => undefined);
    }
  }
}

export async function syncProviderOrderStatus(orderId: string, adminId: string): Promise<{
  ok: boolean;
  status?: string;
  message: string;
}> {
  const order = await store.findOrderById(orderId);
  if (!order || !order.provider_order_id) {
    return { ok: false, message: 'Order has not been dispatched to an upstream provider yet.' };
  }

  const provider: ProviderCode =
    order.provider_used || (order.routing_target === 'TH_GAMER_QUEUE' ? 'TH_GAMER' : 'RAGNER');
  const now = new Date().toISOString();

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
      const deliveryEnc = thCodes.length > 0 ? encrypt(JSON.stringify(thCodes)) : null;
      if (nextOrderStatus === 'CANCELLED' && order.order_status !== 'CANCELLED' && order.order_status !== 'COMPLETED') {
        await store.recordOrderSyncUpdate({
          orderId: order.id,
          providerStatus: pStatus,
          orderStatus: order.order_status,
          deliveryCodesEnc: deliveryEnc,
          now,
        });
        await store.updateOrderStatusAtomic(order.id, 'CANCELLED', `Cancelled by TH Gamers sync (${pStatus})`, adminId);
      } else {
        await store.recordOrderSyncUpdate({
          orderId: order.id,
          providerStatus: pStatus,
          orderStatus: nextOrderStatus,
          deliveryCodesEnc: deliveryEnc,
          now,
        });
      }

      await logAudit({
        actorType: adminId.startsWith('SYSTEM_') ? 'SYSTEM' : 'ADMIN',
        actorId: adminId,
        action: 'ORDER_PROVIDER_SYNCED',
        entityType: 'Order',
        entityId: order.id,
        metadata: { provider, providerStatus: pStatus, orderStatus: nextOrderStatus },
      });
      return { ok: true, status: nextOrderStatus, message: `TH Gamers status: ${pStatus}` };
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
      const codes: string[] = [];
      if (gStatus === 'partial' && Array.isArray(d.items)) {
        for (const it of d.items) {
          if (String(it.status).toLowerCase() === 'done') {
            if (Array.isArray(it.codes)) codes.push(...it.codes.map(String).filter(Boolean));
            else if (it.code || it.voucher || it.pin) codes.push(String(it.code || it.voucher || it.pin));
          }
        }
      } else if (Array.isArray(d.codes)) {
        codes.push(...d.codes.map(String).filter(Boolean));
      } else if (d.code || d.voucher || d.pin) {
        codes.push(String(d.code || d.voucher || d.pin));
      }
      const nextOrderStatus =
        gStatus === 'completed' || gStatus === 'done' || gStatus === 'partial'
          ? 'COMPLETED'
          : gStatus === 'failed' || gStatus === 'cancelled'
            ? 'CANCELLED'
            : 'QUEUED';
      const refunded = toCents(d.refunded_usd || 0);
      const deliveryEnc = codes.length > 0 ? encrypt(JSON.stringify(codes)) : null;

      if (nextOrderStatus === 'CANCELLED' && order.order_status !== 'CANCELLED' && order.order_status !== 'COMPLETED') {
        await store.recordOrderSyncUpdate({
          orderId: order.id,
          providerStatus: gStatus,
          orderStatus: order.order_status,
          deliveryCodesEnc: deliveryEnc,
          now,
        });
        await store.updateOrderStatusAtomic(order.id, 'CANCELLED', `Cancelled by GORIB sync (${gStatus})`, adminId);
      } else {
        await store.recordOrderSyncUpdate({
          orderId: order.id,
          providerStatus: gStatus,
          orderStatus: nextOrderStatus,
          refundedUsd: refunded,
          deliveryCodesEnc: deliveryEnc,
          now,
        });

        if (refunded > 0 && order.refunded_usd === 0) {
          await store.applyPartialRefund(order, refunded, adminId);
        }
      }

      await logAudit({
        actorType: adminId.startsWith('SYSTEM_') ? 'SYSTEM' : 'ADMIN',
        actorId: adminId,
        action: 'ORDER_PROVIDER_SYNCED',
        entityType: 'Order',
        entityId: order.id,
        metadata: { provider, providerStatus: gStatus, orderStatus: nextOrderStatus, refundedCents: refunded },
      });
      return { ok: true, status: nextOrderStatus, message: `GORIB status: ${gStatus}` };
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
    const rd = r.data.data || {};
    const ragnerCodes: string[] = [];
    if (Array.isArray(rd.delivery)) ragnerCodes.push(...rd.delivery.map(String).filter(Boolean));
    else if (Array.isArray(rd.codes)) ragnerCodes.push(...rd.codes.map(String).filter(Boolean));
    else if (Array.isArray(rd.serials)) ragnerCodes.push(...rd.serials.map(String).filter(Boolean));
    else if (rd.code || rd.pin || rd.voucher) ragnerCodes.push(String(rd.code || rd.pin || rd.voucher));
    const deliveryEnc = ragnerCodes.length > 0 ? encrypt(JSON.stringify(ragnerCodes)) : null;
    if (nextOrderStatus === 'CANCELLED' && order.order_status !== 'CANCELLED' && order.order_status !== 'COMPLETED') {
      await store.recordOrderSyncUpdate({
        orderId: order.id,
        providerStatus: pStatus,
        orderStatus: order.order_status,
        deliveryCodesEnc: deliveryEnc,
        now,
      });
      await store.updateOrderStatusAtomic(order.id, 'CANCELLED', `Cancelled by Ragner sync (${pStatus})`, adminId);
    } else {
      await store.recordOrderSyncUpdate({
        orderId: order.id,
        providerStatus: pStatus,
        orderStatus: nextOrderStatus,
        deliveryCodesEnc: deliveryEnc,
        now,
      });
    }

    await logAudit({
      actorType: adminId.startsWith('SYSTEM_') ? 'SYSTEM' : 'ADMIN',
      actorId: adminId,
      action: 'ORDER_PROVIDER_SYNCED',
      entityType: 'Order',
      entityId: order.id,
      metadata: { provider: 'RAGNER', providerStatus: pStatus, orderStatus: nextOrderStatus },
    });
    return { ok: true, status: nextOrderStatus, message: `Ragner status: ${pStatus}` };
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
  const keys = getProviderKeys();
  if (!keys.ragnerApiKey) {
    return { status: 503, body: { error: 'Ragner key is not set on server' } };
  }
  const base = `${keys.ragnerBaseUrl}/order/${encodeURIComponent(providerOrderId)}/qr-login`;

  if (action === 'preview') {
    const v = encodeURIComponent(opts.version || '1');
    const res = await fetch(`${base}/preview?v=${v}`, {
      headers: { 'X-API-KEY': keys.ragnerApiKey },
    });
    const arrBuf = await res.arrayBuffer();
    return {
      status: res.status,
      contentType: res.headers.get('content-type') || 'image/jpeg',
      body: Buffer.from(arrBuf),
    };
  }

  const endpoint =
    action === 'status'
      ? `${base}/status`
      : action === 'scanned'
        ? `${base}/scanned`
        : action === 'new-qr'
          ? `${base}/new-qr`
          : `${base}/otp`;

  const r = await fetchJsonWithTimeout(
    endpoint,
    {
      method: action === 'status' ? 'GET' : 'POST',
      headers: {
        'X-API-KEY': keys.ragnerApiKey,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      ...(action === 'otp' ? { body: JSON.stringify({ otp: opts.otp || '' }) } : {}),
    },
    10000
  );
  return { status: r.status, body: r.data };
}
