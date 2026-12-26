import { v4 as uuidv4 } from 'uuid';
import {
  ApiSpendLogModel,
  isMongooseConnected,
  OrderModel,
  ProviderRateStateModel,
} from '../db/mongoose.ts';
import type { ProviderCode } from '../utils/routing.ts';

export type ApiSpendProvider = 'RAGNER' | 'GORIB' | 'TH_GAMERS';
export type ApiSpendKind = 'DISPATCH' | 'REFUND' | 'RECONCILE' | 'DIFF_ALLOCATION' | 'TOP_UP';
export type ApiSpendCostSource = 'supplier_response' | 'balance_diff' | 'pack_snapshot' | 'manual_entry';
export type ApiSpendUsageCategory =
  | 'MANUAL_ORDER'
  | 'RETRY_OR_CONFLICT'
  | 'FEE_OR_SLIPPAGE'
  | 'EXTERNAL_TRANSFER'
  | 'OTHER';
export type ApiSpendRange = 'today' | '7d' | '30d' | 'all';

export const API_SPEND_PROVIDERS: readonly ApiSpendProvider[] = [
  'RAGNER',
  'GORIB',
  'TH_GAMERS',
] as const;

export interface ApiSpendEntryInput {
  provider: ApiSpendProvider | ProviderCode;
  orderId?: string | null;
  orderRef?: string;
  itemId?: string | null;
  idempotencyKey?: string;
  kind: ApiSpendKind;
  costSource: ApiSpendCostSource;
  amountUsd: number;
  ratePkrPerUsd?: number | null;
  balanceBeforeUsd?: number | null;
  balanceAfterUsd?: number | null;
  varianceUsd?: number | null;
  usageCategory?: ApiSpendUsageCategory | null;
  note?: string;
  actorId?: string;
  createdAt?: string;
}

export interface ApiSpendEntryRecord {
  id: string;
  provider: ApiSpendProvider;
  orderId: string | null;
  orderRef: string;
  itemId: string | null;
  kind: ApiSpendKind;
  costSource: ApiSpendCostSource;
  amountUsd: number;
  ratePkrPerUsd: number | null;
  balanceBeforeUsd: number | null;
  balanceAfterUsd: number | null;
  varianceUsd: number | null;
  usageCategory: ApiSpendUsageCategory | null;
  note: string;
  actorId: string;
  createdAt: string;
}

export interface ProviderSpendSnapshot {
  provider: ApiSpendProvider;
  latestBalanceUsd: number | null;
  lastCheckedAt: string | null;
  balanceSource: 'checkpoint' | 'live' | 'ledger' | 'none';
  checkpointId: string | null;
  checkpointBalanceUsd: number | null;
  checkpointAt: string | null;
  loggedSpendSinceCheckpointUsd: number;
  topUpSinceCheckpointUsd: number;
  allocatedDiffSinceCheckpointUsd: number;
  expectedBalanceUsd: number | null;
  rawVarianceUsd: number | null;
  varianceUsd: number | null;
  periodSpendUsd: number;
  periodRefundUsd: number;
  periodTopUpUsd: number;
  periodEntryCount: number;
  trackedBalanceUsd: number | null;
  avgRatePkrPerUsd: number | null;
  lastTopUpRatePkr: number | null;
  lastTopUpAt: string | null;
}

export interface ApiSpendSummaryResponse {
  range: ApiSpendRange;
  providerFilter: ApiSpendProvider | 'ALL';
  totalSpendUsd: number;
  totalRefundUsd: number;
  netSpendUsd: number;
  totalAllocatedDiffUsd: number;
  totalVarianceUsd: number;
  providers: ProviderSpendSnapshot[];
  entries: ApiSpendEntryRecord[];
  generatedAt: string;
}

export interface LiveProviderBalanceHint {
  provider: ApiSpendProvider;
  balanceUsd: number | null;
  lastCheckedAt: string | null;
  syncStatus?: 'ok' | 'error';
  lastError?: string | null;
  currency?: string;
  configured?: boolean;
}

export interface ProviderRateStateRecord {
  provider: ApiSpendProvider;
  trackedBalanceUsd: number;
  avgRatePkrPerUsd: number | null;
  lastTopUpRatePkr: number | null;
  lastTopUpAt: string | null;
  updatedAt: string;
}

function round4(n: number): number {
  return Math.round((Number(n || 0) + Number.EPSILON) * 10000) / 10000;
}

function round2(n: number): number {
  return Math.round((Number(n || 0) + Number.EPSILON) * 100) / 100;
}

export function normalizeSpendProvider(code: string | null | undefined): ApiSpendProvider {
  const upper = String(code || '').trim().toUpperCase();
  if (upper === 'GORIB') return 'GORIB';
  if (upper === 'TH_GAMER' || upper === 'TH_GAMERS') return 'TH_GAMERS';
  return 'RAGNER';
}

function normalizeOptionalSpendProvider(code: string | null | undefined): ApiSpendProvider | null {
  const upper = String(code || '').trim().toUpperCase();
  if (!upper) return null;
  if (upper === 'GORIB') return 'GORIB';
  if (upper === 'TH_GAMER' || upper === 'TH_GAMERS') return 'TH_GAMERS';
  if (upper === 'RAGNER') return 'RAGNER';
  return null;
}

function formatDoc(d: any): ApiSpendEntryRecord {
  return {
    id: String(d._id),
    provider: d.provider as ApiSpendProvider,
    orderId: d.orderId || null,
    orderRef: String(d.orderRef || ''),
    itemId: d.itemId || null,
    kind: d.kind as ApiSpendKind,
    costSource: d.costSource as ApiSpendCostSource,
    amountUsd: round4(Number(d.amountUsd || 0)),
    ratePkrPerUsd:
      typeof d.ratePkrPerUsd === 'number' && Number.isFinite(d.ratePkrPerUsd)
        ? round2(d.ratePkrPerUsd)
        : null,
    balanceBeforeUsd:
      typeof d.balanceBeforeUsd === 'number' && Number.isFinite(d.balanceBeforeUsd)
        ? round4(d.balanceBeforeUsd)
        : null,
    balanceAfterUsd:
      typeof d.balanceAfterUsd === 'number' && Number.isFinite(d.balanceAfterUsd)
        ? round4(d.balanceAfterUsd)
        : null,
    varianceUsd:
      typeof d.varianceUsd === 'number' && Number.isFinite(d.varianceUsd)
        ? round4(d.varianceUsd)
        : null,
    usageCategory: (d.usageCategory || null) as ApiSpendUsageCategory | null,
    note: String(d.note || ''),
    actorId: String(d.actorId || 'SYSTEM'),
    createdAt: String(d.createdAt || ''),
  };
}

function getRangeStartIso(range: ApiSpendRange): string | null {
  const now = new Date();
  if (range === 'today') {
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
  }
  if (range === '7d') {
    return new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();
  }
  if (range === '30d') {
    return new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString();
  }
  return null;
}

/**
 * Computes weighted-average USDT load rate in PKR for a provider.
 * If prevBalanceUsd <= 0 (or no previous rate is set), the new rate replaces it directly.
 */
export function computeWeightedAvgRatePkr(params: {
  prevBalanceUsd: number;
  prevAvgRatePkr: number | null;
  amountUsd: number;
  ratePkrPerUsd: number;
}): number {
  const prevBal = Math.max(0, Number(params.prevBalanceUsd || 0));
  const prevRate =
    typeof params.prevAvgRatePkr === 'number' &&
    Number.isFinite(params.prevAvgRatePkr) &&
    params.prevAvgRatePkr > 0
      ? params.prevAvgRatePkr
      : 0;
  const addAmt = Math.max(0, Number(params.amountUsd || 0));
  const addRate = Number(params.ratePkrPerUsd || 0);

  if (addAmt <= 0 || addRate <= 0) return round2(prevRate || addRate);
  if (prevBal <= 0 || prevRate <= 0) return round2(addRate);
  return round2((prevBal * prevRate + addAmt * addRate) / (prevBal + addAmt));
}

/**
 * Non-blocking rate lookup for NEW orders only.
 * NEVER throws; falls back cleanly to global usdToPkrRate if DB or provider rate is absent.
 */
export async function getEffectiveProviderUsdRate(
  providerCode: string | null | undefined,
  fallbackGlobalRate: number
): Promise<number> {
  const safeFallback = round2(Math.max(0, Number(fallbackGlobalRate || 0)));
  const provider = normalizeOptionalSpendProvider(providerCode);
  if (!provider || !isMongooseConnected()) return safeFallback;

  try {
    const state = (await ProviderRateStateModel.findById(provider)
      .select({ avgRatePkrPerUsd: 1 })
      .lean()) as any;
    const avg = Number(state?.avgRatePkrPerUsd);
    if (Number.isFinite(avg) && avg > 0) {
      return round2(avg);
    }
  } catch {
    // Non-blocking fallback
  }
  return safeFallback;
}

/**
 * Non-blocking, fire-and-forget spend log writer.
 * NEVER throws, blocks order dispatch, or fails DB transactions.
 */
export function logApiSpendFireAndForget(input: ApiSpendEntryInput): void {
  const amountUsd = Number(input.amountUsd);
  if (!Number.isFinite(amountUsd) || amountUsd === 0) return;

  void (async () => {
    try {
      if (!isMongooseConnected()) return;
      const provider = normalizeSpendProvider(input.provider);
      const now = input.createdAt || new Date().toISOString();
      const doc: Record<string, unknown> = {
        _id: uuidv4(),
        provider,
        orderId: input.orderId || null,
        orderRef: String(input.orderRef || '').slice(0, 120),
        itemId: input.itemId || null,
        kind: input.kind,
        costSource: input.costSource,
        amountUsd: round4(amountUsd),
        ratePkrPerUsd:
          typeof input.ratePkrPerUsd === 'number' && Number.isFinite(input.ratePkrPerUsd)
            ? round2(input.ratePkrPerUsd)
            : null,
        balanceBeforeUsd:
          typeof input.balanceBeforeUsd === 'number' && Number.isFinite(input.balanceBeforeUsd)
            ? round4(input.balanceBeforeUsd)
            : null,
        balanceAfterUsd:
          typeof input.balanceAfterUsd === 'number' && Number.isFinite(input.balanceAfterUsd)
            ? round4(input.balanceAfterUsd)
            : null,
        varianceUsd:
          typeof input.varianceUsd === 'number' && Number.isFinite(input.varianceUsd)
            ? round4(input.varianceUsd)
            : null,
        usageCategory: input.usageCategory || null,
        note: String(input.note || '').slice(0, 240),
        actorId: String(input.actorId || 'SYSTEM').slice(0, 80),
        createdAt: now,
      };
      if (input.idempotencyKey && input.idempotencyKey.trim()) {
        doc.idempotencyKey = input.idempotencyKey.trim().slice(0, 180);
      }
      await ApiSpendLogModel.create(doc);

      // Keep trackedBalanceUsd softly updated after real dispatch/refund spends so the
      // next weighted-average USDT top-up uses the accurate remaining balance.
      if (input.kind === 'DISPATCH' || input.kind === 'REFUND') {
        if (typeof input.balanceAfterUsd === 'number' && Number.isFinite(input.balanceAfterUsd)) {
          await ProviderRateStateModel.updateOne(
            { _id: provider },
            {
              $set: { trackedBalanceUsd: Math.max(0, round4(input.balanceAfterUsd)), updatedAt: now },
              $setOnInsert: { avgRatePkrPerUsd: null, lastTopUpRatePkr: null, lastTopUpAt: null },
            },
            { upsert: true }
          );
        } else {
          const existing = (await ProviderRateStateModel.findById(provider).lean()) as any;
          if (existing) {
            const nextBal = Math.max(0, round4(Number(existing.trackedBalanceUsd || 0) - amountUsd));
            await ProviderRateStateModel.updateOne(
              { _id: provider },
              { $set: { trackedBalanceUsd: nextBal, updatedAt: now } }
            );
          }
        }
      }
    } catch (err: any) {
      if (err?.code === 11000) return; // Idempotent duplicate — ignore cleanly
      console.warn('[api-spend] Failed to write spend log:', err?.message || err);
    }
  })();
}

async function computeProviderPosition(
  provider: ApiSpendProvider,
  liveHint: LiveProviderBalanceHint | undefined,
  rangeStartIso: string | null
): Promise<ProviderSpendSnapshot> {
  const [latestCheckpoint, latestBalanceEntry, rateState, periodAgg] = await Promise.all([
    ApiSpendLogModel.findOne({ provider, kind: 'RECONCILE' })
      .sort({ createdAt: -1 })
      .lean() as Promise<any>,
    ApiSpendLogModel.findOne({ provider, balanceAfterUsd: { $ne: null } })
      .sort({ createdAt: -1 })
      .lean() as Promise<any>,
    ProviderRateStateModel.findById(provider).lean() as Promise<any>,
    ApiSpendLogModel.aggregate([
      { $match: rangeStartIso ? { provider, createdAt: { $gte: rangeStartIso } } : { provider } },
      {
        $group: {
          _id: '$kind',
          total: { $sum: '$amountUsd' },
          count: { $sum: 1 },
        },
      },
    ]) as Promise<Array<{ _id: string; total: number; count: number }>>,
  ]);

  let periodSpendUsd = 0;
  let periodRefundUsd = 0;
  let periodTopUpUsd = 0;
  let periodEntryCount = 0;
  for (const row of periodAgg) {
    periodEntryCount += Number(row.count || 0);
    if (row._id === 'DISPATCH') periodSpendUsd += Number(row.total || 0);
    if (row._id === 'REFUND') periodRefundUsd += Math.abs(Number(row.total || 0));
    if (row._id === 'TOP_UP') periodTopUpUsd += Math.max(0, Number(row.total || 0));
  }

  // Always prefer the newer source between the latest persisted DB balanceAfterUsd
  // (from RECONCILE / TOP_UP / DIFF_ALLOCATION / DISPATCH) and the in-memory live balance cache,
  // so saving a checkpoint or top-up NEVER gets masked by a stale cached provider balance.
  const hasPersistedBalance =
    latestBalanceEntry &&
    typeof latestBalanceEntry.balanceAfterUsd === 'number' &&
    Number.isFinite(latestBalanceEntry.balanceAfterUsd);
  const persistedAt = hasPersistedBalance ? String(latestBalanceEntry.createdAt || '') : '';

  const hasLiveBalance =
    liveHint &&
    typeof liveHint.balanceUsd === 'number' &&
    Number.isFinite(liveHint.balanceUsd);
  const liveAt = hasLiveBalance ? String(liveHint?.lastCheckedAt || '') : '';

  let latestBalanceUsd: number | null = null;
  let lastCheckedAt: string | null = null;
  let balanceSource: 'checkpoint' | 'live' | 'ledger' | 'none' = 'none';

  const persistedIsNewer =
    hasPersistedBalance && (!hasLiveBalance || !liveAt || persistedAt >= liveAt);

  if (persistedIsNewer) {
    latestBalanceUsd = round4(Number(latestBalanceEntry.balanceAfterUsd));
    lastCheckedAt = persistedAt || null;
    balanceSource = latestBalanceEntry.kind === 'RECONCILE' ? 'checkpoint' : 'ledger';
  } else if (hasLiveBalance) {
    latestBalanceUsd = round4(Number(liveHint!.balanceUsd));
    lastCheckedAt = liveAt || null;
    balanceSource = 'live';
  }

  let loggedSpendSinceCheckpointUsd = 0;
  let topUpSinceCheckpointUsd = 0;
  let allocatedDiffSinceCheckpointUsd = 0;
  let expectedBalanceUsd: number | null = null;
  let rawVarianceUsd: number | null = null;
  let varianceUsd: number | null = null;

  if (latestCheckpoint && typeof latestCheckpoint.balanceAfterUsd === 'number') {
    const sinceAgg = (await ApiSpendLogModel.aggregate([
      {
        $match: {
          provider,
          createdAt: { $gt: String(latestCheckpoint.createdAt) },
          kind: { $in: ['DISPATCH', 'REFUND', 'DIFF_ALLOCATION', 'TOP_UP'] },
        },
      },
      {
        $group: {
          _id: '$kind',
          total: { $sum: '$amountUsd' },
        },
      },
    ])) as Array<{ _id: string; total: number }>;

    for (const row of sinceAgg) {
      if (row._id === 'DISPATCH' || row._id === 'REFUND') {
        loggedSpendSinceCheckpointUsd += Number(row.total || 0);
      } else if (row._id === 'TOP_UP') {
        topUpSinceCheckpointUsd += Math.max(0, Number(row.total || 0));
      } else if (row._id === 'DIFF_ALLOCATION') {
        allocatedDiffSinceCheckpointUsd += Number(row.total || 0);
      }
    }

    loggedSpendSinceCheckpointUsd = round4(loggedSpendSinceCheckpointUsd);
    topUpSinceCheckpointUsd = round4(topUpSinceCheckpointUsd);
    allocatedDiffSinceCheckpointUsd = round4(allocatedDiffSinceCheckpointUsd);
    expectedBalanceUsd = round4(
      Number(latestCheckpoint.balanceAfterUsd) +
        topUpSinceCheckpointUsd -
        loggedSpendSinceCheckpointUsd
    );

    if (latestBalanceUsd !== null) {
      rawVarianceUsd = round4(expectedBalanceUsd - latestBalanceUsd);
      varianceUsd = round4(rawVarianceUsd - allocatedDiffSinceCheckpointUsd);
    }
  }

  return {
    provider,
    latestBalanceUsd,
    lastCheckedAt,
    balanceSource,
    checkpointId: latestCheckpoint ? String(latestCheckpoint._id) : null,
    checkpointBalanceUsd:
      latestCheckpoint && typeof latestCheckpoint.balanceAfterUsd === 'number'
        ? round4(latestCheckpoint.balanceAfterUsd)
        : null,
    checkpointAt: latestCheckpoint ? String(latestCheckpoint.createdAt) : null,
    loggedSpendSinceCheckpointUsd,
    topUpSinceCheckpointUsd,
    allocatedDiffSinceCheckpointUsd,
    expectedBalanceUsd,
    rawVarianceUsd,
    varianceUsd,
    periodSpendUsd: round4(periodSpendUsd),
    periodRefundUsd: round4(periodRefundUsd),
    periodTopUpUsd: round4(periodTopUpUsd),
    periodEntryCount,
    trackedBalanceUsd:
      rateState && typeof rateState.trackedBalanceUsd === 'number'
        ? round4(rateState.trackedBalanceUsd)
        : null,
    avgRatePkrPerUsd:
      rateState && typeof rateState.avgRatePkrPerUsd === 'number' && rateState.avgRatePkrPerUsd > 0
        ? round2(rateState.avgRatePkrPerUsd)
        : null,
    lastTopUpRatePkr:
      rateState && typeof rateState.lastTopUpRatePkr === 'number' && rateState.lastTopUpRatePkr > 0
        ? round2(rateState.lastTopUpRatePkr)
        : null,
    lastTopUpAt: rateState?.lastTopUpAt ? String(rateState.lastTopUpAt) : null,
  };
}

export async function getApiSpendSummary(
  range: ApiSpendRange,
  providerFilter: ApiSpendProvider | 'ALL',
  liveHints: LiveProviderBalanceHint[]
): Promise<ApiSpendSummaryResponse> {
  if (!isMongooseConnected()) {
    return {
      range,
      providerFilter,
      totalSpendUsd: 0,
      totalRefundUsd: 0,
      netSpendUsd: 0,
      totalAllocatedDiffUsd: 0,
      totalVarianceUsd: 0,
      providers: API_SPEND_PROVIDERS.map((provider) => {
        const hint = liveHints.find((h) => h.provider === provider);
        return {
          provider,
          latestBalanceUsd: hint?.balanceUsd ?? null,
          lastCheckedAt: hint?.lastCheckedAt ?? null,
          balanceSource: hint && typeof hint.balanceUsd === 'number' ? 'live' : 'none',
          checkpointId: null,
          checkpointBalanceUsd: null,
          checkpointAt: null,
          loggedSpendSinceCheckpointUsd: 0,
          topUpSinceCheckpointUsd: 0,
          allocatedDiffSinceCheckpointUsd: 0,
          expectedBalanceUsd: null,
          rawVarianceUsd: null,
          varianceUsd: null,
          periodSpendUsd: 0,
          periodRefundUsd: 0,
          periodTopUpUsd: 0,
          periodEntryCount: 0,
          trackedBalanceUsd: null,
          avgRatePkrPerUsd: null,
          lastTopUpRatePkr: null,
          lastTopUpAt: null,
        };
      }),
      entries: [],
      generatedAt: new Date().toISOString(),
    };
  }

  const rangeStartIso = getRangeStartIso(range);
  const providers = await Promise.all(
    API_SPEND_PROVIDERS.map((provider) =>
      computeProviderPosition(
        provider,
        liveHints.find((h) => h.provider === provider),
        rangeStartIso
      )
    )
  );

  const query: Record<string, unknown> = {};
  if (providerFilter !== 'ALL') query.provider = providerFilter;
  if (rangeStartIso) query.createdAt = { $gte: rangeStartIso };

  const [periodTotalsAgg, recentDocs] = await Promise.all([
    ApiSpendLogModel.aggregate([
      { $match: query },
      {
        $group: {
          _id: '$kind',
          total: { $sum: '$amountUsd' },
        },
      },
    ]),
    ApiSpendLogModel.find(query).sort({ createdAt: -1 }).limit(100).lean(),
  ]);

  let totalSpendUsd = 0;
  let totalRefundUsd = 0;
  let totalAllocatedDiffUsd = 0;
  for (const row of periodTotalsAgg as Array<{ _id: string; total: number }>) {
    if (row._id === 'DISPATCH') totalSpendUsd += Number(row.total || 0);
    if (row._id === 'REFUND') totalRefundUsd += Math.abs(Number(row.total || 0));
    if (row._id === 'DIFF_ALLOCATION') totalAllocatedDiffUsd += Number(row.total || 0);
  }

  const relevantProviders =
    providerFilter === 'ALL' ? providers : providers.filter((p) => p.provider === providerFilter);
  const totalVarianceUsd = round4(
    relevantProviders.reduce((acc, p) => acc + (typeof p.varianceUsd === 'number' ? p.varianceUsd : 0), 0)
  );

  return {
    range,
    providerFilter,
    totalSpendUsd: round4(totalSpendUsd),
    totalRefundUsd: round4(totalRefundUsd),
    netSpendUsd: round4(totalSpendUsd - totalRefundUsd),
    totalAllocatedDiffUsd: round4(totalAllocatedDiffUsd),
    totalVarianceUsd,
    providers,
    entries: (recentDocs as any[]).map(formatDoc),
    generatedAt: new Date().toISOString(),
  };
}

export async function recordBalanceCheckpoint(input: {
  provider: ApiSpendProvider;
  actualBalanceUsd: number;
  usageCategory?: ApiSpendUsageCategory | null;
  orderRef?: string;
  note?: string;
  actorId: string;
}): Promise<ApiSpendEntryRecord> {
  if (!isMongooseConnected()) throw new Error('DB_UNAVAILABLE');
  const now = new Date().toISOString();
  const actualBalanceUsd = round4(input.actualBalanceUsd);

  const prev = await computeProviderPosition(input.provider, undefined, null);
  const balanceBeforeUsd =
    prev.expectedBalanceUsd !== null
      ? prev.expectedBalanceUsd
      : prev.latestBalanceUsd !== null
        ? prev.latestBalanceUsd
        : actualBalanceUsd;
  const rawDelta =
    prev.expectedBalanceUsd !== null
      ? round4(prev.expectedBalanceUsd - actualBalanceUsd - prev.allocatedDiffSinceCheckpointUsd)
      : 0;

  const doc = {
    _id: uuidv4(),
    provider: input.provider,
    orderId: null,
    orderRef: String(input.orderRef || 'CHECKPOINT').slice(0, 120),
    itemId: null,
    kind: 'RECONCILE' as const,
    costSource: 'balance_diff' as const,
    amountUsd: rawDelta,
    ratePkrPerUsd: null,
    balanceBeforeUsd,
    balanceAfterUsd: actualBalanceUsd,
    varianceUsd: rawDelta,
    usageCategory: input.usageCategory || null,
    note: String(input.note || 'Balance checkpoint recorded').slice(0, 240),
    actorId: input.actorId,
    createdAt: now,
  };
  await ApiSpendLogModel.create(doc);

  // Sync trackedBalanceUsd without overwriting existing weighted-average rate
  await ProviderRateStateModel.updateOne(
    { _id: input.provider },
    {
      $set: { trackedBalanceUsd: actualBalanceUsd, updatedAt: now },
      $setOnInsert: { avgRatePkrPerUsd: null, lastTopUpRatePkr: null, lastTopUpAt: null },
    },
    { upsert: true }
  );

  return formatDoc(doc);
}

export async function recordDiffAllocation(input: {
  provider: ApiSpendProvider;
  amountUsd: number;
  usageCategory: ApiSpendUsageCategory;
  orderId?: string | null;
  orderRef?: string;
  note: string;
  checkpointId?: string | null;
  actorId: string;
}): Promise<ApiSpendEntryRecord> {
  if (!isMongooseConnected()) throw new Error('DB_UNAVAILABLE');
  const now = new Date().toISOString();
  const amountUsd = round4(input.amountUsd);

  const prev = await computeProviderPosition(input.provider, undefined, null);
  const balanceBeforeUsd = prev.latestBalanceUsd;
  const balanceAfterUsd =
    typeof balanceBeforeUsd === 'number'
      ? round4(Math.max(0, balanceBeforeUsd - amountUsd))
      : null;

  const doc = {
    _id: uuidv4(),
    provider: input.provider,
    orderId: input.orderId ? String(input.orderId).trim().slice(0, 128) : null,
    orderRef: String(input.orderRef || input.checkpointId || input.usageCategory).slice(0, 120),
    itemId: input.checkpointId ? String(input.checkpointId).trim().slice(0, 128) : null,
    kind: 'DIFF_ALLOCATION' as const,
    costSource: 'manual_entry' as const,
    amountUsd,
    ratePkrPerUsd: null,
    balanceBeforeUsd,
    balanceAfterUsd,
    varianceUsd: null,
    usageCategory: input.usageCategory,
    note: String(input.note || '').slice(0, 240),
    actorId: input.actorId,
    createdAt: now,
  };
  await ApiSpendLogModel.create(doc);

  if (balanceAfterUsd !== null) {
    await ProviderRateStateModel.updateOne(
      { _id: input.provider },
      {
        $set: { trackedBalanceUsd: balanceAfterUsd, updatedAt: now },
        $setOnInsert: { avgRatePkrPerUsd: null, lastTopUpRatePkr: null, lastTopUpAt: null },
      },
      { upsert: true }
    );
  }

  return formatDoc(doc);
}

/**
 * Records a USDT top-up for a specific supplier API and updates its weighted-average
 * PKR-per-USD cost rate for FUTURE orders only. NEVER mutates historical order profit snapshots.
 */
export async function recordProviderTopUp(input: {
  provider: ApiSpendProvider;
  amountUsd: number;
  ratePkrPerUsd: number;
  note?: string;
  actorId: string;
}): Promise<{ entry: ApiSpendEntryRecord; providerState: ProviderRateStateRecord }> {
  if (!isMongooseConnected()) throw new Error('DB_UNAVAILABLE');
  const now = new Date().toISOString();
  const amountUsd = round4(input.amountUsd);
  const ratePkrPerUsd = round2(input.ratePkrPerUsd);

  const [rateState, prevPos] = await Promise.all([
    ProviderRateStateModel.findById(input.provider).lean() as Promise<any>,
    computeProviderPosition(input.provider, undefined, null),
  ]);

  const prevBalanceUsd =
    rateState && typeof rateState.trackedBalanceUsd === 'number' && rateState.trackedBalanceUsd > 0
      ? round4(rateState.trackedBalanceUsd)
      : Math.max(0, round4(prevPos.latestBalanceUsd ?? 0));

  const prevAvgRate =
    rateState && typeof rateState.avgRatePkrPerUsd === 'number' && rateState.avgRatePkrPerUsd > 0
      ? round2(rateState.avgRatePkrPerUsd)
      : null;

  const newAvgRate = computeWeightedAvgRatePkr({
    prevBalanceUsd,
    prevAvgRatePkr: prevAvgRate,
    amountUsd,
    ratePkrPerUsd,
  });
  const newBalanceUsd = round4(prevBalanceUsd + amountUsd);

  const doc = {
    _id: uuidv4(),
    provider: input.provider,
    orderId: null,
    orderRef: 'TOP_UP',
    itemId: null,
    kind: 'TOP_UP' as const,
    costSource: 'manual_entry' as const,
    amountUsd,
    ratePkrPerUsd,
    balanceBeforeUsd: prevBalanceUsd,
    balanceAfterUsd: newBalanceUsd,
    varianceUsd: null,
    usageCategory: null,
    note: String(
      input.note?.trim() ||
        `Loaded $${amountUsd.toFixed(2)} @ Rs. ${ratePkrPerUsd.toFixed(2)} (avg Rs. ${newAvgRate.toFixed(2)})`
    ).slice(0, 240),
    actorId: input.actorId,
    createdAt: now,
  };

  await ApiSpendLogModel.create(doc);
  await ProviderRateStateModel.updateOne(
    { _id: input.provider },
    {
      $set: {
        trackedBalanceUsd: newBalanceUsd,
        avgRatePkrPerUsd: newAvgRate,
        lastTopUpRatePkr: ratePkrPerUsd,
        lastTopUpAt: now,
        updatedAt: now,
      },
    },
    { upsert: true }
  );

  return {
    entry: formatDoc(doc),
    providerState: {
      provider: input.provider,
      trackedBalanceUsd: newBalanceUsd,
      avgRatePkrPerUsd: newAvgRate,
      lastTopUpRatePkr: ratePkrPerUsd,
      lastTopUpAt: now,
      updatedAt: now,
    },
  };
}

export interface ApiUsagePackTotal {
  packageId: string;
  packageName: string;
  orderCount: number;
  totalSpendUsd: number;
  totalSpendPkr: number;
}

export interface ApiUsageProviderSummary {
  provider: ApiSpendProvider;
  orderCount: number;
  totalSpendUsd: number;
  totalSpendPkr: number;
  packs: ApiUsagePackTotal[];
}

export interface ApiUsageSummaryResult {
  range: ApiSpendRange;
  date: string | null;
  effectiveFrom: string | null;
  effectiveTo: string;
  usdToPkrRate: number;
  totalOrders: number;
  totalSpendUsd: number;
  totalSpendPkr: number;
  providers: ApiUsageProviderSummary[];
  balances: Array<{
    provider: ApiSpendProvider;
    configured: boolean;
    balanceUsd: number | null;
    balancePkr: number | null;
    currency: string;
    syncStatus: 'ok' | 'error';
    lastSyncedAt: string | null;
    lastError: string | null;
  }>;
  totalAvailableUsd: number;
  totalAvailablePkr: number;
  generatedAt: string;
}

const KARACHI_OFFSET_MS = 5 * 60 * 60 * 1000;

function resolveUsageWindow(range: ApiSpendRange, dateStr?: string | null): {
  fromIso: string | null;
  toIso: string;
  dateKey: string | null;
} {
  const nowMs = Date.now();
  const toIso = new Date(nowMs).toISOString();

  if (dateStr && /^\d{4}-\d{2}-\d{2}$/.test(dateStr.trim())) {
    const [y, m, d] = dateStr.trim().split('-').map(Number);
    const startUtc = Date.UTC(y, m - 1, d, 0, 0, 0, 0) - KARACHI_OFFSET_MS;
    const endUtc = startUtc + 24 * 60 * 60 * 1000 - 1;
    return {
      fromIso: new Date(startUtc).toISOString(),
      toIso: new Date(endUtc).toISOString(),
      dateKey: dateStr.trim(),
    };
  }

  if (range === 'today') {
    const shifted = new Date(nowMs + KARACHI_OFFSET_MS);
    const y = shifted.getUTCFullYear();
    const m = shifted.getUTCMonth();
    const d = shifted.getUTCDate();
    const startUtc = Date.UTC(y, m, d, 0, 0, 0, 0) - KARACHI_OFFSET_MS;
    const dateKey = `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    return { fromIso: new Date(startUtc).toISOString(), toIso, dateKey };
  }
  if (range === '7d') {
    return { fromIso: new Date(nowMs - 7 * 24 * 60 * 60 * 1000).toISOString(), toIso, dateKey: null };
  }
  if (range === '30d') {
    return { fromIso: new Date(nowMs - 30 * 24 * 60 * 60 * 1000).toISOString(), toIso, dateKey: null };
  }
  return { fromIso: null, toIso, dateKey: null };
}

/**
 * Aggregated API usage summary purely from completed/dispatched orders:
 * pack counts (e.g. "60 UC × 10 orders") and total spend USD/PKR — NO balance-diff math.
 */
export async function getApiUsageSummary(input: {
  range: ApiSpendRange;
  providerFilter: ApiSpendProvider | 'ALL';
  date?: string | null;
  usdToPkrRate: number;
  liveHints: LiveProviderBalanceHint[];
}): Promise<ApiUsageSummaryResult> {
  const safeRate =
    typeof input.usdToPkrRate === 'number' && Number.isFinite(input.usdToPkrRate) && input.usdToPkrRate > 0
      ? round2(input.usdToPkrRate)
      : 292;
  const window = resolveUsageWindow(input.range, input.date);
  const generatedAt = new Date().toISOString();

  const balances = API_SPEND_PROVIDERS.map((provider) => {
    const hint = input.liveHints.find((h) => h.provider === provider);
    const bal =
      hint && typeof hint.balanceUsd === 'number' && Number.isFinite(hint.balanceUsd) && hint.balanceUsd >= 0
        ? round4(hint.balanceUsd)
        : null;
    const syncStatus: 'ok' | 'error' = hint?.syncStatus === 'ok' && bal !== null ? 'ok' : 'error';
    return {
      provider,
      configured: Boolean(hint?.configured),
      balanceUsd: bal,
      balancePkr: bal !== null ? round2(bal * safeRate) : null,
      currency: hint?.currency || 'USD',
      syncStatus,
      lastSyncedAt: hint?.lastCheckedAt || null,
      lastError: syncStatus === 'error' ? hint?.lastError || 'Unavailable' : null,
    };
  });

  const totalAvailableUsd = round4(
    balances.reduce((acc, b) => acc + (b.balanceUsd !== null ? b.balanceUsd : 0), 0)
  );
  const totalAvailablePkr = round2(totalAvailableUsd * safeRate);

  if (!isMongooseConnected()) {
    return {
      range: input.range,
      date: window.dateKey,
      effectiveFrom: window.fromIso,
      effectiveTo: window.toIso,
      usdToPkrRate: safeRate,
      totalOrders: 0,
      totalSpendUsd: 0,
      totalSpendPkr: 0,
      providers: [],
      balances,
      totalAvailableUsd,
      totalAvailablePkr,
      generatedAt,
    };
  }

  const timeFilter = window.fromIso
    ? {
        $or: [
          { completedAt: { $gte: window.fromIso, $lte: window.toIso } },
          { completedAt: null, createdAt: { $gte: window.fromIso, $lte: window.toIso } },
        ],
      }
    : {};

  const orders = (await OrderModel.find({
    orderStatus: 'COMPLETED',
    ...timeFilter,
  })
    .select({
      packageId: 1,
      packageNameSnapshot: 1,
      providerUsed: 1,
      dispatchedSupplier: 1,
      costPriceUsd: 1,
      providerCostUsd: 1,
      costPricePkr: 1,
      usdRateAtOrder: 1,
    })
    .limit(20000)
    .lean()) as Array<{
    packageId?: string | null;
    packageNameSnapshot?: string | null;
    providerUsed?: string | null;
    dispatchedSupplier?: string | null;
    costPriceUsd?: number | null;
    providerCostUsd?: number | null;
    costPricePkr?: number | null;
    usdRateAtOrder?: number | null;
  }>;

  const provMap = new Map<
    ApiSpendProvider,
    { orderCount: number; totalSpendUsd: number; totalSpendPkr: number; packs: Map<string, ApiUsagePackTotal> }
  >();

  for (const o of orders) {
    const rawProv = String(o.providerUsed || o.dispatchedSupplier || '').trim().toUpperCase();
    if (!rawProv) continue; // skip pure manual/no-API orders
    const provider = normalizeOptionalSpendProvider(rawProv);
    if (!provider) continue;
    if (input.providerFilter !== 'ALL' && provider !== input.providerFilter) continue;

    // costPriceUsd is USD dollars; providerCostUsd is USD cents
    const spendUsd =
      typeof o.costPriceUsd === 'number' && Number.isFinite(o.costPriceUsd) && o.costPriceUsd > 0
        ? o.costPriceUsd
        : typeof o.providerCostUsd === 'number' && Number.isFinite(o.providerCostUsd) && o.providerCostUsd > 0
          ? o.providerCostUsd / 100
          : 0;

    const rateAtOrder =
      typeof o.usdRateAtOrder === 'number' && Number.isFinite(o.usdRateAtOrder) && o.usdRateAtOrder > 0
        ? o.usdRateAtOrder
        : safeRate;
    const spendPkr =
      typeof o.costPricePkr === 'number' && Number.isFinite(o.costPricePkr) && o.costPricePkr > 0
        ? o.costPricePkr
        : spendUsd * rateAtOrder;

    let bucket = provMap.get(provider);
    if (!bucket) {
      bucket = { orderCount: 0, totalSpendUsd: 0, totalSpendPkr: 0, packs: new Map() };
      provMap.set(provider, bucket);
    }
    bucket.orderCount += 1;
    bucket.totalSpendUsd += spendUsd;
    bucket.totalSpendPkr += spendPkr;

    const pkgId = String(o.packageId || o.packageNameSnapshot || 'unknown');
    const pkgName = String(o.packageNameSnapshot || o.packageId || 'Unknown Pack').trim();
    const existingPack = bucket.packs.get(pkgId);
    if (existingPack) {
      existingPack.orderCount += 1;
      existingPack.totalSpendUsd += spendUsd;
      existingPack.totalSpendPkr += spendPkr;
    } else {
      bucket.packs.set(pkgId, {
        packageId: pkgId,
        packageName: pkgName,
        orderCount: 1,
        totalSpendUsd: spendUsd,
        totalSpendPkr: spendPkr,
      });
    }
  }

  const providers: ApiUsageProviderSummary[] = Array.from(provMap.entries())
    .map(([provider, b]) => ({
      provider,
      orderCount: b.orderCount,
      totalSpendUsd: round4(b.totalSpendUsd),
      totalSpendPkr: round2(b.totalSpendPkr),
      packs: Array.from(b.packs.values())
        .map((p) => ({
          ...p,
          totalSpendUsd: round4(p.totalSpendUsd),
          totalSpendPkr: round2(p.totalSpendPkr),
        }))
        .sort((a, b2) => b2.orderCount - a.orderCount),
    }))
    .sort((a, b) => b.totalSpendUsd - a.totalSpendUsd);

  const totalOrders = providers.reduce((s, p) => s + p.orderCount, 0);
  const totalSpendUsd = round4(providers.reduce((s, p) => s + p.totalSpendUsd, 0));
  const totalSpendPkr = round2(providers.reduce((s, p) => s + p.totalSpendPkr, 0));

  return {
    range: input.range,
    date: window.dateKey,
    effectiveFrom: window.fromIso,
    effectiveTo: window.toIso,
    usdToPkrRate: safeRate,
    totalOrders,
    totalSpendUsd,
    totalSpendPkr,
    providers,
    balances,
    totalAvailableUsd,
    totalAvailablePkr,
    generatedAt,
  };
}

