import crypto from 'node:crypto';
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { v4 as uuidv4 } from 'uuid';
import { store } from '../db/store.ts';
import { requireActiveCustomer, requireAuth } from '../middleware/auth.ts';
import { notifyAdmins } from '../services/adminPush.ts';
import { uploadImageToImageKit } from '../services/imagekit.ts';
import { findActivePausedNoticeForPack } from '../services/manualNotices.ts';
import { enqueueOrderForDispatch } from '../services/dispatchQueue.ts';
import { getCachedPlayerName, setCachedPlayerName } from '../services/playerNameCache.ts';
import {
  kickAutomatedOrderCycle,
  proxyRagnerQrAction,
  resolvePrimaryProviderForOrder,
  validatePlayerDirect,
  validatePlayerForPackage,
} from '../services/providers.ts';
import { maskDeliveryCodes, openDeliveryCodes } from '../services/codeVault.ts';
import { isOrderOwnedByCaller } from '../security/ssrfAndAuth.ts';
import { logAudit } from '../utils/audit.ts';
import { encrypt, hashSecret, safeDecrypt, verifySecret } from '../utils/crypto.ts';
import { sanitizeDeliveryCodes } from '../utils/deliveryCodes.ts';
import {
  isValidReceiptPlayerName,
  normalizeProductReceiptType,
  parseUcAmountFromPackageName,
} from '../utils/receipt.ts';
import { resolvePackageRouting } from '../utils/routing.ts';
import { computeTransactionHmac } from '../utils/walletIntegrity.ts';
import {
  changePasswordSchema,
  createCartOrderSchema,
  createOrderMessageSchema,
  createOrderSchema,
  imageUploadSchema,
  paymentClearSchema,
  validatePlayerSchema,
  validatePlayerWithForceSchema,
  walletTopupSchema,
} from '../validation/schemas.ts';

export const customerRouter = Router();

customerRouter.use(requireAuth, requireActiveCustomer);

const mutationLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'RATE_LIMITED', message: 'Too many requests. Please slow down.' },
});

const validateLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 12,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'RATE_LIMITED', message: 'Please wait a moment before checking another Player ID.' },
});

const receiptLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 40,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'RATE_LIMITED', message: 'Too many receipt requests. Please wait a moment.' },
});

function formatCustomerOrder(row: any) {
  const deliveryCodes = sanitizeDeliveryCodes(openDeliveryCodes(row.delivery_codes_enc));
  const deliveryCodesMasked = maskDeliveryCodes(deliveryCodes);
  return {
    id: row.id,
    orderCode: row.order_code,
    packageId: row.package_id,
    packageName: row.package_name,
    packageCategory: row.package_category,
    playerId: safeDecrypt(row.player_id_enc),
    playerNickname: row.player_nickname_enc ? safeDecrypt(row.player_nickname_enc) : null,
    unitPriceSnapshot: row.unit_price_snapshot,
    paymentMethod: row.payment_method,
    paymentMethodName: row.payment_method_name || null,
    paymentRef: row.payment_ref_enc ? safeDecrypt(row.payment_ref_enc) : null,
    screenshotUrl: row.screenshot_url || null,
    paymentStatus: row.payment_status,
    orderStatus: row.order_status,
    queueState: row.queue_state || null,
    queueSeq: typeof row.queue_seq === 'number' ? row.queue_seq : null,
    reviewReason: row.review_reason || null,
    refundedUsd: row.refunded_usd || 0,
    refundedAt: row.refunded_at || null,
    refundTxId: row.refund_tx_id || null,
    refundStatus: row.refund_status || 'NOT_REFUNDED',
    deliveryCodes,
    deliveryCodesMasked,
    hasDeliveryCodes: deliveryCodes.length > 0,
    codesCount: deliveryCodes.length,
    receiptType: normalizeProductReceiptType(row.receipt_type),
    isBulkOrder: Boolean(row.is_bulk_order),
    completedAt: row.completed_at || null,
    durationSeconds:
      typeof row.duration_seconds === 'number' && Number.isFinite(row.duration_seconds)
        ? row.duration_seconds
        : null,
    cancelledAt: row.cancelled_at || null,
    cancelSource: row.cancel_source || null,
    cancelReason: row.cancel_reason || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

customerRouter.get('/packages', async (_req, res) => {
  const data = await store.listCustomerPackagesGrouped();
  res.json(data);
});

customerRouter.get('/payment-methods', async (_req, res) => {
  const paymentMethods = await store.listPaymentMethods(true);
  res.json({ paymentMethods });
});

customerRouter.post('/upload-screenshot', mutationLimiter, async (req, res) => {
  const parsed = imageUploadSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Select a valid PNG, JPG, WebP, or GIF screenshot.' });
    return;
  }
  const uploaded = await uploadImageToImageKit(parsed.data.dataUrl, 'payment-proof', '/topupstore/receipts');
  if (uploaded.uploaded && uploaded.url) {
    res.json({ ok: true, url: uploaded.url, provider: 'imagekit', storage: 'imagekit' });
    return;
  }
  // Guard against multi-MB inline base64 strings bloating MongoDB order documents when ImageKit is unavailable
  const maxInlineChars = 1_500_000;
  if (parsed.data.dataUrl.length > maxInlineChars) {
    res.status(413).json({
      error: 'RECEIPT_TOO_LARGE',
      message: 'Receipt image is too large for inline fallback storage. Please upload a smaller or compressed screenshot (under ~1 MB) and retry.',
    });
    return;
  }
  res.json({
    ok: true,
    url: parsed.data.dataUrl,
    provider: 'inline',
    storage: 'inline',
    warning: uploaded.error || 'Image storage fallback active; receipt saved compactly.',
  });
});

customerRouter.post('/account/password', mutationLimiter, async (req, res) => {
  const c = req.customerUser!;
  const parsed = changePasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: 'Current password and a new password (at least 6 characters) are required.',
    });
    return;
  }

  const record = await store.findCustomerById(c.id);
  if (!record) {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Account not found.' });
    return;
  }

  const valid = await verifySecret(parsed.data.currentAccessCode, record.accessCodeHash);
  if (!valid) {
    res.status(401).json({ error: 'INVALID_PASSWORD', message: 'Current password is incorrect.' });
    return;
  }

  const nextHash = await hashSecret(parsed.data.newAccessCode);
  await store.updateCustomerPassword(c.id, nextHash);

  await logAudit({
    actorType: 'CUSTOMER',
    actorId: c.id,
    action: 'CUSTOMER_PASSWORD_UPDATED',
    entityType: 'Customer',
    entityId: c.id,
  });

  res.json({ ok: true, message: 'Password updated successfully.' });
});

customerRouter.post('/validate-player', validateLimiter, async (req, res) => {
  const parsed = validatePlayerWithForceSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Valid packageId and playerId are required.' });
    return;
  }

  const { packageId, playerId, serverId, forceRefresh } = parsed.data;
  const pkg = await store.findPackageById(packageId);
  if (!pkg || !pkg.catActive || pkg.visibilityMode === 'ADMIN_ONLY_TEMP') {
    res.status(404).json({ error: 'PACKAGE_NOT_FOUND', message: 'Selected package does not exist or is unavailable.' });
    return;
  }
  if (!forceRefresh) {
    const cached = getCachedPlayerName(packageId, playerId, serverId);
    if (cached) {
      res.json({
        ...cached,
        valid: true,
        nickname: cached.playerName,
        cached: true,
      });
      return;
    }
  }

  const result = await validatePlayerForPackage(packageId, playerId, serverId);
  if (result && ((result as any).valid || (result as any).ok) && ((result as any).nickname || (result as any).playerName)) {
    setCachedPlayerName(packageId, playerId, serverId, result as unknown as Record<string, unknown>);
  }
  res.json({ ...result, cached: false });
});

customerRouter.get('/wallet', async (req, res) => {
  const c = req.customerUser!;
  try {
    await store.verifyAndReadWalletIntegrity(c.id, { action: 'CUSTOMER_READ_WALLET', actorId: c.id });
  } catch {
    res.status(409).json({
      error: 'LEDGER_INTEGRITY_ERROR',
      message: 'Unable to verify your balance right now. Please retry shortly or contact support.',
    });
    return;
  }

  if (c.customerType === 'REGULAR') {
    res.json({
      customerType: c.customerType,
      unpaidLedgerBalance: c.unpaidLedgerBalance,
      creditLimit: c.creditLimit,
      availableCredit: Math.max(0, c.creditLimit - c.unpaidLedgerBalance),
    });
    return;
  }

  res.json({
    customerType: c.customerType,
    walletBalance: c.walletBalance,
  });
});

customerRouter.get('/wallet/transactions', async (req, res) => {
  const c = req.customerUser!;
  const transactions = await store.listCustomerTransactions(c.id);
  res.json({ transactions });
});

customerRouter.post('/wallet/topup', mutationLimiter, async (req, res) => {
  const c = req.customerUser!;
  if (c.customerType !== 'NON_REGULAR') {
    res.status(403).json({
      error: 'FORBIDDEN_FOR_ACCOUNT_TYPE',
      message: 'Wallet top-ups are only available for NON_REGULAR accounts.',
    });
    return;
  }

  const parsed = walletTopupSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: 'Valid amount and payment screenshot are required.',
    });
    return;
  }

  const { amount, paymentMethodName, paymentRef, screenshotUrl, clientRequestId } = parsed.data;
  const existing = await store.findTransactionByClientRequestId(clientRequestId);

  if (existing) {
    if (existing.customerId !== c.id) {
      res.status(409).json({ error: 'IDEMPOTENCY_CONFLICT', message: 'Duplicate request identifier.' });
      return;
    }
    res.json({
      idempotentReplay: true,
      transaction: {
        id: existing.id,
        type: existing.type,
        amount: existing.amount,
        paymentRef: existing.paymentRefEnc ? safeDecrypt(existing.paymentRefEnc) : null,
        status: existing.status,
        createdAt: existing.createdAt,
      },
    });
    return;
  }

  const txId = uuidv4();
  const now = new Date().toISOString();
  const encRef = paymentRef ? encrypt(paymentRef) : null;
  const encAmount = encrypt(String(amount));
  const hmac = computeTransactionHmac(txId, c.id, 'DEPOSIT', amount, 'PENDING_VERIFICATION');

  await store.createDepositTransaction({
    id: txId,
    clientRequestId,
    customerId: c.id,
    amount,
    amountEnc: encAmount,
    paymentMethodName: paymentMethodName || null,
    paymentRefEnc: encRef,
    screenshotUrl,
    integrityHmac: hmac,
    now,
  });

  await logAudit({
    actorType: 'CUSTOMER',
    actorId: c.id,
    action: 'WALLET_TOPUP_REQUESTED',
    entityType: 'WalletTransaction',
    entityId: txId,
    metadata: { amount, paymentMethodName: paymentMethodName || null, hasScreenshot: true },
  });

  void notifyAdmins({
    title: 'Deposit Waiting Approval',
    body: `New wallet deposit request for PKR ${(amount / 100).toLocaleString('en-US')}.`,
    url: '/_ops-gate?section=verifications',
    tag: 'pending-approval:DEPOSIT',
  });

  res.status(201).json({
    idempotentReplay: false,
    transaction: {
      id: txId,
      type: 'DEPOSIT',
      amount,
      paymentMethodName: paymentMethodName || null,
      paymentRef: paymentRef || null,
      screenshotUrl,
      status: 'PENDING_VERIFICATION',
      createdAt: now,
    },
  });
});

customerRouter.post('/wallet/payment-clear', mutationLimiter, async (req, res) => {
  const c = req.customerUser!;
  if (c.customerType !== 'REGULAR') {
    res.status(403).json({
      error: 'FORBIDDEN_FOR_ACCOUNT_TYPE',
      message: 'Payment clear requests are only for credit accounts.',
    });
    return;
  }

  const parsed = paymentClearSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: 'Please enter a valid amount and upload a payment screenshot.',
    });
    return;
  }

  const { amount, paymentMethodName, paymentRef, screenshotUrl, clientRequestId } = parsed.data;
  const existing = await store.findTransactionByClientRequestId(clientRequestId);
  if (existing) {
    if (existing.customerId !== c.id) {
      res.status(409).json({ error: 'DUPLICATE_REQUEST', message: 'Duplicate payment request.' });
      return;
    }
    res.json({
      idempotentReplay: true,
      transaction: {
        id: existing.id,
        type: existing.type,
        amount: existing.amount,
        paymentRef: existing.paymentRefEnc ? safeDecrypt(existing.paymentRefEnc) : null,
        status: existing.status,
        createdAt: existing.createdAt,
      },
    });
    return;
  }

  const txId = uuidv4();
  const now = new Date().toISOString();
  const hmac = computeTransactionHmac(txId, c.id, 'PAYMENT_CLEAR', amount, 'PENDING_VERIFICATION');

  await store.createPaymentClearTransaction({
    id: txId,
    clientRequestId,
    customerId: c.id,
    amount,
    amountEnc: encrypt(String(amount)),
    paymentMethodName: paymentMethodName || null,
    paymentRefEnc: paymentRef ? encrypt(paymentRef) : null,
    screenshotUrl,
    integrityHmac: hmac,
    now,
  });

  await logAudit({
    actorType: 'CUSTOMER',
    actorId: c.id,
    action: 'PAYMENT_CLEAR_REQUESTED',
    entityType: 'WalletTransaction',
    entityId: txId,
    metadata: { amount, paymentMethodName: paymentMethodName || null, hasScreenshot: true },
  });

  void notifyAdmins({
    title: 'Payment Clear Waiting Approval',
    body: `New payment clear request for PKR ${(amount / 100).toLocaleString('en-US')}.`,
    url: '/_ops-gate?section=verifications',
    tag: 'pending-approval:PAYMENT_CLEAR',
  });

  res.status(201).json({
    idempotentReplay: false,
    transaction: {
      id: txId,
      type: 'PAYMENT_CLEAR',
      amount,
      paymentMethodName: paymentMethodName || null,
      paymentRef: paymentRef || null,
      screenshotUrl,
      status: 'PENDING_VERIFICATION',
      createdAt: now,
    },
  });
});

customerRouter.post('/orders', mutationLimiter, async (req, res) => {
  const c = req.customerUser!;
  const parsed = createOrderSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: 'Valid packageId, Player ID(s), paymentMethod, and clientRequestId are required.',
    });
    return;
  }

  const {
    packageId,
    playerId,
    playerIds,
    quantity = 1,
    paymentMethod,
    paymentMethodId,
    paymentMethodName,
    paymentRef,
    screenshotUrl,
    clientRequestId,
  } = parsed.data;

  const pkg = await store.findPackageById(packageId);
  if (!pkg || !pkg.catActive || pkg.visibilityMode === 'ADMIN_ONLY_TEMP') {
    res.status(404).json({ error: 'PACKAGE_NOT_FOUND', message: 'Selected package does not exist or is unavailable.' });
    return;
  }
  if (!pkg.isAvailable || pkg.tempRemoved || pkg.autoHiddenByLowBalance) {
    res.status(409).json({
      error: pkg.autoHiddenByLowBalance ? 'TEMPORARILY_UNAVAILABLE' : 'OUT_OF_STOCK',
      message: pkg.autoHiddenByLowBalance
        ? 'Selected package is temporarily paused while stock is being replenished.'
        : 'Selected package is currently out of stock.',
    });
    return;
  }
  const pausedNotice = await findActivePausedNoticeForPack(pkg.id);
  if (pausedNotice) {
    res.status(409).json({
      error: 'PACK_PAUSED_BY_NOTICE',
      message: `${pausedNotice.title}: ${pausedNotice.message}`,
      notice: pausedNotice,
    });
    return;
  }

  const isRedeemProduct = pkg.requiresPlayerId === false;
  let normalizedIds: string[];
  if (isRedeemProduct) {
    normalizedIds = ['REDEEM_CODE'];
  } else {
    // Deduplicate & normalize submitted Player IDs
    const rawList = Array.isArray(playerIds) && playerIds.length > 0 ? playerIds : playerId ? [playerId] : [];
    normalizedIds = Array.from(new Set(rawList.map((id) => id.trim()).filter((id) => id.length >= 3)));
    if (normalizedIds.length === 0) {
      res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Please enter at least one valid Player ID.' });
      return;
    }
  }

  const expandedIds: string[] = [];
  for (const pid of normalizedIds) {
    for (let q = 0; q < quantity; q++) {
      expandedIds.push(pid);
    }
  }
  if (expandedIds.length > 100) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: 'Maximum 100 total top-up orders per checkout.',
    });
    return;
  }

  const isBulkIds = !isRedeemProduct && normalizedIds.length > 1;
  if (isBulkIds && !pkg.allowBulkIds) {
    res.status(400).json({
      error: 'BULK_NOT_ENABLED',
      message: 'This product only accepts one Player ID per order.',
    });
    return;
  }

  const isMultiOrder = expandedIds.length > 1;
  const skipNameCheck = isRedeemProduct || normalizedIds.length > 2;
  const keyForIndex = (idx: number) => {
    if (!isMultiOrder) return clientRequestId;
    return skipNameCheck ? `${clientRequestId}:${idx}` : `${clientRequestId}:v${idx}`;
  };

  // Check idempotency across the whole request (or first item)
  const firstKey = keyForIndex(0);
  const existingFirst = await store.findOrderByClientRequestId(firstKey);
  if (existingFirst) {
    if (existingFirst.customer_id !== c.id) {
      res.status(409).json({ error: 'IDEMPOTENCY_CONFLICT', message: 'Duplicate client request ID.' });
      return;
    }
    const existingOrders: any[] = [existingFirst];
    if (isMultiOrder) {
      for (let i = 1; i < expandedIds.length; i++) {
        const nextRow = await store.findOrderByClientRequestId(keyForIndex(i));
        if (nextRow && nextRow.customer_id === c.id) existingOrders.push(nextRow);
      }
    }
    const formatted = existingOrders.map(formatCustomerOrder);
    res.json({ idempotentReplay: true, order: formatted[0], orders: formatted });
    return;
  }

  // Cap active pending orders (including this batch) for self-serve NON_REGULAR accounts
  const customerRecordForCap = await store.findCustomerById(c.id);
  if (customerRecordForCap?.signupSource === 'SELF_SERVE' && c.customerType === 'NON_REGULAR') {
    const activePending = await store.countActivePendingOrdersForCustomer(c.id);
    if (activePending + expandedIds.length > 2) {
      const remainingSlots = Math.max(0, 2 - activePending);
      res.status(429).json({
        error: 'PENDING_ORDER_LIMIT',
        message:
          remainingSlots === 0
            ? 'You already have 2 orders in progress. Please wait for one to finish before placing another.'
            : `Self-serve accounts can have at most 2 orders in progress (${remainingSlots} slot${remainingSlots === 1 ? '' : 's'} remaining).`,
      });
      return;
    }
  }

  if (c.customerType === 'REGULAR' && paymentMethod !== 'CREDIT_LEDGER') {
    res.status(400).json({
      error: 'INVALID_PAYMENT_METHOD',
      message: 'REGULAR accounts must use CREDIT_LEDGER.',
    });
    return;
  }
  if (c.customerType === 'NON_REGULAR' && paymentMethod === 'CREDIT_LEDGER') {
    res.status(400).json({
      error: 'INVALID_PAYMENT_METHOD',
      message: 'NON_REGULAR accounts cannot use CREDIT_LEDGER.',
    });
    return;
  }

  let resolvedPaymentMethodName: string | null = paymentMethodName?.trim() || null;
  if (paymentMethod === 'DIRECT_PAYMENT_VERIFY') {
    if (!screenshotUrl || screenshotUrl.trim().length < 10) {
      res.status(400).json({
        error: 'SCREENSHOT_REQUIRED',
        message: 'Please upload your payment screenshot for direct transfer.',
      });
      return;
    }
    if (paymentMethodId) {
      const methods = await store.listPaymentMethods(true);
      const found = methods.find((m) => m.id === paymentMethodId);
      if (found) {
        resolvedPaymentMethodName = `${found.name} — ${found.accountTitle}`;
      }
    }
  }

  const routingTarget = resolvePackageRouting(pkg.name, pkg.routingMode);
  const now = new Date().toISOString();
  const paymentRefEnc = paymentRef ? encrypt(paymentRef) : null;
  const createdOrders: any[] = [];
  let anyInsufficientFallback = false;
  let totalShortfallCents = 0;

  try {
    for (let idx = 0; idx < expandedIds.length; idx++) {
      const currentPlayerId = expandedIds[idx];
      const itemClientReqId = keyForIndex(idx);

      // Guard against concurrent duplicate requests for this exact item key
      const dupCheck = await store.findOrderByClientRequestId(itemClientReqId);
      if (dupCheck && dupCheck.customer_id === c.id) {
        createdOrders.push(formatCustomerOrder(dupCheck));
        continue;
      }

      // Do not call Ragner name verification API after the order is submitted
      const playerNicknameEnc: string | null = null;

      const orderId = uuidv4();
      const orderCode = `ORD-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
      const playerIdEnc = encrypt(currentPlayerId);

      try {
        const result = await store.createOrderAtomic({
          orderId,
          orderCode,
          clientRequestId: itemClientReqId,
          customerId: c.id,
          customerType: c.customerType,
          packageId: pkg.id,
          packagePrice: pkg.price,
          playerIdEnc,
          playerNicknameEnc,
          paymentMethod,
          paymentMethodName: resolvedPaymentMethodName,
          paymentRefEnc,
          screenshotUrl: paymentMethod === 'DIRECT_PAYMENT_VERIFY' ? screenshotUrl?.trim() || null : null,
          routingTarget,
          isBulkOrder: isMultiOrder,
          allowShortfallFallback: true,
          now,
        });

        if (result.insufficientFallback) {
          anyInsufficientFallback = true;
          totalShortfallCents += result.shortfallCents;
          const shortfallLabel = `PKR ${(result.shortfallCents / 100).toLocaleString('en-US', {
            minimumFractionDigits: 0,
            maximumFractionDigits: 2,
          })}`;
          await store.createOrderMessage({
            id: uuidv4(),
            orderId,
            senderRole: 'SYSTEM',
            senderId: 'SYSTEM',
            message:
              c.customerType === 'REGULAR'
                ? `This order exceeds your available credit by ${shortfallLabel}. It has been sent to our team for manual confirmation — check Billing for payment options or wait for a message here.`
                : `Your balance is short by ${shortfallLabel}. This order has been placed in manual review — our team will send payment details here shortly.`,
            requestedAmount: result.shortfallCents > 0 ? result.shortfallCents : pkg.price,
            now,
          });
        }

        await logAudit({
          actorType: 'CUSTOMER',
          actorId: c.id,
          action: result.insufficientFallback ? 'ORDER_CREATED_MANUAL_FALLBACK' : 'ORDER_CREATED',
          entityType: 'Order',
          entityId: orderId,
          metadata: {
            orderCode,
            packageId: pkg.id,
            price: pkg.price,
            paymentMethod,
            routingTarget: result.insufficientFallback ? 'MANUAL_DASHBOARD' : routingTarget,
            shortfallCents: result.shortfallCents,
            bulkIndex: isMultiOrder ? idx : undefined,
            bulkTotal: isMultiOrder ? expandedIds.length : undefined,
            nameVerified: Boolean(playerNicknameEnc),
          },
        });

        if (result.order.payment_status === 'PENDING_VERIFICATION' || result.insufficientFallback) {
          void notifyAdmins({
            title: result.insufficientFallback
              ? 'Order Needs Payment Review'
              : 'New Order Payment Waiting',
            body: `Order ${orderCode} (${pkg.name}) is waiting in Approvals.`,
            url: '/_ops-gate?section=verifications',
            tag: result.insufficientFallback
              ? 'pending-approval:SHORTFALL'
              : 'pending-approval:ORDER_PAYMENT',
          });
        }

        let finalOrderRow = result.order;
        if (
          !result.insufficientFallback &&
          result.order.payment_status === 'APPROVED' &&
          result.order.order_status === 'QUEUED' &&
          result.order.routing_target !== 'MANUAL_DASHBOARD'
        ) {
          const queueProvider = await resolvePrimaryProviderForOrder(result.order);
          if (queueProvider) {
            const enqueued = await enqueueOrderForDispatch({
              orderId,
              orderCode,
              idempotencyKey: orderCode,
              provider: queueProvider,
              playerId: safeDecrypt(result.order.player_id_enc),
              batchId: clientRequestId,
              batchStepIndex: idx,
              batchTotal: expandedIds.length,
            });
            if (enqueued.queueSeq !== null) {
              finalOrderRow = {
                ...finalOrderRow,
                queue_state: 'QUEUED',
                queue_seq: enqueued.queueSeq,
              };
            }
          }
        }

        createdOrders.push(formatCustomerOrder(finalOrderRow));
      } catch (innerErr: any) {
        const isDup =
          innerErr?.code === 11000 || String(innerErr?.message || '').includes('duplicate key');
        if (isDup) {
          const existingRow = await store.findOrderByClientRequestId(itemClientReqId);
          if (existingRow && existingRow.customer_id === c.id) {
            createdOrders.push(formatCustomerOrder(existingRow));
            continue;
          }
        }
        throw innerErr;
      }
    }

    const hasQueuedOrders = createdOrders.some(
      (o) => o.paymentStatus === 'APPROVED' && o.orderStatus === 'QUEUED'
    );
    if (hasQueuedOrders) {
      kickAutomatedOrderCycle();
    }

    res.status(hasQueuedOrders ? 202 : 201).json({
      status: hasQueuedOrders ? 'ACCEPTED' : 'CREATED',
      batchId: clientRequestId,
      orderIds: createdOrders.map((o) => o.id),
      idempotentReplay: false,
      insufficientFallback: anyInsufficientFallback,
      shortfallCents: totalShortfallCents,
      order: createdOrders[0],
      orders: createdOrders,
    });
  } catch (err: any) {
    if (
      err?.message === 'LEDGER_INTEGRITY_MISMATCH' ||
      err?.message === 'WALLET_INTEGRITY_VERSION_CONFLICT'
    ) {
      res.status(409).json({
        error: 'ACCOUNT_CHECK_FAILED',
        message: 'Unable to verify your balance right now. Please retry shortly or contact support.',
      });
      return;
    }
    throw err;
  }
});

customerRouter.post('/orders/cart', mutationLimiter, async (req, res) => {
  const c = req.customerUser!;
  const parsed = createCartOrderSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: 'Cart requires at least one valid item with Player ID and package.',
    });
    return;
  }

  const {
    items,
    paymentMethod,
    paymentMethodId,
    paymentMethodName,
    paymentRef,
    screenshotUrl,
    clientRequestId,
  } = parsed.data;

  // Load and validate all unique packages referenced by the cart BEFORE checking Player IDs
  const pkgCache = new Map<string, any>();
  for (const item of items) {
    if (pkgCache.has(item.packageId)) continue;
    const pkg = await store.findPackageById(item.packageId);
    if (!pkg || !pkg.catActive || pkg.visibilityMode === 'ADMIN_ONLY_TEMP') {
      res.status(404).json({
        error: 'PACKAGE_NOT_FOUND',
        message: 'One of the packages in your cart does not exist or is unavailable.',
      });
      return;
    }
    if (!pkg.isAvailable || pkg.tempRemoved || pkg.autoHiddenByLowBalance) {
      res.status(409).json({
        error: pkg.autoHiddenByLowBalance ? 'TEMPORARILY_UNAVAILABLE' : 'OUT_OF_STOCK',
        message: pkg.autoHiddenByLowBalance
          ? `${pkg.name} is temporarily paused while stock is being replenished. Remove it from your cart to continue.`
          : `${pkg.name} is currently out of stock. Remove it from your cart to continue.`,
      });
      return;
    }
    const pausedNotice = await findActivePausedNoticeForPack(pkg.id);
    if (pausedNotice) {
      res.status(409).json({
        error: 'PACK_PAUSED_BY_NOTICE',
        message: `${pkg.name} is paused — ${pausedNotice.title}: ${pausedNotice.message}`,
        notice: pausedNotice,
      });
      return;
    }
    pkgCache.set(item.packageId, pkg);
  }

  // Expand cart items (supports multiple packs on same ID, redeem-code products without UID, and qty > 1)
  const expanded: Array<{ packageId: string; playerId: string }> = [];
  for (const item of items) {
    const pkg = pkgCache.get(item.packageId)!;
    const isRedeem = pkg.requiresPlayerId === false;
    const cleanId = isRedeem ? 'REDEEM_CODE' : (item.playerId || '').trim();
    if (!isRedeem && cleanId.length < 3) {
      res.status(400).json({
        error: 'VALIDATION_ERROR',
        message: `Please enter a valid Player ID (minimum 3 characters) for ${pkg.name}.`,
      });
      return;
    }
    for (let q = 0; q < item.quantity; q++) {
      expanded.push({ packageId: item.packageId, playerId: cleanId });
    }
  }

  if (expanded.length === 0) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Your cart is empty.' });
    return;
  }
  if (expanded.length > 100) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: 'Maximum 100 total top-up orders per cart checkout.',
    });
    return;
  }

  const uniquePlayerIds = new Set(expanded.map((e) => e.playerId).filter((id) => id !== 'REDEEM_CODE'));
  // Skip name check when more than 2 unique Player IDs are in the cart
  const skipNameCheck = uniquePlayerIds.size > 2;
  const keyForIndex = (idx: number) =>
    skipNameCheck ? `${clientRequestId}:noname:${idx}` : `${clientRequestId}:v${idx}`;

  const existingFirst = await store.findOrderByClientRequestId(keyForIndex(0));
  if (existingFirst) {
    if (existingFirst.customer_id !== c.id) {
      res.status(409).json({ error: 'IDEMPOTENCY_CONFLICT', message: 'Duplicate client request ID.' });
      return;
    }
    const existingOrders: any[] = [existingFirst];
    for (let i = 1; i < expanded.length; i++) {
      const nextRow = await store.findOrderByClientRequestId(keyForIndex(i));
      if (nextRow && nextRow.customer_id === c.id) existingOrders.push(nextRow);
    }
    const formatted = existingOrders.map(formatCustomerOrder);
    res.json({ idempotentReplay: true, order: formatted[0], orders: formatted });
    return;
  }

  // Cap active pending orders (including this cart batch) for self-serve NON_REGULAR accounts
  const customerRecordForCartCap = await store.findCustomerById(c.id);
  if (customerRecordForCartCap?.signupSource === 'SELF_SERVE' && c.customerType === 'NON_REGULAR') {
    const activePending = await store.countActivePendingOrdersForCustomer(c.id);
    if (activePending + expanded.length > 2) {
      const remainingSlots = Math.max(0, 2 - activePending);
      res.status(429).json({
        error: 'PENDING_ORDER_LIMIT',
        message:
          remainingSlots === 0
            ? 'You already have 2 orders in progress. Please wait for one to finish before placing another.'
            : `Self-serve accounts can have at most 2 orders in progress (${remainingSlots} slot${remainingSlots === 1 ? '' : 's'} remaining).`,
      });
      return;
    }
  }

  if (c.customerType === 'REGULAR' && paymentMethod !== 'CREDIT_LEDGER') {
    res.status(400).json({
      error: 'INVALID_PAYMENT_METHOD',
      message: 'REGULAR accounts must use CREDIT_LEDGER.',
    });
    return;
  }
  if (c.customerType === 'NON_REGULAR' && paymentMethod === 'CREDIT_LEDGER') {
    res.status(400).json({
      error: 'INVALID_PAYMENT_METHOD',
      message: 'NON_REGULAR accounts cannot use CREDIT_LEDGER.',
    });
    return;
  }

  let resolvedPaymentMethodName: string | null = paymentMethodName?.trim() || null;
  if (paymentMethod === 'DIRECT_PAYMENT_VERIFY') {
    if (!screenshotUrl || screenshotUrl.trim().length < 10) {
      res.status(400).json({
        error: 'SCREENSHOT_REQUIRED',
        message: 'Please upload your payment screenshot for direct transfer.',
      });
      return;
    }
    if (paymentMethodId) {
      const methods = await store.listPaymentMethods(true);
      const found = methods.find((m) => m.id === paymentMethodId);
      if (found) {
        resolvedPaymentMethodName = `${found.name} — ${found.accountTitle}`;
      }
    }
  }

  const now = new Date().toISOString();
  const paymentRefEnc = paymentRef ? encrypt(paymentRef) : null;
  const createdOrders: any[] = [];
  let anyInsufficientFallback = false;
  let totalShortfallCents = 0;

  try {
    for (let idx = 0; idx < expanded.length; idx++) {
      const entry = expanded[idx];
      const pkg = pkgCache.get(entry.packageId)!;
      const routingTarget = resolvePackageRouting(pkg.name, pkg.routingMode);
      const itemClientReqId = keyForIndex(idx);

      const dupCheck = await store.findOrderByClientRequestId(itemClientReqId);
      if (dupCheck && dupCheck.customer_id === c.id) {
        createdOrders.push(formatCustomerOrder(dupCheck));
        continue;
      }

      // Do not call Ragner name verification API after the order is submitted
      const playerNicknameEnc: string | null = null;

      const orderId = uuidv4();
      const orderCode = `ORD-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
      const playerIdEnc = encrypt(entry.playerId);

      try {
        const result = await store.createOrderAtomic({
          orderId,
          orderCode,
          clientRequestId: itemClientReqId,
          customerId: c.id,
          customerType: c.customerType,
          packageId: pkg.id,
          packagePrice: pkg.price,
          playerIdEnc,
          playerNicknameEnc,
          paymentMethod,
          paymentMethodName: resolvedPaymentMethodName,
          paymentRefEnc,
          screenshotUrl: paymentMethod === 'DIRECT_PAYMENT_VERIFY' ? screenshotUrl?.trim() || null : null,
          routingTarget,
          isBulkOrder: expanded.length > 1,
          allowShortfallFallback: true,
          now,
        });

        if (result.insufficientFallback) {
          anyInsufficientFallback = true;
          totalShortfallCents += result.shortfallCents;
          const shortfallLabel = `PKR ${(result.shortfallCents / 100).toLocaleString('en-US', {
            minimumFractionDigits: 0,
            maximumFractionDigits: 2,
          })}`;
          await store.createOrderMessage({
            id: uuidv4(),
            orderId,
            senderRole: 'SYSTEM',
            senderId: 'SYSTEM',
            message:
              c.customerType === 'REGULAR'
                ? `This order exceeds your available credit by ${shortfallLabel}. It has been sent to our team for manual confirmation — check Billing for payment options or wait for a message here.`
                : `Your balance is short by ${shortfallLabel}. This order has been placed in manual review — our team will send payment details here shortly.`,
            requestedAmount: result.shortfallCents > 0 ? result.shortfallCents : pkg.price,
            now,
          });
        }

        await logAudit({
          actorType: 'CUSTOMER',
          actorId: c.id,
          action: result.insufficientFallback ? 'ORDER_CREATED_MANUAL_FALLBACK' : 'ORDER_CREATED',
          entityType: 'Order',
          entityId: orderId,
          metadata: {
            orderCode,
            packageId: pkg.id,
            price: pkg.price,
            paymentMethod,
            routingTarget: result.insufficientFallback ? 'MANUAL_DASHBOARD' : routingTarget,
            shortfallCents: result.shortfallCents,
            cartIndex: idx,
            cartTotal: expanded.length,
            uniqueIds: uniquePlayerIds.size,
            nameVerified: Boolean(playerNicknameEnc),
          },
        });

        if (result.order.payment_status === 'PENDING_VERIFICATION' || result.insufficientFallback) {
          void notifyAdmins({
            title: result.insufficientFallback
              ? 'Cart Order Needs Payment Review'
              : 'New Cart Payment Waiting',
            body: `Order ${orderCode} (${pkg.name}) is waiting in Approvals.`,
            url: '/_ops-gate?section=verifications',
            tag: result.insufficientFallback
              ? 'pending-approval:SHORTFALL'
              : 'pending-approval:ORDER_PAYMENT',
          });
        }

        let finalOrderRow = result.order;
        if (
          !result.insufficientFallback &&
          result.order.payment_status === 'APPROVED' &&
          result.order.order_status === 'QUEUED' &&
          result.order.routing_target !== 'MANUAL_DASHBOARD'
        ) {
          const queueProvider = await resolvePrimaryProviderForOrder(result.order);
          if (queueProvider) {
            const enqueued = await enqueueOrderForDispatch({
              orderId,
              orderCode,
              idempotencyKey: orderCode,
              provider: queueProvider,
              playerId: safeDecrypt(result.order.player_id_enc),
              batchId: clientRequestId,
              batchStepIndex: idx,
              batchTotal: expanded.length,
            });
            if (enqueued.queueSeq !== null) {
              finalOrderRow = {
                ...finalOrderRow,
                queue_state: 'QUEUED',
                queue_seq: enqueued.queueSeq,
              };
            }
          }
        }

        createdOrders.push(formatCustomerOrder(finalOrderRow));
      } catch (innerErr: any) {
        const isDup =
          innerErr?.code === 11000 || String(innerErr?.message || '').includes('duplicate key');
        if (isDup) {
          const existingRow = await store.findOrderByClientRequestId(itemClientReqId);
          if (existingRow && existingRow.customer_id === c.id) {
            createdOrders.push(formatCustomerOrder(existingRow));
            continue;
          }
        }
        throw innerErr;
      }
    }

    const hasQueuedOrders = createdOrders.some(
      (o) => o.paymentStatus === 'APPROVED' && o.orderStatus === 'QUEUED'
    );
    if (hasQueuedOrders) {
      kickAutomatedOrderCycle();
    }

    res.status(hasQueuedOrders ? 202 : 201).json({
      status: hasQueuedOrders ? 'ACCEPTED' : 'CREATED',
      batchId: clientRequestId,
      orderIds: createdOrders.map((o) => o.id),
      idempotentReplay: false,
      insufficientFallback: anyInsufficientFallback,
      shortfallCents: totalShortfallCents,
      order: createdOrders[0],
      orders: createdOrders,
    });
  } catch (err: any) {
    if (
      err?.message === 'LEDGER_INTEGRITY_MISMATCH' ||
      err?.message === 'WALLET_INTEGRITY_VERSION_CONFLICT'
    ) {
      res.status(409).json({
        error: 'ACCOUNT_CHECK_FAILED',
        message: 'Unable to verify your balance right now. Please retry shortly or contact support.',
      });
      return;
    }
    throw err;
  }
});

customerRouter.get('/orders', async (req, res) => {
  const c = req.customerUser!;
  const rows = await store.listCustomerOrders(c.id);
  res.json({ orders: rows.map(formatCustomerOrder) });
});

customerRouter.get('/orders/:orderCode', async (req, res) => {
  const c = req.customerUser!;
  const row = await store.findCustomerOrderByCode(req.params.orderCode, c.id);

  if (!row) {
    res.status(404).json({ error: 'ORDER_NOT_FOUND', message: 'Order not found.' });
    return;
  }

  res.json({ order: formatCustomerOrder(row) });
});

customerRouter.get('/orders/:orderId/codes', async (req, res) => {
  const c = req.customerUser!;
  const order = await store.findOrderById(req.params.orderId);
  if (!order || !isOrderOwnedByCaller(req, order)) {
    res.status(404).json({ error: 'ORDER_NOT_FOUND', message: 'Order not found.' });
    return;
  }
  const codes = sanitizeDeliveryCodes(openDeliveryCodes(order.delivery_codes_enc));
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  await logAudit({
    actorType: 'CUSTOMER',
    actorId: c.id,
    action: 'CUSTOMER_REVEALED_CODES',
    entityType: 'Order',
    entityId: order.id,
    metadata: { codesCount: codes.length },
  });
  res.json({
    orderId: order.id,
    orderCode: order.order_code,
    codes,
    codesMasked: maskDeliveryCodes(codes),
    codesCount: codes.length,
  });
});

customerRouter.get('/orders/:orderId/qr-login/status', async (req, res) => {
  const c = req.customerUser!;
  const order = await store.findOrderById(req.params.orderId);
  if (!order || !isOrderOwnedByCaller(req, order)) {
    res.status(404).json({ error: 'ORDER_NOT_FOUND', message: 'Order not found.' });
    return;
  }
  if (!order.provider_order_id) {
    res.status(404).json({ error: 'NOT_DISPATCHED', message: 'Order has no provider order ID.' });
    return;
  }
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  const out = await proxyRagnerQrAction(order.provider_order_id, 'status');
  res.status(out.status).json(out.body);
});

customerRouter.get('/orders/:orderId/qr-login/preview', async (req, res) => {
  const c = req.customerUser!;
  const order = await store.findOrderById(req.params.orderId);
  if (!order || !isOrderOwnedByCaller(req, order)) {
    res.status(404).send('Not found');
    return;
  }
  if (!order.provider_order_id) {
    res.status(404).send('Not found');
    return;
  }
  const version = typeof req.query.v === 'string' ? req.query.v : '1';
  const out = await proxyRagnerQrAction(order.provider_order_id, 'preview', { version });
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  const safeCt =
    out.contentType && /^image\/(jpeg|png)$/i.test(out.contentType)
      ? out.contentType
      : 'application/json';
  res.setHeader('Content-Type', safeCt);
  if (safeCt === 'application/json' && !Buffer.isBuffer(out.body)) {
    res.status(out.status).json(out.body);
    return;
  }
  res.status(out.status).send(out.body);
});

customerRouter.get('/orders/:orderId/messages', async (req, res) => {
  const c = req.customerUser!;
  const order = await store.findOrderById(req.params.orderId);
  if (!order || order.customer_id !== c.id) {
    res.status(404).json({ error: 'ORDER_NOT_FOUND', message: 'Order not found.' });
    return;
  }
  const messages = await store.listOrderMessages(order.id);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ messages });
});

customerRouter.post('/orders/:orderId/messages', mutationLimiter, async (req, res) => {
  const c = req.customerUser!;
  const order = await store.findOrderById(req.params.orderId);
  if (!order || order.customer_id !== c.id) {
    res.status(404).json({ error: 'ORDER_NOT_FOUND', message: 'Order not found.' });
    return;
  }

  const parsed = createOrderMessageSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Please enter a valid message.' });
    return;
  }

  const msg = await store.createOrderMessage({
    id: uuidv4(),
    orderId: order.id,
    senderRole: 'CUSTOMER',
    senderId: c.id,
    message: parsed.data.message,
    requestedAmount: null,
    qrImageUrl: parsed.data.qrImageUrl || null,
    now: new Date().toISOString(),
  });

  res.status(201).json({ message: msg });
});

// On-demand receipt generation ONLY when the customer explicitly asks for a receipt.
// - Receipt order number & timestamp are taken from when the order was COMPLETED (never regenerated now).
// - Player name is fetched from Ragner API on demand (and cached if valid).
// - If name is null / empty / "player not found", returns { available: false }.
customerRouter.post('/orders/:orderId/receipt', receiptLimiter, async (req, res) => {
  const c = req.customerUser!;
  const order = await store.findOrderById(req.params.orderId);
  if (!order || order.customer_id !== c.id) {
    res.status(404).json({ error: 'ORDER_NOT_FOUND', message: 'Order not found.' });
    return;
  }

  if (order.is_bulk_order) {
    res.json({ available: false, message: 'Receipt is not available for bulk orders.' });
    return;
  }

  if (order.order_status !== 'COMPLETED') {
    res.json({ available: false, message: 'Receipt is only available for completed orders.' });
    return;
  }

  const receiptType = normalizeProductReceiptType(order.receipt_type);
  if (receiptType === 'NONE') {
    res.json({ available: false, message: 'Receipt not available for this product.' });
    return;
  }

  const playerId = safeDecrypt(order.player_id_enc).trim();
  if (!playerId || playerId === 'REDEEM_CODE') {
    res.json({ available: false, message: 'Receipt not available for redeem code orders.' });
    return;
  }

  // Use cached valid nickname if available; otherwise fetch live from Ragner API right now
  let playerName = order.player_nickname_enc ? safeDecrypt(order.player_nickname_enc).trim() : '';
  if (!isValidReceiptPlayerName(playerName)) {
    const check = await validatePlayerDirect(playerId, order.package_id, undefined, {
      ignoreDisabledFlag: true,
    });
    const fetched = check.nickname || '';
    if (!isValidReceiptPlayerName(fetched)) {
      const detail =
        check.message &&
        (check.message.toLowerCase().includes('busy') ||
          check.message.toLowerCase().includes('timed out'))
          ? check.message
          : 'Receipt not available — player name could not be verified.';
      res.json({
        available: false,
        message: detail,
      });
      return;
    }
    playerName = fetched.trim();
    await store.saveOrderPlayerNickname(order.id, encrypt(playerName)).catch(() => null);
  }

  // Always preserve completion-time ID & timestamp (never "now")
  const fallbackCompletedAt = order.completed_at || order.updated_at || order.created_at;
  const meta = await store.ensureOrderReceiptMeta(order.id, order.package_id, fallbackCompletedAt, {
    deterministicLegacy: true,
  });

  if (!meta.receiptOrderNumber) {
    res.json({ available: false, message: 'Receipt not available.' });
    return;
  }

  const configuredUc =
    typeof order.receipt_uc_amount === 'number' && order.receipt_uc_amount > 0
      ? order.receipt_uc_amount
      : 0;
  const ucAmount = configuredUc || parseUcAmountFromPackageName(order.package_name || '');
  const gameTitle = String(order.receipt_game_title || 'PUBG MOBILE').trim() || 'PUBG MOBILE';
  const receiptProductLabel =
    String(order.receipt_product_name || '').trim() || order.package_name || '';
  const vipPoints =
    typeof order.receipt_vip_points === 'number' && order.receipt_vip_points > 0
      ? Math.floor(order.receipt_vip_points)
      : null;

  res.json({
    available: true,
    receipt: {
      type: receiptType,
      orderNumber: meta.receiptOrderNumber,
      completedAt: meta.completedAt,
      playerId,
      playerName,
      packageName: receiptProductLabel,
      ucAmount,
      gameTitle,
      vipPoints,
    },
  });
});
