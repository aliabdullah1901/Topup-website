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
export type OrderStatus =
  | 'PENDING_PAYMENT'
  | 'QUEUED'
  | 'MANUAL_PROCESSING'
  | 'HELD_REVIEW'
  | 'COMPLETED'
  | 'CANCELLED';
export type RefundStatus = 'NOT_REFUNDED' | 'REFUNDED' | 'NEEDS_MANUAL_CHECK';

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
  speedBadge?: 'INSTANT' | 'ECONOMY' | 'MANUAL' | null;
  tempRemoved?: boolean;
  tempRemovedReason?: string | null;
  tempRemovedUntil?: string | null;
  tempRemovedAt?: string | null;
  tempRemovedBy?: string | null;
  visibilityMode?: 'PUBLIC' | 'ADMIN_ONLY_TEMP';
  autoHiddenByLowBalance?: boolean;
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
  queueState?: string | null;
  queueSeq?: number | null;
  reviewReason?: string | null;
  refundedUsd: number;
  refundedAt?: string | null;
  refundTxId?: string | null;
  refundStatus?: RefundStatus;
  deliveryCodes: string[];
  receiptType?: ProductReceiptType;
  isBulkOrder?: boolean;
  completedAt?: string | null;
  durationSeconds?: number | null;
  cancelledAt?: string | null;
  cancelSource?: 'admin' | 'provider' | 'system' | null;
  cancelReason?: string | null;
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

export interface WalletAuditLogEntry {
  id: string;
  customerId: string;
  orderId: string | null;
  orderCode: string | null;
  txId: string | null;
  eventType: 'DEPOSIT_APPROVED' | 'ORDER_REFUND' | 'ADMIN_ADJUSTMENT';
  direction: 'CREDIT' | 'DEBIT';
  amountMinor: number;
  amountPkr: number;
  balanceBefore: number;
  balanceAfter: number;
  reason: string;
  actorId: string;
  createdAt: string;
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

export interface WalletIntegritySummary {
  customerId: string;
  customerType: CustomerType;
  hasSnapshot: boolean;
  isHealthy: boolean;
  hmacValid: boolean;
  reason: 'OK' | 'MISSING_SNAPSHOT' | 'HMAC_MISMATCH' | 'WALLET_BALANCE_DRIFT' | 'UNPAID_DRIFT' | 'LIMIT_DRIFT';
  liveWalletMinor: number;
  snapshotWalletMinor: number | null;
  walletDriftMinor: number | null;
  liveUnpaidMinor: number;
  snapshotUnpaidMinor: number | null;
  unpaidGapMinor: number | null;
  liveCreditLimitMinor: number;
  snapshotCreditLimitMinor: number | null;
  creditLimitDriftMinor: number | null;
  integrityVersion: number;
  walletVersion: number;
  snapshotUpdatedAt: string | null;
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
  integrity?: WalletIntegritySummary;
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
    balanceUsd?: number | null;
    balanceCents: number | null;
    balancePkr?: number | null;
    lowBalance: boolean;
    currency: string;
    username: string | null;
    userId: number | null;
    webhookSecretExists: boolean;
    syncStatus?: 'ok' | 'error';
    lastSyncedAt?: string | null;
    lastError?: string | null;
    error: string | null;
  };
  th: {
    configured: boolean;
    balanceUsd: number | null;
    balanceCents: number | null;
    balancePkr?: number | null;
    lowBalance: boolean;
    currency: string;
    ip: string | null;
    syncStatus?: 'ok' | 'error';
    lastSyncedAt?: string | null;
    lastError?: string | null;
    error: string | null;
  };
  gorib: {
    configured: boolean;
    balanceUsd: number | null;
    balanceCents: number | null;
    balancePkr?: number | null;
    lowBalance: boolean;
    currency: string;
    accountName: string | null;
    apiKeyHint: string | null;
    syncStatus?: 'ok' | 'error';
    lastSyncedAt?: string | null;
    lastError?: string | null;
    error: string | null;
  };
  usdToPkrRate?: number;
  totalAvailableUsd?: number;
  totalAvailablePkr?: number;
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

export interface ApiSpendEntryRecord {
  id: string;
  provider: ApiSpendProvider;
  orderId: string | null;
  orderRef: string;
  itemId: string | null;
  kind: ApiSpendKind;
  costSource: ApiSpendCostSource;
  amountUsd: number;
  ratePkrPerUsd?: number | null;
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
  balanceSource?: 'checkpoint' | 'live' | 'ledger' | 'none';
  checkpointId: string | null;
  checkpointBalanceUsd: number | null;
  checkpointAt: string | null;
  loggedSpendSinceCheckpointUsd: number;
  topUpSinceCheckpointUsd?: number;
  allocatedDiffSinceCheckpointUsd: number;
  expectedBalanceUsd: number | null;
  rawVarianceUsd: number | null;
  varianceUsd: number | null;
  periodSpendUsd: number;
  periodRefundUsd: number;
  periodTopUpUsd?: number;
  periodEntryCount: number;
  trackedBalanceUsd?: number | null;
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

export interface DeliveryEtaItem {
  packKey: string;
  packageId?: string;
  medianSeconds: number | null;
  etaLabel?: string | null;
  sampleSize: number;
  window: '24h' | '7d';
}

export interface PublicDeliveryEtasResponse {
  items: DeliveryEtaItem[];
  minSampleSize: number;
  updatedAt: string;
}

export interface DailyPackCount {
  packKey: string;
  packLabel: string;
  count: number;
}

export interface PublicDailyStatsResponse {
  dateKey: string;
  completedToday: number;
  packsToday: DailyPackCount[];
  updatedAt: string;
}

export interface GuestOrderLookupResponse {
  orderCode: string;
  packLabel: string;
  maskedStatus: string;
  relativeTime: string;
  durationSeconds?: number | null;
}

export interface SocialReportResponse {
  isFirstReport: boolean;
  lastReportAt: string | null;
  savedCheckpointAt?: string | null;
  effectiveFrom?: string | null;
  effectiveTo?: string;
  usingOverride?: boolean;
  generatedAt: string;
  periodLabel: string;
  cumulativeCompleted: number;
  activeDaysCount: number;
  cumulativeByPack: DailyPackCount[];
  dailyBreakdown: Array<{ dateKey: string; count: number }>;
  deltaCompleted: number;
  deltaByPack: DailyPackCount[];
  canUndo: boolean;
  historyCount: number;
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

export interface ApiUsageSummaryResponse {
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

