import type { ProductReceiptType } from './receipt';

export type CustomerType = 'REGULAR' | 'NON_REGULAR';
export type CustomerStatus = 'ACTIVE' | 'BLOCKED';
export type ProviderCode = 'RAGNER' | 'TH_GAMER' | 'GORIB';
export type CategoryMode = 'AUTO' | 'MANUAL' | 'MIXED';

export type ProfitMarginMode = 'GLOBAL_RANGE' | 'FIXED_PKR' | 'PERCENT';

export type RoutingMode =
  | 'AUTO_BEST_PRICE'
  | 'AUTO_PROVIDER'
  | 'FALLBACK_CHAIN'
  | 'RAGNER_QUEUE'
  | 'TH_GAMER_QUEUE'
  | 'PRICE_CHECK_DEFAULT_RAGNER'
  | 'MANUAL_DASHBOARD';

export type PaymentMethod = 'CREDIT_LEDGER' | 'WALLET_BALANCE' | 'DIRECT_PAYMENT_VERIFY';
export type PaymentStatus = 'APPROVED' | 'PENDING_VERIFICATION' | 'REJECTED';
export type OrderStatus = 'PENDING_PAYMENT' | 'QUEUED' | 'MANUAL_PROCESSING' | 'COMPLETED' | 'CANCELLED';

export interface CustomerSessionUser {
  id: string;
  displayName: string;
  contact: string;
  customerType: CustomerType;
  status: CustomerStatus;
  walletBalance: number;
  creditLimit: number;
  unpaidLedgerBalance: number;
}

export interface AdminSessionUser {
  id: string;
  username: string;
}

export type AuthSession =
  | { role: 'ADMIN'; user: AdminSessionUser }
  | { role: 'CUSTOMER'; user: CustomerSessionUser; requiresDeviceRegistration?: boolean };

export interface DynamicCategoryGroup {
  id: string;
  name: string;
  slug: string;
  sortOrder: number;
  mode: CategoryMode;
  items: CustomerPackage[];
}

export interface AdminCategory {
  id: string;
  name: string;
  slug: string;
  sortOrder: number;
  mode: CategoryMode;
  isActive: boolean;
  productCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface CustomerPackage {
  id: string;
  name: string;
  slug: string;
  category: string;
  categoryId: string;
  price: number;
  isAvailable: boolean;
  supportsValidation?: boolean;
  imageUrl?: string;
  subtitle?: string;
  allowBulkIds?: boolean;
  enableNameVerification?: boolean;
  requiresPlayerId?: boolean;
  receiptType?: ProductReceiptType;
  receiptUcAmount?: number | null;
  receiptGameTitle?: string;
  receiptProductName?: string;
  receiptVipPoints?: number | null;
  notes: string;
  updatedAt: string;
}

export interface CartItem {
  id: string;
  packageId: string;
  packageName: string;
  category: string;
  unitPrice: number;
  imageUrl?: string;
  playerId: string;
  quantity: number;
  enableNameVerification?: boolean;
  requiresPlayerId?: boolean;
  playerNickname?: string | null;
}

export interface AdminPackage extends CustomerPackage {
  routingMode: RoutingMode;
  preferredProvider: ProviderCode | null;
  minMarginCents: number;
  providerRef: string;
  priceGroupId?: string | null;
  priceGroupName?: string | null;
  apiCostUsd?: number | null;
  manualApiCostUsd?: number | null;
  profitMarginMode?: ProfitMarginMode;
  profitMarginValue?: number | null;
  roundingStep?: 1 | 5 | 10;
  convertedCostPkr?: number | null;
  suggestedMinPkr?: number | null;
  suggestedMaxPkr?: number | null;
  suggestedTargetPkr?: number | null;
  currentProfitPkr?: number | null;
  costSupplier?: ProviderCode | null;
}

export interface SyncedProviderItem {
  id: string;
  provider: ProviderCode;
  externalSkuOrPid: string;
  title: string;
  categorySlug: string;
  priceUsd: number;
  effectiveCostUsd: number;
  costExactUsd?: string;
  inStock: boolean;
  stockCount: number | null;
  fulfillmentType: string;
  regionalPricing: boolean;
  rawUpdatedAt: string;
  syncedAt: string;
}

export interface PriceGroupItem {
  provider: ProviderCode;
  externalSkuOrPid: string;
  title: string;
  baselineCostUsd: number;
  baselineExactUsd: string;
  previousCostUsd: number | null;
  previousExactUsd: string;
  lastCostUsd: number;
  lastExactUsd: string;
  lastChangedAt: string | null;
  inStock: boolean;
  stockCount: number | null;
}

export interface PriceGroupRecord {
  id: string;
  name: string;
  linkedPackageId: string | null;
  linkedPackageName: string | null;
  items: PriceGroupItem[];
  cheapestProvider: ProviderCode | null;
  cheapestCostUsd: number | null;
  cheapestExactUsd: string;
  updatedCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface CatalogComparisonRow {
  id: string;
  name: string;
  slug: string;
  categoryId: string;
  categoryName: string;
  sellingPrice: number;
  isAvailable: boolean;
  routingMode: RoutingMode;
  preferredProvider: ProviderCode | null;
  minMarginCents: number;
  mappings: Array<{
    id: string;
    provider: ProviderCode;
    externalSkuOrPid: string;
    priority: number;
    costUsd: number | null;
    inStock: boolean;
    regionalPricing: boolean;
    syncedTitle: string | null;
    lastSyncedAt: string | null;
  }>;
  cheapestProvider: ProviderCode | null;
  cheapestCostUsd: number | null;
  marginCents: number | null;
}

export interface CustomerOrder {
  id: string;
  orderCode: string;
  packageId: string;
  packageName: string;
  packageCategory: string;
  playerId: string;
  playerNickname?: string | null;
  unitPriceSnapshot: number;
  paymentMethod: PaymentMethod;
  paymentMethodName?: string | null;
  paymentRef: string | null;
  screenshotUrl?: string | null;
  paymentStatus: PaymentStatus;
  orderStatus: OrderStatus;
  refundedUsd: number;
  deliveryCodes: string[];
  receiptType?: ProductReceiptType;
  isBulkOrder?: boolean;
  completedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export type DispatchState =
  | 'PENDING'
  | 'IN_FLIGHT'
  | 'DISPATCHED'
  | 'COMPLETED'
  | 'PENDING_MANUAL_PROCESSING';

export type CompletionSource =
  | 'AUTO_SYNC'
  | 'VERIFIED_VIA_SYNC'
  | 'MANUAL_ADMIN'
  | 'DIRECT_DISPATCH';

export type ManualResolutionStatus =
  | 'NONE'
  | 'NEEDS_VERIFICATION'
  | 'RESOLVED_BY_SYNC'
  | 'RESOLVED_MANUALLY';

export interface SupplierAttempt {
  supplier: string;
  sku: string;
  idempotencyKey: string;
  status:
    | 'SUCCESS'
    | 'FAILED'
    | 'UNKNOWN_TIMEOUT'
    | 'PRECHECK_FAILED'
    | 'RESOLVED_BY_SYNC'
    | 'RESOLVED_MANUALLY';
  supplierOrderId: string | null;
  errorCode: string | null;
  previousErrorCode?: string | null;
  errorMessage: string | null;
  attemptedAt: string;
  resolvedAt?: string | null;
}

export interface AdminOrder extends CustomerOrder {
  customerId: string;
  customerName: string;
  customerContact: string;
  customerType: CustomerType;
  providerRef: string;
  routingTarget: RoutingMode;
  dispatchState?: DispatchState;
  dispatchedSupplier?: string | null;
  dispatchedAt?: string | null;
  dispatchErrorCode?: string | null;
  completionSource?: CompletionSource | null;
  manualResolutionStatus?: ManualResolutionStatus;
  lastSyncAt?: string | null;
  syncAttempts?: number;
  nextSyncAfter?: string | null;
  supplierAttempts?: SupplierAttempt[];
  providerUsed: ProviderCode | null;
  providerOrderId: string | null;
  providerStatus: string | null;
  providerCostUsd: number | null;
  orderSource?: OrderSource;
  directCustomerNote?: string | null;
  skipWalletDeduction?: boolean;
  usdRateAtOrder?: number;
  costPriceUsd?: number;
  costPricePkr?: number;
  salePricePkr?: number;
  netProfitPkr?: number;
  failoverAttempts: Array<{ provider: string; sku: string; error: string }>;
  adminNotes: string;
}

export interface WalletTransaction {
  id: string;
  type: 'DEPOSIT' | 'PAYMENT_CLEAR' | 'ORDER_DEBIT' | 'REFUND' | 'ADMIN_ADJUST';
  amount: number;
  paymentMethodName?: string | null;
  paymentRef: string | null;
  screenshotUrl?: string | null;
  status: 'PENDING_VERIFICATION' | 'APPROVED' | 'REJECTED';
  createdAt: string;
  updatedAt: string;
}

export interface PendingTopup {
  id: string;
  customerId: string;
  customerName: string;
  customerContact: string;
  customerType: CustomerType;
  type: 'DEPOSIT' | 'PAYMENT_CLEAR';
  amount: number;
  paymentMethodName?: string | null;
  paymentRef: string;
  screenshotUrl?: string | null;
  status: 'PENDING_VERIFICATION';
  createdAt: string;
}

export interface PaymentMethodRecord {
  id: string;
  name: string;
  accountTitle: string;
  accountNumber: string;
  instructions: string;
  qrImageUrl: string;
  isActive: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface OrderMessage {
  id: string;
  orderId: string;
  senderRole: 'ADMIN' | 'CUSTOMER' | 'SYSTEM';
  senderId: string;
  message: string;
  requestedAmount: number | null;
  qrImageUrl: string | null;
  createdAt: string;
}

export interface CustomerRecord {
  id: string;
  displayName: string;
  contact: string;
  customerType: CustomerType;
  status: CustomerStatus;
  walletBalance: number;
  creditLimit: number;
  unpaidLedgerBalance: number;
  hasActiveInvite: boolean;
  inviteVerified: boolean;
  inviteExpiresAt: string | null;
  createdAt: string;
}

export interface AuditLogEntry {
  id: string;
  actorType: 'ADMIN' | 'CUSTOMER' | 'SYSTEM';
  actorId: string;
  action: string;
  entityType: string;
  entityId: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface ProviderBalances {
  ragner: {
    configured: boolean;
    balance: string | null;
    balanceCents: number | null;
    lowBalance: boolean;
    currency: string;
    username: string | null;
    userId: number | null;
    webhookSecretExists: boolean;
    error: string | null;
  };
  th: {
    configured: boolean;
    balanceUsd: number | null;
    balanceCents: number | null;
    lowBalance: boolean;
    currency: string;
    ip: string | null;
    error: string | null;
  };
  gorib: {
    configured: boolean;
    balanceUsd: number | null;
    balanceCents: number | null;
    lowBalance: boolean;
    currency: string;
    accountName: string | null;
    apiKeyHint: string | null;
    error: string | null;
  };
  lowBalanceWarnCents: number;
  syncStatus: Record<
    string,
    {
      lastSyncAt: string | null;
      lastSuccessAt: string | null;
      itemCount: number;
      lastError: string | null;
    }
  >;
  checkedAt: string;
}

export type ThProxyStatus = 'PENDING_PROXY' | 'ACTIVE' | 'NEEDS_WHITELIST' | 'DEGRADED_NO_PROXY';

export interface ThProxyPublicStatus {
  status: ThProxyStatus;
  activeIp: string | null;
  whitelistedIp: string | null;
  detectedIp: string | null;
  failCount: number;
  ipRejectCount: number;
  lastRotatedAt: string | null;
  lastProbedAt: string | null;
  lastWhitelistUpdatedAt: string | null;
  lastErrorCode: string | null;
  alertMessage: string | null;
  history: Array<{ ip: string; rotatedAt: string; reason: string }>;
  webshareConfigured: boolean;
  probeTtlMs: number;
}

export interface StorageStats {
  connected: boolean;
  dataSizeMb: number;
  storageSizeMb: number;
  indexSizeMb: number;
  totalUsedMb: number;
  limitMb: number;
  usagePercent: number;
  warning: boolean;
  memory: {
    rssMb: number;
    heapUsedMb: number;
    heapTotalMb: number;
    maxMemoryMb: number;
  };
}

export interface InvitationCodeRecord {
  id: string;
  codeHint: string;
  label: string;
  maxDevices: number;
  usedCount: number;
  isActive: boolean;
  expiresAt: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface RegisteredDeviceRecord {
  id: string;
  userId: string;
  customerName: string;
  customerContact: string;
  deviceId: string;
  deviceLabel: string;
  inviteCodeId: string | null;
  status: 'ACTIVE' | 'REVOKED';
  tokenVersion: number;
  lastSeenAt: string;
  revokedAt: string | null;
  revokedBy: string | null;
  revokeReason: string | null;
  createdAt: string;
}

export interface DeviceAuditLogRecord {
  id: string;
  action: string;
  userId: string | null;
  adminId: string | null;
  deviceId: string | null;
  inviteCodeId: string | null;
  reason: string;
  createdAt: string;
}

export type OrderSource = 'USER' | 'ADMIN_DIRECT';
export type ProfitSourceFilter = 'all' | 'user' | 'direct';

export interface PricingSettings {
  usdToPkrRate: number;
  targetProfitMinPkr: number;
  targetProfitMaxPkr: number;
  profitTrackingStartAt: string | null;
  updatedBy: string;
  updatedAt: string;
}

export interface ProfitPeriodSummary {
  orderCount: number;
  totalRevenuePkr: number;
  totalCostPkr: number;
  netProfitPkr: number;
}

export interface ProfitPackBreakdown {
  packageId: string;
  packageName: string;
  unitsSold: number;
  totalRevenuePkr: number;
  totalCostPkr: number;
  totalProfitPkr: number;
  avgProfitPerPackPkr: number;
}

export interface ProfitSummaryResponse {
  source: ProfitSourceFilter;
  usdToPkrRate: number;
  profitTrackingStartAt: string | null;
  excludedLegacyCount: number;
  today: ProfitPeriodSummary;
  last7Days: ProfitPeriodSummary;
  thisMonth: ProfitPeriodSummary;
  allTime: ProfitPeriodSummary;
  perPack: ProfitPackBreakdown[];
  generatedAt: string;
}

export interface NetWorthSnapshotRecord {
  id: string;
  eventType:
    | 'BASELINE'
    | 'USDT_CONVERSION'
    | 'CASH_ADJUSTMENT'
    | 'DEPOSIT_IN'
    | 'ORDER_PAYMENT_IN'
    | 'DIRECT_ORDER_IN'
    | 'REFUND_OUT';
  binanceUsdt: number;
  cashLedgerPkr: number;
  otherPkr: number;
  usdToPkrRate: number;
  binancePkr: number;
  totalPkr: number;
  totalUsdtEquivalent: number;
  effectiveRate: number | null;
  deltaPkr: number;
  pkrAmount: number | null;
  usdtAmount: number | null;
  note: string;
  actorId: string;
  createdAt: string;
}

export interface ApiBalanceBreakdown {
  ragner: number | null;
  th: number | null;
  gorib: number | null;
}

export interface NetWorthSummary {
  apiUsdtBalance: number;
  apiUsdtPkr: number;
  apiBalanceAvailable: boolean;
  apiBalanceBreakdown: ApiBalanceBreakdown;
  binanceUsdt: number;
  cashLedgerPkr: number;
  otherPkr: number;
  usdToPkrRate: number;
  binancePkr: number;
  totalPkr: number;
  totalUsdtEquivalent: number;
  deltaFromLastSnapshotPkr: number;
  baselineSetAt: string | null;
  updatedAt: string;
  recentSnapshots: NetWorthSnapshotRecord[];
}

export interface RecentProofItem {
  id: string;
  maskedPlayerId: string;
  packageLabel: string;
  completedAt: string;
  relativeTime: string;
}

export interface PublicRecentProofResponse {
  items: RecentProofItem[];
  updatedAt: string;
}

export type ManualNoticeLevel = 'INFO' | 'DELAY' | 'PAUSED';

export interface ManualNoticeItem {
  id: string;
  title: string;
  message: string;
  level: ManualNoticeLevel;
  packIds?: string[];
  active: boolean;
  updatedAt: string;
}

export interface ManualNoticesConfig {
  enabled: boolean;
  items: ManualNoticeItem[];
  updatedBy: string;
  updatedAt: string;
}

export interface PublicManualNoticesResponse {
  enabled: boolean;
  items: ManualNoticeItem[];
  updatedAt: string;
}
