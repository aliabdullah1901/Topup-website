import os from 'node:os';
import { v4 as uuidv4 } from 'uuid';
import { getDispatchConfig } from '../config/env.ts';
import {
  CounterModel,
  DispatchQueueModel,
  OrderModel,
  OrderMessageModel,
  isMongooseConnected,
} from '../db/mongoose.ts';
import { notifyAdmins } from './adminPush.ts';
import { blindIndex, encrypt } from '../utils/crypto.ts';

export type QueueProvider = 'RAGNER' | 'GORIB' | 'TH_GAMERS';
export type QueueState = 'QUEUED' | 'CLAIMED' | 'COMPLETED' | 'NEEDS_REVIEW' | 'HELD_REVIEW';

export const QUEUE_PROVIDERS: readonly QueueProvider[] = ['RAGNER', 'GORIB', 'TH_GAMERS'];
export const WORKER_ID = `${os.hostname()}:${process.pid}:${uuidv4().slice(0, 8)}`;

export interface DispatchQueueEntry {
  _id: string;
  orderId: string;
  orderCode: string;
  idempotencyKey: string;
  provider: QueueProvider;
  pidKey: string | null;
  queueState: QueueState;
  queueSeq: number;
  leaseOwner: string | null;
  leaseExpiresAt: string | null;
  dispatchAttempted: boolean;
  batchId: string | null;
  batchStepIndex: number;
  batchTotal: number;
  lastErrorCode: string | null;
  reviewReason: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export function normalizeQueueProvider(raw: unknown): QueueProvider | null {
  const s = String(raw || '').trim().toUpperCase();
  if (s === 'RAGNER' || s === 'RAGNER_QUEUE' || s === 'PRICE_CHECK_DEFAULT_RAGNER') return 'RAGNER';
  if (s === 'GORIB' || s === 'GORIB_QUEUE') return 'GORIB';
  if (s === 'TH_GAMER' || s === 'TH_GAMERS' || s === 'TH_GAMER_QUEUE') return 'TH_GAMERS';
  return null;
}

/**
 * Computes a zero-PII HMAC blind index for per-(provider, playerId) sequential gating.
 * Returns null for REDEEM_CODE or blank player IDs so unrelated voucher orders aren't cross-blocked.
 */
export function computePidKey(provider: QueueProvider, playerId?: string | null): string | null {
  const normalized = String(playerId || '').trim().toLowerCase();
  if (!normalized || normalized === 'redeem_code') return null;
  return blindIndex(`pid_gate:${provider}:${normalized}`);
}

/**
 * Pure helper: decides how to handle a CLAIMED queue entry whose lease was inspected.
 * - Active lease -> keep running
 * - Expired AND dispatchAttempted === false -> safe to REQUEUE
 * - Expired AND dispatchAttempted === true -> NEVER auto-retry; move to NEEDS_REVIEW
 */
export function shouldReclaimExpiredLease(input: {
  dispatchAttempted: boolean;
  leaseExpired: boolean;
}): 'ACTIVE' | 'REQUEUE' | 'NEEDS_REVIEW' {
  if (!input.leaseExpired) return 'ACTIVE';
  return input.dispatchAttempted ? 'NEEDS_REVIEW' : 'REQUEUE';
}

/**
 * Pure helper: enforces strict single-flight claim rule per provider.
 */
export function canClaimProviderQueue(hasUnexpiredClaim: boolean): boolean {
  return !hasUnexpiredClaim;
}

/**
 * Pure helper: enforces per-PID sequential settlement gate before dispatching
 * the next queued order for the same (provider, normalizedPlayerId).
 */
export function isPidGateBlocked(input: {
  hasActiveClaimForPid: boolean;
  hasUnresolvedReviewForPid: boolean;
  lastCompletedAtMs: number | null;
  nowMs: number;
  cooldownMs: number;
}): { blocked: boolean; reason: 'PID_CLAIMED' | 'PID_REVIEW_PENDING' | 'PID_COOLDOWN' | null } {
  if (input.hasActiveClaimForPid) return { blocked: true, reason: 'PID_CLAIMED' };
  if (input.hasUnresolvedReviewForPid) return { blocked: true, reason: 'PID_REVIEW_PENDING' };
  if (
    input.lastCompletedAtMs !== null &&
    Number.isFinite(input.lastCompletedAtMs) &&
    input.nowMs - input.lastCompletedAtMs < Math.max(0, input.cooldownMs)
  ) {
    return { blocked: true, reason: 'PID_COOLDOWN' };
  }
  return { blocked: false, reason: null };
}

/**
 * Pure helper: decides whether remaining QUEUED steps in the same multi-unit batch
 * (e.g., 2x quantity) must be placed into HELD_REVIEW instead of auto-dispatched.
 */
export function shouldHaltBatchSiblings(input: {
  errorCode?: string | null;
  dispatchAttempted?: boolean;
  movedToManual?: boolean;
}): boolean {
  if (!input.movedToManual) return false;
  if (input.dispatchAttempted) return true;
  const code = String(input.errorCode || '').toUpperCase();
  return (
    code.includes('TIMEOUT') ||
    code.includes('HTTP_409') ||
    code.includes('DISPATCH_EXCEPTION') ||
    code.includes('LEASE_EXPIRED') ||
    code.includes('EMPTY_RESPONSE')
  );
}

async function nextQueueSeq(): Promise<number> {
  const counter = (await CounterModel.findOneAndUpdate(
    { _id: 'dispatch_queue_seq' },
    { $inc: { seq: 1 } },
    { upsert: true, returnDocument: 'after' }
  ).lean()) as { seq?: number } | null;
  return Number(counter?.seq || 1);
}

export async function enqueueOrderForDispatch(input: {
  orderId: string;
  orderCode: string;
  idempotencyKey: string;
  provider: QueueProvider;
  playerId?: string | null;
  batchId?: string | null;
  batchStepIndex?: number;
  batchTotal?: number;
}): Promise<{ enqueued: boolean; queueSeq: number | null; duplicate: boolean }> {
  if (!isMongooseConnected()) {
    return { enqueued: false, queueSeq: null, duplicate: false };
  }

  const orderId = String(input.orderId || '').trim();
  const orderCode = String(input.orderCode || '').trim();
  const idempotencyKey = String(input.idempotencyKey || orderCode).trim();
  const provider = normalizeQueueProvider(input.provider);

  if (!orderId || !orderCode || !idempotencyKey || !provider) {
    return { enqueued: false, queueSeq: null, duplicate: false };
  }

  // Fast duplicate check before consuming a sequence number
  const existing = (await DispatchQueueModel.findOne({
    $or: [{ orderId }, { idempotencyKey }],
  })
    .select({ queueSeq: 1 })
    .lean()) as { queueSeq?: number } | null;
  if (existing) {
    return {
      enqueued: false,
      queueSeq: typeof existing.queueSeq === 'number' ? existing.queueSeq : null,
      duplicate: true,
    };
  }

  const queueSeq = await nextQueueSeq();
  const now = new Date().toISOString();
  const pidKey = computePidKey(provider, input.playerId);
  const batchId = input.batchId ? String(input.batchId).trim() : null;
  const batchStepIndex =
    Number.isInteger(input.batchStepIndex) && (input.batchStepIndex as number) >= 0
      ? Number(input.batchStepIndex)
      : 0;
  const batchTotal =
    Number.isInteger(input.batchTotal) && (input.batchTotal as number) >= 1
      ? Number(input.batchTotal)
      : 1;

  try {
    await DispatchQueueModel.create({
      _id: `dq_${orderId}`,
      orderId,
      orderCode,
      idempotencyKey,
      provider,
      pidKey,
      queueState: 'QUEUED',
      queueSeq,
      leaseOwner: null,
      leaseExpiresAt: null,
      dispatchAttempted: false,
      batchId,
      batchStepIndex,
      batchTotal,
      lastErrorCode: null,
      reviewReason: null,
      completedAt: null,
      createdAt: now,
      updatedAt: now,
    });
  } catch (err: any) {
    if (err?.code === 11000 || String(err?.message || '').includes('duplicate key')) {
      const dup = (await DispatchQueueModel.findOne({
        $or: [{ orderId }, { idempotencyKey }],
      })
        .select({ queueSeq: 1 })
        .lean()) as { queueSeq?: number } | null;
      return {
        enqueued: false,
        queueSeq: typeof dup?.queueSeq === 'number' ? dup.queueSeq : null,
        duplicate: true,
      };
    }
    throw err;
  }

  await OrderModel.updateOne(
    {
      _id: orderId,
      $or: [
        { dispatchState: 'PENDING' },
        { dispatchState: { $exists: false } },
        { dispatchState: null },
      ],
    },
    {
      $set: {
        queueState: 'QUEUED',
        queueSeq,
        leaseOwner: null,
        leaseExpiresAt: null,
        dispatchAttempted: false,
        queueBatchId: batchId,
        queueBatchStepIndex: batchStepIndex,
        reviewReason: null,
        updatedAt: now,
      },
    }
  ).catch(() => {});

  return { enqueued: true, queueSeq, duplicate: false };
}

/**
 * Recovers expired CLAIMED leases strictly using the dispatchAttempted crash guard:
 * - dispatchAttempted === false -> safely reset back to QUEUED (no outbound request was sent)
 * - dispatchAttempted === true  -> NEVER auto-resend; move to NEEDS_REVIEW + hold batch + zero-PII alert
 */
export async function recoverExpiredDispatchLeases(): Promise<{
  requeued: number;
  movedToReview: number;
}> {
  if (!isMongooseConnected()) return { requeued: 0, movedToReview: 0 };

  const nowIso = new Date().toISOString();
  const expired = (await DispatchQueueModel.find({
    queueState: 'CLAIMED',
    leaseExpiresAt: { $lte: nowIso },
  })
    .limit(50)
    .lean()) as DispatchQueueEntry[];

  let requeued = 0;
  let movedToReview = 0;

  for (const entry of expired) {
    const decision = shouldReclaimExpiredLease({
      dispatchAttempted: Boolean(entry.dispatchAttempted),
      leaseExpired: true,
    });

    if (decision === 'REQUEUE') {
      const updated = await DispatchQueueModel.findOneAndUpdate(
        {
          _id: entry._id,
          queueState: 'CLAIMED',
          dispatchAttempted: false,
          leaseExpiresAt: { $lte: nowIso },
        },
        {
          $set: {
            queueState: 'QUEUED',
            leaseOwner: null,
            leaseExpiresAt: null,
            updatedAt: nowIso,
          },
        },
        { returnDocument: 'after' }
      ).lean();

      if (updated) {
        requeued += 1;
        await OrderModel.updateOne(
          {
            _id: entry.orderId,
            providerOrderId: { $in: [null, ''] },
            $or: [
              { dispatchState: 'PENDING' },
              { dispatchState: { $exists: false } },
              { dispatchState: null },
            ],
          },
          {
            $set: {
              queueState: 'QUEUED',
              leaseOwner: null,
              leaseExpiresAt: null,
              updatedAt: nowIso,
            },
          }
        ).catch(() => {});
      }
      continue;
    }

    const reviewReason = `Worker lease expired after outbound attempt on ${entry.provider}. Verify before any manual re-dispatch.`;
    const transitioned = await DispatchQueueModel.findOneAndUpdate(
      {
        _id: entry._id,
        queueState: 'CLAIMED',
        dispatchAttempted: true,
        leaseExpiresAt: { $lte: nowIso },
      },
      {
        $set: {
          queueState: 'NEEDS_REVIEW',
          leaseOwner: null,
          leaseExpiresAt: null,
          lastErrorCode: 'LEASE_EXPIRED_AFTER_ATTEMPT',
          reviewReason,
          updatedAt: nowIso,
        },
      },
      { returnDocument: 'after' }
    ).lean();

    if (!transitioned) continue;
    movedToReview += 1;

    await OrderModel.updateOne(
      {
        _id: entry.orderId,
        providerOrderId: { $in: [null, ''] },
        orderStatus: { $nin: ['COMPLETED', 'CANCELLED'] },
      },
      {
        $set: {
          queueState: 'NEEDS_REVIEW',
          leaseOwner: null,
          leaseExpiresAt: null,
          dispatchState: 'PENDING_MANUAL_PROCESSING',
          orderStatus: 'MANUAL_PROCESSING',
          routingTarget: 'MANUAL_DASHBOARD',
          dispatchErrorCode: 'LEASE_EXPIRED_AFTER_ATTEMPT',
          reviewReason,
          manualResolutionStatus: 'NEEDS_VERIFICATION',
          adminNotesEnc: encrypt(`[LEASE_EXPIRED_AFTER_ATTEMPT] ${reviewReason}`),
          updatedAt: nowIso,
        },
      }
    ).catch(() => {});

    if (entry.batchId) {
      await haltRemainingBatchSteps({
        batchId: entry.batchId,
        afterStepIndex: entry.batchStepIndex,
        reasonCode: 'PREVIOUS_STEP_NEEDS_REVIEW',
      });
    }

    // Strictly zero PII in Discord/Web Push alerts
    void notifyAdmins({
      title: 'Queue · Lease Expired After Dispatch',
      body: `Order ${entry.orderCode} (${entry.provider}) paused for manual verification (LEASE_EXPIRED_AFTER_ATTEMPT).`,
      url: '/_ops-gate?section=queues',
      tag: `queue-lease:${entry.orderCode}`,
    });
  }

  return { requeued, movedToReview };
}

async function isEntryBlockedByPidGate(
  entry: DispatchQueueEntry,
  nowMs: number,
  cooldownMs: number
): Promise<{ blocked: boolean; reason: string | null }> {
  if (!entry.pidKey) return { blocked: false, reason: null };

  const [activeForPid, reviewForPid, lastCompleted] = await Promise.all([
    DispatchQueueModel.exists({
      _id: { $ne: entry._id },
      provider: entry.provider,
      pidKey: entry.pidKey,
      queueState: 'CLAIMED',
    }),
    DispatchQueueModel.exists({
      _id: { $ne: entry._id },
      provider: entry.provider,
      pidKey: entry.pidKey,
      queueState: { $in: ['NEEDS_REVIEW', 'HELD_REVIEW'] },
      dispatchAttempted: true,
    }),
    DispatchQueueModel.findOne({
      _id: { $ne: entry._id },
      provider: entry.provider,
      pidKey: entry.pidKey,
      queueState: 'COMPLETED',
      completedAt: { $nin: [null, ''] },
    })
      .sort({ completedAt: -1 })
      .select({ completedAt: 1 })
      .lean() as Promise<{ completedAt?: string | null } | null>,
  ]);

  const lastCompletedAtMs = lastCompleted?.completedAt ? Date.parse(lastCompleted.completedAt) : null;
  return isPidGateBlocked({
    hasActiveClaimForPid: Boolean(activeForPid),
    hasUnresolvedReviewForPid: Boolean(reviewForPid),
    lastCompletedAtMs: Number.isFinite(lastCompletedAtMs) ? lastCompletedAtMs : null,
    nowMs,
    cooldownMs,
  });
}

/**
 * Claims strictly the oldest eligible QUEUED entry for `provider` (FIFO by queueSeq asc, createdAt asc)
 * only if:
 * 1) No unexpired CLAIMED entry exists for that same provider (single-flight), AND
 * 2) No prior order for the same (provider, pidKey) is CLAIMED, unresolved NEEDS_REVIEW/HELD_REVIEW
 *    (with dispatchAttempted=true), or within PID_SETTLE_COOLDOWN_MS.
 * Backed by the partial unique index `uniq_single_claimed_per_provider` at MongoDB level.
 */
export async function claimNextQueuedForProvider(
  provider: QueueProvider
): Promise<DispatchQueueEntry | null> {
  if (!isMongooseConnected()) return null;

  const { dispatchQueueLeaseMs, pidSettleCooldownMs } = getDispatchConfig();
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const activeClaim = await DispatchQueueModel.exists({
    provider,
    queueState: 'CLAIMED',
    leaseExpiresAt: { $gt: nowIso },
  });
  if (!canClaimProviderQueue(Boolean(activeClaim))) {
    return null;
  }

  // Inspect oldest FIFO candidates so a deferred PID never stalls unrelated customers
  const candidates = (await DispatchQueueModel.find({
    provider,
    queueState: 'QUEUED',
  })
    .sort({ queueSeq: 1, createdAt: 1 })
    .limit(25)
    .lean()) as DispatchQueueEntry[];

  if (candidates.length === 0) return null;

  const leaseExpiresAt = new Date(nowMs + dispatchQueueLeaseMs).toISOString();

  for (const cand of candidates) {
    const pidGate = await isEntryBlockedByPidGate(cand, nowMs, pidSettleCooldownMs);
    if (pidGate.blocked) {
      const pidPrefix = cand.pidKey ? cand.pidKey.slice(0, 8) : 'none';
      console.warn(
        `[pid-gate] deferred provider=${cand.provider} orderCode=${cand.orderCode} pidKey=${pidPrefix} reason=${pidGate.reason || 'UNKNOWN'}`
      );
      continue;
    }

    try {
      const claimed = (await DispatchQueueModel.findOneAndUpdate(
        {
          _id: cand._id,
          provider,
          queueState: 'QUEUED',
        },
        {
          $set: {
            queueState: 'CLAIMED',
            leaseOwner: WORKER_ID,
            leaseExpiresAt,
            updatedAt: nowIso,
          },
        },
        { returnDocument: 'after' }
      ).lean()) as DispatchQueueEntry | null;

      if (!claimed) continue;

      await OrderModel.updateOne(
        { _id: claimed.orderId },
        {
          $set: {
            queueState: 'CLAIMED',
            leaseOwner: WORKER_ID,
            leaseExpiresAt,
            updatedAt: nowIso,
          },
        }
      ).catch(() => {});

      return claimed;
    } catch (err: any) {
      if (err?.code === 11000 || String(err?.message || '').includes('duplicate key')) {
        return null;
      }
      throw err;
    }
  }

  return null;
}

/**
 * Persists dispatchAttempted = true strictly BEFORE any outbound HTTP request to a supplier.
 */
export async function markDispatchAttempted(orderId: string): Promise<void> {
  if (!isMongooseConnected()) return;
  const nowIso = new Date().toISOString();
  await Promise.all([
    DispatchQueueModel.updateOne(
      { orderId },
      { $set: { dispatchAttempted: true, updatedAt: nowIso } }
    ).catch(() => {}),
    OrderModel.updateOne(
      { _id: orderId },
      { $set: { dispatchAttempted: true, updatedAt: nowIso } }
    ).catch(() => {}),
  ]);
}

export async function completeQueueEntry(orderId: string): Promise<void> {
  if (!isMongooseConnected()) return;
  const nowIso = new Date().toISOString();
  await Promise.all([
    DispatchQueueModel.updateOne(
      { orderId },
      {
        $set: {
          queueState: 'COMPLETED',
          leaseOwner: null,
          leaseExpiresAt: null,
          completedAt: nowIso,
          updatedAt: nowIso,
        },
      }
    ).catch(() => {}),
    OrderModel.updateOne(
      { _id: orderId },
      {
        $set: {
          queueState: 'COMPLETED',
          leaseOwner: null,
          leaseExpiresAt: null,
          updatedAt: nowIso,
        },
      }
    ).catch(() => {}),
  ]);
}

/**
 * Places remaining QUEUED sibling orders in the same multi-unit batch into HELD_REVIEW
 * (NOT CANCELLED and never storing sentinel strings in redeem/delivery codes).
 */
export async function haltRemainingBatchSteps(input: {
  batchId: string;
  afterStepIndex: number;
  reasonCode: string;
}): Promise<number> {
  if (!isMongooseConnected() || !input.batchId) return 0;
  const nowIso = new Date().toISOString();
  const safeReasonCode = String(input.reasonCode || 'PREVIOUS_STEP_NEEDS_REVIEW').slice(0, 64);
  const reviewReason =
    'Held for manual check because an earlier unit in this batch requires verification.';

  const remaining = (await DispatchQueueModel.find({
    batchId: input.batchId,
    queueState: 'QUEUED',
    batchStepIndex: { $gt: input.afterStepIndex },
  })
    .sort({ batchStepIndex: 1 })
    .lean()) as DispatchQueueEntry[];

  let halted = 0;
  for (const sib of remaining) {
    const updated = await DispatchQueueModel.findOneAndUpdate(
      {
        _id: sib._id,
        queueState: 'QUEUED',
      },
      {
        $set: {
          queueState: 'HELD_REVIEW',
          leaseOwner: null,
          leaseExpiresAt: null,
          lastErrorCode: safeReasonCode,
          reviewReason,
          updatedAt: nowIso,
        },
      },
      { returnDocument: 'after' }
    ).lean();
    if (!updated) continue;
    halted += 1;

    await OrderModel.updateOne(
      {
        _id: sib.orderId,
        providerOrderId: { $in: [null, ''] },
        orderStatus: { $nin: ['COMPLETED', 'CANCELLED'] },
        $or: [
          { dispatchState: 'PENDING' },
          { dispatchState: { $exists: false } },
          { dispatchState: null },
        ],
      },
      {
        $set: {
          queueState: 'HELD_REVIEW',
          leaseOwner: null,
          leaseExpiresAt: null,
          dispatchState: 'PENDING_MANUAL_PROCESSING',
          orderStatus: 'HELD_REVIEW',
          routingTarget: 'MANUAL_DASHBOARD',
          dispatchErrorCode: safeReasonCode,
          reviewReason,
          manualResolutionStatus: 'NEEDS_VERIFICATION',
          adminNotesEnc: encrypt(`[${safeReasonCode}] ${reviewReason}`),
          updatedAt: nowIso,
        },
      }
    ).catch(() => {});

    await OrderMessageModel.create({
      _id: uuidv4(),
      orderId: sib.orderId,
      senderRole: 'SYSTEM',
      senderId: 'SYSTEM',
      message: 'Your order has been paused for manual verification by our team. We will update you shortly.',
      requestedAmount: null,
      createdAt: nowIso,
    }).catch(() => {});
  }

  if (halted > 0) {
    void notifyAdmins({
      title: 'Queue · Multi-Unit Batch Held',
      body: `Held ${halted} remaining queued unit(s) for manual review after an earlier item paused (${safeReasonCode}).`,
      url: '/_ops-gate?section=queues',
      tag: `queue-batch:${input.batchId.slice(0, 12)}`,
    });
  }

  return halted;
}

export async function markQueueNeedsReview(input: {
  orderId: string;
  errorCode?: string | null;
  reviewReason?: string | null;
  targetState?: 'NEEDS_REVIEW' | 'HELD_REVIEW';
  haltBatch?: boolean;
}): Promise<void> {
  if (!isMongooseConnected()) return;
  const nowIso = new Date().toISOString();
  const safeErrorCode = String(input.errorCode || 'NEEDS_REVIEW').slice(0, 64);
  const safeReason = input.reviewReason
    ? String(input.reviewReason).slice(0, 300)
    : `Paused for manual review (${safeErrorCode}).`;
  const targetState = input.targetState || 'NEEDS_REVIEW';

  const entry = (await DispatchQueueModel.findOneAndUpdate(
    { orderId: input.orderId },
    {
      $set: {
        queueState: targetState,
        leaseOwner: null,
        leaseExpiresAt: null,
        lastErrorCode: safeErrorCode,
        reviewReason: safeReason,
        updatedAt: nowIso,
      },
    },
    { returnDocument: 'after' }
  ).lean()) as DispatchQueueEntry | null;

  await OrderModel.updateOne(
    { _id: input.orderId },
    {
      $set: {
        queueState: targetState,
        leaseOwner: null,
        leaseExpiresAt: null,
        reviewReason: safeReason,
        updatedAt: nowIso,
      },
    }
  ).catch(() => {});

  if (input.haltBatch && entry?.batchId) {
    await haltRemainingBatchSteps({
      batchId: entry.batchId,
      afterStepIndex: entry.batchStepIndex,
      reasonCode: 'PREVIOUS_STEP_NEEDS_REVIEW',
    });
  }
}

export async function getQueueEntryByOrderId(orderId: string): Promise<DispatchQueueEntry | null> {
  if (!isMongooseConnected()) return null;
  return (await DispatchQueueModel.findOne({ orderId }).lean()) as DispatchQueueEntry | null;
}
