import {
  LowBalanceAutoHideStateModel,
  PackageModel,
  ProviderMappingModel,
  isMongooseConnected,
} from '../db/mongoose.ts';
import { getProviderBalanceHints } from './providers.ts';
import { notifyAdmins } from './adminPush.ts';
import { logAudit } from '../utils/audit.ts';
import { normalizeQueueProvider, type QueueProvider } from './dispatchQueue.ts';

export type VisibilityMode = 'PUBLIC' | 'ADMIN_ONLY_TEMP';
export type SpeedBadge = 'INSTANT' | 'ECONOMY' | 'MANUAL' | null;

export interface ImmutablePackageSnapshot {
  id: string;
  slug: string;
  providerRef?: string | null;
}

/**
 * Ensures catalog visibility / safeguard updates never mutate immutable identifiers
 * (product ID, slug, or providerRef) and never coerce string IDs to numbers.
 */
export function assertImmutablePackageIds(
  before: ImmutablePackageSnapshot,
  after: Partial<ImmutablePackageSnapshot>
): void {
  if (after.id !== undefined && String(after.id) !== String(before.id)) {
    throw new Error('IMMUTABLE_ID_VIOLATION: Package id cannot be changed.');
  }
  if (after.slug !== undefined && String(after.slug) !== String(before.slug)) {
    throw new Error('IMMUTABLE_ID_VIOLATION: Package slug cannot be changed.');
  }
  if (
    after.providerRef !== undefined &&
    String(after.providerRef ?? '') !== String(before.providerRef ?? '')
  ) {
    throw new Error('IMMUTABLE_ID_VIOLATION: Package providerRef cannot be changed.');
  }
}

export async function updatePackageVisibility(input: {
  packageId: string;
  actorId: string;
  tempRemoved?: boolean;
  tempRemovedReason?: string | null;
  tempRemovedUntil?: string | null;
  visibilityMode?: VisibilityMode;
  speedBadge?: SpeedBadge;
  autoHiddenByLowBalance?: boolean;
}) {
  if (!isMongooseConnected()) {
    throw new Error('DB_UNAVAILABLE');
  }

  const existing = (await PackageModel.findById(input.packageId).lean()) as any;
  if (!existing) {
    return null;
  }

  const beforeSnapshot: ImmutablePackageSnapshot = {
    id: String(existing._id),
    slug: String(existing.slug),
    providerRef: String(existing.providerRef || ''),
  };

  const nowIso = new Date().toISOString();
  const patch: Record<string, unknown> = { updatedAt: nowIso };

  if (typeof input.tempRemoved === 'boolean') {
    patch.tempRemoved = input.tempRemoved;
    if (input.tempRemoved) {
      patch.tempRemovedAt = nowIso;
      patch.tempRemovedBy = input.actorId;
      patch.tempRemovedReason = input.tempRemovedReason
        ? String(input.tempRemovedReason).trim().slice(0, 240)
        : 'Temporarily removed by admin';
      if (input.tempRemovedUntil) {
        const parsedMs = Date.parse(input.tempRemovedUntil);
        patch.tempRemovedUntil =
          Number.isFinite(parsedMs) && parsedMs > Date.now()
            ? new Date(parsedMs).toISOString()
            : null;
      } else {
        patch.tempRemovedUntil = null;
      }
    } else {
      patch.tempRemovedAt = null;
      patch.tempRemovedBy = null;
      patch.tempRemovedReason = null;
      patch.tempRemovedUntil = null;
    }
  } else if (existing.tempRemoved) {
    if (input.tempRemovedReason !== undefined) {
      patch.tempRemovedReason = input.tempRemovedReason
        ? String(input.tempRemovedReason).trim().slice(0, 240)
        : null;
    }
    if (input.tempRemovedUntil !== undefined) {
      if (!input.tempRemovedUntil) {
        patch.tempRemovedUntil = null;
      } else {
        const parsedMs = Date.parse(input.tempRemovedUntil);
        patch.tempRemovedUntil =
          Number.isFinite(parsedMs) && parsedMs > Date.now()
            ? new Date(parsedMs).toISOString()
            : null;
      }
    }
  }

  if (input.visibilityMode === 'PUBLIC' || input.visibilityMode === 'ADMIN_ONLY_TEMP') {
    patch.visibilityMode = input.visibilityMode;
  }

  if (input.speedBadge !== undefined) {
    patch.speedBadge =
      input.speedBadge === 'INSTANT' ||
      input.speedBadge === 'ECONOMY' ||
      input.speedBadge === 'MANUAL'
        ? input.speedBadge
        : null;
  }

  if (typeof input.autoHiddenByLowBalance === 'boolean') {
    patch.autoHiddenByLowBalance = input.autoHiddenByLowBalance;
  }

  const updated = (await PackageModel.findOneAndUpdate(
    { _id: existing._id },
    { $set: patch },
    { returnDocument: 'after' }
  ).lean()) as any;

  if (!updated) return null;

  assertImmutablePackageIds(beforeSnapshot, {
    id: String(updated._id),
    slug: String(updated.slug),
    providerRef: String(updated.providerRef || ''),
  });

  await logAudit({
    actorType: 'ADMIN',
    actorId: input.actorId,
    action: 'PACKAGE_VISIBILITY_UPDATED',
    entityType: 'Package',
    entityId: String(updated._id),
    metadata: {
      previousTempRemoved: Boolean(existing.tempRemoved),
      nextTempRemoved: Boolean(updated.tempRemoved),
      previousVisibilityMode: existing.visibilityMode || 'PUBLIC',
      nextVisibilityMode: updated.visibilityMode || 'PUBLIC',
      previousAutoHidden: Boolean(existing.autoHiddenByLowBalance),
      nextAutoHidden: Boolean(updated.autoHiddenByLowBalance),
      previousSpeedBadge: existing.speedBadge || null,
      nextSpeedBadge: updated.speedBadge || null,
    },
  });

  return {
    id: String(updated._id),
    slug: String(updated.slug),
    name: String(updated.name),
    isAvailable: Boolean(updated.isAvailable),
    tempRemoved: Boolean(updated.tempRemoved),
    tempRemovedReason: updated.tempRemovedReason || null,
    tempRemovedUntil: updated.tempRemovedUntil || null,
    tempRemovedAt: updated.tempRemovedAt || null,
    tempRemovedBy: updated.tempRemovedBy || null,
    visibilityMode: (updated.visibilityMode === 'ADMIN_ONLY_TEMP'
      ? 'ADMIN_ONLY_TEMP'
      : 'PUBLIC') as VisibilityMode,
    autoHiddenByLowBalance: Boolean(updated.autoHiddenByLowBalance),
    speedBadge: (updated.speedBadge === 'INSTANT' ||
    updated.speedBadge === 'ECONOMY' ||
    updated.speedBadge === 'MANUAL'
      ? updated.speedBadge
      : null) as SpeedBadge,
    updatedAt: String(updated.updatedAt || nowIso),
  };
}

// Single-flight guard per provider to prevent overlapping live balance refreshes
const activeBalanceChecks = new Map<QueueProvider, Promise<LowBalanceCheckResult>>();

export interface LowBalanceCheckResult {
  ok: boolean;
  provider: QueueProvider;
  status: 'HIDDEN' | 'RESTORED' | 'UNCHANGED' | 'COOLDOWN' | 'FAIL_CLOSED';
  reason: string;
  liveBalanceUsd: number | null;
  thresholdUsd: number;
  hysteresisUsd: number;
  affectedPackages: number;
  checkedAt: string;
}

function mapQueueProviderToMappingCode(provider: QueueProvider): 'RAGNER' | 'GORIB' | 'TH_GAMER' {
  if (provider === 'TH_GAMERS') return 'TH_GAMER';
  return provider;
}

export function extractLiveBalanceHintForProvider(
  hints: unknown,
  provider: QueueProvider
): { balanceUsd: number | null; syncStatus: 'ok' | 'error'; lastError: string | null; lastSyncedAt: string | null } {
  const keys = provider === 'TH_GAMERS' ? ['TH_GAMER', 'TH_GAMERS'] : [provider];

  let entry: any = null;
  if (Array.isArray(hints)) {
    entry =
      hints.find((item) => {
        const p = String(item?.provider || '').trim().toUpperCase();
        return keys.includes(p);
      }) || null;
  } else if (hints && typeof hints === 'object') {
    const rec = hints as Record<string, any>;
    for (const key of keys) {
      if (rec[key] !== undefined && rec[key] !== null) {
        entry = rec[key];
        break;
      }
    }
  }

  if (!entry) {
    return { balanceUsd: null, syncStatus: 'error', lastError: 'Provider balance entry missing', lastSyncedAt: null };
  }

  if (typeof entry === 'number') {
    return Number.isFinite(entry) && entry >= 0
      ? { balanceUsd: entry, syncStatus: 'ok', lastError: null, lastSyncedAt: new Date().toISOString() }
      : { balanceUsd: null, syncStatus: 'error', lastError: 'Invalid numeric balance', lastSyncedAt: null };
  }

  const syncStatus: 'ok' | 'error' = entry.syncStatus === 'error' ? 'error' : 'ok';
  const lastError = entry.lastError ? String(entry.lastError) : entry.error ? String(entry.error) : null;
  const lastSyncedAt = entry.lastCheckedAt || entry.lastSyncedAt || null;

  if (syncStatus === 'error') {
    return { balanceUsd: null, syncStatus: 'error', lastError: lastError || 'Balance sync failed', lastSyncedAt };
  }

  const raw =
    typeof entry.balanceUsd === 'number'
      ? entry.balanceUsd
      : typeof entry.balance === 'number'
        ? entry.balance
        : typeof entry.usd === 'number'
          ? entry.usd
          : null;

  if (raw !== null && Number.isFinite(raw) && raw >= 0) {
    return { balanceUsd: raw, syncStatus: 'ok', lastError: null, lastSyncedAt };
  }

  return {
    balanceUsd: null,
    syncStatus: 'error',
    lastError: lastError || 'Provider returned invalid or null balance',
    lastSyncedAt,
  };
}

export function extractLiveBalanceForProvider(
  hints: unknown,
  provider: QueueProvider
): number | null {
  return extractLiveBalanceHintForProvider(hints, provider).balanceUsd;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('BALANCE_REFRESH_TIMEOUT')), ms);
    promise
      .then((val) => {
        clearTimeout(timer);
        resolve(val);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

/**
 * Refresh-first, fail-closed low-balance auto-hide evaluator.
 * - Always attempts a live balance refresh (short timeout, single-flight per provider).
 * - On timeout/error/unknown balance, makes NO visibility mutation (fail-closed).
 * - Applies hysteresis & cooldown to avoid flapping on borderline balances.
 * - Strictly preserves package IDs, slugs, providerRefs, and supplier mappings.
 */
export async function evaluateLowBalanceAutoHide(
  rawProvider: string,
  opts: {
    actorId: string;
    thresholdUsd?: number;
    hysteresisUsd?: number;
    cooldownMinutes?: number;
    timeoutMs?: number;
  }
): Promise<LowBalanceCheckResult> {
  const provider = normalizeQueueProvider(rawProvider);
  if (!provider) {
    throw new Error('INVALID_PROVIDER');
  }
  if (!isMongooseConnected()) {
    throw new Error('DB_UNAVAILABLE');
  }

  const inflight = activeBalanceChecks.get(provider);
  if (inflight) {
    return inflight;
  }

  const run = (async (): Promise<LowBalanceCheckResult> => {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const thresholdUsd =
      typeof opts.thresholdUsd === 'number' && Number.isFinite(opts.thresholdUsd) && opts.thresholdUsd >= 0
        ? opts.thresholdUsd
        : 5;
    const hysteresisUsd =
      typeof opts.hysteresisUsd === 'number' && Number.isFinite(opts.hysteresisUsd) && opts.hysteresisUsd >= 0
        ? opts.hysteresisUsd
        : 2;
    const cooldownMs = Math.max(0, opts.cooldownMinutes ?? 15) * 60 * 1000;
    const timeoutMs = Math.min(10000, Math.max(1500, opts.timeoutMs ?? 6000));

    const stateDoc = (await LowBalanceAutoHideStateModel.findById(provider).lean()) as any;
    const lastActionMs = stateDoc?.lastActionAt ? Date.parse(stateDoc.lastActionAt) : null;
    if (lastActionMs && Number.isFinite(lastActionMs) && nowMs - lastActionMs < cooldownMs) {
      return {
        ok: true,
        provider,
        status: 'COOLDOWN',
        reason: 'Recent auto-hide check completed within cooldown window.',
        liveBalanceUsd: typeof stateDoc?.lastVerifiedBalanceUsd === 'number' ? stateDoc.lastVerifiedBalanceUsd : null,
        thresholdUsd,
        hysteresisUsd,
        affectedPackages: 0,
        checkedAt: nowIso,
      };
    }

    let liveBalanceUsd: number | null = null;
    let fetchError: string | null = null;
    let lastSyncedAt: string | null = null;
    try {
      const hints = await withTimeout(getProviderBalanceHints(true), timeoutMs);
      const extracted = extractLiveBalanceHintForProvider(hints, provider);
      liveBalanceUsd = extracted.balanceUsd;
      fetchError = extracted.lastError;
      lastSyncedAt = extracted.lastSyncedAt;
    } catch (err: any) {
      fetchError = err?.message || 'BALANCE_REFRESH_TIMEOUT';
      await LowBalanceAutoHideStateModel.updateOne(
        { _id: provider },
        {
          $set: {
            syncStatus: 'error',
            lastError: fetchError,
            lastCheckedAt: nowIso,
            updatedAt: nowIso,
          },
        },
        { upsert: true }
      );
      return {
        ok: false,
        provider,
        status: 'FAIL_CLOSED',
        reason: `Live provider balance refresh failed (${fetchError}). No catalog visibility changes made.`,
        liveBalanceUsd: null,
        thresholdUsd,
        hysteresisUsd,
        affectedPackages: 0,
        checkedAt: nowIso,
      };
    }

    if (liveBalanceUsd === null) {
      await LowBalanceAutoHideStateModel.updateOne(
        { _id: provider },
        {
          $set: {
            syncStatus: 'error',
            lastError: fetchError || 'Provider returned unreadable or unavailable live balance',
            lastCheckedAt: nowIso,
            updatedAt: nowIso,
          },
        },
        { upsert: true }
      );
      return {
        ok: false,
        provider,
        status: 'FAIL_CLOSED',
        reason: `${fetchError || 'Provider returned an unreadable or unavailable live balance.'} No catalog visibility changes made.`,
        liveBalanceUsd: null,
        thresholdUsd,
        hysteresisUsd,
        affectedPackages: 0,
        checkedAt: nowIso,
      };
    }

    const mappingProvider = mapQueueProviderToMappingCode(provider);
    const mappings = (await ProviderMappingModel.find({ provider: mappingProvider })
      .select({ catalogItemId: 1 })
      .lean()) as Array<{ catalogItemId?: string }>;
    const packageIds = Array.from(
      new Set(mappings.map((m) => String(m.catalogItemId || '')).filter(Boolean))
    );

    const isCurrentlyHidden = Boolean(stateDoc?.autoHiddenActive ?? stateDoc?.isHidden);
    let action: 'HIDDEN' | 'RESTORED' | 'UNCHANGED' = 'UNCHANGED';
    let affectedPackages = 0;

    if (liveBalanceUsd < thresholdUsd && packageIds.length > 0) {
      const res = await PackageModel.updateMany(
        {
          _id: { $in: packageIds },
          autoHiddenByLowBalance: { $ne: true },
        },
        {
          $set: {
            autoHiddenByLowBalance: true,
            updatedAt: nowIso,
          },
        }
      );
      affectedPackages = Number(res.modifiedCount || 0);
      if (affectedPackages > 0 || !isCurrentlyHidden) {
        action = 'HIDDEN';
      }
    } else if (
      isCurrentlyHidden &&
      liveBalanceUsd >= thresholdUsd + hysteresisUsd &&
      packageIds.length > 0
    ) {
      // Strictly clear ONLY autoHiddenByLowBalance — never touch manual tempRemoved!
      const res = await PackageModel.updateMany(
        {
          _id: { $in: packageIds },
          autoHiddenByLowBalance: true,
        },
        {
          $set: {
            autoHiddenByLowBalance: false,
            updatedAt: nowIso,
          },
        }
      );
      affectedPackages = Number(res.modifiedCount || 0);
      action = 'RESTORED';
    }

    const nextHiddenActive =
      action === 'HIDDEN' ? true : action === 'RESTORED' ? false : isCurrentlyHidden;

    await LowBalanceAutoHideStateModel.updateOne(
      { _id: provider },
      {
        $set: {
          isHidden: nextHiddenActive,
          autoHiddenActive: nextHiddenActive,
          thresholdUsd,
          lastThresholdUsd: thresholdUsd,
          resumeThresholdUsd: thresholdUsd + hysteresisUsd,
          lastBalanceUsd: liveBalanceUsd,
          lastVerifiedBalanceUsd: liveBalanceUsd,
          syncStatus: 'ok',
          lastSyncedAt: lastSyncedAt || nowIso,
          lastError: null,
          lastActionAt: action === 'UNCHANGED' ? stateDoc?.lastActionAt || null : nowIso,
          lastCheckedAt: nowIso,
          hiddenPackageIds: nextHiddenActive ? packageIds : [],
          updatedAt: nowIso,
        },
      },
      { upsert: true }
    );

    if (action !== 'UNCHANGED') {
      await logAudit({
        actorType: 'ADMIN',
        actorId: opts.actorId,
        action: action === 'HIDDEN' ? 'LOW_BALANCE_AUTO_HIDE' : 'LOW_BALANCE_AUTO_RESTORE',
        entityType: 'Provider',
        entityId: provider,
        metadata: {
          provider,
          liveBalanceUsd,
          thresholdUsd,
          hysteresisUsd,
          affectedPackages,
        },
      });

      void notifyAdmins({
        title:
          action === 'HIDDEN'
            ? `Catalog · ${provider} Low Balance Auto-Hide`
            : `Catalog · ${provider} Auto-Restore`,
        body:
          action === 'HIDDEN'
            ? `${provider} live balance ($${liveBalanceUsd.toFixed(2)}) fell below $${thresholdUsd.toFixed(2)}. Hid ${affectedPackages} linked pack(s).`
            : `${provider} live balance ($${liveBalanceUsd.toFixed(2)}) recovered above $${(thresholdUsd + hysteresisUsd).toFixed(2)}. Restored ${affectedPackages} linked pack(s).`,
        url: '/_ops-gate?section=packages',
        tag: `low-bal:${provider}`,
      });
    }

    return {
      ok: true,
      provider,
      status: action,
      reason:
        action === 'HIDDEN'
          ? `Verified live balance $${liveBalanceUsd.toFixed(2)} below $${thresholdUsd.toFixed(2)}. Auto-hid ${affectedPackages} linked pack(s).`
          : action === 'RESTORED'
            ? `Verified live balance $${liveBalanceUsd.toFixed(2)} recovered. Restored ${affectedPackages} linked pack(s).`
            : `Verified live balance $${liveBalanceUsd.toFixed(2)}. No visibility changes required.`,
      liveBalanceUsd,
      thresholdUsd,
      hysteresisUsd,
      affectedPackages,
      checkedAt: nowIso,
    };
  })();

  activeBalanceChecks.set(provider, run);
  try {
    return await run;
  } finally {
    activeBalanceChecks.delete(provider);
  }
}
