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
    priceGroupId: { type: String, default: null },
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
    providerUsed: { type: String, default: null },
    providerOrderId: { type: String, default: null, index: true },
    providerStatus: { type: String, default: null },
    providerCostUsd: { type: Number, default: null },
    refundedUsd: { type: Number, default: 0 },
    failoverAttemptsJson: { type: String, default: null },
    deliveryCodesEnc: { type: String, default: null },
    adminNotesEnc: { type: String, default: null },
    createdAt: { type: String, required: true, index: true },
    updatedAt: { type: String, required: true },
  },
  { versionKey: false, _id: false }
);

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
export const RevokedSessionModel =
  mongoose.models.RevokedSession || mongoose.model('RevokedSession', revokedSessionSchema);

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
