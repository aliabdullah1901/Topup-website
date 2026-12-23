import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { v4 as uuidv4 } from 'uuid';
import { env } from '../config/env.ts';
import { store } from '../db/store.ts';
import { clearDeviceCache, requireAdmin, requireAuth } from '../middleware/auth.ts';
import { isImageKitConfigured, uploadImageToImageKit } from '../services/imagekit.ts';
import {
  dispatchOrderToProvider,
  getProviderBalances,
  getProviderBalancesCached,
  proxyRagnerQrAction,
  syncAllProviderCatalogs,
  syncProviderOrderStatus,
  validatePlayerForPackage,
} from '../services/providers.ts';
import {
  getAdminManualNotices,
  saveAdminManualNotices,
} from '../services/manualNotices.ts';
import {
  getAdminPushPublicKey,
  removeAdminPushSubscription,
  saveAdminPushSubscription,
  sendTestAdminPush,
} from '../services/adminPush.ts';
import { thProxyService } from '../services/thProxyService.ts';
import { logAudit } from '../utils/audit.ts';
import {
  blindIndex,
  encrypt,
  generateAccessCode,
  generateInviteToken,
  hashSecret,
  hashToken,
  safeDecrypt,
} from '../utils/crypto.ts';
import { resolvePackageRouting } from '../utils/routing.ts';
import {
  addProviderMappingSchema,
  adjustCustomerBalanceSchema,
  adminDecisionSchema,
  adminDirectOrderSchema,
  adminDispatchOrderSchema,
  adminPushSubscribeSchema,
  adminPushUnsubscribeSchema,
  adminUpdateOrderStatusSchema,
  applyPriceGroupBestPriceSchema,
  assignSingleSupplierFromGroupSchema,
  createCategorySchema,
  createCustomerSchema,
  createInviteCodeSchema,
  createOrderMessageSchema,
  createPackageSchema,
  createPaymentMethodSchema,
  createPriceGroupSchema,
  generateInviteSchema,
  imageUploadSchema,
  manualNoticesUpdateSchema,
  netWorthAdjustSchema,
  netWorthBaselineSchema,
  netWorthConvertUsdtSchema,
  pricingSettingsUpdateSchema,
  publishSyncedItemSchema,
  revokeDeviceSchema,
  rotateProxySchema,
  settleLedgerSchema,
  updateCategorySchema,
  updateCustomerSchema,
  updatePackageSchema,
  updatePaymentMethodSchema,
  updatePriceGroupSchema,
  validatePlayerSchema,
  whitelistProxyIpSchema,
} from '../validation/schemas.ts';

export const adminRouter = Router();

const adminRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'RATE_LIMITED', message: 'Too many admin requests. Please slow down.' },
});

adminRouter.use(adminRateLimiter, requireAuth, requireAdmin);

function maskSensitive(val: string): string {
  if (!val) return '';
  if (val.length <= 4) return '****';
  return `${val.slice(0, 2)}****${val.slice(-2)}`;
}

function escapeCsvCell(value: unknown): string {
  const s = String(value ?? '');
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
}

function formatAdminOrder(row: any) {
  let deliveryCodes: string[] = [];
  if (row.delivery_codes_enc) {
    try {
      deliveryCodes = JSON.parse(safeDecrypt(row.delivery_codes_enc));
    } catch {
      deliveryCodes = [];
    }
  }
  let failoverAttempts: any[] = [];
  if (row.failover_attempts_json) {
    try {
      failoverAttempts = JSON.parse(row.failover_attempts_json);
    } catch {
      failoverAttempts = [];
    }
  }
  const isDirect = row.order_source === 'ADMIN_DIRECT' || row.customer_id === 'ADMIN_DIRECT';
  return {
    id: row.id,
    orderCode: row.order_code,
    customerId: row.customer_id,
    customerName: isDirect
      ? row.direct_customer_note || 'Direct Customer'
      : safeDecrypt(row.display_name_enc),
    customerContact: isDirect ? 'Direct Order' : safeDecrypt(row.contact_enc),
    customerType: row.customer_type,
    orderSource: isDirect ? 'ADMIN_DIRECT' : 'USER',
    directCustomerNote: row.direct_customer_note || null,
    skipWalletDeduction: Boolean(row.skip_wallet_deduction),
    usdRateAtOrder: typeof row.usd_rate_at_order === 'number' ? row.usd_rate_at_order : 0,
    costPriceUsd: typeof row.cost_price_usd === 'number' ? row.cost_price_usd : 0,
    costPricePkr: typeof row.cost_price_pkr === 'number' ? row.cost_price_pkr : 0,
    salePricePkr: typeof row.sale_price_pkr === 'number' ? row.sale_price_pkr : 0,
    netProfitPkr: typeof row.net_profit_pkr === 'number' ? row.net_profit_pkr : 0,
    packageId: row.package_id,
    packageName: row.package_name,
    packageCategory: row.package_category,
    providerRef: row.provider_ref || '',
    playerId: safeDecrypt(row.player_id_enc),
    playerNickname: row.player_nickname_enc ? safeDecrypt(row.player_nickname_enc) : null,
    unitPriceSnapshot: row.unit_price_snapshot,
    paymentMethod: row.payment_method,
    paymentMethodName: row.payment_method_name || null,
    paymentRef: row.payment_ref_enc ? safeDecrypt(row.payment_ref_enc) : null,
    screenshotUrl: row.screenshot_url || null,
    paymentStatus: row.payment_status,
    orderStatus: row.order_status,
    routingTarget: row.routing_target,
    dispatchState: row.dispatch_state || 'PENDING',
    dispatchedSupplier: row.dispatched_supplier || row.provider_used || null,
    dispatchedAt: row.dispatched_at || null,
    dispatchErrorCode: row.dispatch_error_code || null,
    completionSource: row.completion_source || null,
    manualResolutionStatus: row.manual_resolution_status || 'NONE',
    lastSyncAt: row.last_sync_at || null,
    syncAttempts: typeof row.sync_attempts === 'number' ? row.sync_attempts : 0,
    nextSyncAfter: row.next_sync_after || null,
    supplierAttempts: Array.isArray(row.supplier_attempts) ? row.supplier_attempts : [],
    providerUsed: row.provider_used || null,
    providerOrderId: row.provider_order_id || null,
    providerStatus: row.provider_status || null,
    providerCostUsd: row.provider_cost_usd ?? null,
    refundedUsd: row.refunded_usd || 0,
    failoverAttempts,
    deliveryCodes,
    adminNotes: row.admin_notes_enc ? safeDecrypt(row.admin_notes_enc) : '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// ---------------------------------------------------------------------------
// 0. PROVIDERS, SYNC & COMPARISON
// ---------------------------------------------------------------------------
adminRouter.get('/health', async (_req, res) => {
  try {
    await store.checkHealth();
    res.json({ ok: true });
  } catch {
    res.status(503).json({ ok: false });
  }
});

adminRouter.get('/providers/status', async (_req, res) => {
  const status = await getProviderBalances();
  res.json(status);
});

adminRouter.get('/imagekit/status', (_req, res) => {
  res.json({ configured: isImageKitConfigured() });
});

adminRouter.post('/upload-image', async (req, res) => {
  const parsed = imageUploadSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Select a valid PNG, JPG, WebP, or GIF image.' });
    return;
  }
  const result = await uploadImageToImageKit(
    parsed.data.dataUrl,
    parsed.data.fileName || 'product',
    parsed.data.folder || '/topupstore'
  );
  if (!result.configured) {
    res.status(503).json({
      error: 'IMAGEKIT_NOT_CONFIGURED',
      message: 'ImageKit is not set up on the server yet. Add IMAGEKIT_PRIVATE_KEY to server secrets or paste a direct image URL.',
    });
    return;
  }
  if (!result.uploaded || !result.url) {
    res.status(502).json({
      error: 'UPLOAD_FAILED',
      message: result.error || 'Image upload failed.',
    });
    return;
  }
  res.json({ ok: true, url: result.url, fileId: result.fileId, provider: result.provider });
});

adminRouter.post('/providers/sync', async (req, res) => {
  const result = await syncAllProviderCatalogs(req.adminUser!.id);
  res.json(result);
});

adminRouter.get('/providers/catalog', async (req, res) => {
  const provider = typeof req.query.provider === 'string' ? req.query.provider : 'ALL';
  const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
  const data = await store.listProviderCatalog(provider, q);
  res.json(data);
});

adminRouter.get('/catalog/compare', async (_req, res) => {
  const comparison = await store.listCatalogComparison();
  res.json({ comparison });
});

adminRouter.post('/catalog/publish', async (req, res) => {
  const parsed = publishSyncedItemSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Invalid publish payload.' });
    return;
  }

  const d = parsed.data;
  const cat = await store.findCategoryById(d.categoryId);
  if (!cat) {
    res.status(404).json({ error: 'CATEGORY_NOT_FOUND', message: 'Selected category does not exist.' });
    return;
  }

  const baseSlug = d.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
  const slug = `${baseSlug}-${Math.random().toString(36).slice(2, 6)}`;
  const pkgId = uuidv4();
  const now = new Date().toISOString();

  await store.publishSyncedItem({
    pkgId,
    provider: d.provider,
    externalSkuOrPid: d.externalSkuOrPid,
    name: d.name,
    slug,
    categoryId: cat.id,
    categoryName: cat.name,
    price: d.price,
    isAvailable: d.isAvailable,
    routingMode: d.routingMode,
    preferredProvider: d.preferredProvider || d.provider,
    minMarginCents: d.minMarginCents,
    imageUrl: d.imageUrl || '',
    subtitle: d.subtitle || '',
    allowBulkIds: Boolean(d.allowBulkIds),
    enableNameVerification: d.enableNameVerification !== false,
    requiresPlayerId: d.requiresPlayerId !== false,
    receiptType: d.receiptType || 'NONE',
    receiptUcAmount: d.receiptUcAmount ?? null,
    receiptGameTitle: d.receiptGameTitle || 'PUBG MOBILE',
    receiptProductName: d.receiptProductName || '',
    receiptVipPoints: d.receiptVipPoints ?? null,
    notes: d.notes || null,
    now,
  });

  if (d.routingMode === 'AUTO_BEST_PRICE' && d.priceGroupId) {
    try {
      await store.applyPriceGroupBestPrice(
        d.priceGroupId,
        { mode: 'EXISTING', packageId: pkgId },
        now
      );
    } catch {
      // Keep published item if group was deleted concurrently
    }
  }

  await logAudit({
    actorType: 'ADMIN',
    actorId: req.adminUser!.id,
    action: 'CATALOG_ITEM_PUBLISHED',
    entityType: 'Package',
    entityId: pkgId,
    metadata: {
      provider: d.provider,
      sku: d.externalSkuOrPid,
      categoryId: cat.id,
      price: d.price,
      priceGroupId: d.priceGroupId || null,
    },
  });

  res.status(201).json({ ok: true, packageId: pkgId });
});

adminRouter.post('/packages/:packageId/mappings', async (req, res) => {
  const parsed = addProviderMappingSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Valid provider and SKU/PID are required.' });
    return;
  }

  const pkg = await store.findPackageById(req.params.packageId);
  if (!pkg) {
    res.status(404).json({ error: 'PACKAGE_NOT_FOUND', message: 'Package not found.' });
    return;
  }

  const d = parsed.data;
  const id = uuidv4();
  const now = new Date().toISOString();

  try {
    await store.addProviderMapping({
      id,
      packageId: req.params.packageId,
      provider: d.provider,
      externalSkuOrPid: d.externalSkuOrPid,
      priority: d.priority,
      now,
    });
  } catch (err: any) {
    if (err?.message === 'MAPPING_EXISTS') {
      res.status(409).json({ error: 'MAPPING_EXISTS', message: 'This provider mapping already exists on the item.' });
      return;
    }
    throw err;
  }

  res.status(201).json({ ok: true, mappingId: id });
});

adminRouter.delete('/packages/:packageId/mappings/:mappingId', async (req, res) => {
  const deleted = await store.deleteProviderMapping(req.params.packageId, req.params.mappingId);
  if (!deleted) {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Mapping not found.' });
    return;
  }
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// 0B. PRICE COMPARISON GROUPS & BEST-PRICE ROUTING
// ---------------------------------------------------------------------------
adminRouter.get('/price-groups', async (_req, res) => {
  const groups = await store.listPriceGroups();
  res.json({ groups });
});

adminRouter.post('/price-groups', async (req, res) => {
  const parsed = createPriceGroupSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Provide a group name and at least one item.' });
    return;
  }
  try {
    const id = uuidv4();
    const now = new Date().toISOString();
    const group = await store.createPriceGroup({
      id,
      name: parsed.data.name,
      items: parsed.data.items,
      now,
    });
    await logAudit({
      actorType: 'ADMIN',
      actorId: req.adminUser!.id,
      action: 'PRICE_GROUP_CREATED',
      entityType: 'PriceGroup',
      entityId: id,
      metadata: { name: parsed.data.name, count: group.items.length },
    });
    res.status(201).json({ group });
  } catch (err: any) {
    if (err?.message === 'NO_VALID_ITEMS') {
      res.status(400).json({ error: 'NO_VALID_ITEMS', message: 'Selected supplier items were not found in synced catalog.' });
      return;
    }
    throw err;
  }
});

adminRouter.patch('/price-groups/:id', async (req, res) => {
  const parsed = updatePriceGroupSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Invalid price group update.' });
    return;
  }
  try {
    const group = await store.updatePriceGroup(req.params.id, {
      ...parsed.data,
      now: new Date().toISOString(),
    });
    res.json({ group });
  } catch (err: any) {
    if (err?.message === 'NOT_FOUND') {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Price group not found.' });
      return;
    }
    if (err?.message === 'NO_VALID_ITEMS') {
      res.status(400).json({ error: 'NO_VALID_ITEMS', message: 'No valid supplier items found.' });
      return;
    }
    throw err;
  }
});

adminRouter.delete('/price-groups/:id', async (req, res) => {
  const deleted = await store.deletePriceGroup(req.params.id);
  if (!deleted) {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Price group not found.' });
    return;
  }
  await logAudit({
    actorType: 'ADMIN',
    actorId: req.adminUser!.id,
    action: 'PRICE_GROUP_DELETED',
    entityType: 'PriceGroup',
    entityId: req.params.id,
  });
  res.json({ ok: true });
});

adminRouter.post('/price-groups/:id/apply-best-price', async (req, res) => {
  const parsed = applyPriceGroupBestPriceSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Invalid best-price routing settings.' });
    return;
  }
  try {
    const result = await store.applyPriceGroupBestPrice(
      req.params.id,
      parsed.data,
      new Date().toISOString()
    );
    await logAudit({
      actorType: 'ADMIN',
      actorId: req.adminUser!.id,
      action: 'PRICE_GROUP_APPLIED_BEST_PRICE',
      entityType: 'PriceGroup',
      entityId: req.params.id,
      metadata: { mode: parsed.data.mode, packageId: result.packageId },
    });
    res.json({ ok: true, ...result });
  } catch (err: any) {
    if (err?.message === 'GROUP_NOT_FOUND') {
      res.status(404).json({ error: 'GROUP_NOT_FOUND', message: 'Price group not found.' });
      return;
    }
    if (err?.message === 'PACKAGE_NOT_FOUND') {
      res.status(404).json({ error: 'PACKAGE_NOT_FOUND', message: 'Target store product not found.' });
      return;
    }
    if (err?.message === 'CATEGORY_NOT_FOUND') {
      res.status(404).json({ error: 'CATEGORY_NOT_FOUND', message: 'Selected category not found.' });
      return;
    }
    if (err?.message === 'NO_VALID_ITEMS') {
      res.status(400).json({ error: 'NO_VALID_ITEMS', message: 'Price group has no items to apply.' });
      return;
    }
    throw err;
  }
});

adminRouter.post('/price-groups/:id/assign-supplier', async (req, res) => {
  const parsed = assignSingleSupplierFromGroupSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Invalid supplier assignment details.' });
    return;
  }
  try {
    const result = await store.assignSingleSupplierFromGroup(
      req.params.id,
      parsed.data,
      new Date().toISOString()
    );
    await logAudit({
      actorType: 'ADMIN',
      actorId: req.adminUser!.id,
      action: 'PRICE_GROUP_ASSIGNED_SINGLE_SUPPLIER',
      entityType: 'PriceGroup',
      entityId: req.params.id,
      metadata: {
        mode: parsed.data.mode,
        packageId: result.packageId,
        provider: result.provider,
        externalSkuOrPid: result.externalSkuOrPid,
      },
    });
    res.json({ ok: true, ...result });
  } catch (err: any) {
    if (err?.message === 'GROUP_NOT_FOUND') {
      res.status(404).json({ error: 'GROUP_NOT_FOUND', message: 'Price group not found.' });
      return;
    }
    if (err?.message === 'ITEM_NOT_IN_GROUP') {
      res.status(400).json({ error: 'ITEM_NOT_IN_GROUP', message: 'Selected supplier item is not in this group.' });
      return;
    }
    if (err?.message === 'PACKAGE_NOT_FOUND') {
      res.status(404).json({ error: 'PACKAGE_NOT_FOUND', message: 'Target store product not found.' });
      return;
    }
    if (err?.message === 'CATEGORY_NOT_FOUND') {
      res.status(404).json({ error: 'CATEGORY_NOT_FOUND', message: 'Selected category not found.' });
      return;
    }
    throw err;
  }
});

// ---------------------------------------------------------------------------
// 1. DYNAMIC CATEGORIES CRUD
// ---------------------------------------------------------------------------
adminRouter.get('/categories', async (_req, res) => {
  const categories = await store.listCategories(false);
  res.json({ categories });
});

adminRouter.post('/categories', async (req, res) => {
  const parsed = createCategorySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Valid name, slug, sortOrder, and mode are required.' });
    return;
  }

  const d = parsed.data;
  const id = uuidv4();
  const now = new Date().toISOString();

  try {
    await store.createCategory({
      id,
      name: d.name,
      slug: d.slug,
      sortOrder: d.sortOrder,
      mode: d.mode,
      isActive: d.isActive,
      now,
    });
  } catch (err: any) {
    if (err?.message === 'SLUG_EXISTS') {
      res.status(409).json({ error: 'SLUG_EXISTS', message: 'A category with this slug already exists.' });
      return;
    }
    throw err;
  }

  await logAudit({
    actorType: 'ADMIN',
    actorId: req.adminUser!.id,
    action: 'CATEGORY_CREATED',
    entityType: 'Category',
    entityId: id,
    metadata: d,
  });

  res.status(201).json({
    category: {
      id,
      name: d.name,
      slug: d.slug,
      sortOrder: d.sortOrder,
      mode: d.mode,
      isActive: d.isActive,
      productCount: 0,
      createdAt: now,
      updatedAt: now,
    },
  });
});

adminRouter.patch('/categories/:id', async (req, res) => {
  const parsed = updateCategorySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Invalid category update payload.' });
    return;
  }

  const existing = await store.findCategoryById(req.params.id);
  if (!existing) {
    res.status(404).json({ error: 'CATEGORY_NOT_FOUND', message: 'Category not found.' });
    return;
  }

  const d = parsed.data;
  const name = d.name ?? existing.name;
  const slug = d.slug ?? existing.slug;
  const sortOrder = d.sortOrder !== undefined ? d.sortOrder : existing.sortOrder;
  const mode = d.mode ?? existing.mode;
  const isActive = d.isActive !== undefined ? d.isActive : existing.isActive;

  try {
    await store.updateCategory(existing.id, {
      name,
      slug,
      sortOrder,
      mode,
      isActive,
      previousName: existing.name,
    });
  } catch (err: any) {
    if (err?.message === 'SLUG_EXISTS') {
      res.status(409).json({ error: 'SLUG_EXISTS', message: 'Category slug already in use.' });
      return;
    }
    throw err;
  }

  await logAudit({
    actorType: 'ADMIN',
    actorId: req.adminUser!.id,
    action: 'CATEGORY_UPDATED',
    entityType: 'Category',
    entityId: existing.id,
    metadata: { name, slug, sortOrder, mode, isActive },
  });

  res.json({ ok: true });
});

adminRouter.delete('/categories/:id', async (req, res) => {
  const existing = await store.findCategoryById(req.params.id);
  if (!existing) {
    res.status(404).json({ error: 'CATEGORY_NOT_FOUND', message: 'Category not found.' });
    return;
  }

  const result = await store.deleteCategory(existing.id);
  if (!result.ok) {
    if (result.reason === 'IN_USE') {
      res.status(409).json({
        error: 'CATEGORY_IN_USE',
        message: `Cannot delete category while ${result.count} package(s) depend on it. Reassign those packages first.`,
      });
      return;
    }
    res.status(404).json({ error: 'CATEGORY_NOT_FOUND', message: 'Category not found.' });
    return;
  }

  await logAudit({
    actorType: 'ADMIN',
    actorId: req.adminUser!.id,
    action: 'CATEGORY_DELETED',
    entityType: 'Category',
    entityId: existing.id,
    metadata: { slug: existing.slug },
  });

  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// 2. PAYMENT & TOP-UP VERIFICATIONS
// ---------------------------------------------------------------------------
adminRouter.get('/verifications/pending', async (_req, res) => {
  const [{ pendingOrders, pendingTopups }, navCounts] = await Promise.all([
    store.listPendingVerifications(),
    store.getAdminNavCounts(),
  ]);
  res.json({
    pendingOrders: pendingOrders.map(formatAdminOrder),
    pendingTopups,
    navCounts,
  });
});

adminRouter.post('/verifications/orders/:orderId/approve', async (req, res) => {
  const admin = req.adminUser!;
  const parsed = adminDecisionSchema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Invalid notes.' });
    return;
  }

  try {
    const result = await store.approveOrderPayment(req.params.orderId, parsed.data.notes, admin.id);
    await logAudit({
      actorType: 'ADMIN',
      actorId: admin.id,
      action: 'ORDER_PAYMENT_APPROVED',
      entityType: 'Order',
      entityId: req.params.orderId,
      metadata: result,
    });
    let dispatchResult: any = null;
    if (result.nextOrderStatus === 'QUEUED' && result.routingTarget !== 'MANUAL_DASHBOARD') {
      try {
        dispatchResult = await dispatchOrderToProvider(req.params.orderId, admin.id, false);
      } catch (dispatchErr: any) {
        console.warn('[auto-dispatch] post-approval dispatch error:', dispatchErr?.message || dispatchErr);
      }
    }
    res.json({ ok: true, ...result, dispatchResult });
  } catch (err: any) {
    if (err?.message === 'NOT_FOUND') {
      res.status(404).json({ error: 'ORDER_NOT_FOUND', message: 'Order not found.' });
      return;
    }
    if (err?.message === 'ALREADY_REVIEWED') {
      res.status(409).json({ error: 'ALREADY_REVIEWED', message: 'Order payment was already processed.' });
      return;
    }
    throw err;
  }
});

adminRouter.post('/verifications/orders/:orderId/reject', async (req, res) => {
  const admin = req.adminUser!;
  const parsed = adminDecisionSchema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Invalid notes.' });
    return;
  }

  const ok = await store.rejectOrderPayment(req.params.orderId, parsed.data.notes);
  if (!ok) {
    res.status(409).json({ error: 'NOT_PENDING', message: 'Order not found or already reviewed.' });
    return;
  }

  await logAudit({
    actorType: 'ADMIN',
    actorId: admin.id,
    action: 'ORDER_PAYMENT_REJECTED',
    entityType: 'Order',
    entityId: req.params.orderId,
    metadata: { notes: parsed.data.notes || '' },
  });

  res.json({ ok: true });
});

adminRouter.post('/verifications/topups/:txId/approve', async (req, res) => {
  const admin = req.adminUser!;
  try {
    const info = await store.approveTopupDeposit(req.params.txId, admin.id);
    await logAudit({
      actorType: 'ADMIN',
      actorId: admin.id,
      action: info.type === 'PAYMENT_CLEAR' ? 'PAYMENT_CLEAR_APPROVED' : 'WALLET_TOPUP_APPROVED',
      entityType: 'WalletTransaction',
      entityId: req.params.txId,
      metadata: info,
    });
    res.json({ ok: true, ...info });
  } catch (err: any) {
    if (err?.message === 'NOT_FOUND') {
      res.status(404).json({ error: 'TX_NOT_FOUND', message: 'Payment request not found.' });
      return;
    }
    if (err?.message === 'ALREADY_REVIEWED') {
      res.status(409).json({ error: 'ALREADY_REVIEWED', message: 'This request was already reviewed.' });
      return;
    }
    if (err?.message === 'LEDGER_INTEGRITY_MISMATCH') {
      res.status(409).json({ error: 'LEDGER_INTEGRITY_MISMATCH', message: 'Balance integrity check failed.' });
      return;
    }
    throw err;
  }
});

adminRouter.post('/verifications/topups/:txId/reject', async (req, res) => {
  const admin = req.adminUser!;
  const ok = await store.rejectTopupDeposit(req.params.txId, admin.id);
  if (!ok) {
    res.status(409).json({ error: 'NOT_PENDING', message: 'Payment request not found or already reviewed.' });
    return;
  }

  await logAudit({
    actorType: 'ADMIN',
    actorId: admin.id,
    action: 'PAYMENT_REQUEST_REJECTED',
    entityType: 'WalletTransaction',
    entityId: req.params.txId,
  });

  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// 3. MANUAL ORDERS, ROUTING QUEUES & QR PROXY
// ---------------------------------------------------------------------------
adminRouter.get('/orders', async (req, res) => {
  const routingTarget = typeof req.query.routing_target === 'string' ? req.query.routing_target : undefined;
  const orderStatus = typeof req.query.order_status === 'string' ? req.query.order_status : undefined;
  const paymentStatus = typeof req.query.payment_status === 'string' ? req.query.payment_status : undefined;

  const rows = await store.listAdminOrders({ routingTarget, orderStatus, paymentStatus });
  res.json({ orders: rows.map(formatAdminOrder) });
});

adminRouter.get('/orders/manual', async (_req, res) => {
  const rows = await store.listAdminOrders({ routingTarget: 'MANUAL_DASHBOARD' });
  res.json({ orders: rows.map(formatAdminOrder) });
});

adminRouter.patch('/orders/:orderId/status', async (req, res) => {
  const admin = req.adminUser!;
  const parsed = adminUpdateOrderStatusSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Valid orderStatus is required.' });
    return;
  }

  const { orderStatus, notes, deliveryCodes } = parsed.data;
  const cleanCodes = Array.isArray(deliveryCodes)
    ? deliveryCodes.map((c) => c.trim()).filter(Boolean)
    : [];
  const deliveryCodesEnc = cleanCodes.length > 0 ? encrypt(JSON.stringify(cleanCodes)) : undefined;
  try {
    const updated = await store.updateOrderStatusAtomic(
      req.params.orderId,
      orderStatus,
      notes,
      admin.id,
      deliveryCodesEnc
    );
    await logAudit({
      actorType: 'ADMIN',
      actorId: admin.id,
      action: 'ORDER_STATUS_UPDATED',
      entityType: 'Order',
      entityId: req.params.orderId,
      metadata: { orderStatus, notes: notes || '', deliveryCodesCount: cleanCodes.length },
    });
    res.json({ order: formatAdminOrder(updated) });
  } catch (err: any) {
    if (err?.message === 'NOT_FOUND') {
      res.status(404).json({ error: 'ORDER_NOT_FOUND', message: 'Order not found.' });
      return;
    }
    if (err?.message === 'PAYMENT_NOT_APPROVED') {
      res.status(409).json({ error: 'PAYMENT_NOT_APPROVED', message: 'Approve payment before completing order.' });
      return;
    }
    if (err?.message === 'ORDER_ALREADY_CANCELLED') {
      res.status(409).json({ error: 'ORDER_ALREADY_CANCELLED', message: 'Cancelled orders cannot be reopened.' });
      return;
    }
    if (err?.message === 'LEDGER_INTEGRITY_MISMATCH') {
      res.status(409).json({ error: 'LEDGER_INTEGRITY_MISMATCH', message: 'Wallet integrity check failed.' });
      return;
    }
    throw err;
  }
});

adminRouter.post('/orders/:orderId/dispatch', async (req, res) => {
  const parsed = adminDispatchOrderSchema.safeParse(req.body || {});
  const forceOverride = parsed.success ? Boolean(parsed.data.forceOverride) : false;
  const result = await dispatchOrderToProvider(req.params.orderId, req.adminUser!.id, forceOverride);
  if (!result.ok) {
    res.status(422).json({
      error: result.priceLocked ? 'PRICE_LOCK_TRIGGERED' : result.errorCode || 'DISPATCH_FAILED',
      errorCode: result.errorCode || 'DISPATCH_FAILED',
      movedToManual: Boolean(result.movedToManual),
      priceLocked: Boolean(result.priceLocked),
      message: result.message,
    });
    return;
  }
  res.json(result);
});

adminRouter.post('/orders/:orderId/sync', async (req, res) => {
  const result = await syncProviderOrderStatus(req.params.orderId, req.adminUser!.id);
  if (!result.ok) {
    res.status(422).json({ error: 'SYNC_FAILED', message: result.message });
    return;
  }
  res.json(result);
});

adminRouter.get('/orders/:orderId/qr-login/status', async (req, res) => {
  const order = await store.findOrderById(req.params.orderId);
  if (!order?.provider_order_id) {
    res.status(404).json({ error: 'NOT_DISPATCHED', message: 'Order has no provider order ID.' });
    return;
  }
  const out = await proxyRagnerQrAction(order.provider_order_id, 'status');
  res.status(out.status).json(out.body);
});

adminRouter.get('/orders/:orderId/qr-login/preview', async (req, res) => {
  const order = await store.findOrderById(req.params.orderId);
  if (!order?.provider_order_id) {
    res.status(404).send('Not found');
    return;
  }
  const out = await proxyRagnerQrAction(order.provider_order_id, 'preview', {
    version: typeof req.query.v === 'string' ? req.query.v : '1',
  });
  if (out.contentType) res.setHeader('Content-Type', out.contentType);
  res.status(out.status).send(out.body);
});

adminRouter.get('/orders/:orderId/messages', async (req, res) => {
  const order = await store.findOrderById(req.params.orderId);
  if (!order) {
    res.status(404).json({ error: 'ORDER_NOT_FOUND', message: 'Order not found.' });
    return;
  }
  const messages = await store.listOrderMessages(order.id);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ messages });
});

adminRouter.post('/orders/:orderId/messages', async (req, res) => {
  const order = await store.findOrderById(req.params.orderId);
  if (!order) {
    res.status(404).json({ error: 'ORDER_NOT_FOUND', message: 'Order not found.' });
    return;
  }
  const parsed = createOrderMessageSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Valid message text is required.' });
    return;
  }

  const msg = await store.createOrderMessage({
    id: uuidv4(),
    orderId: order.id,
    senderRole: 'ADMIN',
    senderId: req.adminUser!.id,
    message: parsed.data.message,
    requestedAmount: parsed.data.requestedAmount ?? null,
    qrImageUrl: parsed.data.qrImageUrl || null,
    now: new Date().toISOString(),
  });

  await logAudit({
    actorType: 'ADMIN',
    actorId: req.adminUser!.id,
    action: 'ORDER_MESSAGE_SENT',
    entityType: 'Order',
    entityId: order.id,
    metadata: {
      hasQr: Boolean(parsed.data.qrImageUrl),
      requestedAmount: parsed.data.requestedAmount ?? null,
    },
  });

  res.status(201).json({ message: msg });
});

// ---------------------------------------------------------------------------
// 3B. PAYMENT DETAILS / METHODS (SHOWN TO CUSTOMERS)
// ---------------------------------------------------------------------------
adminRouter.get('/payment-methods', async (_req, res) => {
  const paymentMethods = await store.listPaymentMethods(false);
  res.json({ paymentMethods });
});

adminRouter.post('/payment-methods', async (req, res) => {
  const parsed = createPaymentMethodSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Payment name, account title, and account number are required.' });
    return;
  }
  const d = parsed.data;
  const id = uuidv4();
  const now = new Date().toISOString();
  await store.createPaymentMethod({
    id,
    name: d.name,
    accountTitle: d.accountTitle,
    accountNumber: d.accountNumber,
    instructions: d.instructions || '',
    qrImageUrl: d.qrImageUrl || '',
    isActive: d.isActive,
    sortOrder: d.sortOrder,
    now,
  });

  await logAudit({
    actorType: 'ADMIN',
    actorId: req.adminUser!.id,
    action: 'PAYMENT_METHOD_CREATED',
    entityType: 'PaymentMethod',
    entityId: id,
    metadata: { name: d.name },
  });

  res.status(201).json({
    paymentMethod: {
      id,
      name: d.name,
      accountTitle: d.accountTitle,
      accountNumber: d.accountNumber,
      instructions: d.instructions || '',
      qrImageUrl: d.qrImageUrl || '',
      isActive: d.isActive,
      sortOrder: d.sortOrder,
      createdAt: now,
      updatedAt: now,
    },
  });
});

adminRouter.patch('/payment-methods/:id', async (req, res) => {
  const parsed = updatePaymentMethodSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Invalid payment method update.' });
    return;
  }
  const existing = await store.findPaymentMethodById(req.params.id);
  if (!existing) {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Payment method not found.' });
    return;
  }
  const d = parsed.data;
  const now = new Date().toISOString();
  await store.updatePaymentMethod(existing.id, {
    name: d.name ?? existing.name,
    accountTitle: d.accountTitle ?? existing.accountTitle,
    accountNumber: d.accountNumber ?? existing.accountNumber,
    instructions: d.instructions !== undefined ? d.instructions : existing.instructions,
    qrImageUrl: d.qrImageUrl !== undefined ? d.qrImageUrl : existing.qrImageUrl,
    isActive: d.isActive !== undefined ? d.isActive : existing.isActive,
    sortOrder: d.sortOrder !== undefined ? d.sortOrder : existing.sortOrder,
    now,
  });
  res.json({ ok: true });
});

adminRouter.delete('/payment-methods/:id', async (req, res) => {
  const deleted = await store.deletePaymentMethod(req.params.id);
  if (!deleted) {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Payment method not found.' });
    return;
  }
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// 4. RATE & STOCK UP/DOWN
// ---------------------------------------------------------------------------
adminRouter.get('/packages', async (_req, res) => {
  const [packages, pricingSettings] = await Promise.all([
    store.listAdminPackages(),
    store.getPricingSettings(),
  ]);
  res.json({ packages, pricingSettings });
});

adminRouter.post('/packages', async (req, res) => {
  const parsed = createPackageSchema.safeParse(req.body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = issue?.path?.join('.') || 'field';
    const detail = issue?.message || 'Invalid value';
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: `Invalid ${field}: ${detail}`,
    });
    return;
  }

  const d = parsed.data;
  const cat = await store.findCategoryById(d.categoryId);
  if (!cat) {
    res.status(404).json({ error: 'CATEGORY_NOT_FOUND', message: 'Selected category does not exist.' });
    return;
  }

  const routingMode = resolvePackageRouting(d.name, d.routingMode);
  const pkgId = uuidv4();
  const now = new Date().toISOString();

  try {
    await store.createPackage({
      id: pkgId,
      name: d.name,
      slug: d.slug,
      categoryName: cat.name,
      categoryId: cat.id,
      price: d.price,
      isAvailable: d.isAvailable,
      routingMode,
      preferredProvider: d.preferredProvider || null,
      minMarginCents: d.minMarginCents,
      providerRef: d.providerRef || null,
      imageUrl: d.imageUrl || '',
      subtitle: d.subtitle || '',
      allowBulkIds: Boolean(d.allowBulkIds),
      enableNameVerification: d.enableNameVerification !== false,
      requiresPlayerId: d.requiresPlayerId !== false,
      receiptType: d.receiptType || 'NONE',
      receiptUcAmount: d.receiptUcAmount ?? null,
      receiptGameTitle: d.receiptGameTitle || 'PUBG MOBILE',
      receiptProductName: d.receiptProductName || '',
      receiptVipPoints: d.receiptVipPoints ?? null,
      apiCostUsd: d.apiCostUsd ?? null,
      profitMarginMode: d.profitMarginMode || 'GLOBAL_RANGE',
      profitMarginValue: d.profitMarginValue ?? null,
      roundingStep: d.roundingStep || 1,
      notes: d.notes || null,
      now,
    });
  } catch (err: any) {
    if (err?.message === 'SLUG_EXISTS') {
      res.status(409).json({ error: 'SLUG_EXISTS', message: 'A package with this slug already exists.' });
      return;
    }
    throw err;
  }

  let appliedGroup: { id: string; name: string } | null = null;
  if (routingMode === 'AUTO_BEST_PRICE' && d.priceGroupId) {
    try {
      const applied = await store.applyPriceGroupBestPrice(
        d.priceGroupId,
        { mode: 'EXISTING', packageId: pkgId },
        now
      );
      appliedGroup = { id: applied.group.id, name: applied.group.name };
    } catch {
      // Keep created package even if group disappeared
    }
  }

  await logAudit({
    actorType: 'ADMIN',
    actorId: req.adminUser!.id,
    action: 'PACKAGE_CREATED',
    entityType: 'Package',
    entityId: pkgId,
    metadata: { name: d.name, price: d.price, routingMode, categoryId: cat.id, priceGroupId: appliedGroup?.id || null },
  });

  res.status(201).json({
    package: {
      id: pkgId,
      name: d.name,
      slug: d.slug,
      category: cat.name,
      categoryId: cat.id,
      price: d.price,
      isAvailable: d.isAvailable,
      routingMode,
      preferredProvider: d.preferredProvider || null,
      minMarginCents: d.minMarginCents,
      providerRef: d.providerRef || '',
      imageUrl: d.imageUrl || '',
      subtitle: d.subtitle || '',
      allowBulkIds: Boolean(d.allowBulkIds),
      enableNameVerification: d.enableNameVerification !== false,
      requiresPlayerId: d.requiresPlayerId !== false,
      receiptType: d.receiptType || 'NONE',
      receiptUcAmount: d.receiptUcAmount ?? null,
      receiptGameTitle: d.receiptGameTitle || 'PUBG MOBILE',
      receiptProductName: d.receiptProductName || '',
      receiptVipPoints: d.receiptVipPoints ?? null,
      priceGroupId: appliedGroup?.id || null,
      priceGroupName: appliedGroup?.name || null,
      manualApiCostUsd: d.apiCostUsd ?? null,
      profitMarginMode: d.profitMarginMode || 'GLOBAL_RANGE',
      profitMarginValue: d.profitMarginValue ?? null,
      roundingStep: d.roundingStep || 1,
      notes: d.notes || '',
      updatedAt: now,
    },
  });
});

adminRouter.patch('/packages/:packageId', async (req, res) => {
  const parsed = updatePackageSchema.safeParse(req.body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = issue?.path?.join('.') || 'field';
    const detail = issue?.message || 'Invalid value';
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: `Invalid ${field}: ${detail}`,
    });
    return;
  }

  const existing = await store.findPackageById(req.params.packageId);
  if (!existing) {
    res.status(404).json({ error: 'PACKAGE_NOT_FOUND', message: 'Package not found.' });
    return;
  }

  const d = parsed.data;
  let categoryId = existing.categoryId;
  let categoryName = existing.category;
  if (d.categoryId !== undefined) {
    const cat = await store.findCategoryById(d.categoryId);
    if (!cat) {
      res.status(404).json({ error: 'CATEGORY_NOT_FOUND', message: 'Selected category does not exist.' });
      return;
    }
    categoryId = cat.id;
    categoryName = cat.name;
  }

  const name = d.name ?? existing.name;
  const price = d.price !== undefined ? d.price : existing.price;
  const isAvailable = d.isAvailable !== undefined ? d.isAvailable : existing.isAvailable;
  const routingMode = d.routingMode !== undefined ? d.routingMode : existing.routingMode;
  const preferredProvider =
    d.preferredProvider !== undefined ? d.preferredProvider : existing.preferredProvider;
  const minMarginCents =
    d.minMarginCents !== undefined ? d.minMarginCents : existing.minMarginCents;
  const providerRef = d.providerRef !== undefined ? d.providerRef : existing.providerRef;
  const imageUrl = d.imageUrl !== undefined ? d.imageUrl : existing.imageUrl;
  const subtitle = d.subtitle !== undefined ? d.subtitle : existing.subtitle;
  const allowBulkIds = d.allowBulkIds !== undefined ? d.allowBulkIds : existing.allowBulkIds;
  const enableNameVerification =
    d.enableNameVerification !== undefined ? d.enableNameVerification : existing.enableNameVerification;
  const requiresPlayerId =
    d.requiresPlayerId !== undefined ? d.requiresPlayerId : existing.requiresPlayerId;
  const receiptType = d.receiptType !== undefined ? d.receiptType : existing.receiptType;
  const receiptUcAmount =
    d.receiptUcAmount !== undefined ? d.receiptUcAmount : existing.receiptUcAmount;
  const receiptGameTitle =
    d.receiptGameTitle !== undefined ? d.receiptGameTitle : existing.receiptGameTitle;
  const receiptProductName =
    d.receiptProductName !== undefined ? d.receiptProductName : existing.receiptProductName;
  const receiptVipPoints =
    d.receiptVipPoints !== undefined ? d.receiptVipPoints : existing.receiptVipPoints;
  const apiCostUsd = d.apiCostUsd !== undefined ? d.apiCostUsd : existing.apiCostUsd;
  const profitMarginMode =
    d.profitMarginMode !== undefined ? d.profitMarginMode : existing.profitMarginMode;
  const profitMarginValue =
    d.profitMarginValue !== undefined ? d.profitMarginValue : existing.profitMarginValue;
  const roundingStep = d.roundingStep !== undefined ? d.roundingStep : existing.roundingStep;
  const notes = d.notes !== undefined ? d.notes : existing.notes;
  const now = new Date().toISOString();

  await store.updatePackage(existing.id, {
    name,
    categoryName,
    categoryId,
    price,
    isAvailable,
    routingMode,
    preferredProvider,
    minMarginCents,
    providerRef,
    imageUrl,
    subtitle,
    allowBulkIds,
    enableNameVerification,
    requiresPlayerId,
    receiptType,
    receiptUcAmount,
    receiptGameTitle,
    receiptProductName,
    receiptVipPoints,
    apiCostUsd,
    profitMarginMode,
    profitMarginValue,
    roundingStep,
    notes,
    now,
  });

  let appliedGroup: { id: string; name: string } | null = null;
  if (d.priceGroupId !== undefined) {
    if (d.priceGroupId && routingMode === 'AUTO_BEST_PRICE') {
      try {
        const applied = await store.applyPriceGroupBestPrice(
          d.priceGroupId,
          { mode: 'EXISTING', packageId: existing.id },
          now
        );
        appliedGroup = { id: applied.group.id, name: applied.group.name };
      } catch (err: any) {
        if (err?.message === 'GROUP_NOT_FOUND') {
          res.status(404).json({ error: 'GROUP_NOT_FOUND', message: 'Selected price group not found.' });
          return;
        }
        throw err;
      }
    } else if (!d.priceGroupId) {
      await store.unlinkPriceGroupFromPackage(existing.id, now);
    }
  } else if (routingMode !== 'AUTO_BEST_PRICE') {
    await store.unlinkPriceGroupFromPackage(existing.id, now);
  }

  await logAudit({
    actorType: 'ADMIN',
    actorId: req.adminUser!.id,
    action: 'PACKAGE_UPDATED',
    entityType: 'Package',
    entityId: existing.id,
    metadata: {
      price,
      isAvailable,
      routingMode,
      categoryId,
      allowBulkIds,
      enableNameVerification,
      requiresPlayerId,
      priceGroupId: appliedGroup?.id ?? (d.priceGroupId === null ? null : undefined),
    },
  });

  res.json({
    package: {
      id: existing.id,
      name,
      slug: existing.slug,
      category: categoryName,
      categoryId: categoryId || '',
      price,
      isAvailable,
      routingMode,
      preferredProvider: preferredProvider || null,
      minMarginCents,
      providerRef: providerRef || '',
      imageUrl: imageUrl || '',
      subtitle: subtitle || '',
      allowBulkIds: Boolean(allowBulkIds),
      enableNameVerification: enableNameVerification !== false,
      requiresPlayerId: requiresPlayerId !== false,
      receiptType: receiptType || 'NONE',
      receiptUcAmount: receiptUcAmount ?? null,
      receiptGameTitle: receiptGameTitle || 'PUBG MOBILE',
      receiptProductName: receiptProductName || '',
      receiptVipPoints: receiptVipPoints ?? null,
      priceGroupId: appliedGroup?.id ?? (d.priceGroupId === null ? null : undefined),
      priceGroupName: appliedGroup?.name ?? (d.priceGroupId === null ? null : undefined),
      manualApiCostUsd: apiCostUsd ?? null,
      profitMarginMode: profitMarginMode || 'GLOBAL_RANGE',
      profitMarginValue: profitMarginValue ?? null,
      roundingStep: roundingStep || 1,
      notes: notes || '',
      updatedAt: now,
    },
  });
});

adminRouter.delete('/packages/:packageId', async (req, res) => {
  const result = await store.deletePackage(req.params.packageId);
  if (!result.ok) {
    if (result.reason === 'ACTIVE_ORDERS') {
      res.status(409).json({
        error: 'PACKAGE_IN_USE',
        message: `Cannot delete this product while ${result.count} active order(s) are still pending or processing. Complete or cancel them first.`,
      });
      return;
    }
    res.status(404).json({ error: 'PACKAGE_NOT_FOUND', message: 'Product not found.' });
    return;
  }
  await logAudit({
    actorType: 'ADMIN',
    actorId: req.adminUser!.id,
    action: 'PACKAGE_DELETED',
    entityType: 'Package',
    entityId: req.params.packageId,
    metadata: { archivedOrders: result.archivedOrders || 0 },
  });
  res.json({ ok: true, archivedOrders: result.archivedOrders || 0 });
});

// ---------------------------------------------------------------------------
// 5. CUSTOMERS & LEDGER ALLOWLIST
// ---------------------------------------------------------------------------
adminRouter.get('/customers', async (_req, res) => {
  const customers = await store.listCustomers();
  res.json({ customers });
});

adminRouter.post('/customers', async (req, res) => {
  const parsed = createCustomerSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Invalid customer data.' });
    return;
  }

  const d = parsed.data;
  const cIndex = blindIndex(d.contact);
  const existing = await store.findCustomerByBlindIndex(cIndex);
  if (existing) {
    res.status(409).json({ error: 'CUSTOMER_EXISTS', message: 'A customer with this contact identifier already exists.' });
    return;
  }

  const customerId = uuidv4();
  const accessCode = d.initialPassword && d.initialPassword.length >= 6 ? d.initialPassword : generateAccessCode(8);
  const accessCodeHash = await hashSecret(accessCode);
  const now = new Date().toISOString();

  const walletBalance = d.customerType === 'NON_REGULAR' ? d.walletBalance : 0;
  const creditLimit = d.customerType === 'REGULAR' ? d.creditLimit : 0;

  await store.createCustomer({
    id: customerId,
    displayNameEnc: encrypt(d.displayName),
    contactEnc: encrypt(d.contact),
    contactBlindIndex: cIndex,
    accessCodeHash,
    customerType: d.customerType,
    walletBalance,
    creditLimit,
    inviteTokenHash: null,
    inviteExpiresAt: null,
    inviteVerified: true,
    createdAt: now,
  });

  await logAudit({
    actorType: 'ADMIN',
    actorId: req.adminUser!.id,
    action: 'CUSTOMER_CREATED',
    entityType: 'Customer',
    entityId: customerId,
    metadata: { customerType: d.customerType, creditLimit },
  });

  res.status(201).json({
    customer: {
      id: customerId,
      displayName: d.displayName,
      contact: d.contact,
      customerType: d.customerType,
      status: 'ACTIVE',
      walletBalance,
      creditLimit,
      unpaidLedgerBalance: 0,
      hasActiveInvite: false,
      inviteVerified: true,
      inviteExpiresAt: null,
      createdAt: now,
    },
    oneTimeCredentials: {
      accessCode,
      inviteToken: null,
      inviteUrl: null,
    },
  });
});

adminRouter.patch('/customers/:customerId', async (req, res) => {
  const parsed = updateCustomerSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Invalid customer update payload.' });
    return;
  }

  const existing = await store.findCustomerById(req.params.customerId);
  if (!existing) {
    res.status(404).json({ error: 'CUSTOMER_NOT_FOUND', message: 'Customer not found.' });
    return;
  }

  const d = parsed.data;
  const nextType = d.customerType ?? existing.customerType;
  const nextLimit = d.creditLimit !== undefined ? d.creditLimit : existing.creditLimit;
  let nextCodeHash = existing.accessCodeHash;
  let newAccessCode: string | null = null;

  if (d.newPassword && d.newPassword.length >= 6) {
    newAccessCode = d.newPassword;
    nextCodeHash = await hashSecret(d.newPassword);
  } else if (d.resetAccessCode) {
    newAccessCode = generateAccessCode(8);
    nextCodeHash = await hashSecret(newAccessCode);
  }

  await store.updateCustomer(existing.id, {
    customerType: nextType,
    creditLimit: nextLimit,
    accessCodeHash: nextCodeHash,
  });

  await logAudit({
    actorType: 'ADMIN',
    actorId: req.adminUser!.id,
    action: newAccessCode ? 'CUSTOMER_PASSWORD_RESET' : 'CUSTOMER_UPDATED',
    entityType: 'Customer',
    entityId: existing.id,
    metadata: { customerType: nextType, creditLimit: nextLimit, resetPassword: Boolean(newAccessCode) },
  });

  res.json({ ok: true, newAccessCode });
});

adminRouter.post('/customers/:customerId/toggle-status', async (req, res) => {
  const toggled = await store.toggleCustomerStatus(req.params.customerId);
  if (!toggled) {
    res.status(404).json({ error: 'CUSTOMER_NOT_FOUND', message: 'Customer not found.' });
    return;
  }

  await logAudit({
    actorType: 'ADMIN',
    actorId: req.adminUser!.id,
    action: toggled.nextStatus === 'BLOCKED' ? 'CUSTOMER_BLOCKED' : 'CUSTOMER_ACTIVATED',
    entityType: 'Customer',
    entityId: req.params.customerId,
    metadata: toggled,
  });

  res.json({ ok: true, status: toggled.nextStatus });
});

adminRouter.post('/customers/:customerId/settle-ledger', async (req, res) => {
  const parsed = settleLedgerSchema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Invalid settlement payload.' });
    return;
  }

  try {
    const result = await store.settleCustomerLedger(req.params.customerId, parsed.data.amount);
    await logAudit({
      actorType: 'ADMIN',
      actorId: req.adminUser!.id,
      action: 'CUSTOMER_LEDGER_SETTLED',
      entityType: 'Customer',
      entityId: req.params.customerId,
      metadata: { ...result, notes: parsed.data.notes || '' },
    });
    res.json({ ok: true, ...result });
  } catch (err: any) {
    if (err?.message === 'NOT_FOUND') {
      res.status(404).json({ error: 'CUSTOMER_NOT_FOUND', message: 'Customer not found.' });
      return;
    }
    if (err?.message === 'NOT_REGULAR') {
      res.status(400).json({ error: 'INVALID_ACCOUNT_TYPE', message: 'Only REGULAR customers have a credit ledger.' });
      return;
    }
    if (err?.message === 'NOTHING_TO_SETTLE') {
      res.status(400).json({ error: 'NOTHING_TO_SETTLE', message: 'Unpaid ledger balance is already zero.' });
      return;
    }
    throw err;
  }
});

adminRouter.post('/customers/:customerId/adjust-balance', async (req, res) => {
  const parsed = adjustCustomerBalanceSchema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: 'Valid action (ADD/REMOVE), positive amount, and reason (min 2 chars) are required.',
    });
    return;
  }

  try {
    const result = await store.adjustCustomerBalanceAtomic(req.params.customerId, {
      action: parsed.data.action,
      amount: parsed.data.amount,
      reason: parsed.data.reason,
      adminId: req.adminUser!.id,
    });
    await logAudit({
      actorType: 'ADMIN',
      actorId: req.adminUser!.id,
      action: parsed.data.action === 'ADD' ? 'ADMIN_BALANCE_ADDED' : 'ADMIN_BALANCE_REMOVED',
      entityType: 'Customer',
      entityId: req.params.customerId,
      metadata: { ...result, reason: parsed.data.reason },
    });
    res.json({ ok: true, ...result });
  } catch (err: any) {
    if (err?.message === 'NOT_FOUND') {
      res.status(404).json({ error: 'CUSTOMER_NOT_FOUND', message: 'Customer not found.' });
      return;
    }
    if (err?.message === 'INSUFFICIENT_BALANCE') {
      res.status(409).json({ error: 'INSUFFICIENT_BALANCE', message: 'Cannot remove more than the current balance.' });
      return;
    }
    if (err?.message === 'LEDGER_INTEGRITY_MISMATCH') {
      res.status(409).json({ error: 'LEDGER_INTEGRITY_MISMATCH', message: 'Wallet integrity check failed.' });
      return;
    }
    throw err;
  }
});

adminRouter.post('/customers/:customerId/invite', async (_req, res) => {
  res.status(410).json({
    error: 'DEPRECATED_CUSTOMER_INVITE',
    message: 'Per-customer invite codes were removed. Create device activation codes in the Devices tab instead.',
  });
});

// ---------------------------------------------------------------------------
// 6. AUDIT LOGS & MASKED EXPORTS
// ---------------------------------------------------------------------------
adminRouter.get('/audit-logs', async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const pageSize = Math.min(100, Math.max(10, Number(req.query.pageSize) || 25));
  const { total, logs } = await store.listAuditLogsPaginated(page, pageSize);

  res.json({
    page,
    pageSize,
    total,
    logs,
  });
});

adminRouter.get('/export/orders', async (req, res) => {
  const format = req.query.format === 'json' ? 'json' : 'csv';
  const rows = await store.listOrdersForExport();

  const masked = rows.map((r) => ({
    orderCode: r.order_code,
    customerName: safeDecrypt(r.display_name_enc),
    customerContactMasked: maskSensitive(safeDecrypt(r.contact_enc)),
    customerType: r.customer_type,
    packageName: r.package_name,
    playerIdMasked: maskSensitive(safeDecrypt(r.player_id_enc)),
    amountUsd: (r.unit_price_snapshot / 100).toFixed(2),
    providerCostUsd: r.provider_cost_usd !== null ? (r.provider_cost_usd / 100).toFixed(2) : '',
    refundedUsd: ((r.refunded_usd || 0) / 100).toFixed(2),
    paymentMethod: r.payment_method,
    paymentStatus: r.payment_status,
    orderStatus: r.order_status,
    routingTarget: r.routing_target,
    providerUsed: r.provider_used || '',
    providerOrderId: r.provider_order_id || '',
    createdAt: r.created_at,
  }));

  await logAudit({
    actorType: 'ADMIN',
    actorId: req.adminUser!.id,
    action: 'ORDERS_EXPORTED',
    entityType: 'Export',
    entityId: format,
    metadata: { count: masked.length, masked: true },
  });

  if (format === 'json') {
    res.setHeader('Content-Disposition', 'attachment; filename="orders-reconciliation.json"');
    res.json({ exportedAt: new Date().toISOString(), masked: true, orders: masked });
    return;
  }

  const headers = [
    'orderCode',
    'customerName',
    'customerContactMasked',
    'customerType',
    'packageName',
    'playerIdMasked',
    'amountUsd',
    'providerCostUsd',
    'refundedUsd',
    'paymentMethod',
    'paymentStatus',
    'orderStatus',
    'routingTarget',
    'providerUsed',
    'providerOrderId',
    'createdAt',
  ];
  const lines = [
    headers.join(','),
    ...masked.map((row) => headers.map((h) => escapeCsvCell((row as any)[h])).join(',')),
  ];
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="orders-reconciliation.csv"');
  res.send(lines.join('\n'));
});

adminRouter.get('/export/audit-logs', async (req, res) => {
  const format = req.query.format === 'json' ? 'json' : 'csv';
  const items = await store.listAuditLogsForExport();

  if (format === 'json') {
    res.setHeader('Content-Disposition', 'attachment; filename="audit-logs.json"');
    res.json({ exportedAt: new Date().toISOString(), logs: items });
    return;
  }

  const headers = ['createdAt', 'actorType', 'actorId', 'action', 'entityType', 'entityId', 'metadataJson'];
  const lines = [
    headers.join(','),
    ...items.map((row) => headers.map((h) => escapeCsvCell((row as any)[h])).join(',')),
  ];
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="audit-logs.csv"');
  res.send(lines.join('\n'));
});

// ---------------------------------------------------------------------------
// 7. TH GAMERS STATIC PROXY MANAGER (IP-ONLY EXPOSED; NEVER CREDENTIALS)
// ---------------------------------------------------------------------------
adminRouter.get('/th-proxy/status', async (_req, res) => {
  const status = await thProxyService.getPublicStatus();
  res.json(status);
});

adminRouter.post('/th-proxy/whitelist-ip', async (req, res) => {
  const parsed = whitelistProxyIpSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Enter a valid IPv4 or IPv6 address.' });
    return;
  }
  const status = await thProxyService.confirmWhitelistedIp(parsed.data.ip, req.adminUser!.id);
  await logAudit({
    actorType: 'ADMIN',
    actorId: req.adminUser!.id,
    action: 'TH_PROXY_IP_WHITELISTED',
    entityType: 'ThProxyState',
    entityId: 'TH_GAMER',
    metadata: { whitelistedIp: status.whitelistedIp },
  });
  res.json(status);
});

adminRouter.post('/th-proxy/rotate', async (req, res) => {
  const parsed = rotateProxySchema.safeParse(req.body || {});
  const reason = parsed.success && parsed.data.reason ? parsed.data.reason : 'admin_manual_rotate';
  const result = await thProxyService.rotateProxyInternal(reason, true);
  await logAudit({
    actorType: 'ADMIN',
    actorId: req.adminUser!.id,
    action: 'TH_PROXY_ROTATED',
    entityType: 'ThProxyState',
    entityId: 'TH_GAMER',
    metadata: { ok: result.ok, newIp: result.newIp, status: result.status, reason },
  });
  const status = await thProxyService.getPublicStatus();
  res.status(result.ok ? 200 : 503).json({ ...result, state: status });
});

adminRouter.post('/th-proxy/test-balance', async (_req, res) => {
  const result = await thProxyService.testThBalanceThroughProxy();
  const status = await thProxyService.getPublicStatus();
  res.status(result.ok ? 200 : 502).json({ ...result, state: status });
});

// ---------------------------------------------------------------------------
// 8. STORAGE, MEMORY & MANUAL FAILOVER QUEUE
// ---------------------------------------------------------------------------
adminRouter.get('/storage/stats', async (_req, res) => {
  const stats = await store.getDbStorageStats();
  res.json(stats);
});

adminRouter.get('/manual-queue', async (_req, res) => {
  const items = await store.listManualOrderQueue(50);
  res.json({ items });
});

// ---------------------------------------------------------------------------
// 9. DEVICE INVITATION CODES & REGISTERED DEVICES
// ---------------------------------------------------------------------------
adminRouter.get('/invite-codes', async (_req, res) => {
  const codes = await store.listInvitationCodes();
  res.json({ codes });
});

adminRouter.post('/invite-codes', async (req, res) => {
  const parsed = createInviteCodeSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Invalid invitation code parameters.' });
    return;
  }
  const d = parsed.data;
  const rawCode = (d.customCode || generateInviteToken()).trim();
  const codeHash = hashToken(rawCode);
  const expiresAt = d.expiresInHours
    ? new Date(Date.now() + d.expiresInHours * 60 * 60 * 1000).toISOString()
    : null;

  try {
    const record = await store.createInvitationCode({
      id: uuidv4(),
      codeHash,
      codeHint: rawCode.slice(-4),
      label: d.label || 'Device Invite',
      maxDevices: d.maxDevices,
      expiresAt,
      createdBy: req.adminUser!.id,
    });
    await store.logDeviceAudit({
      action: 'INVITE_CODE_CREATED',
      adminId: req.adminUser!.id,
      inviteCodeId: record.id,
      reason: `maxDevices=${d.maxDevices}`,
    });
    res.status(201).json({
      invite: record,
      plainCode: rawCode, // Shown ONCE at creation
    });
  } catch (err: any) {
    if (String(err?.code) === '11000') {
      res.status(409).json({ error: 'CODE_EXISTS', message: 'An invitation code with this value already exists.' });
      return;
    }
    throw err;
  }
});

adminRouter.post('/invite-codes/:id/revoke', async (req, res) => {
  const ok = await store.revokeInvitationCode(req.params.id, req.adminUser!.id);
  if (!ok) {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Invitation code not found.' });
    return;
  }
  res.json({ ok: true });
});

adminRouter.delete('/invite-codes/:id', async (req, res) => {
  const ok = await store.deleteInvitationCode(req.params.id, req.adminUser!.id);
  if (!ok) {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Invitation code not found.' });
    return;
  }
  res.json({ ok: true });
});

adminRouter.get('/devices', async (req, res) => {
  const search = typeof req.query.search === 'string' ? req.query.search : '';
  const status = typeof req.query.status === 'string' ? req.query.status : '';
  const devices = await store.listRegisteredDevices({ search, status });
  res.json({ devices });
});

adminRouter.post('/devices/:id/revoke', async (req, res) => {
  const parsed = revokeDeviceSchema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Provide a valid revoke reason.' });
    return;
  }
  const result = await store.revokeRegisteredDevice({
    id: req.params.id,
    adminId: req.adminUser!.id,
    reason: parsed.data.reason,
    releaseQuota: parsed.data.releaseQuota,
  });
  if (!result.ok) {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Registered device not found.' });
    return;
  }
  clearDeviceCache(result.userId, result.deviceId);
  res.json({ ok: true, deviceId: result.deviceId, userId: result.userId });
});

adminRouter.get('/device-audit-logs', async (_req, res) => {
  const logs = await store.listDeviceAuditLogs(100);
  res.json({ logs });
});

// ---------------------------------------------------------------------------
// PROFIT, PRICING SETTINGS, DIRECT ORDERS & NET WORTH
// ---------------------------------------------------------------------------
adminRouter.get('/orders/summary-counts', async (_req, res) => {
  const counts = await store.getAdminNavCounts();
  res.json(counts);
});

adminRouter.get('/profit/summary', async (req, res) => {
  const rawSource = String(req.query.source || 'all').toLowerCase();
  const source: 'all' | 'user' | 'direct' =
    rawSource === 'user' || rawSource === 'direct' ? rawSource : 'all';
  const summary = await store.getProfitSummary(source);
  res.json(summary);
});

adminRouter.get('/pricing/settings', async (_req, res) => {
  const settings = await store.getPricingSettings();
  res.json({ settings });
});

adminRouter.patch('/pricing/settings', async (req, res) => {
  const admin = req.adminUser!;
  const parsed = pricingSettingsUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: parsed.error.issues[0]?.message || 'Invalid pricing settings.',
    });
    return;
  }
  const { previous, current } = await store.updatePricingSettings(parsed.data, admin.id);
  await logAudit({
    actorType: 'ADMIN',
    actorId: admin.id,
    action: 'PRICING_SETTINGS_UPDATED',
    entityType: 'PricingSettings',
    entityId: 'default',
    metadata: { previous, current },
  });
  res.json({ ok: true, settings: current });
});

adminRouter.post('/validate-player', async (req, res) => {
  const parsed = validatePlayerSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Valid packageId and playerId are required.' });
    return;
  }

  const result = await validatePlayerForPackage(
    parsed.data.packageId,
    parsed.data.playerId,
    parsed.data.serverId
  );
  res.json(result);
});

adminRouter.post('/orders/direct', async (req, res) => {
  const admin = req.adminUser!;
  const parsed = adminDirectOrderSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: parsed.error.issues[0]?.message || 'Invalid direct order request.',
    });
    return;
  }

  const {
    packageId,
    playerId,
    playerIds,
    quantity,
    salePricePkr,
    directCustomerNote,
    skipWalletDeduction,
  } = parsed.data;
  const pkg = await store.findPackageById(packageId);
  if (!pkg) {
    res.status(404).json({ error: 'PACKAGE_NOT_FOUND', message: 'Product not found.' });
    return;
  }
  const requiresPlayerId = pkg.requiresPlayerId !== false;
  let normalizedIds: string[];
  if (!requiresPlayerId) {
    normalizedIds = [playerId.trim() || 'REDEEM_CODE'];
  } else {
    const rawList =
      Array.isArray(playerIds) && playerIds.length > 0
        ? playerIds
        : playerId.trim()
          ? [playerId]
          : [];
    normalizedIds = Array.from(
      new Set(rawList.map((id) => id.trim()).filter((id) => id.length >= 3))
    );
    if (normalizedIds.length === 0) {
      res.status(400).json({
        error: 'PLAYER_ID_REQUIRED',
        message: 'Please enter at least one valid Player ID / UID.',
      });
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

  const unitPriceMinorUnits =
    salePricePkr !== undefined ? Math.round(salePricePkr * 100) : Math.round(pkg.price);
  if (!Number.isFinite(unitPriceMinorUnits) || unitPriceMinorUnits <= 0) {
    res.status(400).json({ error: 'INVALID_PRICE', message: 'Sale price must be greater than 0.' });
    return;
  }

  const routingTarget = resolvePackageRouting(pkg.name, pkg.routingMode);
  const baseRequestId = parsed.data.clientRequestId || `dir_${uuidv4()}`;
  const now = new Date().toISOString();
  const createdOrders: any[] = [];
  const isBulkOrder = expandedIds.length > 1;

  for (let i = 0; i < expandedIds.length; i++) {
    const targetPlayerId = expandedIds[i];
    const reqKey = isBulkOrder ? `${baseRequestId}:${i}` : baseRequestId;
    const existing = await store.findOrderByClientRequestId(reqKey);
    if (existing) {
      createdOrders.push(existing);
      continue;
    }
    const orderId = uuidv4();
    const orderCode = `DIR-${uuidv4().slice(0, 6).toUpperCase()}`;
    const created = await store.createAdminDirectOrderAtomic({
      orderId,
      orderCode,
      clientRequestId: reqKey,
      packageId: pkg.id,
      unitPriceMinorUnits,
      playerIdEnc: encrypt(targetPlayerId),
      directCustomerNote: directCustomerNote || 'Direct Customer',
      skipWalletDeduction,
      routingTarget,
      isBulkOrder,
      adminId: admin.id,
      now,
    });
    createdOrders.push(created);

    await logAudit({
      actorType: 'ADMIN',
      actorId: admin.id,
      action: 'ADMIN_DIRECT_ORDER',
      entityType: 'Order',
      entityId: orderId,
      metadata: {
        orderCode,
        packageId: pkg.id,
        packageName: pkg.name,
        salePricePkr: Number((unitPriceMinorUnits / 100).toFixed(2)),
        costPriceUsd: created.cost_price_usd,
        costPricePkr: created.cost_price_pkr,
        netProfitPkr: created.net_profit_pkr,
        skipWalletDeduction,
        directCustomerNote: directCustomerNote || '',
        bulkIndex: i + 1,
        bulkTotal: expandedIds.length,
      },
    });
  }

  // Dispatch sequentially with safe pacing through the exact same atomic dispatch lock (no fallback)
  const dispatchResults: any[] = [];
  for (let i = 0; i < createdOrders.length; i++) {
    const ord = createdOrders[i];
    if (ord.order_status === 'QUEUED' && ord.routing_target !== 'MANUAL_DASHBOARD') {
      try {
        const resDispatch = await dispatchOrderToProvider(ord.id, admin.id, false);
        dispatchResults.push({ orderId: ord.id, orderCode: ord.order_code, ...resDispatch });
      } catch (err: any) {
        dispatchResults.push({
          orderId: ord.id,
          orderCode: ord.order_code,
          ok: false,
          message: err?.message || 'Dispatch queued for manual check',
        });
      }
      if (i < createdOrders.length - 1) {
        await new Promise((r) => setTimeout(r, 350));
      }
    }
  }

  const freshOrders = await Promise.all(
    createdOrders.map((o) => store.findOrderById(o.id).catch(() => o))
  );

  res.status(201).json({
    ok: true,
    orders: freshOrders.filter(Boolean).map(formatAdminOrder),
    dispatchResults,
    count: createdOrders.length,
  });
});

adminRouter.get('/net-worth', async (_req, res) => {
  const balances = await getProviderBalancesCached();
  let apiBalanceInput:
    | {
        totalUsdt: number;
        available: boolean;
        breakdown: { ragner: number | null; th: number | null; gorib: number | null };
      }
    | undefined;
  if (balances) {
    const ragnerVal =
      balances.ragner.configured && balances.ragner.balanceCents !== null
        ? Math.round(balances.ragner.balanceCents) / 100
        : balances.ragner.configured && balances.ragner.balance !== null && Number.isFinite(Number(balances.ragner.balance))
          ? Number(balances.ragner.balance)
          : null;
    const thVal =
      balances.th.configured && balances.th.balanceUsd !== null
        ? balances.th.balanceUsd
        : balances.th.configured && balances.th.balanceCents !== null
          ? Math.round(balances.th.balanceCents) / 100
          : null;
    const goribVal =
      balances.gorib.configured && balances.gorib.balanceUsd !== null
        ? balances.gorib.balanceUsd
        : balances.gorib.configured && balances.gorib.balanceCents !== null
          ? Math.round(balances.gorib.balanceCents) / 100
          : null;
    const totalUsdt = (ragnerVal || 0) + (thVal || 0) + (goribVal || 0);
    const available = ragnerVal !== null || thVal !== null || goribVal !== null;
    apiBalanceInput = {
      totalUsdt: Math.round((totalUsdt + Number.EPSILON) * 100) / 100,
      available,
      breakdown: {
        ragner: ragnerVal !== null ? Math.round((ragnerVal + Number.EPSILON) * 100) / 100 : null,
        th: thVal !== null ? Math.round((thVal + Number.EPSILON) * 100) / 100 : null,
        gorib: goribVal !== null ? Math.round((goribVal + Number.EPSILON) * 100) / 100 : null,
      },
    };
  }
  const summary = await store.getNetWorthSummary(apiBalanceInput);
  res.json(summary);
});

adminRouter.post('/net-worth/baseline', async (req, res) => {
  const admin = req.adminUser!;
  const parsed = netWorthBaselineSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: parsed.error.issues[0]?.message || 'Invalid baseline values.',
    });
    return;
  }
  const result = await store.setNetWorthBaseline(parsed.data, admin.id);
  await logAudit({
    actorType: 'ADMIN',
    actorId: admin.id,
    action: 'NET_WORTH_BASELINE',
    entityType: 'NetWorthState',
    entityId: 'default',
    metadata: {
      previous: result.previous,
      next: {
        binanceUsdt: result.summary.binanceUsdt,
        cashLedgerPkr: result.summary.cashLedgerPkr,
        otherPkr: result.summary.otherPkr,
      },
      note: parsed.data.note || '',
    },
  });
  res.json({ ok: true, ...result.summary });
});

adminRouter.post('/net-worth/convert-usdt', async (req, res) => {
  const admin = req.adminUser!;
  const parsed = netWorthConvertUsdtSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: parsed.error.issues[0]?.message || 'Invalid conversion values.',
    });
    return;
  }
  try {
    const result = await store.convertCashToUsdt(parsed.data, admin.id);
    await logAudit({
      actorType: 'ADMIN',
      actorId: admin.id,
      action: 'USDT_CONVERSION',
      entityType: 'NetWorthState',
      entityId: 'default',
      metadata: {
        pkrSpent: result.pkrSpent,
        usdtBought: result.usdtBought,
        effectiveRate: result.effectiveRate,
        allowOverride: Boolean(parsed.data.allowOverride),
        note: parsed.data.note || '',
      },
    });
    res.json({ ok: true, effectiveRate: result.effectiveRate, ...result.summary });
  } catch (err: any) {
    if (err?.message === 'INSUFFICIENT_CASH_LEDGER') {
      res.status(409).json({
        error: 'INSUFFICIENT_CASH_LEDGER',
        message: 'PKR spent exceeds the accumulated cash ledger. Enable override to force record.',
      });
      return;
    }
    throw err;
  }
});

adminRouter.post('/net-worth/adjust', async (req, res) => {
  const admin = req.adminUser!;
  const parsed = netWorthAdjustSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: parsed.error.issues[0]?.message || 'Invalid adjustment values.',
    });
    return;
  }
  try {
    const result = await store.adjustCashLedger(parsed.data, admin.id);
    await logAudit({
      actorType: 'ADMIN',
      actorId: admin.id,
      action: 'CASH_ADJUSTMENT',
      entityType: 'NetWorthState',
      entityId: 'default',
      metadata: {
        direction: result.direction,
        amountPkr: result.amountPkr,
        note: parsed.data.note,
        allowOverride: Boolean(parsed.data.allowOverride),
      },
    });
    res.json({ ok: true, ...result.summary });
  } catch (err: any) {
    if (err?.message === 'INSUFFICIENT_CASH_LEDGER') {
      res.status(409).json({
        error: 'INSUFFICIENT_CASH_LEDGER',
        message: 'Adjustment exceeds current cash ledger. Enable override to force subtract.',
      });
      return;
    }
    throw err;
  }
});

adminRouter.get('/notices', async (_req, res) => {
  const notices = await getAdminManualNotices();
  res.json(notices);
});

adminRouter.put('/notices', async (req, res) => {
  const admin = req.adminUser!;
  const parsed = manualNoticesUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: parsed.error.issues[0]?.message || 'Invalid manual notices payload.',
    });
    return;
  }

  const { previous, next } = await saveAdminManualNotices(parsed.data, admin.id);
  await logAudit({
    actorType: 'ADMIN',
    actorId: admin.id,
    action: 'MANUAL_NOTICES_UPDATED',
    entityType: 'ManualNotices',
    entityId: 'default',
    metadata: {
      previousEnabled: previous.enabled,
      nextEnabled: next.enabled,
      previousCount: previous.items.length,
      nextCount: next.items.length,
      activeCount: next.items.filter((i) => i.active).length,
      pausedCount: next.items.filter((i) => i.active && i.level === 'PAUSED').length,
    },
  });

  res.json(next);
});

adminRouter.get('/push/public-key', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(getAdminPushPublicKey());
});

adminRouter.post('/push/subscribe', async (req, res) => {
  const admin = req.adminUser!;
  const parsed = adminPushSubscribeSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: parsed.error.issues[0]?.message || 'Invalid push subscription payload.',
    });
    return;
  }
  try {
    const saved = await saveAdminPushSubscription({
      userId: admin.id,
      subscription: parsed.data,
      userAgent: req.get('user-agent') || '',
    });
    res.status(201).json({ ok: true, id: saved.id });
  } catch (err: any) {
    if (err?.message === 'DB_UNAVAILABLE') {
      res.status(503).json({ error: 'DB_UNAVAILABLE', message: 'Database unavailable. Try again.' });
      return;
    }
    throw err;
  }
});

adminRouter.delete('/push/unsubscribe', async (req, res) => {
  const admin = req.adminUser!;
  const parsed = adminPushUnsubscribeSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: parsed.error.issues[0]?.message || 'Invalid push endpoint.',
    });
    return;
  }
  try {
    const removed = await removeAdminPushSubscription(parsed.data.endpoint, admin.id);
    res.json({ ok: true, removed });
  } catch (err: any) {
    if (err?.message === 'DB_UNAVAILABLE') {
      res.status(503).json({ error: 'DB_UNAVAILABLE', message: 'Database unavailable. Try again.' });
      return;
    }
    throw err;
  }
});

adminRouter.post('/push/test', async (req, res) => {
  const admin = req.adminUser!;
  try {
    const result = await sendTestAdminPush(admin.id);
    if (!result.configured) {
      res.status(503).json({
        error: 'PUSH_NOT_CONFIGURED',
        message: result.message || 'VAPID keys are not configured on the server.',
        ...result,
      });
      return;
    }
    res.json({ ok: true, ...result });
  } catch (err: any) {
    if (err?.message === 'DB_UNAVAILABLE') {
      res.status(503).json({ error: 'DB_UNAVAILABLE', message: 'Database unavailable. Try again.' });
      return;
    }
    throw err;
  }
});



