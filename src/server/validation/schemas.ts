import { z } from 'zod';
import { PRODUCT_RECEIPT_TYPES } from '../utils/receipt.ts';
import { CATEGORY_MODES, PROVIDERS, ROUTING_MODES } from '../utils/routing.ts';

export const adminLoginSchema = z.object({
  username: z.string().trim().min(1).max(64),
  password: z.string().min(1).max(128),
});

export const customerLoginSchema = z.object({
  contact: z.string().trim().min(2).max(120),
  accessCode: z.string().trim().min(4).max(64),
  inviteToken: z.string().trim().max(256).optional(),
});

const safeHttpUrl = z
  .string()
  .trim()
  .max(600)
  .refine(
    (v) => v === '' || /^https?:\/\/.+/i.test(v),
    'Image URL must start with http:// or https://'
  );

const safeQrImageSrc = z
  .string()
  .trim()
  .max(3_000_000)
  .refine(
    (v) =>
      v === '' ||
      /^https?:\/\/.+/i.test(v) ||
      /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i.test(v),
    'Image must be an http(s) URL or PNG/JPEG/WEBP/GIF image'
  );

const requiredScreenshotSrc = z
  .string()
  .trim()
  .min(10, 'Payment screenshot is required')
  .max(3_500_000)
  .refine(
    (v) =>
      /^https?:\/\/.+/i.test(v) ||
      /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i.test(v),
    'Screenshot must be a PNG, JPG, WebP, or GIF image'
  );

export const imageUploadSchema = z.object({
  dataUrl: requiredScreenshotSrc,
  fileName: z.string().trim().min(1).max(80).optional(),
  folder: z.string().trim().min(1).max(80).optional(),
});

export const walletTopupSchema = z.object({
  amount: z.number().int().min(100).max(100_000_000),
  paymentMethodName: z.string().trim().max(120).optional(),
  paymentRef: z.string().trim().max(160).optional(),
  screenshotUrl: requiredScreenshotSrc,
  clientRequestId: z.string().trim().min(8).max(128),
});

export const paymentClearSchema = z.object({
  amount: z.number().int().min(100).max(100_000_000),
  paymentMethodName: z.string().trim().max(120).optional(),
  paymentRef: z.string().trim().max(160).optional(),
  screenshotUrl: requiredScreenshotSrc,
  clientRequestId: z.string().trim().min(8).max(128),
});

export const changePasswordSchema = z.object({
  currentAccessCode: z.string().trim().min(4).max(64),
  newAccessCode: z.string().trim().min(6).max(64),
});

export const createPaymentMethodSchema = z.object({
  name: z.string().trim().min(2).max(80),
  accountTitle: z.string().trim().min(1).max(120),
  accountNumber: z.string().trim().min(2).max(160),
  instructions: z.string().trim().max(500).optional(),
  qrImageUrl: safeQrImageSrc.optional(),
  isActive: z.boolean().default(true),
  sortOrder: z.number().int().min(0).max(10000).default(100),
});

export const updatePaymentMethodSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  accountTitle: z.string().trim().min(1).max(120).optional(),
  accountNumber: z.string().trim().min(2).max(160).optional(),
  instructions: z.string().trim().max(500).optional(),
  qrImageUrl: safeQrImageSrc.optional(),
  isActive: z.boolean().optional(),
  sortOrder: z.number().int().min(0).max(10000).optional(),
});

export const createOrderMessageSchema = z.object({
  message: z.string().trim().min(1).max(2000),
  requestedAmount: z.number().int().min(1).max(10_000_000).nullable().optional(),
  qrImageUrl: safeQrImageSrc.nullable().optional(),
});

export const createOrderSchema = z.object({
  packageId: z.string().uuid(),
  playerId: z.string().trim().max(64).optional(),
  playerIds: z.array(z.string().trim().min(3).max(64)).min(1).max(100).optional(),
  quantity: z.number().int().min(1).max(100).default(1),
  paymentMethod: z.enum(['CREDIT_LEDGER', 'WALLET_BALANCE', 'DIRECT_PAYMENT_VERIFY']),
  paymentMethodId: z.string().uuid().optional(),
  paymentMethodName: z.string().trim().max(120).optional(),
  paymentRef: z.string().trim().max(160).optional(),
  screenshotUrl: safeQrImageSrc.optional(),
  clientRequestId: z.string().trim().min(8).max(128),
});

export const createCartOrderItemSchema = z.object({
  packageId: z.string().uuid(),
  playerId: z.string().trim().max(64).default(''),
  quantity: z.number().int().min(1).max(100).default(1),
});

export const createCartOrderSchema = z.object({
  items: z.array(createCartOrderItemSchema).min(1).max(100),
  paymentMethod: z.enum(['CREDIT_LEDGER', 'WALLET_BALANCE', 'DIRECT_PAYMENT_VERIFY']),
  paymentMethodId: z.string().uuid().optional(),
  paymentMethodName: z.string().trim().max(120).optional(),
  paymentRef: z.string().trim().max(160).optional(),
  screenshotUrl: safeQrImageSrc.optional(),
  clientRequestId: z.string().trim().min(8).max(128),
});

export const validatePlayerSchema = z.object({
  packageId: z.string().uuid(),
  playerId: z.string().trim().min(3).max(64),
  serverId: z.string().trim().max(64).optional(),
});

export const adminDecisionSchema = z.object({
  notes: z.string().trim().max(500).optional(),
});

export const adminUpdateOrderStatusSchema = z.object({
  orderStatus: z.enum(['QUEUED', 'MANUAL_PROCESSING', 'COMPLETED', 'CANCELLED']),
  notes: z.string().trim().max(500).optional(),
  deliveryCodes: z.array(z.string().trim().min(1).max(200)).max(100).optional(),
});

export const adminDispatchOrderSchema = z.object({
  forceOverride: z.boolean().optional(),
});

export const createCategorySchema = z.object({
  name: z.string().trim().min(2).max(80),
  slug: z
    .string()
    .trim()
    .min(2)
    .max(64)
    .regex(/^[A-Za-z0-9_-]+$/),
  sortOrder: z.number().int().min(0).max(10000).default(100),
  mode: z.enum(CATEGORY_MODES).default('AUTO'),
  isActive: z.boolean().default(true),
});

export const updateCategorySchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  slug: z
    .string()
    .trim()
    .min(2)
    .max(64)
    .regex(/^[A-Za-z0-9_-]+$/)
    .optional(),
  sortOrder: z.number().int().min(0).max(10000).optional(),
  mode: z.enum(CATEGORY_MODES).optional(),
  isActive: z.boolean().optional(),
});

export const createPackageSchema = z.object({
  name: z.string().trim().min(2).max(120),
  slug: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .regex(/^[a-z0-9-]+$/),
  categoryId: z.string().trim().min(1).max(128),
  price: z.number().int().min(1).max(10_000_000),
  isAvailable: z.boolean().default(true),
  routingMode: z.enum(ROUTING_MODES).optional(),
  preferredProvider: z.enum(PROVIDERS).nullable().optional(),
  minMarginCents: z.number().int().min(0).max(1_000_000).default(0),
  providerRef: z.string().trim().max(80).optional(),
  imageUrl: safeHttpUrl.optional(),
  subtitle: z.string().trim().max(180).optional(),
  allowBulkIds: z.boolean().default(false),
  enableNameVerification: z.boolean().default(true),
  requiresPlayerId: z.boolean().default(true),
  receiptType: z.enum(PRODUCT_RECEIPT_TYPES).default('NONE'),
  receiptUcAmount: z.number().int().min(1).max(1_000_000).nullable().optional(),
  receiptGameTitle: z.string().trim().max(60).optional(),
  receiptProductName: z.string().trim().max(120).optional(),
  receiptVipPoints: z.number().int().min(0).max(1_000_000).nullable().optional(),
  priceGroupId: z.string().trim().max(128).nullable().optional(),
  apiCostUsd: z.number().finite().min(0).max(100_000).nullable().optional(),
  profitMarginMode: z.enum(['GLOBAL_RANGE', 'FIXED_PKR', 'PERCENT']).optional(),
  profitMarginValue: z.number().finite().min(0).max(1_000_000).nullable().optional(),
  roundingStep: z.union([z.literal(1), z.literal(5), z.literal(10)]).optional(),
  notes: z.string().trim().max(400).optional(),
});

export const updatePackageSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  categoryId: z.string().trim().min(1).max(128).optional(),
  price: z.number().int().min(1).max(10_000_000).optional(),
  isAvailable: z.boolean().optional(),
  routingMode: z.enum(ROUTING_MODES).optional(),
  preferredProvider: z.enum(PROVIDERS).nullable().optional(),
  minMarginCents: z.number().int().min(0).max(1_000_000).optional(),
  providerRef: z.string().trim().max(80).optional(),
  imageUrl: safeHttpUrl.optional(),
  subtitle: z.string().trim().max(180).optional(),
  allowBulkIds: z.boolean().optional(),
  enableNameVerification: z.boolean().optional(),
  requiresPlayerId: z.boolean().optional(),
  receiptType: z.enum(PRODUCT_RECEIPT_TYPES).optional(),
  receiptUcAmount: z.number().int().min(1).max(1_000_000).nullable().optional(),
  receiptGameTitle: z.string().trim().max(60).optional(),
  receiptProductName: z.string().trim().max(120).optional(),
  receiptVipPoints: z.number().int().min(0).max(1_000_000).nullable().optional(),
  priceGroupId: z.string().trim().max(128).nullable().optional(),
  apiCostUsd: z.number().finite().min(0).max(100_000).nullable().optional(),
  profitMarginMode: z.enum(['GLOBAL_RANGE', 'FIXED_PKR', 'PERCENT']).optional(),
  profitMarginValue: z.number().finite().min(0).max(1_000_000).nullable().optional(),
  roundingStep: z.union([z.literal(1), z.literal(5), z.literal(10)]).optional(),
  notes: z.string().trim().max(400).optional(),
});

export const publishSyncedItemSchema = z.object({
  provider: z.enum(PROVIDERS),
  externalSkuOrPid: z.string().trim().min(1).max(120),
  name: z.string().trim().min(2).max(120),
  categoryId: z.string().uuid(),
  price: z.number().int().min(1).max(10_000_000),
  routingMode: z.enum(ROUTING_MODES).default('AUTO_BEST_PRICE'),
  preferredProvider: z.enum(PROVIDERS).nullable().optional(),
  minMarginCents: z.number().int().min(0).max(1_000_000).default(0),
  isAvailable: z.boolean().default(true),
  imageUrl: safeHttpUrl.optional(),
  subtitle: z.string().trim().max(180).optional(),
  allowBulkIds: z.boolean().default(false),
  enableNameVerification: z.boolean().default(true),
  requiresPlayerId: z.boolean().default(true),
  receiptType: z.enum(PRODUCT_RECEIPT_TYPES).default('NONE'),
  receiptUcAmount: z.number().int().min(1).max(1_000_000).nullable().optional(),
  receiptGameTitle: z.string().trim().max(60).optional(),
  receiptProductName: z.string().trim().max(120).optional(),
  receiptVipPoints: z.number().int().min(0).max(1_000_000).nullable().optional(),
  priceGroupId: z.string().uuid().nullable().optional(),
  notes: z.string().trim().max(400).optional(),
});

export const addProviderMappingSchema = z.object({
  provider: z.enum(PROVIDERS),
  externalSkuOrPid: z.string().trim().min(1).max(120),
  priority: z.number().int().min(1).max(100).default(1),
});

export const priceGroupItemInputSchema = z.object({
  provider: z.enum(PROVIDERS),
  externalSkuOrPid: z.string().trim().min(1).max(120),
});

export const createPriceGroupSchema = z.object({
  name: z.string().trim().min(2).max(120),
  items: z.array(priceGroupItemInputSchema).min(1).max(30),
});

export const updatePriceGroupSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  items: z.array(priceGroupItemInputSchema).min(1).max(30).optional(),
});

export const applyPriceGroupBestPriceSchema = z.discriminatedUnion('mode', [
  z.object({
    mode: z.literal('EXISTING'),
    packageId: z.string().uuid(),
  }),
  z.object({
    mode: z.literal('NEW'),
    name: z.string().trim().min(2).max(120),
    categoryId: z.string().uuid(),
    price: z.number().int().min(1).max(10_000_000),
    subtitle: z.string().trim().max(180).optional(),
    imageUrl: safeHttpUrl.optional(),
    minMarginCents: z.number().int().min(0).max(1_000_000).default(0),
    allowBulkIds: z.boolean().default(false),
    enableNameVerification: z.boolean().default(true),
    isAvailable: z.boolean().default(true),
  }),
]);

export const assignSingleSupplierFromGroupSchema = z.discriminatedUnion('mode', [
  z.object({
    mode: z.literal('EXISTING'),
    provider: z.enum(PROVIDERS),
    externalSkuOrPid: z.string().trim().min(1).max(120),
    packageId: z.string().min(1).max(120),
  }),
  z.object({
    mode: z.literal('NEW'),
    provider: z.enum(PROVIDERS),
    externalSkuOrPid: z.string().trim().min(1).max(120),
    name: z.string().trim().min(2).max(120),
    categoryId: z.string().min(1).max(120),
    price: z.number().int().min(1).max(10_000_000),
    subtitle: z.string().trim().max(180).optional(),
    imageUrl: safeHttpUrl.optional(),
    minMarginCents: z.number().int().min(0).max(1_000_000).default(0),
    allowBulkIds: z.boolean().default(false),
    enableNameVerification: z.boolean().default(true),
    isAvailable: z.boolean().default(true),
  }),
]);

export const createCustomerSchema = z.object({
  displayName: z.string().trim().min(2).max(100),
  contact: z.string().trim().min(3).max(120),
  customerType: z.enum(['REGULAR', 'NON_REGULAR']),
  initialPassword: z.string().trim().min(6).max(64).optional(),
  creditLimit: z.number().int().min(0).max(500_000_000).default(0),
  walletBalance: z.number().int().min(0).max(500_000_000).default(0),
  generateInvite: z.boolean().default(false),
  inviteHours: z.number().int().min(1).max(720).default(72),
});

export const updateCustomerSchema = z.object({
  customerType: z.enum(['REGULAR', 'NON_REGULAR']).optional(),
  creditLimit: z.number().int().min(0).max(500_000_000).optional(),
  resetAccessCode: z.boolean().optional(),
  newPassword: z.string().trim().min(6).max(64).optional(),
});

export const settleLedgerSchema = z.object({
  amount: z.number().int().min(1).max(50_000_000).optional(),
  notes: z.string().trim().max(300).optional(),
});

export const adjustCustomerBalanceSchema = z.object({
  action: z.enum(['ADD', 'REMOVE']),
  amount: z.number().int().min(1).max(500_000_000),
  reason: z.string().trim().min(2).max(200),
});

export const generateInviteSchema = z.object({
  expiresInHours: z.number().int().min(1).max(720).default(48),
});

export const registerDeviceSchema = z.object({
  inviteCode: z.string().trim().min(4).max(128),
  deviceId: z.string().trim().min(8).max(128),
  deviceLabel: z.string().trim().min(1).max(80).optional(),
});

export const createInviteCodeSchema = z.object({
  label: z.string().trim().min(1).max(80).optional(),
  maxDevices: z.number().int().min(1).max(500).default(1),
  expiresInHours: z.number().int().min(1).max(24 * 365).nullable().optional(),
  customCode: z.string().trim().min(6).max(64).optional(),
});

export const revokeDeviceSchema = z.object({
  reason: z.string().trim().min(1).max(240).default('Removed by admin'),
  releaseQuota: z.boolean().default(false),
});

export const whitelistProxyIpSchema = z.object({
  ip: z
    .string()
    .trim()
    .regex(/^(?:\d{1,3}\.){3}\d{1,3}$|^[0-9a-fA-F:]+$/, 'Enter a valid IPv4 or IPv6 address'),
});

export const rotateProxySchema = z.object({
  reason: z.string().trim().max(200).optional(),
});

const finiteNonNegNumber = (max = 1_000_000_000) =>
  z
    .number()
    .finite('Must be a valid finite number')
    .min(0, 'Must be 0 or greater')
    .max(max, 'Value exceeds allowed limit');

const finitePosNumber = (max = 1_000_000_000) =>
  z
    .number()
    .finite('Must be a valid finite number')
    .positive('Must be greater than 0')
    .max(max, 'Value exceeds allowed limit');

export const pricingSettingsUpdateSchema = z
  .object({
    usdToPkrRate: finitePosNumber(5000).refine((v) => v >= 1, 'Rate must be at least 1').optional(),
    targetProfitMinPkr: finiteNonNegNumber(1_000_000).optional(),
    targetProfitMaxPkr: finiteNonNegNumber(1_000_000).optional(),
    profitTrackingStartAt: z
      .string()
      .trim()
      .refine((v) => Number.isFinite(Date.parse(v)), 'Invalid ISO date')
      .optional(),
    resetProfitTrackingFromNow: z.boolean().optional(),
  })
  .refine(
    (data) =>
      data.usdToPkrRate !== undefined ||
      data.targetProfitMinPkr !== undefined ||
      data.targetProfitMaxPkr !== undefined ||
      data.profitTrackingStartAt !== undefined ||
      data.resetProfitTrackingFromNow === true,
    { message: 'Provide at least one pricing setting to update' }
  );

export const adminDirectOrderSchema = z.object({
  packageId: z.string().trim().min(1).max(128),
  playerId: z.string().trim().max(64).default(''),
  playerIds: z.array(z.string().trim().min(3).max(64)).min(1).max(100).optional(),
  quantity: z.number().int().min(1).max(100).default(1),
  salePricePkr: finitePosNumber(10_000_000).optional(),
  directCustomerNote: z.string().trim().max(160).optional(),
  skipWalletDeduction: z.boolean().default(true),
  clientRequestId: z.string().trim().min(6).max(128).optional(),
});

export const netWorthBaselineSchema = z.object({
  binanceUsdt: finiteNonNegNumber(100_000_000).optional().default(0),
  cashLedgerPkr: finiteNonNegNumber(10_000_000_000),
  otherPkr: finiteNonNegNumber(10_000_000_000).optional().default(0),
  note: z.string().trim().max(240).optional(),
});

export const netWorthConvertUsdtSchema = z.object({
  pkrSpent: finitePosNumber(10_000_000_000),
  usdtBought: finitePosNumber(100_000_000),
  note: z.string().trim().max(240).optional(),
  allowOverride: z.boolean().optional().default(false),
});

export const netWorthAdjustSchema = z.object({
  direction: z.enum(['ADD', 'SUBTRACT']),
  amountPkr: finitePosNumber(10_000_000_000),
  note: z.string().trim().min(2, 'Reason is required').max(240),
  allowOverride: z.boolean().optional().default(false),
});

export const manualNoticeItemSchema = z.object({
  id: z.string().trim().min(1).max(80).optional(),
  title: z.string().trim().min(2, 'Title must be at least 2 characters').max(120, 'Title is too long'),
  message: z.string().trim().min(2, 'Message must be at least 2 characters').max(500, 'Message is too long'),
  level: z.enum(['INFO', 'DELAY', 'PAUSED']),
  packIds: z.array(z.string().trim().min(1).max(128)).max(100).optional(),
  active: z.boolean().default(true),
  updatedAt: z.string().optional(),
});

export const manualNoticesUpdateSchema = z.object({
  enabled: z.boolean(),
  items: z.array(manualNoticeItemSchema).max(30, 'Maximum 30 manual notices allowed'),
});

const pushEndpointSchema = z
  .string()
  .trim()
  .min(16, 'Invalid push endpoint')
  .max(2048, 'Push endpoint too long')
  .refine((val) => {
    try {
      const parsed = new URL(val);
      return parsed.protocol === 'https:';
    } catch {
      return false;
    }
  }, 'Push endpoint must be a valid HTTPS URL');

export const adminPushSubscribeSchema = z.object({
  endpoint: pushEndpointSchema,
  keys: z.object({
    p256dh: z.string().trim().min(16, 'Invalid p256dh key').max(512),
    auth: z.string().trim().min(8, 'Invalid auth key').max(256),
  }),
});

export const adminPushUnsubscribeSchema = z.object({
  endpoint: pushEndpointSchema,
});
