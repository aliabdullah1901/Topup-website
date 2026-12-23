import dns from 'node:dns';
import mongoose, { Schema } from 'mongoose';

const adminUserSchema = new Schema(
  {
    _id: { type: String, required: true },
    usernameHash: { type: String, required: true, unique: true, index: true },
    usernameEnc: { type: String, required: true },
    passwordHash: { type: String, required: true },
    role: { type: String, default: 'ADMIN' },
    createdAt: { type: String, required: true },
  },
  { versionKey: false, _id: false }
);

const customerSchema = new Schema(
  {
    _id: { type: String, required: true },
    displayNameEnc: { type: String, required: true },
    contactEnc: { type: String, required: true },
    contactBlindIndex: { type: String, required: true, unique: true, index: true },
    accessCodeHash: { type: String, required: true },
    customerType: { type: String, enum: ['REGULAR', 'NON_REGULAR'], required: true },
    status: { type: String, enum: ['ACTIVE', 'BLOCKED'], default: 'ACTIVE' },
    walletBalance: { type: Number, default: 0 },
    creditLimit: { type: Number, default: 0 },
    unpaidLedgerBalance: { type: Number, default: 0 },
    inviteTokenHash: { type: String, default: null, index: true },
    inviteExpiresAt: { type: String, default: null },
    inviteVerified: { type: Boolean, default: true },
    createdAt: { type: String, required: true },
  },
  { versionKey: false, _id: false }
);

const walletBalanceIntegritySchema = new Schema(
  {
    _id: { type: String, required: true }, // customerId
    walletBalanceEnc: { type: String, required: true },
    unpaidLedgerEnc: { type: String, required: true },
    creditLimitEnc: { type: String, required: true },
    integrityHmac: { type: String, required: true },
    version: { type: Number, default: 1 },
    updatedAt: { type: String, required: true },
  },
  { versionKey: false, _id: false }
);

const categorySchema = new Schema(
  {
    _id: { type: String, required: true },
    name: { type: String, required: true },
    slug: { type: String, required: true, unique: true, index: true },
    sortOrder: { type: Number, default: 100, index: true },
    mode: { type: String, enum: ['AUTO', 'MANUAL', 'MIXED'], default: 'AUTO' },
    isActive: { type: Boolean, default: true },
    createdAt: { type: String, required: true },
    updatedAt: { type: String, required: true },
  },
  { versionKey: false, _id: false }
);

const packageSchema = new Schema(
  {
    _id: { type: String, required: true },
    name: { type: String, required: true },
    slug: { type: String, required: true, unique: true, index: true },
    category: { type: String, required: true },
    categoryId: { type: String, default: null, index: true },
    price: { type: Number, required: true },
    isAvailable: { type: Boolean, default: true },
    routingMode: { type: String, required: true },
    preferredProvider: { type: String, default: null },
    minMarginCents: { type: Number, default: 0 },
    providerRef: { type: String, default: '' },
    imageUrl: { type: String, default: '' },
    subtitle: { type: String, default: '' },
    allowBulkIds: { type: Boolean, default: false },
    enableNameVerification: { type: Boolean, default: true },
    requiresPlayerId: { type: Boolean, default: true },
    receiptType: {
      type: String,
      enum: ['NONE', 'REDEEM_CART', 'TRANSACTION_DETAILS_SG', 'ORDER_CARD_SG'],
      default: 'NONE',
    },
    receiptUcAmount: { type: Number, default: null },
    receiptGameTitle: { type: String, default: 'PUBG MOBILE' },
    receiptProductName: { type: String, default: '' },
    receiptVipPoints: { type: Number, default: null },
    priceGroupId: { type: String, default: null },
    apiCostUsd: { type: Number, default: null },
    profitMarginMode: {
      type: String,
      enum: ['GLOBAL_RANGE', 'FIXED_PKR', 'PERCENT'],
      default: 'GLOBAL_RANGE',
    },
    profitMarginValue: { type: Number, default: null },
    roundingStep: { type: Number, default: 1 },
    notes: { type: String, default: '' },
    updatedAt: { type: String, required: true },
  },
  { versionKey: false, _id: false }
);

const providerCatalogItemSchema = new Schema(
  {
    _id: { type: String, required: true },
    provider: { type: String, enum: ['RAGNER', 'TH_GAMER', 'GORIB'], required: true },
    externalSkuOrPid: { type: String, required: true },
    title: { type: String, required: true },
    categorySlug: { type: String, required: true },
    priceUsd: { type: Number, default: 0 },
    effectiveCostUsd: { type: Number, default: 0 },
    costExactUsd: { type: String, default: '' },
    inStock: { type: Boolean, default: true },
    stockCount: { type: Number, default: null },
    fulfillmentType: { type: String, default: 'STANDARD' },
    regionalPricing: { type: Boolean, default: false },
    requiredFieldsJson: { type: String, default: '[]' },
    rawUpdatedAt: { type: String, required: true },
    syncedAt: { type: String, required: true },
  },
  { versionKey: false, _id: false }
);
providerCatalogItemSchema.index({ provider: 1, externalSkuOrPid: 1 }, { unique: true });

const providerMappingSchema = new Schema(
  {
    _id: { type: String, required: true },
    catalogItemId: { type: String, required: true, index: true },
    provider: { type: String, enum: ['RAGNER', 'TH_GAMER', 'GORIB'], required: true },
    externalSkuOrPid: { type: String, required: true },
    priority: { type: Number, default: 1 },
    lastCostUsd: { type: Number, default: null },
    inStock: { type: Boolean, default: true },
    regionalPricing: { type: Boolean, default: false },
    createdAt: { type: String, required: true },
  },
  { versionKey: false, _id: false }
);
providerMappingSchema.index({ catalogItemId: 1, provider: 1, externalSkuOrPid: 1 }, { unique: true });

const providerSyncStatusSchema = new Schema(
  {
    _id: { type: String, required: true }, // provider code
    lastSyncAt: { type: String, default: null },
    lastSuccessAt: { type: String, default: null },
    itemCount: { type: Number, default: 0 },
    lastError: { type: String, default: null },
  },
  { versionKey: false, _id: false }
);

const supplierAttemptSchema = new Schema(
  {
    supplier: { type: String, required: true },
    sku: { type: String, default: '' },
    idempotencyKey: { type: String, required: true },
    status: {
      type: String,
      enum: [
        'SUCCESS',
        'FAILED',
        'UNKNOWN_TIMEOUT',
        'PRECHECK_FAILED',
        'RESOLVED_BY_SYNC',
        'RESOLVED_MANUALLY',
      ],
      required: true,
    },
    supplierOrderId: { type: String, default: null },
    errorCode: { type: String, default: null },
    previousErrorCode: { type: String, default: null },
    errorMessage: { type: String, default: null },
    attemptedAt: { type: String, required: true },
    resolvedAt: { type: String, default: null },
  },
  { versionKey: false, _id: false }
);

const orderSchema = new Schema(
  {
    _id: { type: String, required: true },
    orderCode: { type: String, required: true, unique: true, index: true },
    clientRequestId: { type: String, required: true, unique: true, index: true },
    customerId: { type: String, required: true, index: true },
    packageId: { type: String, required: true, index: true },
    packageNameSnapshot: { type: String, default: null },
    packageCategorySnapshot: { type: String, default: null },
    playerIdEnc: { type: String, required: true },
    playerNicknameEnc: { type: String, default: null },
    unitPriceSnapshot: { type: Number, required: true },
    paymentMethod: { type: String, required: true },
    paymentMethodName: { type: String, default: null },
    paymentRefEnc: { type: String, default: null },
    screenshotUrl: { type: String, default: null },
    paymentStatus: { type: String, required: true, index: true },
    orderStatus: { type: String, required: true, index: true },
    routingTarget: { type: String, required: true, index: true },
    dispatchState: {
      type: String,
      enum: ['PENDING', 'IN_FLIGHT', 'DISPATCHED', 'COMPLETED', 'PENDING_MANUAL_PROCESSING'],
      default: 'PENDING',
      index: true,
    },
    dispatchedSupplier: { type: String, default: null },
    dispatchedAt: { type: String, default: null },
    dispatchErrorCode: { type: String, default: null },
    completionSource: {
      type: String,
      enum: ['AUTO_SYNC', 'VERIFIED_VIA_SYNC', 'MANUAL_ADMIN', 'DIRECT_DISPATCH', null],
      default: null,
    },
    manualResolutionStatus: {
      type: String,
      enum: ['NONE', 'NEEDS_VERIFICATION', 'RESOLVED_BY_SYNC', 'RESOLVED_MANUALLY'],
      default: 'NONE',
    },
    lastSyncAt: { type: String, default: null },
    syncAttempts: { type: Number, default: 0 },
    nextSyncAfter: { type: String, default: null, index: true },
    supplierAttempts: { type: [supplierAttemptSchema], default: [] },
    providerUsed: { type: String, default: null },
    providerOrderId: { type: String, default: null, index: true },
    providerStatus: { type: String, default: null },
    providerCostUsd: { type: Number, default: null },
    refundedUsd: { type: Number, default: 0 },
    failoverAttemptsJson: { type: String, default: null },
    deliveryCodesEnc: { type: String, default: null },
    adminNotesEnc: { type: String, default: null },
    isBulkOrder: { type: Boolean, default: false },
    orderSource: { type: String, enum: ['USER', 'ADMIN_DIRECT'], default: 'USER', index: true },
    directCustomerNote: { type: String, default: null },
    skipWalletDeduction: { type: Boolean, default: false },
    usdRateAtOrder: { type: Number, default: 0 },
    costPriceUsd: { type: Number, default: 0 },
    costPricePkr: { type: Number, default: 0 },
    salePricePkr: { type: Number, default: 0 },
    netProfitPkr: { type: Number, default: 0 },
    cashLedgerCredited: { type: Boolean, default: false },
    cashLedgerRefunded: { type: Boolean, default: false },
    completedAt: { type: String, default: null },
    receiptOrderNumber: { type: String, default: null },
    createdAt: { type: String, required: true, index: true },
    updatedAt: { type: String, required: true },
  },
  { versionKey: false, _id: false }
);
orderSchema.index({ orderStatus: 1, orderSource: 1, completedAt: -1 });
orderSchema.index({ orderStatus: 1, completedAt: -1 });

const walletTransactionSchema = new Schema(
  {
    _id: { type: String, required: true },
    clientRequestId: { type: String, required: true, unique: true, index: true },
    customerId: { type: String, required: true, index: true },
    type: {
      type: String,
      enum: ['DEPOSIT', 'PAYMENT_CLEAR', 'ORDER_DEBIT', 'REFUND', 'ADMIN_ADJUST'],
      required: true,
    },
    amount: { type: Number, required: true },
    amountEnc: { type: String, default: null },
    paymentMethodName: { type: String, default: null },
    paymentRefEnc: { type: String, default: null },
    screenshotUrl: { type: String, default: null },
    integrityHmac: { type: String, default: null },
    status: { type: String, enum: ['PENDING_VERIFICATION', 'APPROVED', 'REJECTED'], required: true, index: true },
    reviewedBy: { type: String, default: null },
    createdAt: { type: String, required: true, index: true },
    updatedAt: { type: String, required: true },
  },
  { versionKey: false, _id: false }
);

const paymentMethodSchema = new Schema(
  {
    _id: { type: String, required: true },
    name: { type: String, required: true },
    accountTitle: { type: String, required: true },
    accountNumber: { type: String, required: true },
    instructions: { type: String, default: '' },
    qrImageUrl: { type: String, default: '' },
    isActive: { type: Boolean, default: true },
    sortOrder: { type: Number, default: 100, index: true },
    createdAt: { type: String, required: true },
    updatedAt: { type: String, required: true },
  },
  { versionKey: false, _id: false }
);

const orderMessageSchema = new Schema(
  {
    _id: { type: String, required: true },
    orderId: { type: String, required: true, index: true },
    senderRole: { type: String, enum: ['ADMIN', 'CUSTOMER', 'SYSTEM'], required: true },
    senderId: { type: String, required: true },
    message: { type: String, required: true },
    requestedAmount: { type: Number, default: null },
    qrImageUrl: { type: String, default: null },
    createdAt: { type: String, required: true, index: true },
  },
  { versionKey: false, _id: false }
);

const auditLogSchema = new Schema(
  {
    _id: { type: String, required: true },
    actorType: { type: String, enum: ['ADMIN', 'CUSTOMER', 'SYSTEM'], required: true },
    actorId: { type: String, required: true },
    action: { type: String, required: true },
    entityType: { type: String, required: true },
    entityId: { type: String, required: true },
    metadataJson: { type: String, required: true },
    createdAt: { type: String, required: true, index: true },
  },
  { versionKey: false, _id: false }
);

const webhookEventSchema = new Schema(
  {
    _id: { type: String, required: true }, // eventId
    provider: { type: String, required: true },
    processedAt: { type: String, required: true },
  },
  { versionKey: false, _id: false }
);

const priceGroupItemSchema = new Schema(
  {
    provider: { type: String, enum: ['RAGNER', 'TH_GAMER', 'GORIB'], required: true },
    externalSkuOrPid: { type: String, required: true },
    title: { type: String, required: true },
    baselineCostUsd: { type: Number, required: true },
    baselineExactUsd: { type: String, default: '' },
    previousCostUsd: { type: Number, default: null },
    previousExactUsd: { type: String, default: '' },
    lastCostUsd: { type: Number, required: true },
    lastExactUsd: { type: String, default: '' },
    lastChangedAt: { type: String, default: null },
    inStock: { type: Boolean, default: true },
    stockCount: { type: Number, default: null },
  },
  { _id: false, versionKey: false }
);

const priceGroupSchema = new Schema(
  {
    _id: { type: String, required: true },
    name: { type: String, required: true },
    linkedPackageId: { type: String, default: null, index: true },
    items: { type: [priceGroupItemSchema], default: [] },
    createdAt: { type: String, required: true },
    updatedAt: { type: String, required: true },
  },
  { versionKey: false, _id: false }
);

const thProxyHistoryItemSchema = new Schema(
  {
    ip: { type: String, required: true },
    rotatedAt: { type: String, required: true },
    reason: { type: String, default: '' },
  },
  { _id: false, versionKey: false }
);

const thProxyStateSchema = new Schema(
  {
    _id: { type: String, required: true }, // 'TH_GAMER'
    status: {
      type: String,
      enum: ['PENDING_PROXY', 'ACTIVE', 'NEEDS_WHITELIST', 'DEGRADED_NO_PROXY'],
      default: 'PENDING_PROXY',
      index: true,
    },
    ip: { type: String, default: null },
    whitelistedIp: { type: String, default: null },
    detectedIp: { type: String, default: null },
    encryptedCreds: { type: String, default: null }, // AES-256-GCM encrypted { ip, port, username, password }
    failCount: { type: Number, default: 0 },
    ipRejectCount: { type: Number, default: 0 },
    firstIpRejectAt: { type: String, default: null },
    lastRotatedAt: { type: String, default: null },
    lastProbedAt: { type: String, default: null },
    lastWhitelistUpdatedAt: { type: String, default: null },
    lastErrorCode: { type: String, default: null },
    alertMessage: { type: String, default: null },
    rotationLockUntil: { type: Number, default: 0 },
    history: { type: [thProxyHistoryItemSchema], default: [] }, // Capped to last 10 rotated IPs
    updatedAt: { type: String, required: true },
  },
  { versionKey: false, _id: false }
);

const invitationCodeSchema = new Schema(
  {
    _id: { type: String, required: true },
    codeHash: { type: String, required: true, unique: true, index: true },
    codeHint: { type: String, default: '' }, // Non-secret last 4 chars for admin identification
    label: { type: String, default: '' },
    maxDevices: { type: Number, default: 1, min: 1 },
    usedCount: { type: Number, default: 0, min: 0 },
    isActive: { type: Boolean, default: true, index: true },
    expiresAt: { type: String, default: null, index: true },
    createdBy: { type: String, required: true },
    createdAt: { type: String, required: true, index: true },
    updatedAt: { type: String, required: true },
  },
  { versionKey: false, _id: false }
);

const registeredDeviceSchema = new Schema(
  {
    _id: { type: String, required: true },
    userId: { type: String, required: true, index: true },
    deviceId: { type: String, required: true, index: true },
    deviceLabel: { type: String, default: 'Browser Device' },
    inviteCodeId: { type: String, default: null, index: true },
    status: { type: String, enum: ['ACTIVE', 'REVOKED'], default: 'ACTIVE', index: true },
    tokenVersion: { type: Number, default: 1 },
    lastSeenAt: { type: String, required: true },
    revokedAt: { type: String, default: null },
    revokedBy: { type: String, default: null },
    revokeReason: { type: String, default: null },
    createdAt: { type: String, required: true, index: true },
    updatedAt: { type: String, required: true },
  },
  { versionKey: false, _id: false }
);
registeredDeviceSchema.index({ userId: 1, deviceId: 1 }, { unique: true });

const deviceAuditLogSchema = new Schema(
  {
    _id: { type: String, required: true },
    action: { type: String, required: true, index: true },
    userId: { type: String, default: null, index: true },
    adminId: { type: String, default: null },
    deviceId: { type: String, default: null, index: true },
    inviteCodeId: { type: String, default: null },
    reason: { type: String, default: '' },
    createdAt: { type: String, required: true, index: true },
    expiresAt: { type: Date, required: true }, // TTL 60 days
  },
  { versionKey: false, _id: false }
);
deviceAuditLogSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const manualOrderQueueSchema = new Schema(
  {
    _id: { type: String, required: true },
    orderId: { type: String, required: true, index: true },
    orderCode: { type: String, required: true },
    idempotencyKey: { type: String, required: true, unique: true, index: true },
    provider: { type: String, default: 'TH_GAMER' },
    reasonCode: { type: String, required: true },
    attemptedProxyIps: { type: [String], default: [] }, // Max 10 IPs
    status: {
      type: String,
      enum: ['pending_manual_processing', 'resolved'],
      default: 'pending_manual_processing',
      index: true,
    },
    createdAt: { type: String, required: true, index: true },
    resolvedAt: { type: String, default: null },
    expiresAt: { type: Date, default: null }, // Set to +21 days when resolved
  },
  { versionKey: false, _id: false }
);
manualOrderQueueSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const revokedSessionSchema = new Schema(
  {
    _id: { type: String, required: true }, // JWT jti
    userId: { type: String, required: true, index: true },
    deviceId: { type: String, default: null, index: true },
    reason: { type: String, default: 'REVOKED' },
    createdAt: { type: String, required: true },
    expiresAt: { type: Date, required: true },
  },
  { versionKey: false, _id: false }
);
revokedSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const AdminUserModel = mongoose.models.AdminUser || mongoose.model('AdminUser', adminUserSchema);
export const CustomerModel = mongoose.models.Customer || mongoose.model('Customer', customerSchema);
export const WalletBalanceIntegrityModel =
  mongoose.models.WalletBalanceIntegrity ||
  mongoose.model('WalletBalanceIntegrity', walletBalanceIntegritySchema);
export const CategoryModel = mongoose.models.Category || mongoose.model('Category', categorySchema);
export const PackageModel = mongoose.models.Package || mongoose.model('Package', packageSchema);
export const ProviderCatalogItemModel =
  mongoose.models.ProviderCatalogItem || mongoose.model('ProviderCatalogItem', providerCatalogItemSchema);
export const ProviderMappingModel =
  mongoose.models.ProviderMapping || mongoose.model('ProviderMapping', providerMappingSchema);
export const ProviderSyncStatusModel =
  mongoose.models.ProviderSyncStatus || mongoose.model('ProviderSyncStatus', providerSyncStatusSchema);
export const OrderModel = mongoose.models.Order || mongoose.model('Order', orderSchema);
export const WalletTransactionModel =
  mongoose.models.WalletTransaction || mongoose.model('WalletTransaction', walletTransactionSchema);
export const PaymentMethodModel =
  mongoose.models.PaymentMethod || mongoose.model('PaymentMethod', paymentMethodSchema);
export const OrderMessageModel =
  mongoose.models.OrderMessage || mongoose.model('OrderMessage', orderMessageSchema);
export const AuditLogModel = mongoose.models.AuditLog || mongoose.model('AuditLog', auditLogSchema);
export const WebhookEventModel =
  mongoose.models.WebhookEvent || mongoose.model('WebhookEvent', webhookEventSchema);
export const PriceGroupModel =
  mongoose.models.PriceGroup || mongoose.model('PriceGroup', priceGroupSchema);
export const ThProxyStateModel =
  mongoose.models.ThProxyState || mongoose.model('ThProxyState', thProxyStateSchema);
export const InvitationCodeModel =
  mongoose.models.InvitationCode || mongoose.model('InvitationCode', invitationCodeSchema);
export const RegisteredDeviceModel =
  mongoose.models.RegisteredDevice || mongoose.model('RegisteredDevice', registeredDeviceSchema);
export const DeviceAuditLogModel =
  mongoose.models.DeviceAuditLog || mongoose.model('DeviceAuditLog', deviceAuditLogSchema);
export const ManualOrderQueueModel =
  mongoose.models.ManualOrderQueue || mongoose.model('ManualOrderQueue', manualOrderQueueSchema);
const pricingSettingsSchema = new Schema(
  {
    _id: { type: String, required: true }, // 'default'
    usdToPkrRate: { type: Number, required: true, default: 292 },
    targetProfitMinPkr: { type: Number, required: true, default: 20 },
    targetProfitMaxPkr: { type: Number, required: true, default: 30 },
    profitTrackingStartAt: { type: String, default: null },
    updatedBy: { type: String, default: 'SYSTEM' },
    updatedAt: { type: String, required: true },
  },
  { versionKey: false, _id: false }
);

const netWorthStateSchema = new Schema(
  {
    _id: { type: String, required: true }, // 'default'
    binanceUsdt: { type: Number, required: true, default: 0 },
    cashLedgerPkr: { type: Number, required: true, default: 0 },
    otherPkr: { type: Number, required: true, default: 0 },
    baselineSetAt: { type: String, default: null },
    updatedBy: { type: String, default: 'SYSTEM' },
    updatedAt: { type: String, required: true },
  },
  { versionKey: false, _id: false }
);

const netWorthSnapshotSchema = new Schema(
  {
    _id: { type: String, required: true },
    eventType: {
      type: String,
      enum: [
        'BASELINE',
        'USDT_CONVERSION',
        'CASH_ADJUSTMENT',
        'DEPOSIT_IN',
        'ORDER_PAYMENT_IN',
        'DIRECT_ORDER_IN',
        'REFUND_OUT',
      ],
      required: true,
      index: true,
    },
    idempotencyKey: { type: String, default: undefined },
    binanceUsdt: { type: Number, required: true },
    cashLedgerPkr: { type: Number, required: true },
    otherPkr: { type: Number, required: true },
    usdToPkrRate: { type: Number, required: true },
    binancePkr: { type: Number, required: true },
    totalPkr: { type: Number, required: true },
    totalUsdtEquivalent: { type: Number, required: true },
    effectiveRate: { type: Number, default: null },
    deltaPkr: { type: Number, default: 0 },
    pkrAmount: { type: Number, default: null },
    usdtAmount: { type: Number, default: null },
    note: { type: String, default: '' },
    actorId: { type: String, default: 'SYSTEM' },
    createdAt: { type: String, required: true, index: true },
  },
  { versionKey: false, _id: false }
);
netWorthSnapshotSchema.index({ idempotencyKey: 1 }, { unique: true, sparse: true });

const manualNoticeItemSchema = new Schema(
  {
    id: { type: String, required: true },
    title: { type: String, required: true },
    message: { type: String, required: true },
    level: { type: String, enum: ['INFO', 'DELAY', 'PAUSED'], required: true, default: 'INFO' },
    packIds: { type: [String], default: [] },
    active: { type: Boolean, required: true, default: true },
    updatedAt: { type: String, required: true },
  },
  { _id: false, versionKey: false }
);

const manualNoticesSchema = new Schema(
  {
    _id: { type: String, required: true }, // 'default'
    enabled: { type: Boolean, required: true, default: true },
    items: { type: [manualNoticeItemSchema], default: [] },
    updatedBy: { type: String, default: 'SYSTEM' },
    updatedAt: { type: String, required: true },
  },
  { versionKey: false, _id: false }
);

const adminPushSubscriptionSchema = new Schema(
  {
    _id: { type: String, required: true },
    userId: { type: String, required: true, index: true },
    endpoint: { type: String, required: true },
    keys: {
      p256dh: { type: String, required: true },
      auth: { type: String, required: true },
    },
    userAgent: { type: String, default: '' },
    createdAt: { type: String, required: true },
  },
  { versionKey: false, _id: false }
);
adminPushSubscriptionSchema.index({ endpoint: 1 }, { unique: true });

export const RevokedSessionModel =
  mongoose.models.RevokedSession || mongoose.model('RevokedSession', revokedSessionSchema);
export const PricingSettingsModel =
  mongoose.models.PricingSettings || mongoose.model('PricingSettings', pricingSettingsSchema);
export const NetWorthStateModel =
  mongoose.models.NetWorthState || mongoose.model('NetWorthState', netWorthStateSchema);
export const NetWorthSnapshotModel =
  mongoose.models.NetWorthSnapshot || mongoose.model('NetWorthSnapshot', netWorthSnapshotSchema);
export const ManualNoticesModel =
  mongoose.models.ManualNotices || mongoose.model('ManualNotices', manualNoticesSchema);
export const AdminPushSubscriptionModel =
  mongoose.models.AdminPushSubscription ||
  mongoose.model('AdminPushSubscription', adminPushSubscriptionSchema);

export async function connectMongoose(uri: string): Promise<void> {
  if (mongoose.connection.readyState === 1) return;
  const opts = {
    serverSelectionTimeoutMS: 10000,
    maxPoolSize: 10,
  };
  try {
    await mongoose.connect(uri, opts);
  } catch (err: any) {
    const isSrvDnsError =
      uri.startsWith('mongodb+srv://') &&
      (err?.syscall === 'querySrv' || String(err?.message || '').includes('querySrv'));
    if (!isSrvDnsError) throw err;

    console.warn('[db] Local DNS refused MongoDB SRV lookup; retrying with 1.1.1.1 / 8.8.8.8...');
    dns.setServers(['1.1.1.1', '8.8.8.8']);
    await mongoose.connect(uri, opts);
  }
}

export function isMongooseConnected(): boolean {
  return mongoose.connection.readyState === 1;
}
