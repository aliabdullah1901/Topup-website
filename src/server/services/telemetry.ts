import {
  OrderModel,
  PackageModel,
  SocialReportStateModel,
  isMongooseConnected,
} from '../db/mongoose.ts';
import { BoundedCache } from './thProxyService.ts';
import { logAudit } from '../utils/audit.ts';
import type {
  DailyPackCount,
  DeliveryEtaItem,
  GuestOrderLookupResponse,
  PublicDailyStatsResponse,
  PublicDeliveryEtasResponse,
  SocialReportResponse,
} from '../../types/portal.ts';

const ETA_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const DAILY_STATS_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const MIN_ETA_SAMPLE_SIZE = 5;
const KARACHI_OFFSET_MS = 5 * 60 * 60 * 1000; // Asia/Karachi UTC+5 (no DST)

const etaCache = new BoundedCache<PublicDeliveryEtasResponse>(4);
const dailyStatsCache = new BoundedCache<PublicDailyStatsResponse>(4);

export function clearTelemetryCaches(): void {
  etaCache.clear();
  dailyStatsCache.clear();
}

/**
 * Computes delivery duration in whole seconds strictly from createdAt -> completedAt.
 */
export function computeDurationSeconds(
  createdAt: string | Date | null | undefined,
  completedAt: string | Date | null | undefined
): number | null {
  if (!createdAt || !completedAt) return null;
  const startMs = createdAt instanceof Date ? createdAt.getTime() : Date.parse(String(createdAt));
  const endMs = completedAt instanceof Date ? completedAt.getTime() : Date.parse(String(completedAt));
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return null;
  return Math.max(0, Math.round((endMs - startMs) / 1000));
}

export function computeMedian(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

export function formatEtaLabel(medianSeconds: number | null, sampleSize: number): string | null {
  if (medianSeconds === null || sampleSize < MIN_ETA_SAMPLE_SIZE) return null;
  const minutes = Math.max(1, Math.round(medianSeconds / 60));
  if (minutes <= 1) return '~1 min';
  if (minutes < 60) return `~${minutes} min`;
  const hours = Math.round((minutes / 60) * 10) / 10;
  return `~${hours} hr`;
}

/**
 * Returns the UTC ISO timestamp of midnight (00:00:00.000) for the current day in Asia/Karachi (UTC+5).
 */
export function getKarachiDayStartIso(nowMs: number = Date.now()): {
  dayStartIso: string;
  dateKey: string;
} {
  const shifted = new Date(nowMs + KARACHI_OFFSET_MS);
  const y = shifted.getUTCFullYear();
  const m = shifted.getUTCMonth();
  const d = shifted.getUTCDate();
  const dayStartUtcMs = Date.UTC(y, m, d, 0, 0, 0, 0) - KARACHI_OFFSET_MS;
  const mm = String(m + 1).padStart(2, '0');
  const dd = String(d).padStart(2, '0');
  return {
    dayStartIso: new Date(dayStartUtcMs).toISOString(),
    dateKey: `${y}-${mm}-${dd}`,
  };
}

export function getKarachiDayKeyFromIso(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return 'unknown';
  const shifted = new Date(ms + KARACHI_OFFSET_MS);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function buildDeliveryEtasFromRows(
  rows: Array<{
    packageId?: string | null;
    durationSeconds?: number | null;
    createdAt?: string | null;
    completedAt?: string | null;
  }>,
  nowMs: number = Date.now()
): DeliveryEtaItem[] {
  const dayCutoffMs = nowMs - 24 * 60 * 60 * 1000;
  const weekCutoffMs = nowMs - 7 * 24 * 60 * 60 * 1000;

  const byPkg24h = new Map<string, number[]>();
  const byPkg7d = new Map<string, number[]>();

  for (const r of rows) {
    const pkgId = String(r.packageId || '').trim();
    if (!pkgId) continue;
    const completedMs = r.completedAt ? Date.parse(r.completedAt) : NaN;
    if (!Number.isFinite(completedMs) || completedMs < weekCutoffMs) continue;

    const dur =
      typeof r.durationSeconds === 'number' && Number.isFinite(r.durationSeconds) && r.durationSeconds >= 0
        ? Math.round(r.durationSeconds)
        : computeDurationSeconds(r.createdAt, r.completedAt);
    if (dur === null) continue;

    if (!byPkg7d.has(pkgId)) byPkg7d.set(pkgId, []);
    byPkg7d.get(pkgId)!.push(dur);

    if (completedMs >= dayCutoffMs) {
      if (!byPkg24h.has(pkgId)) byPkg24h.set(pkgId, []);
      byPkg24h.get(pkgId)!.push(dur);
    }
  }

  const items: DeliveryEtaItem[] = [];
  for (const [pkgId, weekSamples] of byPkg7d.entries()) {
    const daySamples = byPkg24h.get(pkgId) || [];
    const use24h = daySamples.length >= MIN_ETA_SAMPLE_SIZE;
    const chosen = use24h ? daySamples : weekSamples;
    const sampleSize = chosen.length;
    const medianSeconds = sampleSize >= MIN_ETA_SAMPLE_SIZE ? computeMedian(chosen) : null;

    items.push({
      packKey: pkgId,
      packageId: pkgId,
      medianSeconds,
      etaLabel: formatEtaLabel(medianSeconds, sampleSize),
      sampleSize,
      window: use24h ? '24h' : '7d',
    });
  }

  return items;
}

/**
 * Cached (10m TTL) median delivery ETA per package. Zero PII/cost/supplier data.
 */
export async function getPublicDeliveryEtas(): Promise<PublicDeliveryEtasResponse> {
  const cached = etaCache.get('default');
  if (cached) return cached;

  const nowIso = new Date().toISOString();
  if (!isMongooseConnected()) {
    return { items: [], minSampleSize: MIN_ETA_SAMPLE_SIZE, updatedAt: nowIso };
  }

  const weekCutoffIso = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const [adminOnlyPkgs, rawRows] = await Promise.all([
    PackageModel.find({ visibilityMode: 'ADMIN_ONLY_TEMP' }).select({ _id: 1 }).lean() as Promise<
      Array<{ _id: string }>
    >,
    OrderModel.find({
      orderStatus: 'COMPLETED',
      completedAt: { $gte: weekCutoffIso },
    })
      .select({ packageId: 1, durationSeconds: 1, createdAt: 1, completedAt: 1 })
      .limit(5000)
      .lean() as Promise<
      Array<{
        packageId?: string | null;
        durationSeconds?: number | null;
        createdAt?: string | null;
        completedAt?: string | null;
      }>
    >,
  ]);
  const adminOnlyIds = new Set(adminOnlyPkgs.map((p) => String(p._id)));
  const rows = rawRows.filter((r) => !(r.packageId && adminOnlyIds.has(String(r.packageId))));

  const payload: PublicDeliveryEtasResponse = {
    items: buildDeliveryEtasFromRows(rows),
    minSampleSize: MIN_ETA_SAMPLE_SIZE,
    updatedAt: nowIso,
  };
  etaCache.set('default', payload, ETA_CACHE_TTL_MS);
  return payload;
}

function aggregateTopPacks(
  rows: Array<{ packageId?: string | null; packageNameSnapshot?: string | null }>,
  topLimit = 6
): DailyPackCount[] {
  const counts = new Map<string, { packKey: string; packLabel: string; count: number }>();
  for (const r of rows) {
    const label = String(r.packageNameSnapshot || 'Other').trim() || 'Other';
    const key = label.toLowerCase().replace(/[^a-z0-9]+/g, '_');
    const prev = counts.get(key);
    if (prev) {
      prev.count += 1;
    } else {
      counts.set(key, { packKey: key, packLabel: label, count: 1 });
    }
  }
  const sorted = Array.from(counts.values()).sort(
    (a, b) => b.count - a.count || a.packLabel.localeCompare(b.packLabel)
  );
  if (sorted.length <= topLimit) {
    return sorted;
  }
  const top = sorted.slice(0, topLimit);
  const otherCount = sorted.slice(topLimit).reduce((sum, item) => sum + item.count, 0);
  if (otherCount > 0) {
    top.push({ packKey: 'other', packLabel: 'Other', count: otherCount });
  }
  return top;
}

/**
 * Cached (5m TTL) landing-page daily completed counter + pack breakdown (Asia/Karachi boundary).
 * Strictly zero PII/cost/supplier data.
 */
export async function getPublicDailyStats(): Promise<PublicDailyStatsResponse> {
  const cached = dailyStatsCache.get('default');
  if (cached) return cached;

  const nowMs = Date.now();
  const { dayStartIso, dateKey } = getKarachiDayStartIso(nowMs);
  const nowIso = new Date(nowMs).toISOString();

  if (!isMongooseConnected()) {
    return {
      dateKey,
      completedToday: 0,
      packsToday: [],
      updatedAt: nowIso,
    };
  }

  const [adminOnlyPkgs, rawRows] = await Promise.all([
    PackageModel.find({ visibilityMode: 'ADMIN_ONLY_TEMP' }).select({ _id: 1 }).lean() as Promise<
      Array<{ _id: string }>
    >,
    OrderModel.find({
      orderStatus: 'COMPLETED',
      completedAt: { $gte: dayStartIso },
    })
      .select({ packageId: 1, packageNameSnapshot: 1 })
      .limit(5000)
      .lean() as Promise<Array<{ packageId?: string | null; packageNameSnapshot?: string | null }>>,
  ]);
  const adminOnlyIds = new Set(adminOnlyPkgs.map((p) => String(p._id)));
  const rows = rawRows.filter((r) => !(r.packageId && adminOnlyIds.has(String(r.packageId))));

  const payload: PublicDailyStatsResponse = {
    dateKey,
    completedToday: rows.length,
    packsToday: aggregateTopPacks(rows, 6),
    updatedAt: nowIso,
  };
  dailyStatsCache.set('default', payload, DAILY_STATS_CACHE_TTL_MS);
  return payload;
}

function mapGuestStatusLabel(orderStatus: string, paymentStatus: string): string {
  const os = String(orderStatus || '').toUpperCase();
  const ps = String(paymentStatus || '').toUpperCase();
  if (os === 'COMPLETED') return 'Completed';
  if (os === 'CANCELLED') return 'Cancelled';
  if (os === 'HELD_REVIEW' || os === 'MANUAL_PROCESSING') return 'Under Review';
  if (ps === 'PENDING_VERIFICATION' || ps === 'PENDING_APPROVAL') return 'Payment Pending';
  if (os === 'QUEUED') return 'Processing';
  return 'In Progress';
}

function formatRelativeTime(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return 'recently';
  const diffSec = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 48) return `${diffHr}h ago`;
  return `${Math.round(diffHr / 24)}d ago`;
}

/**
 * Public masked order lookup by orderCode.
 * Never returns playerId, nickname, contact, wallet, cost, supplier, raw errors, or delivery codes.
 */
export async function getPublicGuestOrderLookup(
  rawOrderCode: string
): Promise<GuestOrderLookupResponse | null> {
  if (!isMongooseConnected()) return null;
  const cleaned = String(rawOrderCode || '').trim().toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9_-]{3,40}$/.test(cleaned)) {
    return null;
  }

  const doc = (await OrderModel.findOne({ orderCode: cleaned })
    .select({
      orderCode: 1,
      packageNameSnapshot: 1,
      orderStatus: 1,
      paymentStatus: 1,
      durationSeconds: 1,
      createdAt: 1,
      completedAt: 1,
      updatedAt: 1,
    })
    .lean()) as any;

  if (!doc) return null;

  const durationSeconds =
    typeof doc.durationSeconds === 'number' && Number.isFinite(doc.durationSeconds)
      ? doc.durationSeconds
      : doc.orderStatus === 'COMPLETED'
        ? computeDurationSeconds(doc.createdAt, doc.completedAt)
        : null;

  return {
    orderCode: String(doc.orderCode),
    packLabel: String(doc.packageNameSnapshot || 'Top-Up Pack'),
    maskedStatus: mapGuestStatusLabel(doc.orderStatus, doc.paymentStatus),
    relativeTime: formatRelativeTime(String(doc.completedAt || doc.updatedAt || doc.createdAt || '')),
    durationSeconds,
  };
}

/**
 * Checkpoint-aware Admin Social Report (strictly zero PII, zero cost/profit/supplier details).
 * - First run (no checkpoint): full historical totals + daily breakdown + pack totals.
 * - Subsequent runs: delta since last checkpoint + cumulative totals.
 */
export async function getAdminSocialReport(opts?: {
  lastReportedDate?: string | null;
}): Promise<SocialReportResponse> {
  if (!isMongooseConnected()) {
    throw new Error('DB_UNAVAILABLE');
  }

  const [stateDoc, allCompleted] = await Promise.all([
    SocialReportStateModel.findById('default').lean() as Promise<any>,
    OrderModel.find({ orderStatus: 'COMPLETED' })
      .select({ packageId: 1, packageNameSnapshot: 1, completedAt: 1, createdAt: 1 })
      .limit(20000)
      .lean() as Promise<
      Array<{
        packageId?: string | null;
        packageNameSnapshot?: string | null;
        completedAt?: string | null;
        createdAt?: string | null;
      }>
    >,
  ]);

  const savedCheckpointAt: string | null = stateDoc?.lastReportAt
    ? String(stateDoc.lastReportAt)
    : null;
  const historyRaw = Array.isArray(stateDoc?.reportHistory) ? stateDoc.reportHistory : [];

  const nowIso = new Date().toISOString();
  let overrideIso: string | null = null;
  if (opts?.lastReportedDate && String(opts.lastReportedDate).trim()) {
    const parsedMs = Date.parse(String(opts.lastReportedDate).trim());
    if (Number.isFinite(parsedMs)) {
      overrideIso = new Date(Math.min(parsedMs, Date.now())).toISOString();
    }
  }

  const usingOverride = Boolean(overrideIso);
  const effectiveFrom: string | null = usingOverride ? overrideIso : savedCheckpointAt;
  const effectiveTo = nowIso;
  const isFirstReport = !effectiveFrom;

  const deltaRows = effectiveFrom
    ? allCompleted.filter((r) => {
        const ts = r.completedAt || r.createdAt || '';
        return ts > effectiveFrom && ts <= effectiveTo;
      })
    : allCompleted;

  const dailyMap = new Map<string, number>();
  for (const r of allCompleted) {
    const key = getKarachiDayKeyFromIso(String(r.completedAt || r.createdAt || ''));
    if (key === 'unknown') continue;
    dailyMap.set(key, (dailyMap.get(key) || 0) + 1);
  }
  const dailyBreakdown = Array.from(dailyMap.entries())
    .sort((a, b) => b[0].localeCompare(a[0]))
    .slice(0, 14)
    .map(([dateKey, count]) => ({ dateKey, count }));

  return {
    isFirstReport,
    lastReportAt: effectiveFrom,
    savedCheckpointAt,
    effectiveFrom,
    effectiveTo,
    usingOverride,
    generatedAt: nowIso,
    periodLabel: isFirstReport
      ? 'Full Completed History'
      : `Since ${effectiveFrom!.slice(0, 10)}${usingOverride ? ' (manual)' : ''}`,
    cumulativeCompleted: allCompleted.length,
    activeDaysCount: dailyMap.size,
    cumulativeByPack: aggregateTopPacks(allCompleted, 8),
    dailyBreakdown,
    deltaCompleted: deltaRows.length,
    deltaByPack: aggregateTopPacks(deltaRows, 8),
    canUndo: historyRaw.length > 0,
    historyCount: historyRaw.length,
  };
}

export async function advanceSocialReportCheckpoint(
  actorId: string,
  customCheckpointAt?: string | null
): Promise<SocialReportResponse> {
  if (!isMongooseConnected()) {
    throw new Error('DB_UNAVAILABLE');
  }
  const nowIso = new Date().toISOString();
  let targetIso = nowIso;
  if (customCheckpointAt && String(customCheckpointAt).trim()) {
    const parsedMs = Date.parse(String(customCheckpointAt).trim());
    if (Number.isFinite(parsedMs)) {
      targetIso = new Date(Math.min(parsedMs, Date.now())).toISOString();
    }
  }

  const existing = (await SocialReportStateModel.findById('default').lean()) as any;
  const previousLastReportAt = existing?.lastReportAt ? String(existing.lastReportAt) : null;
  const prevHistory = Array.isArray(existing?.reportHistory) ? existing.reportHistory : [];

  const nextHistory = [
    ...prevHistory.slice(-19),
    {
      checkpointAt: targetIso,
      previousCheckpointAt: previousLastReportAt,
      previousLastReportAt,
      advancedAt: nowIso,
      actorId,
    },
  ];

  await SocialReportStateModel.updateOne(
    { _id: 'default' },
    {
      $set: {
        lastReportAt: targetIso,
        reportHistory: nextHistory,
        updatedBy: actorId,
        updatedAt: nowIso,
      },
    },
    { upsert: true }
  );

  await logAudit({
    actorType: 'ADMIN',
    actorId,
    action: 'SOCIAL_REPORT_CHECKPOINT_ADVANCED',
    entityType: 'SocialReportState',
    entityId: 'default',
    metadata: {
      previousLastReportAt,
      nextLastReportAt: targetIso,
    },
  });

  return getAdminSocialReport();
}

export async function undoSocialReportCheckpoint(actorId: string): Promise<SocialReportResponse> {
  if (!isMongooseConnected()) {
    throw new Error('DB_UNAVAILABLE');
  }
  const existing = (await SocialReportStateModel.findById('default').lean()) as any;
  const prevHistory = Array.isArray(existing?.reportHistory) ? [...existing.reportHistory] : [];
  if (prevHistory.length === 0) {
    throw new Error('NO_CHECKPOINT_HISTORY');
  }

  const popped = prevHistory.pop();
  const rawPrev = popped?.previousLastReportAt ?? popped?.previousCheckpointAt ?? null;
  const restoredLastReportAt = rawPrev ? String(rawPrev) : null;
  const nowIso = new Date().toISOString();

  await SocialReportStateModel.updateOne(
    { _id: 'default' },
    {
      $set: {
        lastReportAt: restoredLastReportAt,
        reportHistory: prevHistory,
        updatedBy: actorId,
        updatedAt: nowIso,
      },
    }
  );

  await logAudit({
    actorType: 'ADMIN',
    actorId,
    action: 'SOCIAL_REPORT_CHECKPOINT_UNDONE',
    entityType: 'SocialReportState',
    entityId: 'default',
    metadata: {
      revertedFrom: existing?.lastReportAt || null,
      restoredLastReportAt,
    },
  });

  return getAdminSocialReport();
}
